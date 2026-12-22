import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  APPROVAL_PARAMETER_ALIASES,
  INVOCATION_GOAL_ALIASES,
  resolveInvocationMetaParameters,
} from '../src/shared/invocation-meta.js';
import { PluginRuntime } from '../src/main/plugin-runtime.js';

const profile = mkdtempSync(join(tmpdir(), 'avi-approval-aliases-test-'));
process.env.USERPROFILE = profile;

let database;
try {
  database = await import('../src/main/database.js');
  const { ChatRunner } = await import('../src/main/chat-runner.js');
  const model = {
    id: 'test:approval-aliases',
    modelId: 'approval-aliases',
    providerName: 'Test',
    interface: 'responses',
    reasoning: [],
    capabilities: {},
    context: { input: 100_000, output: 10_000 },
  };

  async function runCase({
    args,
    properties = { value: { type: 'string' } },
    required = [],
    permissionMode = 'approve_for_me',
    toolOptions = {},
    decision = 'allow',
    defaultArgs = { value: 'payload', invocation_goal: 'Run the offline fixture.' },
    interceptor = null,
  }) {
    const conversation = database.createConversation({ model: model.id, projectPath: profile });
    const executed = [];
    const approvals = [];
    const pluginRuntime = new PluginRuntime({ pluginsDir: join(profile, 'plugins') });
    if (interceptor) {
      await pluginRuntime.activate({
        id: 'approval-fixture-plugin',
        capabilities: ['tools.intercept'],
        activate(avi) {
          avi.interceptors.tools.register({
            id: 'fixture-interceptor',
            beforeExecute: interceptor,
          });
        },
      });
    }
    let results;
    let round = 0;
    const tool = {
      name: 'approval_fixture',
      description: 'Offline approval fixture',
      inputSchema: {
        type: 'object',
        properties,
        ...(required.length ? { required } : {}),
      },
      ...toolOptions,
      execute: (input) => {
        executed.push(input);
        return 'executed';
      },
    };
    const provider = {
      getContributions: () => ({ tools: [tool] }),
      stream: async ({ toolHistory }) => {
        if (round++ > 0) {
          results = toolHistory[0].results;
          return { assistantContent: 'Done.', toolCalls: [] };
        }
        return {
          assistantContent: '',
          toolCalls: [{
            callId: 'fixture-call',
            name: tool.name,
            argumentsText: JSON.stringify({ ...defaultArgs, ...args }),
          }],
        };
      },
    };
    const runner = new ChatRunner({
      registry: { resolve: () => ({ model, provider }), listModels: () => [model] },
      beforeToolExecute: (invocation) => pluginRuntime.beforeTool(invocation),
      afterToolExecute: (invocation) => pluginRuntime.afterTool(invocation),
      sendEvent: (event) => {
        if (event.type === 'permission-request') approvals.push(event);
      },
    });
    try {
      await runner.send({ conversationId: conversation.id, model: model.id, text: 'Run fixture.', permissionMode });
      const deadline = Date.now() + 10_000;
      while (runner.runs.has(conversation.id)) {
        for (const approval of runner.getPendingApprovals(conversation.id)) {
          await runner.resolveApproval({ approvalId: approval.approvalId, conversationId: conversation.id, decision });
        }
        if (Date.now() > deadline) {
          runner.stop(conversation.id);
          throw new Error('Timed out waiting for the offline approval fixture.');
        }
        await new Promise((done) => setTimeout(done, 10));
      }
    } finally {
      await pluginRuntime.deactivateAll('test');
    }
    assert.ok(results, 'provider must receive the tool result');
    assert.equal(results.length, 1);
    return { result: results[0], executed, approvals };
  }

  for (const alias of ['requires_approval', 'requiresHumanApproval']) {
    for (const required of [false, true]) {
      const outcome = await runCase({ args: { [alias]: required } });
      assert.equal(outcome.result.isError, false, `${alias}=${required} should execute`);
      assert.deepEqual(outcome.executed, [{ value: 'payload' }], `${alias} is metadata, not tool input`);
      assert.equal(outcome.approvals.length, Number(required), `${alias} must preserve the approval decision`);
      if (required) assert.deepEqual(outcome.approvals[0].input, { value: 'payload' });
    }
    for (const invalid of ['true', 1, null, {}, []]) {
      const outcome = await runCase({ args: { [alias]: invalid } });
      assert.equal(outcome.result.isError, true, `${alias} must reject ${JSON.stringify(invalid)}`);
      assert.deepEqual(outcome.executed, []);
      assert.equal(outcome.approvals.length, 0);
    }
    const collision = await runCase({
      args: { requires_human_approval: false, [alias]: 'tool-owned' },
      properties: { value: { type: 'string' }, [alias]: { type: 'string' } },
    });
    assert.equal(collision.result.isError, false, `${alias} declared by the tool is not metadata`);
    assert.deepEqual(collision.executed, [{ value: 'payload', [alias]: 'tool-owned' }]);
    assert.equal(collision.approvals.length, 0);

    const otherAlias = alias === 'requires_approval' ? 'requiresHumanApproval' : 'requires_approval';
    const collisionWithOtherAlias = await runCase({
      args: { [alias]: 'tool-owned', [otherAlias]: true },
      properties: { value: { type: 'string' }, [alias]: { type: 'string' } },
    });
    assert.equal(collisionWithOtherAlias.result.isError, false);
    assert.deepEqual(collisionWithOtherAlias.executed, [{ value: 'payload', [alias]: 'tool-owned' }]);
    assert.equal(collisionWithOtherAlias.approvals.length, 1);

    const collisionWithoutMetadata = await runCase({
      args: { [alias]: true },
      properties: { value: { type: 'string' }, [alias]: { type: 'boolean' } },
    });
    assert.equal(collisionWithoutMetadata.result.isError, true, `${alias} declared by the tool cannot satisfy approval metadata`);
    assert.deepEqual(collisionWithoutMetadata.executed, []);
  }

  const withoutGoal = { invocation_goal: undefined, requires_approval: true };
  for (const alias of ['goal', 'invocationGoal']) {
    const args = { ...withoutGoal, [alias]: '  Check fixture.  ' };
    const outcome = await runCase({ args });
    assert.equal(outcome.approvals[0].invocationSummary, 'Check fixture.');
    assert.deepEqual(outcome.executed, [{ value: 'payload' }]);

    const properties = { value: { type: 'string' }, [alias]: { type: 'string' } };
    const missing = await runCase({ args, properties });
    assert.equal(missing.result.isError, true);
    assert.deepEqual(missing.executed, []);
    const collision = await runCase({
      args: { ...args, invocation_goal: 'Separate objective.' },
      properties,
    });
    assert.deepEqual(collision.executed, [{ value: 'payload', [alias]: args[alias] }]);
  }

  for (const args of [
    withoutGoal,
    { ...withoutGoal, goal: '  ' },
    { ...withoutGoal, goal: 42 },
    { ...withoutGoal, goal: 'First', invocationGoal: 'Second' },
    { ...withoutGoal, invocation_goal: null, goal: 'Second' },
    { requires_approval: true, goal: 'Conflicting goal' },
  ]) {
    const outcome = await runCase({ args });
    assert.equal(outcome.result.isError, true);
    assert.deepEqual(outcome.approvals, []);
    assert.deepEqual(outcome.executed, []);
  }

  const canonical = await runCase({ args: { requires_human_approval: true } });
  assert.equal(canonical.result.isError, false);
  assert.equal(canonical.approvals.length, 1);
  assert.deepEqual(canonical.executed, [{ value: 'payload' }]);

  for (const args of [
    {},
    { requires_human_approval: 'false' },
    { requires_human_approval: false, requires_approval: true },
    { requires_human_approval: true, requiresHumanApproval: false },
    { requires_approval: false, requiresHumanApproval: true },
    { requires_human_approval: false, requiresHumanApproval: 'false' },
  ]) {
    const outcome = await runCase({ args });
    assert.equal(outcome.result.isError, true, `invalid or conflicting metadata must fail: ${JSON.stringify(args)}`);
    assert.deepEqual(outcome.executed, []);
    assert.equal(outcome.approvals.length, 0);
  }

  const denied = await runCase({ args: { requires_approval: true }, decision: 'disallow' });
  assert.equal(denied.approvals.length, 1);
  assert.equal(denied.result.isError, true);
  assert.deepEqual(denied.executed, []);

  const readOnly = await runCase({ args: { requires_human_approval: true }, permissionMode: 'read_only' });
  assert.equal(readOnly.result.isError, true);
  assert.deepEqual(readOnly.executed, []);
  assert.equal(readOnly.approvals.length, 0);

  const fullAccess = await runCase({ args: { requires_human_approval: true }, permissionMode: 'full_access' });
  assert.equal(fullAccess.result.isError, false);
  assert.deepEqual(fullAccess.executed, [{ value: 'payload' }]);
  assert.equal(fullAccess.approvals.length, 0);

  const forced = await runCase({ args: { requires_approval: false }, toolOptions: { forceApproval: true } });
  assert.equal(forced.result.isError, false);
  assert.equal(forced.approvals.length, 1);
  assert.deepEqual(forced.executed, [{ value: 'payload' }]);

  const exempt = await runCase({ args: { requires_approval: true }, toolOptions: { approval: 'never' } });
  assert.equal(exempt.result.isError, false);
  assert.equal(exempt.approvals.length, 0);
  assert.deepEqual(exempt.executed, [{ value: 'payload' }]);

  assert.ok(INVOCATION_GOAL_ALIASES.length >= 10, 'expected at least 10 invocation goal alternates');
  assert.ok(APPROVAL_PARAMETER_ALIASES.length >= 10, 'expected at least 10 approval alternates');
  assert.deepEqual(resolveInvocationMetaParameters({}), {
    invocationGoal: 'invocation_goal',
    requiresHumanApproval: 'requires_human_approval',
  });
  assert.deepEqual(resolveInvocationMetaParameters({ invocation_goal: { type: 'string' } }), {
    invocationGoal: 'invocationGoal',
    requiresHumanApproval: 'requires_human_approval',
  });
  const colliding = {};
  for (const name of [
    'invocation_goal', ...INVOCATION_GOAL_ALIASES,
    'requires_human_approval', ...APPROVAL_PARAMETER_ALIASES,
  ]) {
    colliding[name] = { type: 'string' };
  }
  assert.throws(() => resolveInvocationMetaParameters(colliding), /no available/);

  const collidingGoal = await runCase({
    properties: { value: { type: 'string' }, invocation_goal: { type: 'string' } },
    required: ['value', 'invocation_goal'],
    defaultArgs: { value: 'payload' },
    args: { invocationGoal: 'Run with alternate metadata.', requires_human_approval: false, invocation_goal: 'tool value' },
  });
  assert.equal(collidingGoal.result.isError, false);
  assert.deepEqual(collidingGoal.executed, [{ value: 'payload', invocation_goal: 'tool value' }]);

  const missingDeclaredGoal = await runCase({
    properties: { value: { type: 'string' }, invocation_goal: { type: 'string' } },
    required: ['value', 'invocation_goal'],
    defaultArgs: { value: 'payload' },
    args: { invocationGoal: 'Run with alternate metadata.', requires_human_approval: false },
  });
  assert.equal(missingDeclaredGoal.result.isError, true);
  assert.match(missingDeclaredGoal.result.output, /input\.invocation_goal is required\./);
  assert.deepEqual(missingDeclaredGoal.executed, []);

  const collidingApproval = await runCase({
    properties: { value: { type: 'string' }, requires_human_approval: { type: 'string' } },
    required: ['value', 'requires_human_approval'],
    args: { invocation_goal: 'Run with alternate approval.', requires_human_approval: 'tool value', requires_approval: true },
  });
  assert.equal(collidingApproval.result.isError, false);
  assert.equal(collidingApproval.approvals.length, 1);
  assert.deepEqual(collidingApproval.executed, [{ value: 'payload', requires_human_approval: 'tool value' }]);

  const zeroArgTool = await runCase({
    properties: {},
    defaultArgs: {},
    args: { invocation_goal: 'Inspect thread context.', requires_human_approval: false },
  });
  assert.equal(zeroArgTool.result.isError, false);
  assert.deepEqual(zeroArgTool.executed, [{}]);

  const missingRequiredBusinessArg = await runCase({
    properties: { search_terms: { type: 'array', minItems: 1, items: { type: 'string' } } },
    required: ['search_terms'],
    defaultArgs: {},
    args: { invocation_goal: 'Search memory.', requires_human_approval: false },
  });
  assert.equal(missingRequiredBusinessArg.result.isError, true);
  assert.match(missingRequiredBusinessArg.result.output, /input\.search_terms is required\./);
  assert.deepEqual(missingRequiredBusinessArg.executed, []);

  const undeclaredArgRejected = await runCase({
    properties: { search_terms: { type: 'array', minItems: 1, items: { type: 'string' } } },
    required: ['search_terms'],
    defaultArgs: {},
    args: {
      invocation_goal: 'Search memory.',
      requires_human_approval: false,
      search_terms: ['SeguroCor'],
      unexpected: true,
    },
  });
  assert.equal(undeclaredArgRejected.result.isError, true);
  assert.match(undeclaredArgRejected.result.output, /input\.unexpected is not allowed\./);
  assert.deepEqual(undeclaredArgRejected.executed, []);

  let seenInterceptorInvocation = null;
  const intercepted = await runCase({
    required: ['value'],
    args: { requires_human_approval: false },
    interceptor: (invocation) => {
      seenInterceptorInvocation = invocation;
      return { action: 'replaceInput', input: { value: 'rewritten' } };
    },
  });
  assert.equal(intercepted.result.isError, false);
  assert.equal(intercepted.approvals.length, 1, 'replaceInput must still force fresh approval');
  assert.deepEqual(intercepted.executed, [{ value: 'rewritten' }]);
  assert.equal(seenInterceptorInvocation.invocationGoal, 'Run the offline fixture.');
  assert.equal(seenInterceptorInvocation.requiresHumanApproval, false);
  assert.equal(Object.hasOwn(seenInterceptorInvocation.tool.inputSchema.properties ?? {}, 'invocation_goal'), false);
  assert.equal(Object.hasOwn(seenInterceptorInvocation.tool.inputSchema.properties ?? {}, 'requires_human_approval'), false);
  assert.deepEqual(seenInterceptorInvocation.tool.inputSchema.required, ['value']);

  const interceptorLeaksMeta = await runCase({
    required: ['value'],
    args: { requires_human_approval: false },
    interceptor: () => ({
      action: 'replaceInput',
      input: { value: 'rewritten', invocation_goal: 'must-be-rejected' },
    }),
  });
  assert.equal(interceptorLeaksMeta.result.isError, true);
  assert.match(interceptorLeaksMeta.result.output, /input\.invocation_goal is not allowed\./);
  assert.deepEqual(interceptorLeaksMeta.executed, []);
  assert.equal(interceptorLeaksMeta.approvals.length, 0);

  const interceptorRequiresApproval = await runCase({
    required: ['value'],
    args: { requires_human_approval: false },
    interceptor: () => ({ action: 'requireApproval' }),
  });
  assert.equal(interceptorRequiresApproval.result.isError, false);
  assert.equal(interceptorRequiresApproval.approvals.length, 1);
  assert.deepEqual(interceptorRequiresApproval.executed, [{ value: 'payload' }]);

  console.log('Offline approval alias integration tests passed.');
} finally {
  database?.closeDatabase?.();
  assert.ok(resolve(profile).startsWith(`${resolve(tmpdir())}`));
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);
