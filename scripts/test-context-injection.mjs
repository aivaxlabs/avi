import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { composerCommands } from '../src/shared/composer-commands.js';
import {
  clearContextCaches,
  createContextItem,
  dynamicContextInjectors,
  moveContextItem,
  listContextItems,
  resolveDynamicContext,
  resolveInstallationContextPath,
  writeContextItem,
} from '../src/main/context-injection.js';
import {
  listInstalledTerminalShells,
  resolveTerminalShell,
} from '../src/main/terminal-shell.js';
import baseInstructions from '../src/prompts/base-instructions.md' with { type: 'text' };
import candidPersonality from '../src/prompts/personality/candid.md' with { type: 'text' };
import cynicalPersonality from '../src/prompts/personality/cynical.md' with { type: 'text' };
import friendlyPersonality from '../src/prompts/personality/friendly.md' with { type: 'text' };
import pragmaticPersonality from '../src/prompts/personality/pragmatic.md' with { type: 'text' };
import quirkyPersonality from '../src/prompts/personality/quirky.md' with { type: 'text' };
import highVerbosity from '../src/prompts/verbosity/high.md' with { type: 'text' };
import lowVerbosity from '../src/prompts/verbosity/low.md' with { type: 'text' };
import mediumVerbosity from '../src/prompts/verbosity/medium.md' with { type: 'text' };

const root = await mkdtemp(path.join(tmpdir(), 'context-variants-'));
const testHome = await mkdtemp(path.join(tmpdir(), 'context-home-'));
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const installationRoot = await mkdtemp(path.join(tmpdir(), 'installed-Avi-'));
const installationContextDirectory = path.join(installationRoot, 'Resources', 'app', 'context');

