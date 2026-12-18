import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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

  async function runCase({ args, properties = {}, permissionMode = 'approve_for_me', toolOptions = {}, decision = 'allow' }) {
    const conversation = database.createConversation({ model: model.id, projectPath: profile });
    const executed = [];
    const approvals = [];
    let results;
    let round = 0;
    const tool = {
      name: 'approval_fixture',
      description: 'Offline approval fixture',
      inputSchema: { type: 'object', properties: { value: { type: 'string' }, ...properties } },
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
            argumentsText: JSON.stringify({ value: 'payload', __invocation_goal: 'Run the offline fixture.', ...args }),
          }],
        };
      },
    };
    const runner = new ChatRunner({
      registry: { resolve: () => ({ model, provider }), listModels: () => [model] },
      sendEvent: (event) => {
        if (event.type === 'permission-request') approvals.push(event);
      },
    });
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
    assert.ok(results, 'provider must receive the tool result');
    assert.equal(results.length, 1);
    return { result: results[0], executed, approvals };
  }

  for (const alias of ['requires_human_approval', 'requires_approval']) {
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
      args: { __requires_human_approval: false, [alias]: 'tool-owned' },
      properties: { [alias]: { type: 'string' } },
    });
    assert.equal(collision.result.isError, false, `${alias} declared by the tool is not metadata`);
    assert.deepEqual(collision.executed, [{ value: 'payload', [alias]: 'tool-owned' }]);
    assert.equal(collision.approvals.length, 0);

    const otherAlias = alias === 'requires_approval' ? 'requires_human_approval' : 'requires_approval';
    const collisionWithOtherAlias = await runCase({
      args: { [alias]: 'tool-owned', [otherAlias]: true },
      properties: { [alias]: { type: 'string' } },
    });
    assert.equal(collisionWithOtherAlias.result.isError, false);
    assert.deepEqual(collisionWithOtherAlias.executed, [{ value: 'payload', [alias]: 'tool-owned' }]);
    assert.equal(collisionWithOtherAlias.approvals.length, 1);

    const collisionWithoutMetadata = await runCase({
      args: { [alias]: true },
      properties: { [alias]: { type: 'boolean' } },
    });
    assert.equal(collisionWithoutMetadata.result.isError, true, `${alias} declared by the tool cannot satisfy approval metadata`);
    assert.deepEqual(collisionWithoutMetadata.executed, []);
  }

  const withoutGoal = { __invocation_goal: undefined, requires_approval: true };
  for (const alias of ['invocation_goal', 'goal']) {
    const args = { ...withoutGoal, [alias]: '  Check fixture.  ' };
    const outcome = await runCase({ args });
    assert.equal(outcome.approvals[0].invocationSummary, 'Check fixture.');
    assert.deepEqual(outcome.executed, [{ value: 'payload' }]);

    const properties = { [alias]: { type: 'string' } };
    const missing = await runCase({ args, properties });
    assert.equal(missing.result.isError, true);
    assert.deepEqual(missing.executed, []);
    const collision = await runCase({
      args: { ...args, __invocation_goal: 'Separate objective.' },
      properties,
    });
    assert.deepEqual(collision.executed, [{ value: 'payload', [alias]: args[alias] }]);
  }

  for (const args of [
    withoutGoal,
    { ...withoutGoal, goal: '  ' },
    { ...withoutGoal, invocation_goal: 42 },
    { ...withoutGoal, invocation_goal: 'First', goal: 'Second' },
    { ...withoutGoal, __invocation_goal: null, goal: 'Second' },
    { requires_approval: true, goal: 'Conflicting goal' },
  ]) {
    const outcome = await runCase({ args });
    assert.equal(outcome.result.isError, true);
    assert.deepEqual(outcome.approvals, []);
    assert.deepEqual(outcome.executed, []);
  }

  const canonical = await runCase({ args: { __requires_human_approval: true } });
  assert.equal(canonical.result.isError, false);
  assert.equal(canonical.approvals.length, 1);
  assert.deepEqual(canonical.executed, [{ value: 'payload' }]);

  for (const args of [
    {},
    { __requires_human_approval: 'false' },
    { __requires_human_approval: false, requires_human_approval: true },
    { __requires_human_approval: true, requires_approval: false },
    { requires_human_approval: false, requires_approval: true },
    { __requires_human_approval: false, requires_approval: 'false' },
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

  console.log('Offline approval alias integration tests passed.');
} finally {
  database?.closeDatabase?.();
  assert.ok(resolve(profile).startsWith(`${resolve(tmpdir())}`));
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);
