import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const timestamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-');
const root = join(tmpdir(), '.avi', 'visualizations', `${timestamp}-UTC`, 'bot-proactive');
mkdirSync(root, { recursive: true });
process.env.USERPROFILE = mkdtempSync(join(root, 'profile-'));
const database = await import('../src/main/database.js');
const { BotManager } = await import('../src/main/bot-manager.js');
const manager = new BotManager();
const reviews = [];
const starts = [];
let reply = Promise.withResolvers();
const provider = {
  async stream(request) {
    reviews.push(request);
    return { assistantContent: await reply.promise, toolCalls: [] };
  },
};
const auxiliary = { modelId: 'test:auxiliary', reasoningEffort: 'low' };
manager.attachChatRunner({
  runs: new Map(),
  getPreferences: () => ({ defaultModels: { auxiliary } }),
  registry: {
    resolve: (id) => id === auxiliary.modelId ? { model: { id }, provider } : null,
  },
  async send(request) {
    starts.push(request);
    this.runs.set(request.conversationId, {});
  },
});

try {
  const bots = [];
  for (let index = 0; index < 6; index++) {
    bots.push(await manager.createBotFromConfig({
      name: `Reviewer ${index}`,
      model: 'test:bot',
      workingFolder: process.env.USERPROFILE,
    }));
  }
  const [first, second, third, fourth, sleeping, disabled] = bots;
  await manager.saveBotInstructions(first.id, 'Review pending reports.');
  await manager.saveBotRoutines(first.id, [{ id: 'annual', name: 'Annual', cron: '0 0 1 1 *', prompt: 'Annual review' }]);
  database.insertMessage({
    conversationId: first.conversationId,
    role: 'assistant',
    status: 'failed',
    content: 'Failed work must not be included.',
  });
  for (const [index, content] of ['Older completed work.', 'Recent completed work.', 'One report still pending.'].entries()) {
    database.insertMessage({
      conversationId: first.conversationId,
      role: 'assistant',
      status: 'completed',
      content,
      segments: index === 2 ? [{ type: 'reasoning', text: 'Private reasoning' }] : [],
    });
  }
  database.insertMessage({
    conversationId: first.conversationId,
    role: 'assistant',
    status: 'completed',
    content: 'Hidden work must not be included.',
    hidden: true,
    createdAt: new Date(Date.UTC(2020, 0, 5)).toISOString(),
  });
  database.updateBot(disabled.id, { enabled: false });
  manager.setBotSnooze(sleeping.id, { untilRestart: true });
  database.setBotSettings({ proactiveActivations: 'disabled' });
  await manager.start();
  assert.equal(reviews.length, 0);
  database.setBotSettings({ proactiveActivations: 'few', maxConcurrentBots: 1 });
  manager.setSchedulerSnooze({ untilRestart: true });
  await manager.tick();
  assert.equal(reviews.length, 0);
  manager.setSchedulerSnooze({ reset: true });
  const now = new Date();
  await manager.tick({ now });
  await manager.tick({ now });
  assert.equal(reviews.length, 1, 'scheduler stays responsive without overlapping the review');
  assert.deepEqual(reviews[0].tools, []);
  assert.equal(reviews[0].reasoningEffort, 'low');
  const input = JSON.parse(reviews[0].messages.at(-1).content);
  assert.deepEqual(input.bots.map(({ id }) => id).sort(), bots.slice(0, 5).map(({ id }) => id).sort());
  const context = input.bots.find(({ id }) => id === first.id);
  assert.equal(context.instructions.trim(), 'Review pending reports.');
  assert.equal(context.routines[0].prompt, 'Annual review');
  assert.ok(Date.parse(context.routines[0].nextRunAt) > now.getTime());
  assert.deepEqual(context.previousWork.map(({ excerpt }) => excerpt), [
    'Older completed work.',
    'Recent completed work.',
  ]);
  assert.ok(context.previousWork.every(({ at }) => Date.parse(at)));
  assert.equal(context.lastWork.excerpt, 'One report still pending.');
  assert.ok(Date.parse(context.lastWork.at));
  assert.doesNotMatch(JSON.stringify(input), /Private reasoning|Failed work|Hidden work/);
  const suggest = (bot, suggestion) => ({ botId: bot.id, suggestion });
  reply.resolve(JSON.stringify({
    activations: [
      suggest(disabled, 'Not eligible'),
      { botId: first.id, suggestion: 'Check <report>', reason: 'initiative' },
      suggest(first, 'Again'), suggest(second, 'check <report>'),
      suggest(second, 'Second'), suggest(sleeping, 'Wake once'), suggest(fourth, 'Fourth'),
    ],
  }));
  await manager.proactiveRound;
  assert.equal(starts.length, 1);
  assert.match(starts[0].text, /kind="proactive"[\s\S]*<proactive-suggestion>Check &lt;report&gt;<\/proactive-suggestion>/);
  const trace = readFileSync(join(process.env.USERPROFILE, '.aivax', 'trace.log'), 'utf8');
  assert.match(trace, /bots\.proactive-reviewed: [^\n]*eligible_count=5[^\n]*selected_count=3[^\n]*queued_count=3/);
  assert.match(trace, /bots\.proactive-selected: [^\n]*reason="initiative" queued=true/);
  assert.doesNotMatch(trace, /Private reasoning|Check <report>|One report still pending/);
  assert.ok(trace.split('\n').some((line) => (
    line.includes('bots.proactive-activated:') && line.includes(`bot_id="${first.id}"`)
  )));
  assert.equal(starts[0].model, 'test:bot');
  assert.deepEqual(database.getBot(first.id).routineRuns, {});
  assert.deepEqual([...manager.activationQueue.keys()], [second.id, sleeping.id]);
  database.updateBot(second.id, { enabled: false });
  manager.chatRunner.runs.clear();
  await manager.drainActivationQueue();
  assert.equal(starts[1].conversationId, sleeping.conversationId);
  assert.match(starts[1].text, /<proactive-suggestion>Wake once<\/proactive-suggestion>/);
  assert.equal(manager.getBotSnooze(sleeping.id).active, true);
  assert.equal(manager.activationQueue.size, 0);
  manager.stop();
  await manager.start();
  assert.equal(reviews.length, 1, 'restarting does not reset the review interval');

  const hour = 3_600_000;
  const tickAfter = (ms) => manager.tick({ now: new Date(now.getTime() + ms) });
  await tickAfter(3 * hour - 1);
  assert.equal(reviews.length, 1);
  reply = Promise.withResolvers();
  await tickAfter(3 * hour);
  assert.equal(reviews.length, 2);
  const nextReview = JSON.parse(reviews[1].messages.at(-1).content);
  assert.deepEqual(nextReview.bots.find(({ id }) => id === first.id).recentActivations, [{
    at: database.getBot(first.id).lastActivationAt,
    reason: 'initiative',
    suggestion: 'Check <report>',
  }]);
  assert.deepEqual(database.getBotProactiveHistory(second.id), []);
  database.updateBot(fourth.id, { enabled: false });
  reply.resolve(JSON.stringify({ activations: [suggest(fourth, 'Stale')] }));
  await manager.proactiveRound;
  assert.equal(manager.activationQueue.size, 0);
  database.setBotSettings({ proactiveActivations: 'more' });
  reply = Promise.withResolvers();
  reply.resolve('invalid JSON');
  await tickAfter(4 * hour - 1);
  assert.equal(reviews.length, 2);
  await tickAfter(4 * hour);
  await manager.proactiveRound;
  await tickAfter(4 * hour + 1);
  assert.equal(reviews.length, 3, 'invalid output does not trigger an immediate retry');
  reply = Promise.withResolvers();
  await tickAfter(5 * hour);
  assert.equal(reviews.length, 4);
  database.setBotSettings({ proactiveActivations: 'disabled' });
  manager.cancelProactiveRound();
  assert.ok(reviews.at(-1).signal.aborted);
  reply.resolve(JSON.stringify({ activations: [suggest(first, 'Cancelled')] }));
  await manager.proactiveRound;
  assert.equal(manager.activationQueue.size, 0);
  assert.equal(starts.length, 2);

  database.setBotSettings({ proactiveActivations: 'more' });
  reply = Promise.withResolvers();
  reply.resolve(JSON.stringify({ activations: [], reason: 'scheduled' }));
  await tickAfter(6 * hour);
  await manager.proactiveRound;
  assert.equal(reviews.length, 5);
  manager.chatRunner.runs.clear();
  database.updateBotScheduler(third.id, { status: 'paused' });
  reply = Promise.withResolvers();
  await tickAfter(7 * hour);
  reply.resolve(JSON.stringify({ activations: [suggest(third, 'Check once')] }));
  await manager.proactiveRound;
  assert.equal(starts[2].conversationId, third.conversationId);
  assert.equal(database.getBot(third.id).status, 'paused');
  const finalTrace = readFileSync(join(process.env.USERPROFILE, '.aivax', 'trace.log'), 'utf8');
  assert.match(finalTrace, /bots\.proactive-reviewed: [^\n]*reason="scheduled"/);
  assert.match(finalTrace, /bots\.proactive-rejected: [^\n]*stage="selection"[^\n]*reason="disabled"/);
  for (let index = 1; index <= 5; index++) {
    database.updateBotScheduler(first.id, {
      proactiveActivation: { at: new Date().toISOString(), reason: 'verify', suggestion: `Report ${index}` },
    });
  }
  assert.deepEqual(database.getBotProactiveHistory(first.id).map(item => item.suggestion), [
    'Report 5', 'Report 4', 'Report 3', 'Report 2', 'Report 1',
  ]);
  database.updateBotScheduler(first.id, { clearProactiveHistory: true });
  assert.deepEqual(database.getBotProactiveHistory(first.id), []);
  assert.equal(database.getBotProactiveHistory(sleeping.id)[0].suggestion, 'Wake once');
  console.log('Proactive bot reviews passed.');
} finally {
  manager.stop();
  database.closeDatabase();
}
process.exit(0);
