import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { OpenCodeTransport } from '../src/main/remote-opencode.js';

const apiKey = 'test-api-key';
const deviceID = 'a48c11f8-9eed-4274-9d2e-2749f68d87b8';
const callbackURL = 'https://opencode-mobile-release.web.app/v2/notify/test-token';
const context = 'OpenCode mobile notifications v2';
const phone = createECDH('prime256v1');
phone.generateKeys();
let devices = [];
let keys = [{ id: 'key', value: apiKey }];
let listener;
const deliveries = [];
const transport = new OpenCodeTransport({
  chatRunner: { getActiveRun: () => null },
  providerRegistry: {},
  getPreferences: () => ({}),
  getApiKeys: () => keys,
  isAuthorized: (authorization) => keys.some((key) => authorization === `Bearer ${key.value}`),
  invokeApplicationRequest: async () => null,
  subscribeChatEvents: (callback) => {
    listener = callback;
    return () => { listener = null; };
  },
  pushStore: {
    load: () => structuredClone(devices),
    save: (value) => { devices = structuredClone(value); },
    fetch: async (url, init) => {
      assert.equal(url, callbackURL);
      assert.equal(init.method, 'POST');
      deliveries.push(JSON.parse(init.body));
      return new Response('', { status: 200 });
    },
  },
});

async function request(path, method = 'GET', body, authorized = true) {
  return transport.handleRequest(new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(authorized && { Authorization: `Bearer ${apiKey}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }));
}

async function rpc(method, input = {}) {
  const response = await request(`/api/rpc/opencode-mobile-push/${method}`, 'POST', { input });
  assert.equal(response.status, 200, `${method}: ${await response.clone().text()}`);
  return (await response.json()).output;
}

function decrypt(delivery, serverKey) {
  const shared = phone.computeSecret(Buffer.from(serverKey, 'base64'));
  const key = Buffer.from(hkdfSync('sha256', shared, Buffer.from(deviceID), context, 32));
  const box = Buffer.from(delivery.box, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, box.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${context}:${deviceID}`));
  decipher.setAuthTag(box.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(box.subarray(12, -16)), decipher.final()]).toString('utf8'));
}

async function waitForDeliveries(count) {
  const deadline = Date.now() + 2000;
  while (deliveries.length < count) {
    assert.ok(Date.now() < deadline, `Expected ${count} relay deliveries, got ${deliveries.length}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function emitAndRead(event, serverKey) {
  const count = deliveries.length;
  listener({ conversationId: 'conv-1', ...event });
  await waitForDeliveries(count + 1);
  return { delivery: deliveries[count], message: decrypt(deliveries[count], serverKey) };
}

async function assertNoDelivery(event) {
  const count = deliveries.length;
  listener({ conversationId: 'conv-1', ...event });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(deliveries.length, count);
}

const registration = {
  deviceID,
  callbackURL,
  expiresAt: Date.now() + 86_400_000,
  publicKey: phone.getPublicKey('base64'),
  platform: 'android',
  name: 'Test phone',
  settings: { default: 'all' },
};

try {
  assert.equal((await request('/api/experimental/push', 'GET', undefined, false)).status, 401);
  assert.equal((await rpc('info')).protocol, 1);
  assert.equal((await request('/api/experimental/push')).status, 200);

  const invalid = await request('/api/rpc/opencode-mobile-push/register', 'POST', {
    input: { ...registration, callbackURL: 'https://opencode-mobile-release.web.app.evil.example/v2/notify/token' },
  });
  assert.notEqual(invalid.status, 200);
  assert.equal(deliveries.length, 0);

  const { publicKey } = await rpc('register', registration);
  assert.ok(publicKey);
  assert.equal(devices.length, 1);
  const native = await request(`/api/experimental/push/device/${deviceID}`, 'PUT', registration);
  assert.equal(native.status, 200);
  const nativeBody = await native.json();
  assert.equal(nativeBody.publicKey ?? nativeBody.data?.publicKey, publicKey);
  assert.equal(devices.length, 1);

  const question = await emitAndRead({
    type: 'question-request', questionId: 'question-1',
    questions: [{ type: 'single_choice', question: 'Choose', options: ['Yes', 'No'] }],
  }, publicKey);
  assert.equal(question.message.type, 'form');
  assert.equal(question.message.sessionID, 'conv-1');
  const questionClear = await emitAndRead({ type: 'question-cancelled', questionId: 'question-1' }, publicKey);
  assert.equal(questionClear.delivery.silent, true);
  assert.equal(questionClear.message.type, 'clear');
  assert.ok(questionClear.message.ids.includes(question.message.id));

  const permission = await emitAndRead({
    type: 'permission-request', approvalId: 'approval-1', toolName: 'run_in_terminal',
    invocationSummary: 'Run tests', input: { command: 'bun test' },
  }, publicKey);
  assert.equal(permission.message.type, 'permission');
  const permissionClear = await emitAndRead({
    type: 'permission-resolved', approvalId: 'approval-1', decision: 'allow',
  }, publicKey);
  assert.equal(permissionClear.delivery.silent, true);
  assert.equal(permissionClear.message.type, 'clear');
  assert.ok(permissionClear.message.ids.includes(permission.message.id));

  listener({ type: 'run-state', conversationId: 'conv-1', running: true });
  const finished = await emitAndRead({ type: 'run-state', running: false }, publicKey);
  assert.equal(finished.message.type, 'turn');

  const turnClear = await emitAndRead({ type: 'run-state', running: true }, publicKey);
  assert.deepEqual(turnClear.message.ids, ['conv-1']);
  const failure = await emitAndRead({ type: 'error', message: 'Failed' }, publicKey);
  assert.equal(failure.message.data.outcome, 'failed');
  await assertNoDelivery({ type: 'run-state', running: false });
  await rpc('update', { deviceID, settings: { default: 'attention' } });
  listener({ type: 'run-state', conversationId: 'conv-1', running: true });
  await assertNoDelivery({ type: 'run-state', running: false });
  const attention = await emitAndRead({
    type: 'question-request', questionId: 'question-2',
    questions: [{ type: 'free_text', question: 'Continue?' }],
  }, publicKey);
  assert.equal(attention.message.type, 'form');
  await rpc('update', { deviceID, paused: true });
  await assertNoDelivery({
    type: 'permission-request', approvalId: 'approval-2', toolName: 'run_in_terminal', input: {},
  });
  await rpc('update', { deviceID, paused: false, settings: { default: 'none' } });
  await assertNoDelivery({
    type: 'permission-request', approvalId: 'approval-3', toolName: 'run_in_terminal', input: {},
  });

  await rpc('remove', { deviceID });
  assert.equal(devices.length, 0);
  await assertNoDelivery({ type: 'question-request', questionId: 'question-3', questions: [] });
  await rpc('register', registration);
  await assertNoDelivery({ type: 'question-cancelled', questionId: 'question-2' });
  const listed = await (await request('/opencode/api/experimental/push')).json();
  assert.equal(listed.data.devices.length, 1);
  assert.equal(listed.data.devices[0].callbackURL, undefined);
  assert.equal(listed.data.devices[0].secret, undefined);
  keys = [];
  await assertNoDelivery({ type: 'question-request', questionId: 'question-4', questions: [] });
  assert.equal(devices.length, 0);
  assert.equal((await request('/api/experimental/push')).status, 401);
  console.log('OpenCode push integration passed');
} finally {
  transport.close();
}
