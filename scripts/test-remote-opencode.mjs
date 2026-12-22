import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { encodeQrMatrix, encodeQrSvg } from '../src/renderer/lib/qr-code.js';
import { attachmentContentSizeLimit } from '../src/shared/attachments.js';

const API_KEY = 'abc123';
const BASIC_HEADER = `Basic ${Buffer.from(`opencode:${API_KEY}`).toString('base64')}`;

const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-') + '-UTC';
const testRoot = join(tmpdir(), '.avi', 'visualizations', stamp, 'opencode-transport');
mkdirSync(testRoot, { recursive: true });
const profile = mkdtempSync(join(testRoot, 'test-'));
const tempProject = join(profile, 'project');
process.env.USERPROFILE = profile;
process.env.HOME = profile;
const { closeDatabase, createConversation, getConversation, insertMessage, updateMessageContinuations } = (
  await import('../src/main/database.js')
);
const { RemoteMcpServer } = await import('../src/main/remote-mcp-server.js');
mkdirSync(join(tempProject, 'sub'), { recursive: true });
writeFileSync(join(tempProject, 'hello.txt'), 'hello from avi\n', 'utf8');
writeFileSync(join(tempProject, 'sub', 'note.md'), '# note\n', 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(condition, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(10);
  }
}

function createHarness() {
  const listeners = new Set();
  const emitChat = (event) => {
    for (const listener of listeners) listener(event);
  };

  const nowIso = new Date().toISOString();
  const conversations = new Map([
    ['conv-1', {
      id: 'conv-1',
      title: 'Initial thread',
      model: 'aivax:gpt-5',
      lastReasoningEffort: 'medium',
      projectPath: tempProject,
      projectName: 'project',
      gitBranch: 'main',
      orchestrationMode: null,
      contextTokens: 120,
      createdAt: nowIso,
      updatedAt: nowIso,
    }],
  ]);
  const messagesByConv = new Map([
    ['conv-1', [
      {
        id: 'msg-u1',
        conversationId: 'conv-1',
        role: 'user',
        status: 'completed',
        content: 'Hello Avi',
        segments: [],
        attachments: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: 'msg-a1',
        conversationId: 'conv-1',
        role: 'assistant',
        model: 'aivax:gpt-5',
        status: 'completed',
        content: 'Hi there!',
        segments: [
          { id: 'seg-r1', type: 'reasoning', text: 'Thinking...', status: 'completed' },
          { id: 'seg-t1', type: 'tool-call', callId: 'call-1', name: 'read_file', argumentsText: '{"path":"hello.txt"}', resultText: 'hello from avi', status: 'completed' },
          { id: 'seg-c1', type: 'content', text: 'Hi there!', status: 'completed' },
        ],
        usage: { inputTokens: 100, outputTokens: 25, cachedInputTokens: 20, reasoningTokens: 10, totalTokens: 125 },
        attachments: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ]],
  ]);
  const viewedThread = createConversation({ title: 'Viewed thread', projectPath: tempProject });
  const seenConversationIds = [];
  const activeRuns = new Set();
  const approvals = new Map();
  const questions = new Map();
  const calls = [];

  const chatRunner = {
    reloadSnapshot: () => ({
      conversationIds: [...activeRuns],
      runsStartedAt: Object.fromEntries([...activeRuns].map((id) => [id, Date.now()])),
      approvals: [...approvals.values()],
      questions: [...questions.values()],
      semaphoreWaits: [],
    }),
  };

  const providerRegistry = {
    listModels: () => [
      {
        id: 'aivax:gpt-5',
        modelId: 'gpt-5',
        name: 'GPT-5',
        providerId: 'aivax',
        providerName: 'AIVAX',
        interface: 'aivax',
        enabled: true,
        context: { input: 200_000, output: 16_384 },
        capabilities: { images: true, audio: true, pdfFiles: true, video: false },
        reasoning: ['low', 'medium', 'high'],
      },
      {
        id: 'local:gpt-5',
        modelId: 'gpt-5',
        name: 'GPT-5',
        providerId: 'local',
        providerName: 'Local',
      },
    ],
  };

  const invokeApplicationRequest = async (channel, payload) => {
    calls.push({ channel, payload });
    if (channel === 'folders:list') {
      return [{ path: tempProject, name: 'avi-opencode-test', gitBranch: 'main', color: '#3366ff' }];
    }
    if (channel === 'conversations:list') {
      const persisted = getConversation(viewedThread.id);
      return [...conversations.values(), ...(persisted.lastMessageUpdatedAt ? [persisted] : [])];
    }
    if (channel === 'conversations:create') {
      const id = `conv-${conversations.size + 1}`;
      const conv = {
        id,
        title: payload.title || 'New chat',
        model: payload.model || 'aivax:gpt-5',
        projectPath: payload.projectPath || tempProject,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        contextTokens: 0,
      };
      conversations.set(id, conv);
      messagesByConv.set(id, []);
      return conv;
    }
    if (channel === 'conversations:update') {
      const conv = conversations.get(payload.id);
      if (conv && payload.title) conv.title = payload.title;
      return conv;
    }
    if (channel === 'conversations:archive') {
      const conv = conversations.get(payload.conversationId);
      if (conv) conv.archivedAt = payload.archived ? new Date().toISOString() : null;
      return conv;
    }
    if (channel === 'conversations:delete') {
      conversations.delete(payload);
      messagesByConv.delete(payload);
      return true;
    }
    if (channel === 'conversations:context') {
      const conv = conversations.get(payload.conversationId);
      if (!conv) throw new Error('Conversation not found.');
      const messages = messagesByConv.get(conv.id) ?? [];
      return {
        conversation: conv,
        messages,
        queue: {
          steer: messages.filter((message) => message.status === 'steered'),
          queued: messages.filter((message) => message.status === 'queued'),
        },
        run: { active: activeRuns.has(conv.id), startedAt: null },
        approvals: [...approvals.values()].filter((a) => a.conversationId === conv.id),
        questions: [...questions.values()].filter((q) => q.conversationId === conv.id),
      };
    }
    if (channel === 'composer-state:get') return null;
    if (channel === 'composer-state:save') return payload;
    if (channel === 'context:commands') return [{ name: '/review', description: 'Code review', type: 'workflow' }];
    if (channel === 'mcp:state') return { servers: [{ name: 'manycontext', status: 'connected', enabled: true }] };
    if (channel === 'chat:send') {
      const queued = activeRuns.has(payload.conversationId);
      const msg = {
        id: payload.messageId || `msg-u-${Date.now()}`,
        conversationId: payload.conversationId,
        role: 'user',
        status: queued ? (payload.steer ? 'steered' : 'queued') : 'sent',
        content: payload.text,
        attachments: payload.attachments ?? [],
        createdAt: new Date().toISOString(),
      };
      messagesByConv.get(payload.conversationId)?.push(msg);
      emitChat({ type: 'message', conversationId: payload.conversationId, message: msg });
      return { conversation: conversations.get(payload.conversationId), message: msg, queued };
    }
    if (channel === 'chat:compress') {
      const conv = conversations.get(payload.conversationId);
      const compId = `comp-${Date.now()}`;
      const compMsg = {
        id: compId,
        conversationId: payload.conversationId,
        role: 'system',
        status: 'streaming',
        content: '',
        segments: [{ type: 'context-compression', inputTokens: 1200, outputTokens: null }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      messagesByConv.get(payload.conversationId)?.push(compMsg);
      emitChat({ type: 'message', conversationId: payload.conversationId, message: compMsg });
      await sleep(30);
      const checkpoint = 'Summarized session state for OpenCode V2.';
      if (conv) conv.contextCheckpoint = checkpoint;
      const doneMsg = {
        ...compMsg,
        status: 'completed',
        segments: [{ type: 'context-compression', inputTokens: 1200, outputTokens: 240 }],
        updatedAt: new Date().toISOString(),
      };
      const list = messagesByConv.get(payload.conversationId);
      if (list) list[list.length - 1] = doneMsg;
      emitChat({ type: 'conversation', conversationId: payload.conversationId, conversation: conv });
      emitChat({ type: 'message', conversationId: payload.conversationId, message: doneMsg });
      return conv;
    }
    if (channel === 'chat:stop') {
      activeRuns.delete(payload);
      return true;
    }
    if (channel === 'chat:resolve-approval') {
      const existed = approvals.delete(payload.approvalId);
      if (existed) {
        emitChat({
          type: 'permission-resolved',
          conversationId: payload.conversationId,
          approvalId: payload.approvalId,
          decision: payload.decision,
        });
      }
      return existed;
    }
    if (channel === 'chat:answer-question') {
      return questions.delete(payload.questionId);
    }
    return null;
  };

  const server = new RemoteMcpServer({
    chatRunner,
    botManager: null,
    providerRegistry,
    getPreferences: () => ({ lastModel: 'aivax:gpt-5', defaultModels: {} }),
    getApiKeys: () => [{ id: 'k1', value: API_KEY, expiresAt: null }],
    invokeApplicationRequest,
    onSeen: (conversationId) => seenConversationIds.push(conversationId),
    subscribeChatEvents: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    resolveConversationProjectPath: (id) => conversations.get(id)?.projectPath ?? tempProject,
  });

  return { server, emitChat, approvals, questions, activeRuns, conversations, messagesByConv, calls, viewedThread, seenConversationIds };
}

let failure = null;
try {
  const { server, emitChat, approvals, questions, activeRuns, conversations, messagesByConv, calls, viewedThread, seenConversationIds } = createHarness();
  await server.start(0);
  const baseUrl = `http://127.0.0.1:${server.port}/opencode`;

  try {
    console.log('1. Auth enforcement, CORS preflight, and direct tunnel Host acceptance');
    const unauth = await fetch(`${baseUrl}/api/info`);
    assert.equal(unauth.status, 401);
    const unauthBody = await unauth.json();
    assert.equal(unauthBody._tag, 'UnauthorizedError');

    const corsRes = await fetch(`${baseUrl}/api/info`, {
      method: 'OPTIONS',
      headers: { Origin: 'oc://renderer' },
    });
    assert.equal(corsRes.status, 204);
    assert.equal(corsRes.headers.get('access-control-allow-origin'), 'oc://renderer');

    // Direct tunnel host header on /opencode is allowed while non-/opencode remains restricted
    const tunnelReq = new Request('http://my-avi.trycloudflare.com/opencode/api/info', {
      headers: { Authorization: BASIC_HEADER, Host: 'my-avi.trycloudflare.com' },
    });
    const tunnelRes = await server.handleRequest(tunnelReq);
    assert.equal(tunnelRes.status, 200);

    console.log('2. V2 discovery at the origin and under /opencode');
    const origin = new URL(baseUrl).origin;
    for (const path of ['/api/info', '/api/health']) {
      assert.equal((await fetch(`${origin}${path}`, { headers: { Authorization: BASIC_HEADER } })).status, 200);
    }
    assert.equal((await fetch(`${origin}/api/health`, { headers: { Authorization: BASIC_HEADER } })).status, 200);
    assert.equal((await fetch(`${origin}/global/health`, { headers: { Authorization: BASIC_HEADER } })).status, 501);
    assert.equal((await fetch(`${baseUrl}/global/health`, { headers: { Authorization: BASIC_HEADER } })).status, 501);
    assert.equal((await fetch(`${origin}/api/info`)).status, 401);
    const rootInfo = await fetch(`${origin}/api/info`, {
      headers: { Authorization: BASIC_HEADER, Host: 'my-avi.trycloudflare.com' },
    });
    assert.equal(rootInfo.status, 200);
    assert.equal(typeof (await rootInfo.json()).pid, 'number');
    const unsupportedV1 = await fetch(`${origin}/global/health`, { headers: { Authorization: BASIC_HEADER } });
    assert.equal(unsupportedV1.status, 501);

    const infoRes = await fetch(`${baseUrl}/api/info`, { headers: { Authorization: BASIC_HEADER } });
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.version, '2.4.3');
    assert.equal(info.capabilities.persistentPty, false);

    const locRes = await fetch(`${baseUrl}/api/location?location[directory]=${encodeURIComponent(tempProject)}`, {
      headers: { Authorization: BASIC_HEADER },
    });
    assert.equal(locRes.status, 200);
    const loc = await locRes.json();
    assert.equal(loc.directory, tempProject);
    assert.ok(loc.project.id.startsWith('prj_'));

    const projects = await (await fetch(`${baseUrl}/api/project`, { headers: { Authorization: BASIC_HEADER } })).json();
    assert.equal(projects.length, 1);
    assert.equal(projects[0].canonical, tempProject);

    const models = await (await fetch(`${baseUrl}/api/model`, { headers: { Authorization: BASIC_HEADER } })).json();
    const providers = await (await fetch(`${baseUrl}/api/provider`, { headers: { Authorization: BASIC_HEADER } })).json();
    const myModels = providers.data.find((provider) => provider.name === 'My Models');
    assert.deepEqual(models.data.map(({ providerID, id }) => [providerID, id]), [
      [myModels.id, 'aivax:gpt-5'],
      [myModels.id, 'local:gpt-5'],
      ['AIVAX', 'gpt-5'],
      ['Local', 'gpt-5'],
    ]);
    const [myAivax, myLocal, aivax] = models.data;
    assert.equal(myLocal.name, 'GPT-5 (Local)');
    assert.equal(aivax.modelID, 'gpt-5');
    assert.deepEqual(aivax.capabilities.input, ['text', 'image', 'audio', 'pdf']);
    assert.deepEqual(aivax.variants.map((v) => v.id), ['low', 'medium', 'high']);
    assert.deepEqual(myAivax.variants, aivax.variants);

    const defaultModelRes = await fetch(`${baseUrl}/api/model/default`, { headers: { Authorization: BASIC_HEADER } });
    assert.equal(defaultModelRes.status, 200);
    const defaultModel = await defaultModelRes.json();
    assert.equal(defaultModel.data.providerID, 'AIVAX');
    assert.equal(defaultModel.data.id, 'gpt-5');
    assert.equal(defaultModel.data.modelID, 'gpt-5');

    const agents = await (await fetch(`${baseUrl}/api/agent`, { headers: { Authorization: BASIC_HEADER } })).json();
    assert.deepEqual(agents.data.map((a) => a.id), ['build', 'plan', 'ultra']);
    assert.deepEqual(agents.data[0].request, { settings: {}, headers: {}, body: {} });

    const openApiRes = await fetch(`${baseUrl}/openapi.json`, { headers: { Authorization: BASIC_HEADER } });
    assert.equal(openApiRes.status, 200);
    const openApi = await openApiRes.json();
    assert.ok(openApi.paths['/api/experimental/fs/write']?.post?.requestBody?.content?.['application/octet-stream']);
    assert.ok(openApi.paths['/api/session/{sessionID}']?.patch);

    console.log('3. Pairing flow (/api/pair -> /auth/connect/:code -> session token)');
    const pair = await (await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER },
    })).json();
    assert.ok(pair.code && pair.expires_in === 300);

    const redeemed = await (await fetch(`${baseUrl}/auth/connect/${pair.code}`, {
      headers: { Accept: 'application/json' },
    })).json();
    assert.ok(redeemed.token.includes('.'));

    const sessionAuthRes = await fetch(`${baseUrl}/api/info`, {
      headers: { Authorization: `Basic ${Buffer.from(`opencode:${redeemed.token}`).toString('base64')}` },
    });
    assert.equal(sessionAuthRes.status, 200);

    // Local IPC pairing helper + canonical OpenCode V2 QR payload encoding
    const directPair = server.createOpenCodePairingCode();
    assert.ok(directPair && typeof directPair.code === 'string' && directPair.expiresIn === 300);
    const qrPayload = JSON.stringify({ code: directPair.code, urls: [origin], name: 'Avi' });
    const matrix = encodeQrMatrix(qrPayload);
    assert.ok(matrix.length >= 21 && matrix.every((row) => row.length === matrix.length));
    // Verify top-left, top-right, and bottom-left 7x7 finder corners are dark
    const last = matrix.length - 1;
    assert.equal(matrix[0][0], true);
    assert.equal(matrix[0][last], true);
    assert.equal(matrix[last][0], true);
    const qrSvg = encodeQrSvg(qrPayload, 4);
    assert.equal(qrSvg.size, matrix.length + 8);
    assert.ok(qrSvg.path.startsWith('M'));

    {
      const redeemUrl = `${origin}/auth/connect/${directPair.code}`;
      const options = { headers: { Accept: 'application/json', Host: 'my-avi.trycloudflare.com' } };
      const response = await fetch(redeemUrl, options);
      assert.equal(response.status, 200);
      const { token } = await response.json();
      assert.equal((await fetch(redeemUrl, options)).status, 401, 'pairing codes are single use');
      const session = await server.handleOpenCodeRequest(new Request(`${baseUrl}/api/info`, {
        headers: { Authorization: `Basic ${Buffer.from(`opencode:${token}`).toString('base64')}` },
      }));
      assert.equal(session.status, 200);
    }

    console.log('4. Sessions CRUD, messages, gzipped prompt, permissions, forms, and filesystem');
    const sidebarThreads = [
      { id: 'hidden' },
      { id: 'running', needsAttention: true },
      { id: 'approval' },
      { id: 'question' },
      { id: 'blocked', workStatus: 'blocked' },
      { id: 'attention', needsAttention: true },
      { id: 'manual', createdBy: 'user' },
    ];
    for (const thread of sidebarThreads) {
      conversations.set(thread.id, {
        ...conversations.get('conv-1'),
        title: 'Sidebar fixture',
        createdBy: 'agent',
        ...thread,
      });
      if (['running', 'approval', 'question', 'blocked'].includes(thread.id)) activeRuns.add(thread.id);
    }
    approvals.set('sidebar-approval', { conversationId: 'approval' });
    questions.set('sidebar-question', { conversationId: 'question' });
    const sidebarUrl = `${baseUrl}/api/session?parentID=null&archived=false&search=Sidebar&limit=5`;
    const sidebar = await (await fetch(sidebarUrl, { headers: { Authorization: BASIC_HEADER } })).json();
    assert.deepEqual(sidebar.data.map(({ id }) => id).sort(), ['approval', 'attention', 'blocked', 'manual', 'question']);
    assert.equal(sidebar.cursor.next, null);
    approvals.delete('sidebar-approval');
    questions.delete('sidebar-question');
    for (const { id } of sidebarThreads) {
      activeRuns.delete(id);
      conversations.delete(id);
    }

    const created = await (await fetch(`${baseUrl}/api/session`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'From OpenCode',
        location: { directory: tempProject },
        agent: 'plan',
        model: aivax,
      }),
    })).json();
    assert.equal(calls.find((call) => call.channel === 'conversations:create').payload.model, 'aivax:gpt-5');
    assert.equal(created.data.title, 'From OpenCode');
    assert.equal(created.data.agent, 'plan');

    const msgs = await (await fetch(`${baseUrl}/api/session/conv-1/message`, {
      headers: { Authorization: BASIC_HEADER },
    })).json();
    assert.equal(msgs.data.length, 2);
    assert.equal(msgs.data[0].type, 'user');
    assert.equal(msgs.data[1].type, 'assistant');
    assert.equal(msgs.data[1].content.length, 3);
    assert.equal(msgs.data[1].content[1].type, 'tool');
    assert.equal(msgs.data[1].content[1].state.status, 'completed');

    // Gzip-compressed POST body (OpenCode v2.4.3 sends gzipped request bodies)
    const gzippedBody = gzipSync(Buffer.from(JSON.stringify({ text: 'Run checks', delivery: 'steer' })));
    const promptRes = await fetch(`${baseUrl}/api/session/${created.data.id}/prompt`, {
      method: 'POST',
      headers: {
        Authorization: BASIC_HEADER,
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
      },
      body: gzippedBody,
    });
    assert.equal(promptRes.status, 200);
    const promptData = await promptRes.json();
    assert.equal(promptData.data.payload.text, 'Run checks');
    assert.equal(promptData.data.delivery, 'steer');
    const lastSend = calls.findLast((c) => c.channel === 'chat:send');
    assert.equal(lastSend.payload.workMode, 'plan');
    assert.equal(lastSend.payload.steer, true);

    const selectModel = await fetch(`${baseUrl}/api/session/${created.data.id}/model`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: { providerID: myLocal.providerID, id: myLocal.id } }),
    });
    assert.equal(selectModel.status, 204);
    assert.equal(calls.findLast((call) => call.channel === 'composer-state:save').payload.model, 'local:gpt-5');

    // Permissions & Forms
    approvals.set('apr-1', {
      type: 'permission-request',
      conversationId: 'conv-1',
      approvalId: 'apr-1',
      toolName: 'run_in_terminal',
      invocationSummary: 'Run bun test',
      workspacePath: tempProject,
      input: { command: 'bun test' },
    });
    const permList = await (await fetch(`${baseUrl}/api/session/conv-1/permission`, {
      headers: { Authorization: BASIC_HEADER },
    })).json();
    assert.equal(permList.data.length, 1);
    assert.equal(permList.data[0].id, 'apr-1');

    const permReply = await fetch(`${baseUrl}/api/session/conv-1/permission/apr-1/reply`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'always' }),
    });
    assert.equal(permReply.status, 204);
    assert.equal(calls.findLast((c) => c.channel === 'chat:resolve-approval').payload.decision, 'allow_all');

    questions.set('q-1', {
      type: 'question-request',
      conversationId: 'conv-1',
      questionId: 'q-1',
      questions: [
        { type: 'single_choice', question: 'Pick mode', options: ['Fast', 'Safe'] },
        { type: 'multiple_choice', question: 'Targets', options: ['A', 'B'] },
      ],
    });
    const formList = await (await fetch(`${baseUrl}/api/session/conv-1/form`, {
      headers: { Authorization: BASIC_HEADER },
    })).json();
    assert.equal(formList.data.length, 1);
    assert.equal(formList.data[0].fields.length, 2);
    assert.equal(formList.data[0].fields[1].type, 'multiselect');

    const formReply = await fetch(`${baseUrl}/api/session/conv-1/form/q-1/reply`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer: { q_0: 'Safe', q_1: ['A', 'B'] } }),
    });
    assert.equal(formReply.status, 204);
    assert.deepEqual(calls.findLast((c) => c.channel === 'chat:answer-question').payload.answers, [
      { question: 'Pick mode', answer: 'Safe' },
      { question: 'Targets', answer: ['A', 'B'] },
    ]);

    // Filesystem endpoints
    const fsList = await (await fetch(`${baseUrl}/api/fs/list?location[directory]=${encodeURIComponent(tempProject)}`, {
      headers: { Authorization: BASIC_HEADER },
    })).json();
    assert.ok(fsList.data.some((entry) => entry.path === 'hello.txt' && entry.type === 'file'));
    const fsRead = await fetch(`${baseUrl}/api/fs/read/hello.txt?location[directory]=${encodeURIComponent(tempProject)}`, {
      headers: { Authorization: BASIC_HEADER },
    });
    assert.equal(fsRead.status, 200);
    assert.equal(await fsRead.text(), 'hello from avi\n');

    // Unsupported PTY returns 501 PtyFeatureUnsupportedError
    const ptyCreate = await fetch(`${baseUrl}/api/pty`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(ptyCreate.status, 501);
    assert.equal((await ptyCreate.json())._tag, 'PtyFeatureUnsupportedError');

    console.log('5. Direct SSE /api/event streaming + live Avi event projection');
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/event`, {
      headers: { Authorization: BASIC_HEADER },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const received = [];
    let buffer = '';
    const pump = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
            if (dataLine) received.push(JSON.parse(dataLine.slice(5).trim()));
          }
        }
      } catch {}
    })();

    await waitFor(() => received.some((e) => e.type === 'server.connected'), 'server.connected SSE event');

    const { interactionMethods } = await import('../src/main/chat/interactions.js');
    const pendingQuestion = {
      conversationId: 'conv-1',
      questions: [{ type: 'free_text', question: 'Next step?' }],
      finish() {},
    };
    questions.set('q-local', pendingQuestion);
    emitChat({ type: 'question-request', questionId: 'q-local', ...pendingQuestion });
    const forms = await fetch(`${baseUrl}/api/form`, { headers: { Authorization: BASIC_HEADER } });
    assert.equal((await forms.json()).data[0].metadata.kind, 'question');
    interactionMethods.answerQuestion.call({
      pendingQuestions: questions,
      emit: (conversationId, event) => emitChat({ conversationId, ...event }),
    }, {
      questionId: 'q-local',
      answers: [{ question: 'Next step?', answer: 'Test' }],
    });
    await waitFor(() => received.some((event) => event.type === 'form.replied'), 'local answer over SSE');
    const notices = received.filter((event) => event.data?.id === 'q-local');
    assert.deepEqual(notices.map((event) => event.type), ['form.created', 'form.replied']);
    assert.equal(notices[0].data.sessionID, 'conv-1');
    assert.equal(notices[1].data.answer.q_0, 'Test');

    const viewedUrl = `${baseUrl}/api/session/${viewedThread.id}`;
    const sessionTime = async () => (
      await (await fetch(viewedUrl, { headers: { Authorization: BASIC_HEADER } })).json()
    ).data.time;
    const finishViewedThreadTurn = () => insertMessage({
      conversationId: viewedThread.id,
      role: 'assistant',
      status: 'completed',
      content: 'Done',
    });
    const postView = (idle) => fetch(`${viewedUrl}/view`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ idle }),
    });

    const firstTurn = finishViewedThreadTurn();
    const firstIdle = Date.parse(firstTurn.updatedAt);
    assert.equal((await sessionTime()).idle, firstIdle);
    assert.equal((await sessionTime()).viewed, undefined);
    server.markSeen(viewedThread.id);
    const firstViewed = Date.parse(getConversation(viewedThread.id).lastSeenAt);
    assert.ok(firstViewed >= firstIdle);
    await waitFor(
      () => received.some((event) => event.type === 'session.viewed' && event.data.idle === firstIdle),
      'desktop viewed acknowledgement',
    );
    const listed = await (await fetch(`${baseUrl}/api/session`, { headers: { Authorization: BASIC_HEADER } })).json();
    assert.equal(listed.data.find((item) => item.id === viewedThread.id).time.viewed, firstViewed);

    updateMessageContinuations(firstTurn.id, ['Next step']);
    assert.equal((await sessionTime()).idle, firstIdle);

    const secondIdle = Date.parse(finishViewedThreadTurn().updatedAt);
    assert.ok(secondIdle > firstViewed);
    assert.equal((await postView(firstIdle)).status, 204);
    assert.equal((await sessionTime()).viewed, firstViewed);
    assert.deepEqual(seenConversationIds, []);
    assert.equal((await postView(secondIdle)).status, 204);
    assert.equal((await sessionTime()).viewed, secondIdle);
    assert.deepEqual(seenConversationIds, [viewedThread.id]);
    await waitFor(
      () => received.some((event) => event.type === 'session.viewed' && event.data.idle === secondIdle),
      'OpenCode viewed acknowledgement',
    );

    emitChat({ type: 'run-state', conversationId: 'conv-1', running: true });
    emitChat({
      type: 'message',
      conversationId: 'conv-1',
      message: {
        id: 'msg-live-1',
        role: 'assistant',
        model: 'aivax:gpt-5',
        status: 'streaming',
        segments: [{ id: 's1', type: 'content', text: 'Hel', status: 'streaming' }],
        createdAt: new Date().toISOString(),
      },
    });
    emitChat({
      type: 'message',
      conversationId: 'conv-1',
      message: {
        id: 'msg-live-1',
        role: 'assistant',
        model: 'aivax:gpt-5',
        status: 'completed',
        segments: [{ id: 's1', type: 'content', text: 'Hello!', status: 'completed' }],
        createdAt: new Date().toISOString(),
      },
    });
    emitChat({ type: 'run-state', conversationId: 'conv-1', running: false });

    await waitFor(() => received.some((e) => e.type === 'session.idle'), 'session.idle SSE event');
    const deltas = received.filter((e) => e.type === 'session.text.delta').map((e) => e.data.delta);
    assert.deepEqual(deltas, ['Hel', 'lo!']);
    assert.ok(received.some((e) => e.type === 'session.step.started'));
    assert.ok(received.some((e) => e.type === 'session.step.ended'));

    // Regression: post-run continuation updates on completed assistant messages must NOT re-emit session.step.started
    const stepStartsBefore = received.filter((e) => e.type === 'session.step.started').length;
    emitChat({
      type: 'message',
      conversationId: 'conv-1',
      message: {
        id: 'msg-live-1',
        role: 'assistant',
        model: 'aivax:gpt-5',
        status: 'completed',
        segments: [{ id: 's1', type: 'content', text: 'Hello!', status: 'completed' }],
        continuations: ['Follow up?'],
        createdAt: new Date().toISOString(),
      },
    });
    await sleep(30);
    assert.equal(
      received.filter((e) => e.type === 'session.step.started').length,
      stepStartsBefore,
      'post-run continuation update must not emit stray session.step.started',
    );

    // Regression: client-provided msg_* ID is preserved + data:/file:/metadata.attachments produce real size/mime/kind
    const uploadTarget = join(info.paths.tmp, 'upload-test', 'doc.pdf');
    const pdfPayload = Buffer.from('%PDF-1.4\nhello pdf\n', 'utf8');
    const uploadRes = await fetch(
      `${baseUrl}/api/experimental/fs/write?path=${encodeURIComponent(uploadTarget)}&location[directory]=${encodeURIComponent(tempProject)}`,
      {
        method: 'POST',
        headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/octet-stream' },
        body: pdfPayload,
      },
    );
    assert.equal(uploadRes.status, 200);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.data.path, uploadTarget);

    // Path traversal outside paths.tmp is rejected
    const escapeUpload = await fetch(
      `${baseUrl}/api/experimental/fs/write?path=${encodeURIComponent(join(tempProject, 'escape.txt'))}`,
      {
        method: 'POST',
        headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('nope'),
      },
    );
    assert.equal(escapeUpload.status, 403);

    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const videoBytes = Buffer.from('small video fixture');
    const videoPath = join(tempProject, 'clip with spaces.mp4');
    writeFileSync(videoPath, videoBytes);
    const clientMsgId = 'msg_0123456789abABCDEFGHIJKLMN';
    activeRuns.add('conv-1');
    const promptWithAttachmentsRes = await fetch(`${baseUrl}/api/session/conv-1/prompt`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: clientMsgId,
        text: 'Inspect image and pdf',
        delivery: 'queue',
        files: [
          {
            name: 'shot.png',
            mime: 'image/png',
            uri: `data:image/png;base64,${pngBytes.toString('base64')}`,
          },
          { uri: 'data:text/plain,ol%C3%A1', name: 'note.txt' },
          { uri: 'data:audio/wav;base64,UklGRg==', name: 'voice.wav' },
          { uri: pathToFileURL(videoPath).href },
        ],
        metadata: {
          attachments: [{ name: 'doc.pdf', mime: 'application/pdf', path: uploadTarget }],
        },
      }),
    });
    assert.equal(promptWithAttachmentsRes.status, 200);
    const promptEcho = await promptWithAttachmentsRes.json();
    assert.equal(promptEcho.data.id, clientMsgId);
    const expectedFiles = [
      ['shot.png', 'image/png', pngBytes],
      ['note.txt', 'text/plain', Buffer.from('olá')],
      ['voice.wav', 'audio/wav', Buffer.from('RIFF')],
      ['clip with spaces.mp4', 'video/mp4', videoBytes],
      ['doc.pdf', 'application/pdf', pdfPayload],
    ].map(([name, mime, bytes]) => ({ name, mime, source: { type: 'inline' }, data: bytes.toString('base64') }));
    assert.deepEqual(promptEcho.data.payload.files, expectedFiles);

    const lastSendCall = calls.findLast((c) => c.channel === 'chat:send');
    assert.equal(lastSendCall.payload.messageId, clientMsgId);
    assert.deepEqual(lastSendCall.payload.attachments.map(({ kind }) => kind), [
      'image_url', 'text_inline', 'input_audio', 'video_url', 'file',
    ]);
    assert.equal(lastSendCall.payload.attachments[0].size, pngBytes.length);
    assert.equal(lastSendCall.payload.attachments[4].size, pdfPayload.length);

    await waitFor(
      () => received.some((event) => event.type === 'session.inbox.enqueued' && event.data.inboxID === clientMsgId),
      'session.inbox.enqueued with attachments',
    );
    const enqueued = received.find((event) => event.type === 'session.inbox.enqueued' && event.data.inboxID === clientMsgId);
    assert.deepEqual(enqueued.data.item.payload.files, expectedFiles);
    const sessionUrl = `${baseUrl}/api/session/conv-1`;
    const authOptions = { headers: { Authorization: BASIC_HEADER } };
    const inbox = await (await fetch(`${sessionUrl}/inbox`, authOptions)).json();
    assert.deepEqual(inbox.data.find((item) => item.id === clientMsgId).payload.files, expectedFiles);
    const pendingHistory = await (await fetch(`${sessionUrl}/message`, authOptions)).json();
    assert.ok(!pendingHistory.data.some((message) => message.id === clientMsgId));
    assert.equal((await fetch(`${sessionUrl}/message/${clientMsgId}`, authOptions)).status, 404);

    const queuedMessage = messagesByConv.get('conv-1').find((message) => message.id === clientMsgId);
    queuedMessage.status = 'steered';
    emitChat({ type: 'message', conversationId: 'conv-1', message: queuedMessage });
    await waitFor(
      () => received.some((event) => event.type === 'session.inbox.delivery.changed'
        && event.data.inboxID === clientMsgId && event.data.delivery === 'steer'),
      'Avi queue promotion',
    );
    const promotedInbox = await (await fetch(`${sessionUrl}/inbox`, authOptions)).json();
    assert.equal(promotedInbox.data.find((item) => item.id === clientMsgId).delivery, 'steer');

    const coldPending = { ...queuedMessage, id: 'pending-before-connect', status: 'queued' };
    messagesByConv.get('conv-1').push(coldPending);
    const coldInbox = await (await fetch(`${sessionUrl}/inbox`, authOptions)).json();
    assert.equal(coldInbox.data.find((item) => item.id === coldPending.id).delivery, 'queue');
    coldPending.status = 'steered';
    emitChat({ type: 'message', conversationId: 'conv-1', message: coldPending, previousStatus: 'queued' });
    await waitFor(
      () => received.some((event) => event.type === 'session.inbox.delivery.changed'
        && event.data.inboxID === coldPending.id && event.data.delivery === 'steer'),
      'Avi promotion of an item loaded from REST',
    );
    const cancelledPending = { ...coldPending, id: 'pending-cancelled-before-projection' };
    messagesByConv.get('conv-1').push(cancelledPending);
    const inboxBeforeCancellation = await (await fetch(`${sessionUrl}/inbox`, authOptions)).json();
    assert.ok(inboxBeforeCancellation.data.some((item) => item.id === cancelledPending.id));
    messagesByConv.get('conv-1').pop();
    emitChat({ type: 'message-delete', conversationId: 'conv-1', messageId: cancelledPending.id, wasPending: true });
    await waitFor(
      () => received.some((event) => event.type === 'session.inbox.cancelled' && event.data.inboxID === cancelledPending.id),
      'Avi cancellation of an item loaded from REST',
    );

    const deliveredMessage = messagesByConv.get('conv-1').find((message) => message.id === clientMsgId);
    deliveredMessage.status = 'sent';
    emitChat({ type: 'message', conversationId: 'conv-1', message: deliveredMessage });
    activeRuns.delete('conv-1');
    await waitFor(
      () => received.some((event) => event.type === 'session.inbox.delivered' && event.data.inboxID === clientMsgId),
      'session.inbox.delivered with attachments',
    );
    const messageHistory = await (await fetch(`${sessionUrl}/message`, authOptions)).json();
    assert.deepEqual(messageHistory.data.find((message) => message.id === clientMsgId).files, expectedFiles);
    const singleMessage = await (await fetch(`${sessionUrl}/message/${clientMsgId}`, authOptions)).json();
    assert.deepEqual(singleMessage.data.files, expectedFiles);
    const sessionContext = await (await fetch(`${sessionUrl}/context`, authOptions)).json();
    assert.deepEqual(sessionContext.data.find((message) => message.id === clientMsgId).files, expectedFiles);

    const filesWithoutVideo = expectedFiles.filter(({ mime }) => mime !== 'video/mp4');
    truncateSync(videoPath, attachmentContentSizeLimit + 1);
    const oversizedFileHistory = await (await fetch(`${sessionUrl}/message/${clientMsgId}`, authOptions)).json();
    assert.deepEqual(oversizedFileHistory.data.files, filesWithoutVideo);
    rmSync(videoPath);
    const missingFileHistory = await (await fetch(`${sessionUrl}/message/${clientMsgId}`, authOptions)).json();
    assert.deepEqual(missingFileHistory.data.files, filesWithoutVideo);
    rmSync(join(info.paths.tmp, 'upload-test'), { recursive: true, force: true });

    // Regression: async POST /api/session/:id/compact returns immediately and emits started/ended + REST projection
    const compactStartedAt = Date.now();
    const compactRes = await fetch(`${baseUrl}/api/session/conv-1/compact`, {
      method: 'POST',
      headers: { Authorization: BASIC_HEADER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ delivery: 'steer' }),
    });
    assert.equal(compactRes.status, 200);
    const compactBody = await compactRes.json();
    assert.equal(compactBody.data.type, 'compaction');
    assert.ok(Date.now() - compactStartedAt < 250, 'compact endpoint should respond asynchronously');

    await waitFor(
      () => received.some((e) => e.type === 'session.compaction.ended' && e.data.inputID === compactBody.data.id),
      'session.compaction.ended SSE event',
    );
    const compEnded = received.find((e) => e.type === 'session.compaction.ended' && e.data.inputID === compactBody.data.id);
    assert.ok(compEnded.data.text && compEnded.data.text.includes('Summarized session state'));

    const sessionMsgsAfterCompact = await (
      await fetch(`${baseUrl}/api/session/conv-1/message`, { headers: { Authorization: BASIC_HEADER } })
    ).json();
    const compRestMsg = sessionMsgsAfterCompact.data.find((m) => m.type === 'compaction');
    assert.ok(compRestMsg, 'compaction message must be mapped as type=compaction in REST history');
    assert.equal(compRestMsg.status, 'completed');
    assert.ok(compRestMsg.summary.includes('Summarized session state'));

    sseAbort.abort();
    await pump;

    console.log('6. RemoteMcpServer close() -> start() preserves OpenCode SSE chat event subscription');
    await server.close();
    await server.start(0);
    const restartedBaseUrl = `http://127.0.0.1:${server.port}/opencode`;
    const restartSseAbort = new AbortController();
    const restartSseRes = await fetch(`${restartedBaseUrl}/api/event`, {
      headers: { Authorization: BASIC_HEADER },
      signal: restartSseAbort.signal,
    });
    assert.equal(restartSseRes.status, 200);
    const restartReader = restartSseRes.body.getReader();
    const restartDecoder = new TextDecoder();
    const restartReceived = [];
    let restartBuffer = '';
    const restartPump = (async () => {
      try {
        while (true) {
          const { done, value } = await restartReader.read();
          if (done) break;
          restartBuffer += restartDecoder.decode(value, { stream: true });
          let idx;
          while ((idx = restartBuffer.indexOf('\n\n')) >= 0) {
            const block = restartBuffer.slice(0, idx);
            restartBuffer = restartBuffer.slice(idx + 2);
            const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
            if (dataLine) restartReceived.push(JSON.parse(dataLine.slice(5).trim()));
          }
        }
      } catch {}
    })();

    await waitFor(() => restartReceived.some((e) => e.type === 'server.connected'), 'restarted server.connected SSE event');
    emitChat({ type: 'run-state', conversationId: 'conv-1', running: true });
    await waitFor(
      () => restartReceived.some((e) => e.type === 'session.execution.started'),
      'post-restart session.execution.started SSE event',
    );
    restartSseAbort.abort();
    await restartPump;
  } finally {
    await server.close();
  }
  console.log('OpenCode transport tests passed.');
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  closeDatabase();
  rmSync(profile, { recursive: true, force: true });
}
process.exit(failure ? 1 : 0);