try {
  process.env.HOME = testHome;
  process.env.USERPROFILE = testHome;
  const deepInstructionDirectory = path.join(root, 'nested', 'a', 'b', 'c', 'd', 'e');
  const tooDeepInstructionDirectory = path.join(deepInstructionDirectory, 'f');
  const globalAgentsDirectory = path.join(testHome, '.agents');
  await Promise.all([
    mkdir(deepInstructionDirectory, { recursive: true }),
    mkdir(tooDeepInstructionDirectory, { recursive: true }),
    mkdir(path.join(installationContextDirectory, 'skills', 'avi-skill'), { recursive: true }),
    mkdir(path.join(installationContextDirectory, 'workflows'), { recursive: true }),
    mkdir(path.join(installationContextDirectory, 'rules'), { recursive: true }),
    mkdir(path.join(root, '.git'), { recursive: true }),
    mkdir(path.join(root, '.vs'), { recursive: true }),
    mkdir(path.join(globalAgentsDirectory, 'skills', 'global-skill'), { recursive: true }),
    mkdir(path.join(globalAgentsDirectory, 'workflows'), { recursive: true }),
    mkdir(path.join(globalAgentsDirectory, 'rules'), { recursive: true }),
    mkdir(path.join(testHome, '.claude', 'skills', 'ignored-global-skill'), { recursive: true }),
    mkdir(path.join(root, '.agents', 'skills', 'workspace-skill'), { recursive: true }),
    mkdir(path.join(root, '.agents', 'workflows'), { recursive: true }),
    mkdir(path.join(root, 'frontend', '.agents', 'skills', 'frontend-skill'), { recursive: true }),
    mkdir(path.join(root, 'frontend', '.agents', 'workflows'), { recursive: true }),
    mkdir(path.join(root, 'skills', 'ignored-root-skill'), { recursive: true }),
    mkdir(path.join(root, 'workflows'), { recursive: true }),
    mkdir(path.join(root, 'frontend', 'skills', 'ignored-frontend-skill'), { recursive: true }),
    mkdir(path.join(root, 'frontend', 'workflows'), { recursive: true }),
    mkdir(path.join(root, '.claude', 'skills', 'ignored-claude-skill'), { recursive: true }),
  ]);
  await Promise.all([
    ...[
      'AGENTS.md',
      'AGENTS.foobar.md',
      'AGENTS.outracoisa.md',
      'AGENTS.user.md',
      'BOTS.md',
      'MEMORY.md',
      'MEMORY.algumacoisa.md',
      'CLAUDE.md',
      'gemini.md',
      'project.instructions.md',
      'agents.project.md',
      'project.agents.md',
      'AGENT.invalid.md',
      'NOTES.md',
    ].map((name) => writeFile(path.join(root, name), `# ${name}`)),
    writeFile(path.join(root, 'optional.instructions.md'), [
      '---',
      'description: Optional workspace instructions',
      'embeddable: false # Keep available without automatic injection',
      '---',
      '# Optional instruction body',
    ].join('\n')),
    writeFile(path.join(root, 'frontend', 'agents.md'), '# Frontend instructions'),
    writeFile(path.join(root, 'frontend', 'BOTS.md'), [
      '---',
      'description: Frontend bot-only instructions',
      '---',
      '# Frontend bot secret',
    ].join('\n')),
    writeFile(path.join(root, 'nested', 'MEMORY.child.md'), '# Nested memory'),
    writeFile(path.join(tooDeepInstructionDirectory, 'ignored-depth.instructions.md'), '# Beyond maximum recursion'),
    writeFile(path.join(deepInstructionDirectory, 'deep.instructions.md'), [
      '---',
      'description: Deep recursive instructions',
      '---',
      '# Deep instructions',
    ].join('\n')),
    writeFile(path.join(installationContextDirectory, 'AGENTS.md'), '# Avi installation instructions'),
    writeFile(path.join(installationContextDirectory, 'BOTS.md'), '# Avi bot-only instructions'),
    writeFile(
      path.join(installationContextDirectory, 'rules', 'avi.instructions.md'),
      '# Avi recursive installation instructions',
    ),
    writeFile(path.join(installationContextDirectory, 'skills', 'avi-skill', 'SKILL.md'), [
      '---',
      'description: Avi installation skill',
      '---',
    ].join('\n')),
    writeFile(
      path.join(installationContextDirectory, 'workflows', 'avi-workflow.md'),
      '# Avi installation workflow',
    ),
    writeFile(path.join(root, '.git', 'AGENTS.md'), '# Ignored Git instructions'),
    writeFile(path.join(root, '.vs', 'GEMINI.md'), '# Ignored Visual Studio instructions'),
    writeFile(path.join(testHome, 'AGENTS.md'), '# Ignored home root instructions'),
    writeFile(path.join(globalAgentsDirectory, 'AGENTS.md'), '# Global test instructions'),
    writeFile(path.join(globalAgentsDirectory, 'BOTS.md'), '# Global bot-only instructions'),
    writeFile(path.join(globalAgentsDirectory, 'rules', 'global.instructions.md'), [
      '---',
      'description: Global recursive instructions',
      '---',
    ].join('\n')),
    writeFile(path.join(globalAgentsDirectory, 'skills', 'global-skill', 'SKILL.md'), [
      '---',
      'description: Global skill from frontmatter',
      '---',
      '# Global test skill',
    ].join('\n')),
    writeFile(
      path.join(globalAgentsDirectory, 'workflows', 'global-workflow.md'),
      '# Global test workflow',
    ),
    writeFile(
      path.join(testHome, '.claude', 'skills', 'ignored-global-skill', 'SKILL.md'),
      '# Ignored global Claude skill',
    ),
    writeFile(path.join(root, '.agents', 'AGENTS.Project.md'), [
      '---',
      'description: Centralized project instructions',
      '---',
      '# Centralized project instruction body',
    ].join('\n')),
    writeFile(path.join(root, '.agents', 'AGENTS.Renderer.md'), [
      '---',
      'description: Centralized renderer instructions',
      'embeddable: false',
      '---',
      '# Centralized renderer instruction body',
    ].join('\n')),
    writeFile(path.join(root, '.agents', 'skills', 'workspace-skill', 'SKILL.md'), [
      '---',
      'description: Workspace skill from frontmatter',
      'user-invocable: false # Do not expose as a $ command',
      '---',
      '# Workspace test skill',
    ].join('\n')),
    writeFile(
      path.join(root, '.agents', 'workflows', 'workspace-workflow.md'),
      '# Workspace workflow',
    ),
    writeFile(path.join(root, 'frontend', '.agents', 'skills', 'frontend-skill', 'SKILL.md'), [
      '---',
      'description: Frontend skill from frontmatter',
      'user-invocable: true',
      '---',
      '# Frontend test skill',
    ].join('\n')),
    writeFile(
      path.join(root, 'frontend', '.agents', 'workflows', 'frontend-workflow.md'),
      [
        '---',
        'description: Frontend workflow',
        'user-invocable: false',
        '---',
        '# Frontend workflow',
      ].join('\n'),
    ),
    writeFile(
      path.join(root, 'skills', 'ignored-root-skill', 'SKILL.md'),
      '# Ignored root skill',
    ),
    writeFile(path.join(root, 'workflows', 'ignored-root-workflow.md'), '# Ignored root workflow'),
    writeFile(
      path.join(root, 'frontend', 'skills', 'ignored-frontend-skill', 'SKILL.md'),
      '# Ignored frontend skill',
    ),
    writeFile(
      path.join(root, 'frontend', 'workflows', 'ignored-frontend-workflow.md'),
      '# Ignored frontend workflow',
    ),
    writeFile(
      path.join(root, '.claude', 'skills', 'ignored-claude-skill', 'SKILL.md'),
      '# Ignored workspace Claude skill',
    ),
  ]);

  const context = await listContextItems(root);
  const instructionItems = context.groups.find((group) => group.id === 'instruction').items;
  const instructionPaths = instructionItems
    .map((item) => path.relative(root, item.path).replaceAll('\\', '/'))
    .sort();
  const expectedInstructionPaths = [
    '.agents/AGENTS.Project.md',
    '.agents/AGENTS.Renderer.md',
    'AGENTS.foobar.md',
    'AGENTS.md',
    'AGENTS.outracoisa.md',
    'AGENTS.user.md',
    'agents.project.md',
    'BOTS.md',
    'CLAUDE.md',
    'frontend/agents.md',
    'frontend/BOTS.md',
    'gemini.md',
    'MEMORY.algumacoisa.md',
    'MEMORY.md',
    'nested/a/b/c/d/e/deep.instructions.md',
    'nested/MEMORY.child.md',
    'optional.instructions.md',
    'project.agents.md',
    'project.instructions.md',
  ].sort();
  assert.deepEqual(instructionPaths, expectedInstructionPaths);
  for (const item of instructionItems) {
    assert.equal(item.relativePath, path.relative(root, item.path).replaceAll('\\', '/'));
    assert.equal(item.invocationMode, null);
  }
  assert.equal(instructionItems.find((item) => item.relativePath === 'AGENTS.md').activationMode, 'always-visible');
  assert.equal(instructionItems.find((item) => item.relativePath === '.agents/AGENTS.Project.md').activationMode, 'always-visible');
  assert.equal(instructionItems.find((item) => item.relativePath === 'optional.instructions.md').activationMode, 'on-demand');
  assert.equal(instructionItems.find((item) => item.relativePath === 'nested/MEMORY.child.md').activationMode, 'on-demand');
  assert.equal(
    instructionItems.find((item) => item.title === 'deep.instructions.md').description,
    'Deep recursive instructions',
  );
  assert.equal(
    instructionItems.find((item) => item.description === 'Frontend instructions')?.description,
    'Frontend instructions',
  );
  assert.equal(
    instructionItems.find((item) => item.title === 'optional.instructions.md').embeddable,
    false,
  );
  assert.equal(
    instructionItems.find((item) => item.title === 'AGENTS.md').embeddable,
    true,
  );
  assert.equal(
    instructionItems.find((item) => item.title === 'AGENTS.Project.md').embeddable,
    true,
  );
  assert.equal(
    instructionItems.find((item) => item.title === 'AGENTS.Renderer.md').embeddable,
    false,
  );
  assert.equal(
    instructionItems.find((item) => item.title === 'BOTS.md').description,
    'BOTS.md',
  );
  assert.ok(!instructionItems.some((item) => item.description.includes('Ignored')));
  assert.ok(!instructionItems.some((item) => item.title === 'ignored-depth.instructions.md'));

  const skillItems = context.groups.find((group) => group.id === 'skill').items;
  assert.deepEqual(
    skillItems.map((item) => item.description).sort(),
    ['Frontend skill from frontmatter', 'Workspace skill from frontmatter'],
  );
  assert.equal(
    skillItems.find((item) => item.description === 'Workspace skill from frontmatter').userInvocable,
    false,
  );
  assert.equal(
    skillItems.find((item) => item.description === 'Frontend skill from frontmatter').userInvocable,
    true,
  );
  assert.ok(skillItems.every((item) => item.activationMode === 'on-demand'));
  assert.equal(skillItems.find((item) => !item.userInvocable).invocationMode, 'assistant-only');
  assert.equal(skillItems.find((item) => item.userInvocable).invocationMode, null);
  const workflowItems = context.groups.find((group) => group.id === 'workflow').items;
  assert.deepEqual(
    workflowItems.map((item) => item.description).sort(),
    ['Frontend workflow', 'Workspace workflow'],
  );
  assert.equal(
    workflowItems.find((item) => item.description === 'Frontend workflow').userInvocable,
    false,
  );
  assert.equal(
    workflowItems.find((item) => item.description === 'Workspace workflow').userInvocable,
    true,
  );
  assert.deepEqual(
    context.commands.map((command) => command.id).sort(),
    ['skill:frontend-skill', 'workflow:workspace-workflow'],
  );
  const workflow = context.commands.find(({ type }) => type === 'workflow');
  assert.ok(workflow.workflowText.includes(JSON.stringify(path.join(root, '.agents', 'workflows', 'workspace-workflow.md'))));

  const interceptorRoot = path.join(installationRoot, 'interceptor-catalog');
  await mkdir(path.join(interceptorRoot, 'workflows'), { recursive: true });
  await mkdir(path.join(interceptorRoot, 'skills', 'side'), { recursive: true });
  await Promise.all([
    ...composerCommands.map((command) => writeFile(
      path.join(interceptorRoot, 'workflows', `${command.name}.md`),
      `---\nname: ${command.name}\n---\nDesktop action`,
    )),
    writeFile(path.join(interceptorRoot, 'skills', 'side', 'SKILL.md'), '---\nname: side\n---\nA normal skill'),
    writeFile(path.join(interceptorRoot, 'workflows', 'review.md'), '---\nname: review\n---\nA normal workflow'),
  ]);
  const interceptorCatalog = await listContextItems(interceptorRoot, { includeRootCatalog: true });
  assert.ok(composerCommands.every((command) => command.type === 'interceptor'));
  assert.deepEqual(
    interceptorCatalog.commands.filter((command) => command.type === 'interceptor').map((command) => command.name).sort(),
    composerCommands.map((command) => command.name).sort(),
  );
  assert.deepEqual(
    interceptorCatalog.commands.filter((command) => command.type !== 'interceptor').map((command) => command.id).sort(),
    ['skill:side', 'workflow:review'],
  );

  const installationContext = await listContextItems(installationContextDirectory, {
    includeRootCatalog: true,
  });
  assert.deepEqual(
    installationContext.groups.find((group) => group.id === 'instruction').items
      .map((item) => item.description).sort(),
    [
      'Avi bot-only instructions',
      'Avi installation instructions',
      'Avi recursive installation instructions',
    ].sort(),
  );
  assert.deepEqual(
    installationContext.groups.find((group) => group.id === 'skill').items
      .map((item) => item.description),
    ['Avi installation skill'],
  );
  assert.deepEqual(
    installationContext.groups.find((group) => group.id === 'workflow').items
      .map((item) => item.description),
    ['Avi installation workflow'],
  );
  assert.equal(
    (await listContextItems(path.join(installationRoot, 'missing-context'), {
      includeRootCatalog: true,
    })).itemCount,
    0,
  );
  assert.ok(!(await resolveDynamicContext({
    workspacePath: root,
    installationContextPath: path.join(installationRoot, 'missing-context'),
  })).includes('<installation_instructions>'));
  assert.equal(await resolveDynamicContext({ auxiliary: true }), '');
  assert.equal(
    resolveInstallationContextPath(path.join(installationRoot, 'bin', 'bun.exe'), 'win32'),
    installationContextDirectory,
  );
  assert.equal(
    resolveInstallationContextPath(
      path.join(installationRoot, 'Avi.app', 'Contents', 'MacOS', 'bun'),
      'darwin',
    ),
    path.join(installationRoot, 'Avi.app', 'Contents', 'Resources', 'app', 'context'),
  );

  const globalContext = await listContextItems(globalAgentsDirectory);
  assert.deepEqual(
    globalContext.groups.find((group) => group.id === 'skill').items.map((item) => item.description),
    ['Global skill from frontmatter'],
  );
  assert.deepEqual(
    globalContext.groups.find((group) => group.id === 'workflow').items.map((item) => item.description),
    ['Global test workflow'],
  );
  assert.ok(globalContext.groups
    .find((group) => group.id === 'instruction')
    .items
    .some((item) => item.description === 'Global recursive instructions'));
  const homeContext = await listContextItems(testHome);
  assert.equal(homeContext.itemCount, 0);
  assert.ok(homeContext.groups.every((group) => group.items.length === 0));
  const homeInjected = await resolveDynamicContext({
    workspacePath: testHome,
    installationContextPath: installationContextDirectory,
  });
  assert.ok(homeInjected.includes('# Global test instructions'));
  assert.ok(!homeInjected.includes('# Ignored home root instructions'));
  assert.ok(!homeInjected.includes('<workspace_instructions>'));

  const codeMapRoot = path.join(root, 'code-map-project');
  const codeMapFilename = 'AGENTS.CodeMap.md';
  const codeMapFile = path.join(codeMapRoot, codeMapFilename);
  const today = new Date().toISOString().slice(0, 10);
  const codeMapContent = (validUntil) => [
    '---',
    'description: Code Map fixture',
    'embeddable: false',
    'issued-at: 2020-01-01',
    `valid-until: ${validUntil}`,
    '---',
    '# On-demand Code Map body',
  ].join('\r\n');
  const codeMapWarning = /Workspace Code Map AGENTS\.CodeMap\.md is outdated/;
  const codeMapContext = () => resolveDynamicContext({
    workspacePath: codeMapRoot,
    installationContextPath: installationContextDirectory,
  });
  await mkdir(path.join(codeMapRoot, 'nested'), { recursive: true });
  await writeFile(path.join(codeMapRoot, 'AGENTS.md'), '# Code Map project instructions');
  await writeFile(path.join(codeMapRoot, 'nested', codeMapFilename), codeMapContent('2020-01-31'));
  await writeFile(path.join(installationContextDirectory, codeMapFilename), codeMapContent('2020-01-31'));
  clearContextCaches();
  assert.doesNotMatch(await codeMapContext(), codeMapWarning);
  await writeFile(codeMapFile, codeMapContent('2020-01-31'));
  clearContextCaches();
  const expiredCodeMapContext = await codeMapContext();
  assert.match(expiredCodeMapContext, /Workspace Code Map AGENTS\.CodeMap\.md is outdated \(valid through 2020-01-31 UTC\)/);
  assert.match(expiredCodeMapContext, /refreshing it with \/init or manually/);
  assert.match(expiredCodeMapContext, /AGENTS\.CodeMap\.md — Code Map fixture/);
  assert.match(expiredCodeMapContext, /# Code Map project instructions/);
  assert.doesNotMatch(expiredCodeMapContext, /# On-demand Code Map body/);
  for (const validUntil of [`"${today}"`, '2099-01-01', '2020-02-31', '']) {
    await writeFile(codeMapFile, codeMapContent(validUntil));
    assert.doesNotMatch(await codeMapContext(), codeMapWarning);
  }
  await rm(path.join(installationContextDirectory, codeMapFilename));
  await rm(codeMapRoot, { recursive: true });
  clearContextCaches();
  console.log('Workspace Code Map expiry passed.');

  const linkedWorkspace = await mkdtemp(path.join(tmpdir(), 'context-linked-roots-'));
  try {
    const projects = path.join(linkedWorkspace, 'projects');
    const checkout = path.join(projects, 'checkout');
    const nestedTarget = path.join(linkedWorkspace, 'nested-target');
    const hostedCheckout = path.join(linkedWorkspace, 'hosted-checkout');
    const worktreeGitDir = path.join(projects, '.git', 'worktrees', 'hosted-checkout');
    await Promise.all([
      mkdir(path.join(checkout, '.agents', '.user-private'), { recursive: true }),
      mkdir(path.join(checkout, 'src'), { recursive: true }),
      mkdir(nestedTarget, { recursive: true }),
      mkdir(hostedCheckout, { recursive: true }),
      mkdir(worktreeGitDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(checkout, 'AGENTS.CodeMap.md'), '---\nvalid-until: 2020-01-31\nembeddable: true\n---\n# Linked workspace Code Map body'),
      writeFile(path.join(checkout, '.agents', 'AGENTS.Project.md'), '# Linked workspace project body'),
      writeFile(path.join(checkout, '.agents', '.user-private', 'AGENTS.Private.md'), '# Linked workspace private body'),
      writeFile(path.join(checkout, 'AGENTS.Optional.md'), '---\ndescription: Optional linked instructions\nembeddable: false\n---\n# Hidden linked optional body'),
      writeFile(path.join(checkout, 'MEMORY.md'), '---\ndescription: Optional linked memory\nembeddable: false\n---\n# Hidden linked memory body'),
      writeFile(path.join(linkedWorkspace, 'MEMORY.md'), '---\ndescription: Optional workspace memory\nembeddable: false\n---\n# Hidden workspace memory body'),
      writeFile(path.join(checkout, 'src', 'AGENTS.md'), '---\ndescription: Linked subtree instructions\n---\n# Hidden linked subtree body'),
      writeFile(path.join(projects, 'AGENTS.CodeMap.md'), '---\nvalid-until: 2020-01-31\ndescription: Ordinary directory instructions\n---\n# Hidden ordinary directory body'),
      writeFile(path.join(nestedTarget, 'AGENTS.md'), '---\ndescription: Nested link target\n---\n# Hidden deeper link body'),
      writeFile(path.join(hostedCheckout, 'AGENTS.md'), '# Checkout reachable as sibling and link'),
      writeFile(path.join(hostedCheckout, '.git'), `gitdir: ${worktreeGitDir}\n`),
      writeFile(path.join(worktreeGitDir, 'commondir'), '../..\n'),
      symlink(checkout, path.join(linkedWorkspace, 'linked-checkout'), 'junction'),
      symlink(hostedCheckout, path.join(linkedWorkspace, 'linked-sibling'), 'junction'),
      symlink(nestedTarget, path.join(projects, 'nested-link'), 'junction'),
      symlink(linkedWorkspace, path.join(checkout, 'cycle'), 'junction'),
    ]);

    const linkedPrompt = await resolveDynamicContext({
      workspacePath: linkedWorkspace,
      installationContextPath: path.join(installationRoot, 'missing-context'),
    });
    const items = (await listContextItems(linkedWorkspace)).groups.find(({ id }) => id === 'instruction').items;
    const activationByPath = new Map(items.map((item) => [item.relativePath, item.activationMode]));
    for (const relativePath of [
      'linked-checkout/AGENTS.CodeMap.md',
      'linked-checkout/.agents/AGENTS.Project.md',
      'linked-checkout/.agents/.user-private/AGENTS.Private.md',
      'linked-sibling/AGENTS.md',
    ]) {
      assert.equal(activationByPath.get(relativePath), 'always-visible', relativePath);
      assert.ok(linkedPrompt.includes(`--- BEGIN ${relativePath} ---`), relativePath);
    }
    for (const relativePath of [
      'linked-checkout/AGENTS.Optional.md',
      'linked-checkout/MEMORY.md',
      'MEMORY.md',
      'linked-checkout/src/AGENTS.md',
      'projects/AGENTS.CodeMap.md',
    ]) {
      assert.equal(activationByPath.get(relativePath), 'on-demand', relativePath);
      assert.ok(linkedPrompt.includes(`${relativePath} — `), relativePath);
    }
    const deeperLinkItem = items.find((item) => item.description === 'Nested link target');
    assert.equal(deeperLinkItem?.activationMode, 'on-demand');
    assert.ok(!activationByPath.has('hosted-checkout/AGENTS.md'));
    assert.doesNotMatch(linkedPrompt, /# Hidden (?:linked|workspace|ordinary|deeper)/);
    assert.match(linkedPrompt, /Workspace Code Map linked-checkout\/AGENTS\.CodeMap\.md is outdated/);
    assert.doesNotMatch(linkedPrompt, /Workspace Code Map projects\/AGENTS\.CodeMap\.md is outdated/);

    const globalItems = (await listContextItems(linkedWorkspace, { scope: 'global' }))
      .groups.find(({ id }) => id === 'instruction').items;
    assert.equal(globalItems.find((item) => item.title === 'AGENTS.CodeMap.md'
      && item.relativePath !== 'projects/AGENTS.CodeMap.md')?.activationMode, 'on-demand');
  } finally {
    await rm(linkedWorkspace, { recursive: true, force: true });
    clearContextCaches();
  }
  console.log('Linked workspace instruction roots passed.');

  const injected = await resolveDynamicContext({
    workspacePath: root,
    installationContextPath: installationContextDirectory,
    mcpInstructions: [{
      from: 'ordering-test',
      text: 'MCP ordering test instructions',
    }],
  });
  assert.ok(injected.includes(
    'Every tool call must include the invocation-goal string and the approval boolean declared by that tool\'s schema — usually `invocation_goal` and `requires_human_approval`; when the schema shows an alternate name, use the name it shows.',
  ));
  for (const botOnlyMarker of [
    'BOTS.md',
    'Frontend bot-only instructions',
    '# Frontend bot secret',
    '# Global bot-only instructions',
    '# Avi bot-only instructions',
  ]) {
    assert.ok(!injected.includes(botOnlyMarker), `Normal context leaked: ${botOnlyMarker}`);
  }
  for (const permissionMode of ['ask_for_approval', 'approve_for_me', 'full_access', 'read_only']) {
    for (const quickChat of [false, true]) {
      const context = await resolveDynamicContext({ workspacePath: root, quickChat, permissionMode });
      const blocks = [...context.matchAll(/<permission_mode\b[^>]*>[\s\S]*?<\/permission_mode>/g)];
      assert.equal(blocks.length, 1, `${permissionMode} in ${quickChat ? 'Quick Chat' : 'full chat'} must have one permission block`);
      const block = blocks[0][0];
      assert.match(block, new RegExp(`<permission_mode mode="${permissionMode}">`));
      assert.match(block, /the approval field from the tool schema \(usually requires_human_approval\)/);

      if (permissionMode === 'ask_for_approval') {
        assert.match(block, /\b(read|reading|inspect|query|search)/i);
        assert.match(block, /\b(write|writing|change|changing|modif|creat|mutat)/i);
        assert.match(block, /\b(read|search|query|inspect)[\s\S]*?\bfalse\b/i);
        assert.match(block, /\b(write|creat|modif|delet)[\s\S]*?\btrue\b/i);
      } else if (permissionMode === 'approve_for_me') {
        assert.match(block, /\b(risk|risky|dangerous|destructive|irreversible)\b[\s\S]*?\btrue\b/i);
      } else if (permissionMode === 'full_access') {
        assert.match(block, /\b(backups?|back up|recoverable|recovery)\b/i);
        assert.match(block, /\bfalse\b/i);
      } else {
        assert.match(block, /\b(read|reading|inspect|query|search)/i);
        assert.match(block, /\b(creat|modif|delet|writ|chang)/i);
        assert.match(block, /\b(terminal|commands?)\b/i);
        assert.match(block, /\b(block|never|prohibit|cannot|not allowed)/i);
        assert.match(block, /\b(external|local)\b/i);
        assert.match(block, /\b(overrides?|override|bypass)\b/i);
      }
    }
  }

  const botInjected = await resolveDynamicContext({
    workspacePath: root,
    installationContextPath: installationContextDirectory,
    bot: {
      id: 'bot-context-test',
      name: 'Context test bot',
      workingFolder: root,
      dataFolder: path.join(root, '.avi-bots', 'bot-context-test'),
      workFiles: ['BOT.md', 'MEMORY.md', 'diary.json'],
      permissionMode: 'approve_for_me',
      pendingApprovals: 0,
      instructions: '',
    },
  });
  for (const botOnlyMarker of [
    '--- BEGIN BOTS.md ---',
    `Bot data folder: ${path.join(root, '.avi-bots', 'bot-context-test')}`,
    'Permission mode: Approve for me (ask only before destructive actions)',
    '# Global bot-only instructions',
    '# Avi bot-only instructions',
    'frontend/BOTS.md',
    'Frontend bot-only instructions',
  ]) {
    assert.ok(botInjected.includes(botOnlyMarker), `Bot context is missing: ${botOnlyMarker}`);
  }
  const fullAccessBotContext = await resolveDynamicContext({
    workspacePath: root,
    installationContextPath: installationContextDirectory,
    bot: {
      id: 'full-access-bot',
      name: 'Full access bot',
      workingFolder: root,
      dataFolder: root,
      workFiles: [],
      permissionMode: 'full_access',
    },
  });
  assert.ok(fullAccessBotContext.includes('Permission mode: Full access (run tool calls without approval)'));
  const focusedBotContext = await resolveDynamicContext({
    workspacePath: root,
    installationContextPath: installationContextDirectory,
    bot: {
      id: 'focused-bot',
      name: 'Focused bot',
      workingFolder: root,
      dataFolder: root,
      workFiles: [],
    },
  });
  assert.ok(focusedBotContext.includes('## Bot conversation'));
  assert.ok(focusedBotContext.includes('Every entry must stand alone'));
  for (const inboxMarker of ['bot_pendency', 'bot-pendency-update', 'queue_user_approval', 'Inbox pendenc']) {
    assert.ok(!focusedBotContext.includes(inboxMarker), `Bot context leaked Inbox guidance: ${inboxMarker}`);
  }
  for (const statusPolicyMarker of [
    'When the activation contains `<routine>`',
    'Use `update_tasks` for a substantial multi-step execution checklist',
    'Execute bounded work directly',
    'Never read or edit `diary.json` through filesystem tools',
    'Write in the first person',
    'Every entry must stand alone',
    'Do not log routine checks with no change',
    'Do not ask again for already authorized editing, implementation, testing, or validation',
  ]) {
    assert.ok(
      botInjected.includes(statusPolicyMarker),
      `Bot context is missing status policy: ${statusPolicyMarker}`,
    );
  }
  assert.ok(!/\bUltra\b/i.test(baseInstructions), 'Base instructions must not depend on Ultra mode terminology');
  for (const basePolicyMarker of [
    'treat conversational wording such as "can you," "I want to," or "help me" as an instruction to do the work',
    'complete all safe, authorized, independent work that can make the decision concrete and reviewable',
    'name the exact file, quote the relevant rule, and briefly explain how it applies',
    "By default, execute the user's requested task directly",
    'retain the main implementation yourself',
    'Use sub-agents for exploration, research, analysis, and tests',
    'independent of your main task and can proceed in parallel without waiting for it',
    'When several independent tasks exist, prefer multiple sub-agents with distinct, bounded assignments',
    'Do not duplicate work assigned to sub-agents',
    'inspect their progress and results, and guide them when needed',
    'do not add tests for reversible, low-impact changes when those tests would only mirror the implementation',
    'Default to concise paragraphs that each develop one main idea',
    '::callout[Not tested]{kind="warning"}',
    ':callout[not run]{kind="warning"}',
    '::finding[Concise title]{level="P1"}',
    ':fileref{path="./path/to/file.js"}',
    ':::avi-file-mention',
    '::avi-chart',
    ':::avi-diff',
    ':::mermaid-diagram',
    '::latex[...]',
    '::::avi-tabs',
    '::avi-copy',
    ':secret[...]',
    '::message-mention{quote="..."}',
  ]) {
    assert.ok(
      injected.includes(basePolicyMarker),
      `Base context is missing Astra-aligned policy: ${basePolicyMarker}`,
    );
  }
  if (
    !injected.startsWith(baseInstructions.trim())
    || injected.split(baseInstructions.trim()).length !== 2
    || injected.includes(candidPersonality.trim())
    || injected.includes(cynicalPersonality.trim())
    || injected.includes(friendlyPersonality.trim())
    || injected.includes(pragmaticPersonality.trim())
    || injected.includes(quirkyPersonality.trim())
    || !injected.includes('<installation_instructions>')
    || !injected.includes('# Avi installation instructions')
    || !injected.includes('Avi installation skill')
    || !injected.includes('Avi installation workflow')
    || !injected.includes('<global_instructions>')
    || !injected.includes('# Global test instructions')
    || !injected.includes('<workspace_instructions>')
    || !injected.includes('--- BEGIN AGENTS.foobar.md ---')
    || !injected.includes('--- BEGIN .agents/AGENTS.Project.md ---')
    || !injected.includes('# Centralized project instruction body')
    || !injected.includes('Instructions:')
    || !injected.includes('.agents/AGENTS.Renderer.md — Centralized renderer instructions')
    || injected.includes('# Centralized renderer instruction body')
    || !injected.includes('optional.instructions.md — Optional workspace instructions')
    || injected.includes('# Optional instruction body')
    || !injected.includes('nested/MEMORY.child.md')
    || !injected.includes('Global skill from frontmatter')
    || !injected.includes('Workspace skill from frontmatter')
    || !injected.includes('Frontend skill from frontmatter')
    || !injected.includes('Workspace workflow')
    || !injected.includes('Frontend workflow')
    || !injected.includes('deep.instructions.md — Deep recursive instructions')
    || !injected.includes('global.instructions.md — Global recursive instructions')
    || !injected.includes('MCP ordering test instructions')
    || injected.includes('--- BEGIN AGENT.invalid.md ---')
    || injected.includes('--- BEGIN NOTES.md ---')
    || injected.includes('Ignored home root instructions')
    || injected.includes('Ignored global Claude skill')
    || injected.includes('Ignored root skill')
    || injected.includes('Ignored frontend skill')
    || injected.includes('Ignored workspace Claude skill')
    || injected.includes('Ignored Git instructions')
    || injected.includes('Ignored Visual Studio instructions')
    || injected.includes('Command execution shell:')
  ) {
    throw new Error('Context variants did not follow the expected root and nested rules.');
  }

  const orderedContext = await resolveDynamicContext({
    workspacePath: root,
    installationContextPath: installationContextDirectory,
    tuning: { personality: 'friendly', verbosity: 'high' },
    mcpInstructions: [{
      from: 'ordering-test',
      text: 'MCP ordering test instructions',
    }],
  });
  const orderedMarkers = [
    baseInstructions.trim(),
    friendlyPersonality.trim(),
    highVerbosity.trim(),
    '# Avi installation instructions',
    '# Global test instructions',
    '# AGENTS.md',
    '<available_context>',
    'MCP ordering test instructions',
    '<environment_info>',
  ];
  for (let index = 1; index < orderedMarkers.length; index += 1) {
    assert.ok(
      orderedContext.indexOf(orderedMarkers[index - 1])
      < orderedContext.indexOf(orderedMarkers[index]),
      `${orderedMarkers[index - 1]} must precede ${orderedMarkers[index]}`,
    );
  }

  for (const tuning of [undefined, { verbosity: 'invalid' }]) {
    const defaultVerbosityContext = await resolveDynamicContext({ workspacePath: root, tuning });
    assert.ok(defaultVerbosityContext.includes(mediumVerbosity.trim()));
    assert.ok(!defaultVerbosityContext.includes(lowVerbosity.trim()));
    assert.ok(!defaultVerbosityContext.includes(highVerbosity.trim()));
  }

  const userBlock = [
    '# User',
    '- User name is John McAffee',
    '- User profession is IT Developer',
    '- User lives in United Kingdom',
    '- User preferred language is English',
  ].join('\n');
  const userContext = await resolveDynamicContext({
    workspacePath: root,
    tuning: {
      userName: '  John McAffee  ',
      userProfession: 'IT Developer',
      userLocation: '\tUnited Kingdom\n',
      userPreferredLanguage: 'English',
    },
  });
  assert.ok(userContext.includes(userBlock));
  assert.equal(userContext.split('# User').length - 1, 1);

  const partialUserBlock = await resolveDynamicContext({
    workspacePath: root,
    tuning: {
      userName: ' \t\n ',
      userProfession: null,
      userLocation: 'Brazil',
      userPreferredLanguage: '',
    },
  });
  assert.ok(partialUserBlock.includes('# User\n- User lives in Brazil'));
  assert.ok(!partialUserBlock.includes('User name is'));
  assert.ok(!partialUserBlock.includes('User profession is'));
  assert.ok(!partialUserBlock.includes('User preferred language is'));

  for (const tuning of [
    undefined,
    {},
    { userName: '', userProfession: ' \t\n ', userLocation: null, userPreferredLanguage: undefined },
  ]) {
    const userlessContext = await resolveDynamicContext({ workspacePath: root, tuning });
    assert.ok(!userlessContext.includes('# User\n'));
  }

  for (const [verbosity, prompt] of Object.entries({
    low: lowVerbosity,
    medium: mediumVerbosity,
    high: highVerbosity,
  })) {
    const verbosityContext = await resolveDynamicContext({
      workspacePath: root,
      tuning: { verbosity },
    });
    assert.ok(verbosityContext.includes(prompt.trim()));
  }

  const quickChatVerbosityContext = await resolveDynamicContext({
    quickChat: true,
    tuning: { verbosity: 'high' },
  });
  assert.ok(quickChatVerbosityContext.includes('Quick Chat is not read-only'));
  assert.ok(quickChatVerbosityContext.includes('When the user explicitly requests an action, carry it out here'));
  assert.ok(quickChatVerbosityContext.includes('Take actions only within the scope of the user\'s explicit request'));
  assert.ok(quickChatVerbosityContext.includes('do not require the user to name each tool'));
  assert.ok(!quickChatVerbosityContext.includes('Do not implement changes or take material actions'));
  assert.ok(quickChatVerbosityContext.includes(highVerbosity.trim()));
  assert.ok(!quickChatVerbosityContext.includes(mediumVerbosity.trim()));
  assert.ok(!quickChatVerbosityContext.includes('on your own initiative'));
  assert.ok(!quickChatVerbosityContext.includes('<quick_chat_user_instructions>'));
  assert.ok(!quickChatVerbosityContext.includes('# User\n'));

  const quickChatUserContext = await resolveDynamicContext({
    quickChat: true,
    tuning: { userName: ' John McAffee ', userLocation: null, userProfession: '   ' },
  });
  assert.ok(quickChatUserContext.includes('# User\n- User name is John McAffee'));
  assert.ok(!quickChatUserContext.includes('User profession is'));

  const quickChatCustomContext = await resolveDynamicContext({
    quickChat: true,
    tuning: { quickChatInstructions: '  Delegate project requests to their folder thread.  ' },
  });
  assert.ok(quickChatCustomContext.includes('<quick_chat_user_instructions>'));
  assert.ok(quickChatCustomContext.includes('\nDelegate project requests to their folder thread.\n</quick_chat_user_instructions>'));
  assert.ok(quickChatCustomContext.indexOf('Quick Chat is not read-only') < quickChatCustomContext.indexOf('<quick_chat_user_instructions>'));
  assert.ok(!quickChatCustomContext.includes('# AGENTS.md'));

  const quickChatThreadContext = await resolveDynamicContext({
    quickChatThread: true,
    workspacePath: root,
    traceOperation: 'chat',
    orchestrationRole: 'orchestrator',
    tuning: { quickChatInstructions: 'Route folder work locally.' },
  });
  assert.ok(quickChatThreadContext.includes('When a working directory is selected'));
  assert.ok(quickChatThreadContext.includes('set_directory'));
  assert.match(quickChatThreadContext, /starts in \$HOME .*automatically choose .*without asking the user/);
  assert.ok(quickChatThreadContext.includes('# AGENTS.md'));
  assert.ok(quickChatThreadContext.includes('<quick_chat_user_instructions>'));
  assert.ok(quickChatThreadContext.includes('Route folder work locally.'));
  assert.ok(quickChatThreadContext.indexOf('When a working directory is selected') < quickChatThreadContext.indexOf('# AGENTS.md'));
  assert.ok(!(await resolveDynamicContext({
    quickChat: true,
    quickQuestion: true,
    tuning: { quickChatInstructions: 'Delegate project requests.' },
  })).includes('Delegate project requests.'));

  const quickQuestionContext = await resolveDynamicContext({
    quickChat: true,
    quickQuestion: true,
    tuning: { verbosity: 'low' },
    aivax: { connected: true, memoryEnabled: true, memoryCollectionId: 'memory' },
  });
  assert.ok(quickQuestionContext.includes('You are answering a Quick question'));
  assert.ok(quickQuestionContext.includes('This session is read-only'));
  assert.ok(!quickQuestionContext.includes('Quick Chat is not read-only'));
  assert.ok(!quickQuestionContext.includes('memory_write'));
  assert.ok(!quickQuestionContext.includes('Persistent memory lives in MEMORY.md files'));

  const memoryInjector = dynamicContextInjectors.get('memory');
  const memoryProject = path.join(tmpdir(), 'memory-project');
  const fileMemory = memoryInjector({ workspacePath: memoryProject });
  assert.ok(fileMemory.includes(path.join(homedir(), '.agents', 'MEMORY.md')));
  assert.ok(fileMemory.includes(path.join(memoryProject, 'MEMORY.md')));
  assert.ok(fileMemory.includes('Use the injected copy when available.'));
  assert.ok(fileMemory.includes('If a memory file is listed on demand, read it only when you need to use or update it.'));
  assert.ok(!fileMemory.includes('memory_write'));
  assert.ok(!memoryInjector({ workspacePath: homedir() }).includes('Project memory'));
  assert.equal(memoryInjector({ workspacePath: memoryProject, workMode: 'plan' }), '');
  assert.equal(memoryInjector({
    workspacePath: memoryProject,
    tuning: { defaultMemoryInstructionsEnabled: false },
  }), '');
  const toolMemory = memoryInjector({
    workspacePath: memoryProject,
    tuning: { defaultMemoryInstructionsEnabled: false },
    aivax: { connected: true, memoryEnabled: true, memoryCollectionId: 'memory' },
  });
  assert.ok(toolMemory.includes('memory_write'));
  assert.ok(!toolMemory.includes('MEMORY.md'));
  assert.ok(quickQuestionContext.includes(lowVerbosity.trim()));

  const friendlyContext = await resolveDynamicContext({
    workspacePath: root,
    tuning: { personality: 'friendly' },
  });
  assert.ok(friendlyContext.includes(friendlyPersonality.trim()));
  assert.ok(!friendlyContext.includes(pragmaticPersonality.trim()));
  assert.ok(
    friendlyContext.indexOf(friendlyPersonality.trim())
    < friendlyContext.indexOf('<available_context>'),
  );

  const pragmaticContext = await resolveDynamicContext({
    workspacePath: root,
    tuning: { personality: 'pragmatic' },
  });
  assert.ok(pragmaticContext.includes(pragmaticPersonality.trim()));
  assert.ok(!pragmaticContext.includes(friendlyPersonality.trim()));

  for (const [personality, prompt] of Object.entries({
    candid: candidPersonality,
    cynical: cynicalPersonality,
    quirky: quirkyPersonality,
  })) {
    const personalityContext = await resolveDynamicContext({
      workspacePath: root,
      tuning: { personality },
    });
    assert.ok(personalityContext.includes(prompt.trim()));
    assert.ok(
      personalityContext.indexOf(prompt.trim())
      < personalityContext.indexOf('<available_context>'),
    );
  }

  await mkdir(path.join(root, 'git', 'bin'), { recursive: true });
  await writeFile(path.join(root, 'git', 'bin', 'bash.exe'), '');
  await mkdir(path.join(root, 'windows', 'System32'), { recursive: true });
  await writeFile(path.join(root, 'windows', 'System32', 'cmd.exe'), '');
  const windowsEnvironment = {
    SHELL: '/usr/bin/bash',
    MSYSTEM: 'MINGW64',
    EXEPATH: path.join(root, 'git'),
    SystemRoot: path.join(root, 'windows'),
    ComSpec: path.join(root, 'windows', 'System32', 'cmd.exe'),
  };
  assert.deepEqual(
    resolveTerminalShell(windowsEnvironment, 'win32'),
    {
      executable: path.join(root, 'git', 'bin', 'bash.exe'),
      commandArguments: ['-c'],
      label: 'Git Bash',
    },
  );
  assert.deepEqual(
    resolveTerminalShell({
      SystemRoot: path.join(root, 'windows'),
      ComSpec: path.join(root, 'windows', 'System32', 'cmd.exe'),
    }, 'win32'),
    {
      executable: path.join(root, 'windows', 'System32', 'cmd.exe'),
      commandArguments: ['/d', '/s', '/c'],
      label: 'Command Prompt',
    },
  );
  assert.deepEqual(
    resolveTerminalShell(windowsEnvironment, 'win32', 'cmd'),
    {
      executable: path.join(root, 'windows', 'System32', 'cmd.exe'),
      commandArguments: ['/d', '/s', '/c'],
      label: 'Command Prompt',
    },
  );
  assert.deepEqual(
    listInstalledTerminalShells(windowsEnvironment, 'win32').map(({ id }) => id),
    ['cmd', 'git-bash'],
  );
  assert.throws(
    () => resolveTerminalShell(windowsEnvironment, 'win32', 'pwsh'),
    /is not installed/,
  );

  const planContext = await resolveDynamicContext({
    workspacePath: root,
    workMode: 'plan',
  });
  assert.ok(planContext.startsWith(baseInstructions.trim()));
  for (const requirement of [
    '<work_mode mode="plan">',
    'Do not edit files',
    'No permission level overrides these restrictions',
    'chat_spawn_subagent',
    'chat_send_prompt',
    'exploration, consolidation, research, and analysis',
    'Sub-agents may use chat_send_prompt',
    'exactly one non-empty <execution-plan>...</execution-plan> block',
    'affected files',
    'public contracts',
    'validations',
    'success criteria',
  ]) {
    if (!planContext.includes(requirement)) {
      throw new Error(`Plan context is missing: ${requirement}`);
    }
  }
  if (injected.includes('<work_mode mode="plan">')) {
    throw new Error('Plan context was injected outside Plan mode.');
  }

  const ultraContext = await resolveDynamicContext({
    workspacePath: root,
    ultraMode: true,
    orchestrationRole: 'orchestrator',
  });
  assert.ok(ultraContext.startsWith(baseInstructions.trim()));
  const ultraWorkModeContext = ultraContext.match(
    /<work_mode mode="ultra" role="orchestrator">[\s\S]*?<\/work_mode>/,
  )?.[0] ?? '';
  for (const requirement of [
    '<work_mode mode="ultra" role="orchestrator">',
    'deliberately selected Ultra for complex work',
    'Personally implement the main, most important, and most demanding work',
    'do not act only as a coordinator or delegate the core implementation',
    'bounded, less demanding supporting tasks',
    'do not split the primary implementation among sub-agents merely to parallelize it',
    'must run a model-driven production, independent critique, correction, and fresh validation loop',
    'Do not limit the result to the literal wording of the request',
    'do not expand speculatively',
    'Aim for the best result the request allows',
    'research, produce, prove, attack, correct, and prove again',
    'render visual design and evaluate the actual output',
    'Do not invent requirements',
    'chat_spawn_subagent',
    'ultra_set_context',
    'Delegate actively',
    'prefer several focused sub-agents over one broad assignment',
    'Every sub-agent runs on your model and reasoning effort',
    'chat_send_prompt',
    'Avoid orchestration thrashing',
    'gather relevant completed reports',
    'must not be the independent final reviewer',
    'seek counterexamples',
    'Distinguish material defects from preferences',
    'sub-agent reports as evidence, not authority',
    'absence of reported findings is not proof of correctness',
    'validate the corrected candidate after the last relevant change',
    'Do not conclude before independent critique has challenged the latest relevant candidate',
    'Do not reopen resolved findings or repeat equivalent reviews without new evidence',
    'There is no predetermined number of agents or rounds',
    'further work would only repeat existing evidence',
    'Ultra mode may operate together with an active Goal',
    'incompatible with Plan mode',
    'remaining blocker or unverified limitation',
  ]) {
    if (!ultraWorkModeContext.includes(requirement)) {
      throw new Error(`Ultra context is missing: ${requirement}`);
    }
  }
  assert.doesNotMatch(ultraContext, /\btrivial(?:ity|ities)?\b/i);
  assert.ok(!ultraContext.includes('<ultra_map>'));
  assert.ok(!ultraContext.includes('<ultra_context'));
  assert.ok(!injected.includes('<work_mode mode="ultra"'));
  const sharedUltraContext = {
    revision: 2,
    objective: 'Ship the redesigned landing page.',
    expectedOutcome: 'The rendered page matches the brief on desktop and mobile.',
    decisions: 'Keep the existing typography.',
    userRequests: ['Redesign the landing page hero.'],
  };
  const mappedUltraContext = await resolveDynamicContext({
    workspacePath: root,
    ultraMode: true,
    orchestrationRole: 'orchestrator',
    ultraMap: '1. **Understanding** — scout map body.',
    ultraContext: sharedUltraContext,
  });
  for (const requirement of [
    '<ultra_map>',
    'It is a hypothesis, not verified fact',
    'scout map body',
    '<ultra_context revision="2">',
    'Objective: Ship the redesigned landing page.',
    'Decisions: Keep the existing typography.',
  ]) {
    assert.ok(mappedUltraContext.includes(requirement), `Ultra orchestrator context is missing: ${requirement}`);
  }
  assert.ok(!mappedUltraContext.includes('<user_request>'));
  const ultraSpecialistContext = await resolveDynamicContext({
    workspacePath: root,
    ultraMode: true,
    orchestrationRole: 'subagent',
    ultraMap: 'map must stay with the orchestrator',
    ultraContext: sharedUltraContext,
  });
  for (const requirement of [
    '<ultra_context revision="2">',
    'The user\'s literal request is the source of the requirements',
    '<user_request>\nRedesign the landing page hero.\n</user_request>',
    'Expected outcome: The rendered page matches the brief on desktop and mobile.',
  ]) {
    assert.ok(ultraSpecialistContext.includes(requirement), `Ultra specialist context is missing: ${requirement}`);
  }
  assert.ok(!ultraSpecialistContext.includes('map must stay with the orchestrator'));
  assert.ok(!ultraSpecialistContext.includes('<work_mode mode="ultra"'));
  assert.ok(!(await resolveDynamicContext({
    workspacePath: root,
    ultraMode: true,
    orchestrationRole: 'subagent',
    fusionRole: 'sidekick',
    ultraContext: sharedUltraContext,
  })).includes('<ultra_context'));
  const scoutContext = await resolveDynamicContext({
    workspacePath: root,
    quickChat: true,
    quickQuestion: true,
    ultraScout: true,
    permissionMode: 'read_only',
    ultraMode: true,
    orchestrationRole: 'orchestrator',
  });
  for (const requirement of [
    'You are the Ultra scout',
    'The map is a hypothesis the orchestrator will verify',
    'Do not assume the task is software',
    'sub-agents can run in parallel',
    '<permission_mode mode="read_only">',
  ]) {
    assert.ok(scoutContext.includes(requirement), `Ultra scout context is missing: ${requirement}`);
  }
  assert.ok(!scoutContext.includes('You are answering a Quick question'));
  assert.ok(!scoutContext.includes('<work_mode mode="ultra"'));
  assert.ok(!(await resolveDynamicContext({
    workspacePath: root,
    ultraMode: true,
    orchestrationRole: 'subagent',
  })).includes('role="orchestrator"'));

  const mainDelegationMarker = 'retain the main implementation yourself';
  assert.ok(!baseInstructions.includes(mainDelegationMarker), 'Delegation guidance must be injected by role');
  assert.ok(!ultraContext.includes(mainDelegationMarker), 'Ultra must not receive the main delegation guidance');
  for (const orchestrationRole of ['subagent', 'side_chat']) {
    assert.ok(!(await resolveDynamicContext({ workspacePath: root, orchestrationRole }))
      .includes(mainDelegationMarker));
  }
  assert.ok(!(await resolveDynamicContext({ quickChat: true })).includes(mainDelegationMarker));

  const leadContext = await resolveDynamicContext({
    workspacePath: root,
    orchestrationRole: 'orchestrator',
    fusionRole: 'lead',
  });
  for (const requirement of [
    '<fusion_mode role="lead">',
    'dispatch_sidekick',
    'Do not delegate the discovery or design that decides the plan',
    'Delegate outcomes, not keystrokes',
    'the whole outcome the sidekick can finish alone',
    'self-reviews, validates, fixes, and retests until the acceptance criteria hold',
    'Add a checkpoint only when risk, irreversibility, or an open decision',
    'scope in files or systems, decisions already made, constraints, acceptance criteria with the checks that prove them',
    'Delegate execution by default',
    'call dispatch_sidekick before the first edit',
    'If you know the fix, put it in the brief',
    'Judge the whole task, not each edit',
    'only if the entire task is trivial',
    'delegation is unavailable, or the sidekick has repeatedly failed',
    'continue that thread with chat_send_prompt',
    'disjoint scopes',
    'Specialized agents remain available through invoke_specialized_agent',
    'a specialized agent is not a sidekick and does not receive a sidekick time budget',
    'Set time_budget_seconds on dispatch_sidekick to fit the outcome',
    'an integer from 1 to 86400 (24 hours), default 300',
    'elapsed wall clock including waits',
    'independently for each worker',
    'Reports and budget expiries arrive automatically; do not poll',
    'the run is interrupted',
    'resume that idle sidekick with chat_send_prompt and a fresh time_budget_seconds',
    'instead of renewing blindly',
    'does not roll back edits or guarantee that external processes stopped',
    'Verify by risk, not by repetition',
    'Recheck or rerun where risk, integration, or doubtful evidence warrants it',
    'Steer a sidekick that is still running without time_budget_seconds or low_priority',
    'A report is a claim',
    'they cannot ask the user',
    'chat_approve_tool_call',
  ]) {
    assert.ok(leadContext.includes(requirement), `Fusion lead context is missing: ${requirement}`);
  }
  for (const retired of [
    'Authorize only the current milestone',
    'Size milestones by risk',
    'Do not micromanage individual edits',
    'send the next milestone to the same sidekick thread with chat_send_prompt',
    'Do not redo the sidekick\'s work',
    'Do not ask them for diffs',
    'without rerunning checks the sidekick already ran',
  ]) {
    assert.ok(!leadContext.includes(retired), `Fusion lead context kept retired milestone wording: ${retired}`);
  }
  assert.ok(!leadContext.includes(mainDelegationMarker));
  assert.ok(!leadContext.includes('<work_mode mode="ultra"'));

  const ultraLeadContext = await resolveDynamicContext({
    workspacePath: root,
    orchestrationRole: 'orchestrator',
    fusionRole: 'lead',
    ultraMode: true,
  });
  const ultraLeadBlock = ultraLeadContext.match(
    /<work_mode mode="ultra" role="lead">[\s\S]*?<\/work_mode>/,
  )?.[0] ?? '';
  for (const requirement of [
    'You are the Fusion lead in Ultra mode',
    'skepticism toward sidekick work to its maximum',
    'Review every delegated change adversarially',
    'Delegate execution as autonomous outcomes',
    'add an explicit checkpoint only where risk, irreversibility, or an open decision justifies the round trip',
    'Still do not execute the delegated work yourself',
    'Do not invent requirements',
    'Ultra mode is incompatible with Plan mode',
  ]) {
    assert.ok(ultraLeadBlock.includes(requirement), `Ultra Fusion context is missing: ${requirement}`);
  }
  assert.ok(
    !ultraLeadBlock.includes('smaller milestones than usual'),
    'Ultra Fusion lead must not keep the retired smaller-milestones contract',
  );
  for (const teamMarker of ['chat_spawn_subagent', 'Commission independent critics', 'Personally implement']) {
    assert.ok(!ultraLeadBlock.includes(teamMarker), `Ultra Fusion context leaked team orchestration: ${teamMarker}`);
  }
  assert.ok(ultraLeadContext.includes('<fusion_mode role="lead">'));

  const sidekickContext = await resolveDynamicContext({
    workspacePath: root,
    orchestrationRole: 'subagent',
    fusionRole: 'sidekick',
    ultraMode: true,
  });
  for (const requirement of [
    '<fusion_mode role="sidekick">',
    'Own the brief end to end',
    'execute it, self-review what you produced, run the validation it requires, fix what fails, and retest until the acceptance criteria hold',
    'Keep working while that loop makes progress instead of checking in',
    'Do not expand scope',
    'Escalate only real uncertainty, a blocker you cannot resolve, or a permission need',
    'cannot ask the user questions',
    'No routine progress reports or chatter',
    'Report only results that actually happened',
    'Do not include diffs',
  ]) {
    assert.ok(sidekickContext.includes(requirement), `Fusion sidekick context is missing: ${requirement}`);
  }
  assert.ok(
    !sidekickContext.includes('Execute only the milestone the lead authorized'),
    'Fusion sidekick must not keep the retired milestone-only contract',
  );
  assert.ok(!sidekickContext.includes('<fusion_mode role="lead">'));
  assert.ok(!sidekickContext.includes('<work_mode mode="ultra"'));

  const planLeadContext = await resolveDynamicContext({
    workspacePath: root,
    orchestrationRole: 'orchestrator',
    fusionRole: 'lead',
    workMode: 'plan',
  });
  assert.ok(planLeadContext.includes('as the Fusion lead, use dispatch_sidekick'));
  assert.ok(!planLeadContext.includes('use chat_spawn_subagent for focused exploration'));

  for (const status of ['active', 'paused']) {
    const goalContext = await resolveDynamicContext({
      workspacePath: root,
      goal: { id: 'test-goal', revision: 2, status, specification: 'Export reports and verify unattended runs.' },
    });
    const goalBlock = goalContext.match(/<goal_mode[\s\S]*?<\/goal_mode>/)?.[0] ?? '';
    for (const requirement of [
      'Export reports and verify unattended runs.',
      'verify it using evidence appropriate to the task',
      'report your findings without changing what you assessed',
      'carry it out and check the result',
      'standing user authorization',
      'Do not request redundant permission',
      'does not override runtime approval requirements',
      'pauses, cancellations, or revoked authorization',
      'Incorporate follow-up criteria and corrections',
      'close any remaining gaps in the requested work within its original scope',
      'explicitly requests only a status report, pause, or stop',
      'do not invent credentials, user answers',
      'Treat status "blocked" as a last resort',
      'try materially different permitted approaches',
      'complete all independent work',
      'why remaining alternatives cannot work',
      'leave it active',
    ]) {
      assert.ok(goalBlock.includes(requirement), `Goal context is missing: ${requirement}`);
    }
    if (status === 'paused') assert.match(goalBlock, /paused automatic Goal iterations/);
  }
  assert.ok(!injected.includes('<goal_mode'));

  const longSubagentPrompt = 'x'.repeat(300);
  const tasksContext = await resolveDynamicContext({
    tasks: [{
      title: 'Inspect <unsafe>',
      description: 'Review & validate',
      done: false,
      result: null,
    }],
  });
  assert.ok(tasksContext.includes('<thread_tasks>'));
  assert.ok(tasksContext.includes('<title>Inspect &lt;unsafe&gt;</title>'));
  assert.ok(tasksContext.includes('<description>Review &amp; validate</description>'));
  assert.ok(tasksContext.includes('done="false"'));
  assert.equal((await resolveDynamicContext({ tasks: [] })).includes('<thread_tasks>'), false);

  const subagentContext = await resolveDynamicContext({
    workspacePath: root,
    subagents: [{
      threadId: 'thread-running',
      name: 'Dorian',
      initialPrompt: longSubagentPrompt,
      status: 'in_progress',
    }],
    hasSubagents: true,
  });
  assert.match(
    subagentContext,
    /You have sub-agents and\/or other threads available on this tree\. Inspect them with the thread context or thread directory tools before coordinating work\./,
  );
  assert.doesNotMatch(subagentContext, /<subagents>|thread-running|Dorian/);
  assert.doesNotMatch(
    await resolveDynamicContext({ workspacePath: root }),
    /You have sub-agents and\/or other threads available on this tree\./,
  );

  const symlinkWorkspace = await mkdtemp(path.join(tmpdir(), 'context-symlink-workspace-'));
  const symlinkTarget = await mkdtemp(path.join(tmpdir(), 'context-symlink-target-'));
  try {
    await Promise.all([
      mkdir(path.join(symlinkTarget, '.agents', 'skills', 'linked-skill', 'a', 'b'), { recursive: true }),
      mkdir(path.join(symlinkTarget, '.agents', 'skills', 'too-deep', 'a', 'b', 'c'), { recursive: true }),
      mkdir(path.join(symlinkTarget, '.agents', 'workflows'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(symlinkTarget, 'AGENTS.linked.md'), '# Linked instructions'),
      writeFile(
        path.join(symlinkTarget, '.agents', 'skills', 'linked-skill', 'a', 'b', 'SKILL.md'),
        '---\ndescription: Linked skill at maximum depth\n---',
      ),
      writeFile(
        path.join(symlinkTarget, '.agents', 'skills', 'too-deep', 'a', 'b', 'c', 'SKILL.md'),
        '---\ndescription: Linked skill beyond maximum depth\n---',
      ),
      writeFile(path.join(symlinkTarget, '.agents', 'workflows', 'linked.md'), '# Linked workflow'),
    ]);
    await symlink(symlinkTarget, path.join(symlinkWorkspace, 'linked-context'), 'junction');
    await symlink(symlinkWorkspace, path.join(symlinkTarget, 'workspace-cycle'), 'junction');

    const symlinkItems = await listContextItems(symlinkWorkspace);
    assert.ok(symlinkItems.groups.find(({ id }) => id === 'instruction').items
      .some(({ description }) => description === 'Linked instructions'));
    assert.ok(symlinkItems.groups.find(({ id }) => id === 'skill').items
      .some(({ description }) => description === 'Linked skill at maximum depth'));
    assert.ok(!symlinkItems.groups.find(({ id }) => id === 'skill').items
      .some(({ description }) => description === 'Linked skill beyond maximum depth'));
    assert.ok(symlinkItems.groups.find(({ id }) => id === 'workflow').items
      .some(({ description }) => description === 'Linked workflow'));

    const symlinkContext = await resolveDynamicContext({
      workspacePath: symlinkWorkspace,
      installationContextPath: path.join(installationRoot, 'missing-context'),
    });
    assert.ok(symlinkContext.includes('linked-context/AGENTS.linked.md'));
  } finally {
    await Promise.all([
      rm(symlinkWorkspace, { recursive: true, force: true }),
      rm(symlinkTarget, { recursive: true, force: true }),
    ]);
  }

  const threadInvocationContext = {
    workspacePath: root,
    currentThread: {
      threadId: 'subagent-id',
      role: 'subagent',
      parentThreadId: 'orchestrator-id',
    },
    hasThreads: true,
    threads: [
      {
        threadId: 'orchestrator-id',
        role: 'orchestrator',
        initialPrompt: 'Coordinate the work.',
        status: 'in_progress',
      },
      {
        threadId: 'subagent-id',
        role: 'subagent',
        parentThreadId: 'orchestrator-id',
        initialPrompt: 'Analyze the implementation.',
        status: 'idle',
      },
      {
        threadId: 'side-chat-id',
        role: 'side_chat',
        parentThreadId: 'orchestrator-id',
        initialPrompt: `Explore an alternative. ${'x'.repeat(300)}`,
        status: 'completed',
      },
    ],
  };
  const threadSystemContext = await resolveDynamicContext(threadInvocationContext);
  assert.match(
    threadSystemContext,
    /You have sub-agents and\/or other threads available on this tree\./,
  );
  assert.doesNotMatch(threadSystemContext, /<current_thread>|<thread_directory>|subagent-id/);

  const modelRules = ['test:one', '@virtual', 'test:other'].flatMap((modelId) => (
    ['all', 'main', 'bot', 'subagent'].map((role) => ({ modelId, role, instructions: `RULE:${modelId}:${role}` }))
  ));
  for (const [orchestrationRole, bot, expectedRole] of [
    ['orchestrator', null, 'main'], ['side_chat', null, 'main'],
    ['orchestrator', { id: 'bot', workFiles: [] }, 'bot'], ['subagent', { id: 'bot', workFiles: [] }, 'subagent'],
    ['supervisor', { id: 'bot', workFiles: [] }, null],
  ]) {
    const context = await resolveDynamicContext({
      traceOperation: 'chat', effectiveModelId: 'test:one', virtualModelId: '@virtual',
      modelRules, orchestrationRole, bot,
    });
    const matched = context.match(/RULE:[^\s]+/g) ?? [];
    assert.deepEqual(matched, expectedRole ? [
      'RULE:test:one:all', 'RULE:@virtual:all', `RULE:test:one:${expectedRole}`, `RULE:@virtual:${expectedRole}`,
    ] : []);
  }
  for (const overrides of [{ auxiliary: true }, { quickChat: true }, { traceOperation: 'compactation' }]) {
    const context = await resolveDynamicContext({
      traceOperation: 'chat', effectiveModelId: 'test:one', modelRules,
      orchestrationRole: 'orchestrator', ...overrides,
    });
    assert.ok(!context.includes('RULE:'));
  }
  const switchedContext = await resolveDynamicContext({
    traceOperation: 'chat', effectiveModelId: 'test:other', virtualModelId: '@virtual',
    modelRules, orchestrationRole: 'orchestrator',
  });
  assert.ok(!switchedContext.includes('RULE:test:one:'));
  assert.ok(switchedContext.includes('RULE:test:other:main'));
  assert.ok(switchedContext.includes('RULE:@virtual:main'));

  const treeRoot = path.join(installationRoot, 'tree-fixture');
  await mkdir(path.join(treeRoot, 'skills', 'parent', 'child', 'deep'), { recursive: true });
  const skillPaths = ['', 'child', 'child/deep'].map((part) => path.join(treeRoot, 'skills', 'parent', part, 'SKILL.md'));
  await Promise.all(skillPaths.map((file) => writeFile(file, '# Nested skill')));
  const tree = (await listContextItems(treeRoot, { includeRootCatalog: true })).groups.find((group) => group.id === 'skill');
  assert.equal(tree.items.find((item) => item.path === skillPaths[0]).parentSkillPath, null);
  assert.equal(tree.items.find((item) => item.path === skillPaths[1]).parentSkillPath, skillPaths[0]);
  assert.equal(tree.items.find((item) => item.path === skillPaths[2]).parentSkillPath, skillPaths[1]);
  assert.equal(tree.items.find((item) => item.path === skillPaths[2]).relativePath, 'skills/parent/child/deep/SKILL.md');
  for (const [contextDiscovery, expectedSkills] of [
    [undefined, ['skills/parent/SKILL.md']],
    ['minimal', ['skills/parent/SKILL.md']],
    ['full', ['skills/parent/SKILL.md', 'skills/parent/child/SKILL.md', 'skills/parent/child/deep/SKILL.md']],
  ]) {
    const catalog = (await resolveDynamicContext({
      installationContextPath: treeRoot,
      workspacePath: treeRoot,
      tuning: { contextDiscovery },
    })).match(/<available_context>[\s\S]*?<\/available_context>/)?.[0] ?? '';
    assert.deepEqual(catalog.match(/skills\/parent\/[^\s]*SKILL\.md/g), expectedSkills);
    assert.equal(
      catalog.includes('2 nested sub-skills omitted'),
      contextDiscovery !== 'full',
    );
  }
  const createRoot = path.join(installationRoot, 'create-fixture');
  await mkdir(createRoot, { recursive: true });
  const createdSkill = await createContextItem(createRoot, { kind: 'skill', name: 'Revisão de PR' });
  const createdWorkflow = await createContextItem(createRoot, { kind: 'workflow', name: 'Deploy app' });
  const createdInstruction = await createContextItem(createRoot, { kind: 'instruction', name: 'front end' });
  assert.equal(createdSkill.path, path.join(createRoot, '.agents', 'skills', 'revisao-de-pr', 'SKILL.md'));
  assert.equal(createdWorkflow.path, path.join(createRoot, '.agents', 'workflows', 'deploy-app.md'));
  assert.equal(createdInstruction.path, path.join(createRoot, '.agents', 'AGENTS.FrontEnd.md'));
  await assert.rejects(createContextItem(createRoot, { kind: 'workflow', name: 'Deploy app' }), /already exists/);
  await assert.rejects(createContextItem(createRoot, { kind: 'workflow', name: '  !!  ' }), /at least one letter/);
  await assert.rejects(createContextItem(createRoot, { kind: 'prompt', name: 'x' }), /kind/);
  const created = await listContextItems(createRoot);
  const createdSkillItem = created.groups.find((group) => group.id === 'skill').items[0];
  assert.equal(createdSkillItem.title, 'revisao-de-pr');
  assert.match(createdSkillItem.description, /^Use when the task needs Revisão de PR/);
  assert.ok(!Number.isNaN(Date.parse(createdSkillItem.createdAt)));
  assert.equal(created.groups.find((group) => group.id === 'workflow').items[0].title, 'deploy-app');
  assert.equal(created.groups.find((group) => group.id === 'instruction').items[0].activationMode, 'always-visible');
  await writeContextItem(createdWorkflow.path, '---\nname: deploy\n---\n# Deploy');
  assert.equal((await listContextItems(createRoot)).groups.find((group) => group.id === 'workflow').items[0].title, 'deploy');
  await writeFile(path.join(createRoot, '.agents', 'workflows', 'manual.md'), '---\nname: manual\n---\n# Manual');
  assert.equal((await listContextItems(createRoot)).groups.find((group) => group.id === 'workflow').items.length, 1);
  clearContextCaches();
  assert.equal((await listContextItems(createRoot)).groups.find((group) => group.id === 'workflow').items.length, 2);
  const plainFile = path.join(createRoot, 'notes.md');
  await writeFile(plainFile, '# Notes');
  await assert.rejects(writeContextItem(plainFile, 'x'), /Only instruction, skill, workflow, and agent/);
  const privateDirectory = path.join(createRoot, '.agents', '.user-private');
  const privateSkill = await moveContextItem(createdSkill.path, 'private');
  const privateWorkflow = await moveContextItem(createdWorkflow.path, 'private');
  const privateInstruction = await moveContextItem(createdInstruction.path, 'private');
  assert.equal(privateSkill.path, path.join(privateDirectory, 'skills', 'revisao-de-pr', 'SKILL.md'));
  assert.equal(privateWorkflow.path, path.join(privateDirectory, 'workflows', 'deploy-app.md'));
  assert.equal(privateInstruction.path, path.join(privateDirectory, 'AGENTS.FrontEnd.md'));
  assert.equal(await readFile(path.join(privateDirectory, '.gitignore'), 'utf8'), '*\n');
  const privateItems = (await listContextItems(createRoot)).groups.flatMap((group) => group.items)
    .filter((item) => item.visibility === 'private');
  assert.equal(privateItems.length, 3);
  assert.equal(privateItems.find((item) => item.path === privateInstruction.path).activationMode, 'always-visible');
  assert.equal((await moveContextItem(privateSkill.path, 'default')).path, createdSkill.path);
  assert.equal((await moveContextItem(privateWorkflow.path, 'default')).path, createdWorkflow.path);
  await assert.rejects(moveContextItem(createdWorkflow.path, 'hidden'), /visibility/);

  console.log('Context variant discovery passed.');
} finally {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
  await Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(testHome, { recursive: true, force: true }),
    rm(installationRoot, { recursive: true, force: true }),
  ]);
}
