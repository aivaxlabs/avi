import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testProfile = mkdtempSync(join(tmpdir(), 'avi-aivax-test-'));
const resolvedProfile = resolve(testProfile);
assert.ok(resolvedProfile.startsWith(resolve(tmpdir())));
process.env.USERPROFILE = resolvedProfile;

const {
  AIVAX_LONG_INFERENCE_BASE_URL,
  authorizeAivax,
  importAivaxDocuments,
  listAivaxSubscriptionModels,
  lookupAivaxModel,
  requestAivax,
  summarizeWithAivax,
} = await import('../src/main/aivax-client.js');
const { aivaxProviderType } = await import('../src/providers/aivax.js');
const { CLIENT_TOOLS } = await import('../src/main/client-tools.js');
const { closeDatabase, getRemoteSettings } = await import('../src/main/database.js');

const originalFetch = globalThis.fetch;
const requests = [];
const materializedAttachmentPaths = [];
let response = null;

globalThis.fetch = async (url, options) => {
  requests.push({ url: String(url), options });
  return typeof response === 'function' ? response(String(url), options) : response;
};

const reply = (value, { status = 200, statusText = 'OK' } = {}) => {
  response = new Response(value === null ? '' : JSON.stringify(value), { status, statusText });
};

try {
  reply({ message: null, data: { authorizationUrl: 'https://console.aivax.net/oauth/authorize?tnonce=abc', expiresIn: 3600 } });
  const callbackRequest = (address, query) => {
    const callbackUrl = new URL(address);
    for (const [key, value] of Object.entries(query)) callbackUrl.searchParams.set(key, value);
    return originalFetch(callbackUrl);
  };
  let opened = null;
  const accessToken = await authorizeAivax({
    openExternal: async (url) => {
      opened = url;
      const { returnUrl } = JSON.parse(requests[0].options.body);
      const wrongState = await callbackRequest(returnUrl, { state: 'wrong', access_token: 'stolen' });
      assert.equal(wrongState.status, 404);
      const approved = await callbackRequest(returnUrl, { access_token: 'sk-aiv-apk-test', expires_in: '604800' });
      assert.equal(approved.status, 200);
    },
  });
  assert.equal(accessToken, 'sk-aiv-apk-test');
  assert.equal(opened, 'https://console.aivax.net/oauth/authorize?tnonce=abc');
  assert.equal(requests[0].url, 'https://inference.aivax.net/api/v1/auth/oauth');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.Authorization, undefined);
  const oauthRequest = JSON.parse(requests[0].options.body);
  assert.equal(oauthRequest.clientName, 'Avi Desktop');
  assert.ok(oauthRequest.permissions.includes('WebUtilities'));
  assert.ok(oauthRequest.permissions.includes('InferenceText'));
  assert.ok(!oauthRequest.permissions.includes('ManagementKeys'));
  assert.match(oauthRequest.returnUrl, /^http:\/\/127\.0\.0\.1:\d+\/aivax\/oauth\/callback\?state=[0-9a-f]{48}$/);

  requests.length = 0;
  reply({ message: null, data: { authorizationUrl: 'https://console.aivax.net/oauth/authorize?tnonce=def', expiresIn: 3600 } });
  await assert.rejects(
    authorizeAivax({
      openExternal: async () => {
        const { returnUrl } = JSON.parse(requests[0].options.body);
        await callbackRequest(returnUrl, { error: 'access_denied' });
      },
    }),
    /authorization was denied/,
  );

  requests.length = 0;
  reply({ message: null, data: { authorizationUrl: 'https://console.aivax.net/oauth/authorize?tnonce=ghi', expiresIn: 3600 } });
  const authorization = new AbortController();
  await assert.rejects(
    authorizeAivax({ openExternal: async () => authorization.abort(), signal: authorization.signal }),
    /authorization was canceled/,
  );
  requests.length = 0;

  reply({
    message: null,
    data: [{
      provider: '@openai',
      models: [{
        name: '@openai/gpt-5.6-sol',
        description: 'GPT-5.6 Sol is a flagship model.',
        modelInformation: { reasoningEfforts: ['max', 'high', 'low'] },
        capabilities: ['ImageInput', 'Thinking', 'FileInput'],
        providers: [
          { isDisabled: false, technicalInfo: { contextWindow: 1_100_000, maxOutputTokens: null } },
          { isDisabled: false, technicalInfo: { contextWindow: 1_050_000, maxOutputTokens: 128_000 } },
          { isDisabled: true, technicalInfo: { contextWindow: 8_000, maxOutputTokens: 1_000 } },
        ],
      }],
    }],
  });
  assert.deepEqual(await lookupAivaxModel('gpt-5.6 sol'), {
    id: '@openai/gpt-5.6-sol',
    name: 'GPT-5.6 Sol',
    context: { input: 922_000, output: 128_000 },
    capabilities: { images: true, video: false, audio: false, pdfFiles: true },
    reasoning: ['low', 'high', 'max'],
  });
  assert.equal(requests[0].url, 'https://inference.aivax.net/api/v1/information/models.json?name=gpt-5.6%20sol');
  assert.equal(requests[0].options.headers.Authorization, undefined);

  reply({ message: null, data: [] });
  assert.equal(await lookupAivaxModel('unknown-model'), null);
  requests.length = 0;

  assert.equal(aivaxProviderType.descriptor.creatable, false);
  assert.equal(aivaxProviderType.getState().removable, true);
  assert.throws(() => aivaxProviderType.request({ provider: { id: 'aivax' } }), /Connect an AIVAX account/);
  assert.throws(() => aivaxProviderType.refresh({ provider: { id: 'copy' } }), /cannot be added manually/);
  aivaxProviderType.remove();
  assert.equal(requests.length, 0);

  const routingBody = (routingMode) => aivaxProviderType.createBody({
    provider: { id: 'aivax' },
    model: {
      id: 'aivax:luna',
      modelId: '@openai/gpt-6-luna',
      interface: 'aivax',
      reasoning: [],
      context: {},
      routingMode,
    },
    messages: [{ role: 'user', content: 'Hello' }],
    reasoningEffort: null,
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
  });
  assert.deepEqual((await routingBody('Cheapest')).routing_options, { preset: 'Cheapest' });
  assert.equal(Object.hasOwn(await routingBody(''), 'routing_options'), false);
  assert.equal(Object.hasOwn(await routingBody(''), 'max_completion_tokens'), false);

  const subscriptionLimits = [
    ['glm-5.3', 131_072, 131_072, [], 'GLM 5.3', 'GLM-5.3 is a reasoning model.'],
    ['deepseek-v4.1-flash-1017', 393_216, 262_144, []],
    ['kimi-k3.1-pro', 1_048_576, 262_144, []],
    ['minimax-m3.1-flash', 524_288, 262_144, []],
    ['grok-4.7', null, 262_144, []],
    ['pareto-high', 131_072, 131_072, ['ModelRouter'], 'Pareto Router (High)'],
  ];
  response = (url) => new Response(JSON.stringify({
    data: url.endsWith('/balance')
      ? { planLimits: { includesSubscriptionModels: true } }
      : [{
        models: subscriptionLimits.map(([slug, nativeMaxOutputTokens, maxOutputTokens, capabilities, displayName, description]) => ({
          name: `@aivax-subscription/${slug}`,
          displayName,
          description,
          flags: { isSubscription: true },
          capabilities,
          providers: [{ technicalInfo: { contextWindow: 500_000 + maxOutputTokens, maxOutputTokens, nativeMaxOutputTokens } }],
        })),
      }],
  }));
  const subscriptionModels = await listAivaxSubscriptionModels();
  for (const [slug, , maxOutputTokens, capabilities, displayName] of subscriptionLimits) {
    const modelId = `@aivax-subscription/${slug}`;
    const model = subscriptionModels.find(({ id }) => id === modelId);
    assert.equal(model?.name, displayName ?? slug, slug);
    const output = capabilities.includes('ModelRouter') ? null : maxOutputTokens;
    assert.deepEqual(model?.context, { input: 500_000, output }, slug);
    const body = await aivaxProviderType.createBody({
      provider: { id: 'aivax' },
      model: { ...model, modelId },
      messages: [{ role: 'user', content: 'Hello' }],
      tools: [],
      toolHistory: [],
      invocationContext: { auxiliary: true },
    });
    assert.equal(body.model, modelId);
    assert.equal(body.max_completion_tokens, output ?? undefined, slug);
    assert.equal(Object.hasOwn(body, 'max_output_tokens'), false);
  }

  reply({ message: null, data: { balance: 999, usage24h: 0, plan: 'Max' } });
  const balance = await requestAivax('/api/v1/information/balance', {
    accessToken: 'test-access-token',
    responseType: 'object',
  });
  assert.deepEqual(balance, { balance: 999, usage24h: 0, plan: 'Max' });
  assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer test-access-token');

  reply({ message: null, data: { resultText: 'Long inference result.' } });
  assert.deepEqual(await requestAivax('/api/v1/generations/teach-skill', {
    accessToken: 'test-access-token',
    baseUrl: AIVAX_LONG_INFERENCE_BASE_URL,
    body: { videos: [] },
    responseType: 'object',
  }), { resultText: 'Long inference result.' });
  assert.equal(
    requests.at(-1).url,
    'https://direct.inference.aivax.net/api/v1/generations/teach-skill',
  );

  reply({ message: null, data: ['  Fix login redirect  '] });
  assert.equal(await summarizeWithAivax('Chat transcript', 'Title it.', {
    accessToken: 'test-access-token',
  }), 'Fix login redirect');
  assert.equal(requests.at(-1).url, 'https://direct.inference.aivax.net/api/v1/generations/summarize');
  assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer test-access-token');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    instructions: 'Title it.',
    documents: [{ type: 'text', text: 'Chat transcript' }],
  });
  reply({ message: null, data: [''] });
  await assert.rejects(summarizeWithAivax('Chat transcript', 'Title it.', {
    accessToken: 'test-access-token',
  }), /empty summary/);

  const collectionsPayload = [{
    id: 'collection-id',
    name: 'Memory',
    documentCount: { totalDocuments: 4 },
  }];
  reply({ message: null, data: collectionsPayload });
  assert.deepEqual(await requestAivax('/api/v1/collections', {
    accessToken: 'test-access-token',
    responseType: 'array',
  }), collectionsPayload);

  reply({ message: null, data: collectionsPayload });
  assert.deepEqual(await requestAivax('/api/v1/generations/descriptions', {
    accessToken: 'test-access-token',
    includeResponseEnvelope: true,
    responseType: 'array',
  }), { message: null, data: collectionsPayload });

  const queryPayload = [{
    documentId: 'document-id',
    documentName: 'memory.md',
    documentContent: 'Stored memory',
    score: 0.8,
    metadata: {},
  }];
  reply({ message: null, data: queryPayload });
  assert.deepEqual(await requestAivax('/api/v1/query', {
    accessToken: 'test-access-token',
    body: {
      terms: ['memory'],
      collections: ['collection-id'],
      top: 20,
      includeReferences: false,
      reranker: 'rrf',
      minScore: 0.2,
    },
    responseType: 'array',
  }), queryPayload);
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    terms: ['memory'],
    collections: ['collection-id'],
    top: 20,
    includeReferences: false,
    reranker: 'rrf',
    minScore: 0.2,
  });

  const sockets = [];
  class FakeImportSocket {
    constructor(url, options) {
      this.url = String(url);
      this.options = options;
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.sent = [];
      this.listeners = new Map();
      sockets.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit('open');
      });
    }

    on(event, listener) {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push(listener);
      this.listeners.set(event, listeners);
      return this;
    }

    once(event, listener) {
      const wrapped = (...args) => {
        this.listeners.set(event, (this.listeners.get(event) ?? []).filter((item) => item !== wrapped));
        listener(...args);
      };
      return this.on(event, wrapped);
    }

    emit(event, ...args) {
      for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
    }

    send(data) {
      this.sent.push(String(data));
      if (String(data).includes('END')) {
        queueMicrotask(() => this.emit('message', JSON.stringify({
          type: 'completed',
          received: 1,
          updated: 1,
          skipped: 0,
          removed: 2,
        })));
      }
    }

    close() {
      this.readyState = 3;
    }

    terminate() {
      this.close();
    }
  }
  const indexed = await importAivaxDocuments('collection/id', [{
    docid: 'avi-thread:thread-id:user-id',
    text: 'Title: Thread\nUser: Hello\nAssistant: Hi',
    __meta: { threadId: 'thread-id' },
  }], { accessToken: 'test-access-token', WebSocket: FakeImportSocket });
  assert.deepEqual(indexed, { received: 1, updated: 1, skipped: 0, removed: 2 });
  assert.equal(sockets[0].url, 'wss://inference.aivax.net/api/v2/collections/collection%2Fid/documents/index-jsonl?insert-mode=sync');
  assert.equal(sockets[0].options.headers.Authorization, 'Bearer test-access-token');
  const lines = sockets.flatMap((socket) => socket.sent).join('').trim().split('\n');
  assert.deepEqual(JSON.parse(lines[0]), {
    docId: 'avi-thread:thread-id:user-id',
    text: 'Title: Thread\nUser: Hello\nAssistant: Hi',
    __meta: { threadId: 'thread-id' },
  });
  assert.equal(lines.at(-1), 'END');

  for (const [path, payload] of [
    ['/api/v1/collections', { collectionId: 'collection-id' }],
    ['/api/v1/collections/collection-id/documents', { documentId: 'document-id', state: 'Created' }],
    ['/api/v1/web/fetch', { results: [{ index: 0, extractedText: 'Text', processingUnits: 1, error: null }] }],
    ['/api/v1/web/search', { results: [{ url: 'https://example.com', title: 'Example', text: 'Text' }] }],
  ]) {
    reply({ message: null, data: payload });
    assert.deepEqual(await requestAivax(path, {
      accessToken: 'test-access-token',
      body: {},
      responseType: 'object',
    }), payload);
  }

  reply({ message: null, data: { not: 'an array' } });
  await assert.rejects(
    requestAivax('/api/v1/collections', {
      accessToken: 'test-access-token',
      responseType: 'array',
    }),
    /expected an array/,
  );

  reply({ message: null, data: [] });
  await assert.rejects(
    requestAivax('/api/v1/information/balance', {
      accessToken: 'test-access-token',
      responseType: 'object',
    }),
    /expected an object/,
  );

  const getChatAttachments = CLIENT_TOOLS.find((tool) => tool.name === 'get_chat_attachments');
  assert.ok(getChatAttachments);
  assert.match(getChatAttachments.description, /images, audio, and videos attached by the user/);
  assert.match(getChatAttachments.description, /temporary storage/);
  const existingImagePath = join(resolvedProfile, 'existing.png');
  writeFileSync(existingImagePath, Buffer.from('existing-image'));
  const chatAttachments = await getChatAttachments.execute({}, {
    userAttachments: [
      {
        id: 'existing-image',
        kind: 'image_url',
        name: 'existing.png',
        mime: 'image/png',
        path: existingImagePath,
        dataUrl: 'data:image/png;base64,aWdub3JlZA==',
      },
      {
        id: 'inference-image',
        kind: 'image_url',
        name: 'inference.png',
        mime: 'image/png',
        dataUrl: 'data:image/png;base64,aW5mZXJlbmNlLWltYWdl',
      },
      {
        id: 'inference-audio',
        kind: 'input_audio',
        name: 'inference.mp3',
        mime: 'audio/mpeg',
        base64: Buffer.from('inference-audio').toString('base64'),
      },
      {
        id: 'inference-video',
        kind: 'video_url',
        name: 'inference.mp4',
        mime: 'video/mp4',
        dataUrl: 'data:video/mp4;base64,aW5mZXJlbmNlLXZpZGVv',
      },
      {
        id: 'ignored-pdf',
        kind: 'file',
        name: 'ignored.pdf',
        mime: 'application/pdf',
        dataUrl: 'data:application/pdf;base64,cGRm',
      },
    ],
  });
  assert.equal(chatAttachments.attachments.length, 4);
  assert.deepEqual(chatAttachments.attachments[0], {
    attachmentIndex: 0,
    name: 'existing.png',
    kind: 'image_url',
    mime: 'image/png',
    path: existingImagePath,
    temporary: false,
    materialized: false,
  });
  const materializedAttachments = chatAttachments.attachments.slice(1);
  assert.deepEqual(materializedAttachments.map(({ attachmentIndex, name }) => ({ attachmentIndex, name })), [
    { attachmentIndex: 1, name: 'inference.png' },
    { attachmentIndex: 2, name: 'inference.mp3' },
    { attachmentIndex: 3, name: 'inference.mp4' },
  ]);
  assert.ok(materializedAttachments.every(({ path, temporary, materialized }) => (
    path.startsWith(resolve(tmpdir(), '.avi', 'chat-attachments'))
    && temporary
    && materialized
  )));
  materializedAttachmentPaths.push(...materializedAttachments.map(({ path }) => path));
  assert.equal(readFileSync(materializedAttachments[0].path, 'utf8'), 'inference-image');
  assert.equal(readFileSync(materializedAttachments[1].path, 'utf8'), 'inference-audio');
  assert.equal(readFileSync(materializedAttachments[2].path, 'utf8'), 'inference-video');

  const readMediaFile = CLIENT_TOOLS.find((tool) => tool.name === 'read_media_file');
  assert.ok(readMediaFile);
  assert.match(readMediaFile.description, /images, videos, audio, and PDFs/);
  assert.match(readMediaFile.description, /AIVAX Media Descriptions converts unsupported media to text/);
  assert.deepEqual(readMediaFile.inputSchema.properties.read_mode.enum, ['native', 'fast', 'high-quality']);
  const mediaFixtures = [
    ['pixel.png', Buffer.from('image'), 'image_url'],
    ['clip.mp4', Buffer.from('video'), 'video_url'],
    ['sound.wav', Buffer.from('audio'), 'input_audio'],
    ['document.pdf', Buffer.from('pdf'), 'file'],
  ].map(([name, contents, type]) => {
    const path = join(resolvedProfile, name);
    writeFileSync(path, contents);
    return { path, contents, type };
  });
  await assert.rejects(
    readMediaFile.execute({ path: mediaFixtures[0].path }, {
      capabilities: { images: true },
      mediaSizeLimit: 2,
    }),
    /exceeds the .* MB media size limit/,
  );
  assert.equal(await readMediaFile.execute({ path: mediaFixtures[0].path }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: { images: true },
    mediaSizeLimit: 2,
    requestAivax: async (_path, { body }) => {
      assert.equal(body.input[0].image_url.url, `data:image/png;base64,${mediaFixtures[0].contents.toString('base64')}`);
      return { data: [{ textContent: 'Described oversized image.' }] };
    },
  }), JSON.stringify({ textContent: 'Described oversized image.' }));
  const mediaRequests = [];
  for (const fixture of mediaFixtures) {
    assert.equal(await readMediaFile.execute({ path: fixture.path, extractionGuidance: 'Focus on visible text.' }, {
      aivax: { connected: true, mediaDescriptionsEnabled: true },
      capabilities: { images: false, audio: false, pdfFiles: false },
      requestAivax: async (path, options) => {
        mediaRequests.push({ path, options });
        return { data: [{ textContent: `Resolved ${options.body.input[0].type}` }] };
      },
      signal: new AbortController().signal,
    }), JSON.stringify({ textContent: `Resolved ${fixture.type}` }));
    const request = mediaRequests.at(-1);
    assert.equal(request.path, '/api/v1/generations/descriptions');
    assert.equal(request.options.includeResponseEnvelope, true);
    assert.equal(request.options.responseType, 'array');
    assert.equal(request.options.body.extractionGuidance, 'Focus on visible text.');
    assert.equal(request.options.body.options, undefined);
    const input = request.options.body.input[0];
    assert.equal(input.type, fixture.type);
    if (fixture.type === 'input_audio') {
      assert.equal(input.input_audio.format, 'wav');
      assert.equal(input.input_audio.data, fixture.contents.toString('base64'));
    }
    if (fixture.type === 'file') {
      assert.equal(input.file.filename, 'document.pdf');
      assert.match(input.file.file_data, /^data:application\/pdf;base64,/);
    }
  }
  assert.equal(await readMediaFile.execute({ path: mediaFixtures[1].path }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: { images: false, audio: false, pdfFiles: false },
    requestAivax: async (path, options) => {
      mediaRequests.push({ path, options });
      return {
        data: [{ textContent: 'First video segment.' }],
      };
    },
  }), JSON.stringify({ textContent: 'First video segment.' }));
  assert.equal(mediaRequests.at(-1).options.body.extractionGuidance, undefined);

  const mediaRequestCount = mediaRequests.length;
  await assert.rejects(
    readMediaFile.execute({ path: mediaFixtures[0].path }, {
      aivax: { connected: true, mediaDescriptionsEnabled: false },
      capabilities: { images: false, audio: false, pdfFiles: false },
      requestAivax: async () => {
        throw new Error('The disabled fallback must not call AIVAX.');
      },
    }),
    /cannot read this media type/,
  );
  assert.equal(mediaRequests.length, mediaRequestCount);

  assert.equal(await readMediaFile.execute({ path: mediaFixtures[0].path }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: { images: false, audio: false, pdfFiles: false },
    requestAivax: async () => ({ data: [{ type: 'invalid', textContent: null }] }),
  }), JSON.stringify({ type: 'invalid', textContent: null }));

  const directResult = await readMediaFile.execute({
    path: mediaFixtures[0].path,
    extractionGuidance: 'Focus on visible text.',
  }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: { images: true, audio: false, pdfFiles: false },
    requestAivax: async () => {
      throw new Error('The direct model path must not call AIVAX.');
    },
  });
  assert.equal(directResult.mediaContent[0].type, 'image_url');
  assert.equal(directResult.mediaContent[0].image_url.url, `data:image/png;base64,${mediaFixtures[0].contents.toString('base64')}`);

  const engineFields = {
    image_url: 'imageEngine',
    video_url: 'videoEngine',
    input_audio: 'audioEngine',
    file: 'fileEngine',
  };
  const fastEngines = {
    image_url: 'InferenceLow',
    video_url: 'InferenceLow',
    input_audio: 'Stt',
    file: 'Ocr',
  };
  for (const fixture of mediaFixtures) {
    for (const [readMode, engine] of [['fast', fastEngines[fixture.type]], ['high-quality', 'InferenceHigh']]) {
      const result = await readMediaFile.execute({
        path: fixture.path,
        read_mode: readMode,
        extractionGuidance: '  Find details.  ',
      }, {
        aivax: { connected: true, mediaDescriptionsEnabled: true },
        capabilities: { images: true, video: true, audio: true, pdfFiles: true },
        requestAivax: async (_path, { body }) => {
          assert.deepEqual(body.options, { [engineFields[fixture.type]]: engine });
          assert.equal(body.extractionGuidance, 'Find details.');
          assert.equal(body.input[0].type, fixture.type);
          const content = body.input[0].image_url?.url
            ?? body.input[0].video_url?.url
            ?? body.input[0].input_audio?.data
            ?? body.input[0].file?.file_data;
          assert.ok(content.endsWith(fixture.contents.toString('base64')));
          return { data: [{ textContent: 'Description' }] };
        },
      });
      assert.equal(result, JSON.stringify({ textContent: 'Description' }));
    }
  }
  for (const aivax of [
    { connected: false, mediaDescriptionsEnabled: true },
    { connected: true, mediaDescriptionsEnabled: false },
  ]) {
    for (const readMode of ['fast', 'high-quality']) {
      await assert.rejects(readMediaFile.execute({ path: mediaFixtures[0].path, read_mode: readMode }, {
        aivax,
        capabilities: { images: true },
        requestAivax: async () => { throw new Error('Disabled description must not be requested.'); },
      }), /requires a connected account and must be enabled/);
    }
  }
  const nativeResult = await readMediaFile.execute({ path: mediaFixtures[0].path, read_mode: 'native' }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: { images: true },
    requestAivax: async () => { throw new Error('Native mode must not call AIVAX.'); },
  });
  assert.equal(nativeResult.mediaContent[0].type, 'image_url');
  await assert.rejects(readMediaFile.execute({ path: mediaFixtures[0].path, read_mode: 'native' }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: {},
    requestAivax: async () => { throw new Error('Native mode must not fall back to AIVAX.'); },
  }), /cannot read this media type/);
  await assert.rejects(readMediaFile.execute({ path: mediaFixtures[0].path, read_mode: 'invalid' }, {}), /read_mode must be/);
  const largeMediaPath = join(resolvedProfile, 'large.png');
  writeFileSync(largeMediaPath, '');
  truncateSync(largeMediaPath, 20 * 1024 * 1024 + 1);
  await assert.rejects(readMediaFile.execute({ path: largeMediaPath, read_mode: 'fast' }, {
    aivax: { connected: true, mediaDescriptionsEnabled: true },
    capabilities: { images: true },
    mediaSizeLimit: null,
    requestAivax: async () => { throw new Error('Oversized media must not be requested.'); },
  }), /exceeds the 20 MB AIVAX Media Descriptions limit/);

  const teachSkill = CLIENT_TOOLS.find((tool) => tool.name === 'aivax_teach_skill');
  assert.ok(teachSkill);
  assert.deepEqual(teachSkill.inputSchema.required, ['attachmentIndex']);
  let unauthenticatedRequestCalled = false;
  await assert.rejects(
    teachSkill.execute({ attachmentIndex: 0 }, {
      aivax: { connected: false },
      requestAivax: async () => {
        unauthenticatedRequestCalled = true;
      },
      userAttachments: [{ kind: 'video_url', mime: 'video/mp4', path: mediaFixtures[1].path }],
    }),
    /AIVAX is not authenticated.*user must connect an AIVAX account in Settings/,
  );
  assert.equal(unauthenticatedRequestCalled, false);

  const taughtSkill = await teachSkill.execute({ attachmentIndex: 0 }, {
    aivax: { connected: true },
    requestAivax: async (path, options) => {
      assert.equal(path, '/api/v1/generations/teach-skill');
      assert.equal(options.baseUrl, AIVAX_LONG_INFERENCE_BASE_URL);
      assert.equal(options.responseType, 'object');
      assert.equal(options.signal.aborted, false);
      assert.equal(options.body.videos.length, 1);
      assert.equal(options.body.videos[0].type, 'video_url');
      assert.equal(
        options.body.videos[0].video_url.url,
        `data:video/mp4;base64,${mediaFixtures[1].contents.toString('base64')}`,
      );
      return {
        resultText: '---\nname: example-skill\ndescription: Example skill.\n---\n# Example',
        usage: { processedUnits: 5 },
      };
    },
    signal: new AbortController().signal,
    userAttachments: [{
      kind: 'video_url',
      mime: 'video/mp4',
      path: mediaFixtures[1].path,
    }],
  });
  assert.deepEqual(taughtSkill, {
    resultText: '---\nname: example-skill\ndescription: Example skill.\n---\n# Example',
    usage: { processedUnits: 5 },
  });
  await assert.rejects(
    teachSkill.execute({ attachmentIndex: 0 }, {
      aivax: { connected: true },
      userAttachments: [{ kind: 'image_url', mime: 'image/png', path: mediaFixtures[0].path }],
    }),
    /requires a video attachment/,
  );
  await assert.rejects(
    teachSkill.execute({ attachmentIndex: 1 }, {
      aivax: { connected: true },
      userAttachments: [{ kind: 'video_url', mime: 'video/mp4', path: mediaFixtures[1].path }],
    }),
    /selected chat attachment is not available/,
  );
  await assert.rejects(
    teachSkill.execute({ attachmentIndex: 0 }, {
      aivax: { connected: true },
      requestAivax: async () => ({ resultText: '' }),
      userAttachments: [{ kind: 'video_url', mime: 'video/mp4', path: mediaFixtures[1].path }],
    }),
    /returned no skill instructions/,
  );

  const memorySearch = CLIENT_TOOLS.find((tool) => tool.name === 'memory_search');
  assert.deepEqual(memorySearch.inputSchema.properties.detailed.enum, ['off', 'on']);
  assert.equal(memorySearch.inputSchema.properties.detailed.default, 'off');
  const memorySearchResult = {
    rank: 1,
    document: {
      id: 'document-id',
      collectionId: 'collection-id',
      name: 'decisao-de-arquitetura',
      content: 'Stored memory',
      metadata: { thread_role: 'orchestrator' },
      createdAt: '2026-10-01T10:00:00',
      updatedAt: '2026-10-02T11:00:00',
    },
    scores: { similarity: 0.7, rerank: 0.8, final: 0.8 },
    references: [{ id: 'reference-id', content: 'Referenced memory' }],
  };
  reply({
    message: null,
    data: { results: [memorySearchResult], page: { cursor: null, hasMore: false, candidates: 1 }, reranker: 'rrf', summary: null },
  });
  assert.deepEqual(JSON.parse(await memorySearch.execute({
    search_terms: ['architecture'],
    filter: 'metadata.thread_role = "orchestrator"',
    detailed: 'on',
  }, {
    aivax: { memoryCollectionId: 'collection-id' },
    signal: new AbortController().signal,
  })), [{
    id: 'document-id',
    name: 'decisao-de-arquitetura',
    createdAt: '2026-10-01T10:00:00',
    updatedAt: '2026-10-02T11:00:00',
    score: 0.8,
    metadata: { thread_role: 'orchestrator' },
    content: 'Stored memory',
  }]);
  assert.equal(requests.at(-1).url, 'https://inference.aivax.net/api/v2/query');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    terms: ['architecture'],
    collections: ['collection-id'],
    limit: 20,
    include: ['content', 'metadata'],
    includeSummary: false,
    reranker: 'rrf',
    minScore: 0.2,
    filter: 'metadata.thread_role = "orchestrator"',
  });
  reply({
    message: null,
    data: { results: [memorySearchResult], page: { cursor: null, hasMore: false, candidates: 1 }, reranker: 'rrf', summary: 'Architecture summary.' },
  });
  assert.equal(await memorySearch.execute({ search_terms: ['architecture'] }, {
    aivax: { memoryCollectionId: 'collection-id' },
    signal: new AbortController().signal,
  }), [
    'Memory results:',
    'summary:',
    'Architecture summary.',
    'title: decisao-de-arquitetura\nreferences:\nReferenced memory',
  ].join('\n'));
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    terms: ['architecture'],
    collections: ['collection-id'],
    limit: 50,
    include: ['content', 'metadata', 'references'],
    includeSummary: true,
    reranker: 'rrf',
    minScore: 0.2,
  });
  reply({ message: null, data: { results: [], page: { cursor: null, hasMore: false, candidates: 0 }, reranker: 'rrf', summary: null } });
  assert.equal(await memorySearch.execute({ search_terms: ['nothing'], detailed: 'on' }, {
    aivax: { memoryCollectionId: 'collection-id' },
    signal: new AbortController().signal,
  }), '[]');
  reply({ message: null, data: { results: [], page: { cursor: null, hasMore: false, candidates: 0 }, reranker: 'rrf', summary: null } });
  assert.equal(await memorySearch.execute({ search_terms: ['nothing'] }, {
    aivax: { memoryCollectionId: 'collection-id' },
    signal: new AbortController().signal,
  }), 'No memory results found.');

  const fileSearch = CLIENT_TOOLS.find((tool) => tool.name === 'file_search');
  assert.equal(fileSearch.forcedTruncationLength, 1_500);
  const semanticFile = join(testProfile, 'semantic-app.js');
  writeFileSync(semanticFile, 'export const answer = 42;\n');
  reply({
    message: null,
    data: {
      results: [{
        rank: 1,
        document: {
          id: 'chunk-id',
          collectionId: 'collection-id',
          name: 'semantic-app.js',
          metadata: { real_path: semanticFile, source_line_start: 4, source_line_end: 9 },
        },
        scores: { similarity: 0.4, rerank: 0.5, final: 0.5 },
      }],
      page: { cursor: null, hasMore: false, candidates: 1 },
      reranker: 'rrf',
      summary: 'The answer is computed in the app module.',
    },
  });
  assert.equal(await fileSearch.execute({ query: 'architecture' }, {
    aivax: {
      connected: true,
      semanticGrepCollectionId: 'collection-id',
      semanticGrepDirectories: [],
    },
    signal: new AbortController().signal,
    workspacePath: testProfile,
  }), [
    'summary:',
    'The answer is computed in the app module.',
    '',
    '0.500  semantic-app.js:4-9',
  ].join('\n'));
  assert.equal(requests.at(-1).url, 'https://inference.aivax.net/api/v2/query');
  const fileSearchBody = JSON.parse(requests.at(-1).options.body);
  assert.equal(fileSearchBody.limit, 80);
  assert.equal(fileSearchBody.minScore, 0.2);
  assert.equal(fileSearchBody.reranker, 'rrf');
  assert.equal(fileSearchBody.includeSummary, true);
  assert.deepEqual(fileSearchBody.include, ['metadata']);
  assert.deepEqual(fileSearchBody.collections, ['collection-id']);
  assert.equal(fileSearchBody.terms, 'architecture');
  assert.match(fileSearchBody.filter, /^metadata\.real_path startswith "/);

  const memoryWrite = CLIENT_TOOLS.find((tool) => tool.name === 'memory_write');
  assert.deepEqual(memoryWrite.inputSchema.required, ['title', 'contents']);
  reply({ message: null, data: {} });
  assert.equal(await memoryWrite.execute({
    title: '  Decisão de Arquitetura: API v2!  ',
    contents: 'Body',
    tags: ['decision'],
  }, {
    aivax: { memoryCollectionId: 'collection/id' },
    signal: new AbortController().signal,
    workspacePath: 'C:\\Code\\repo',
    model: 'provider:claude',
    models: [{ id: 'provider:claude', modelId: 'claude-sonnet' }],
    conversationId: 'quick-session-id',
  }), 'Memory file written: decisao-de-arquitetura-api-v2.');
  assert.equal(requests.at(-1).url, 'https://inference.aivax.net/api/v1/collections/collection%2Fid/documents');
  assert.equal(requests.at(-1).options.method, 'PUT');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    name: 'decisao-de-arquitetura-api-v2',
    contents: 'Body',
    tags: ['decision'],
    metadata: {
      directory: 'C:\\Code\\repo',
      model_name: 'claude-sonnet',
      task_title: null,
      thread_id: 'quick-session-id',
      thread_role: 'quick_chat',
      parent_thread_id: null,
      device_name: hostname(),
    },
  });
  await assert.rejects(
    memoryWrite.execute({ title: '!!!', contents: 'Body' }, { aivax: { memoryCollectionId: 'collection-id' } }),
    /title must contain at least one letter or digit/,
  );

  const memoryDelete = CLIENT_TOOLS.find((tool) => tool.name === 'memory_delete');
  assert.ok(memoryDelete);
  assert.equal(memoryDelete.canPerformDestructiveActions, true);
  assert.deepEqual(memoryDelete.inputSchema.required, ['names']);
  assert.equal(memoryDelete.inputSchema.properties.names.minItems, 1);

  response = (url, options) => {
    if (options.method === 'DELETE') return new Response('', { status: 200 });
    const name = new URL(url).searchParams.get('filter');
    return new Response(JSON.stringify({
      data: name === 'remove/me.md'
        ? [
            { id: 'wrong-document', name: 'remove/me.md.backup' },
            { id: 'document/id', name: 'remove/me.md' },
          ]
        : [],
    }), { status: 200 });
  };
  const deleteResult = await memoryDelete.execute({
    names: ['remove/me.md', 'missing.md'],
  }, {
    aivax: { memoryCollectionId: 'collection/id' },
    signal: new AbortController().signal,
  });
  assert.equal(deleteResult, [
    'Deleted memory files: remove/me.md.',
    'Memory files not found: missing.md.',
  ].join('\n'));
  assert.deepEqual(requests.slice(-3).map(({ url, options }) => ({
    url,
    method: options.method,
  })), [
    {
      url: 'https://inference.aivax.net/api/v1/collections/collection%2Fid/documents?filter=remove%2Fme.md',
      method: 'GET',
    },
    {
      url: 'https://inference.aivax.net/api/v1/collections/collection%2Fid/documents/document%2Fid',
      method: 'DELETE',
    },
    {
      url: 'https://inference.aivax.net/api/v1/collections/collection%2Fid/documents?filter=missing.md',
      method: 'GET',
    },
  ]);

  const generateImage = CLIENT_TOOLS.find((tool) => tool.name === 'generate_image');
  const generateAudio = CLIENT_TOOLS.find((tool) => tool.name === 'generate_audio');
  assert.ok(generateImage && generateAudio);
  // Model comes from the injected schema (Chat / Quick Chat), never from the base schema.
  assert.equal('model' in generateImage.inputSchema.properties, false);
  assert.equal('model' in generateAudio.inputSchema.properties, false);
  assert.equal(generateImage.inputSchema.properties.referenceImages.maxItems, 16);
  assert.ok('size' in generateImage.inputSchema.properties);
  const generationWorkspace = join(resolvedProfile, 'generation-workspace');
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const imageAivaxSingle = { connected: true, imageGenerationEnabled: true, imageGenerationModels: ['flare'] };
  const imageAivaxMulti = { connected: true, imageGenerationEnabled: true, imageGenerationModels: ['flare', 'flare-mini'] };
  const audioAivaxSingle = { connected: true, audioGenerationEnabled: true, audioGenerationModels: ['GrokVoice'] };
  const audioAivaxMulti = { connected: true, audioGenerationEnabled: true, audioGenerationModels: ['GrokVoice', 'SecondVoice'] };

  // Disabled generation must not touch the network.
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat' }, {
      aivax: { connected: true, imageGenerationEnabled: false, imageGenerationModels: [] },
      requestAivax: async () => assert.fail('Disabled image generation must not call AIVAX.'),
    }),
    /image generation is not enabled/,
  );
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat' }, {
      aivax: { connected: false, imageGenerationEnabled: true, imageGenerationModels: ['flare'] },
      requestAivax: async () => assert.fail('Disconnected image generation must not call AIVAX.'),
    }),
    /image generation is not enabled/,
  );
  await assert.rejects(
    generateAudio.execute({ text: 'Hello' }, {
      aivax: { connected: true, audioGenerationEnabled: false, audioGenerationModels: [] },
      requestAivax: async () => assert.fail('Disabled audio generation must not call AIVAX.'),
    }),
    /audio generation is not enabled/,
  );

  // Missing or disallowed model must fail before any side effect.
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat' }, {
      aivax: imageAivaxMulti,
      requestAivax: async () => assert.fail('Missing model must not call AIVAX.'),
    }),
    /model is required/,
  );
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat', model: 'not-allowed' }, {
      aivax: imageAivaxSingle,
      requestAivax: async () => assert.fail('Disallowed model must not call AIVAX.'),
    }),
    /model is not allowed/,
  );
  await assert.rejects(
    generateAudio.execute({ text: 'Hello' }, {
      aivax: audioAivaxMulti,
      requestAivax: async () => assert.fail('Missing audio model must not call AIVAX.'),
    }),
    /model is required/,
  );
  await assert.rejects(
    generateAudio.execute({ text: 'Hello', model: 'unknown' }, {
      aivax: audioAivaxSingle,
      requestAivax: async () => assert.fail('Disallowed audio model must not call AIVAX.'),
    }),
    /model is not allowed/,
  );

  const imageRequests = [];
  const imageRequest = (flags, catalogEntry = {}) => async (path, options) => {
    imageRequests.push({ path, options });
    if (path === '/api/v1/information/image-models.json') return [{ name: 'flare', flags, ...catalogEntry }];
    if (path.startsWith('/api/v1/shell/io/file/public-address')) return { publicUrl: 'https://aivax.example/ref.png' };
    if (path.startsWith('/api/v1/shell/io/file')) return null;
    return [{ input: options.body.input, images: ['https://aivax.example/out-1', 'https://aivax.example/out-2'] }];
  };
  const imageResult = await generateImage.execute({
    prompt: ' A cat ',
    count: 2,
    model: 'flare',
    referenceImages: [mediaFixtures[0].path, 'https://example.com/ref.jpg'],
  }, {
    aivax: imageAivaxMulti,
    requestAivax: imageRequest(['AllowReferenceImage']),
    fetch: async () => new Response(pngBytes),
    signal: new AbortController().signal,
    workspacePath: generationWorkspace,
  });
  const generationCall = imageRequests.find((request) => request.path === '/api/v1/generations/images');
  assert.equal(generationCall.options.baseUrl, AIVAX_LONG_INFERENCE_BASE_URL);
  assert.deepEqual(generationCall.options.body, {
    input: 'A cat',
    count: 2,
    model: 'flare',
    referenceImages: ['https://aivax.example/ref.png', 'https://example.com/ref.jpg'],
  });
  const upload = imageRequests.find((request) => request.options.body instanceof Blob);
  assert.match(upload.path, /^\/api\/v1\/shell\/io\/file\?path=image-references%2F.+\.png$/);
  assert.equal(upload.options.headers['X-Shell-User-Id'], 'avi-media-generation');
  assert.equal(imageRequests.at(-1).options.method, 'DELETE');
  assert.equal(imageRequests.at(-1).path, upload.path);
  assert.equal(imageResult.attachments.length, 2);
  assert.equal(imageResult.mediaContent.length, 2);
  for (const attachment of imageResult.attachments) {
    assert.equal(attachment.source, 'generated_image');
    assert.equal(attachment.mime, 'image/png');
    assert.ok(attachment.path.startsWith(join(generationWorkspace, '.aivax', 'generated-images')));
    assert.deepEqual(readFileSync(attachment.path), pngBytes);
  }

  // Single-model config resolves implicitly when model is omitted.
  imageRequests.length = 0;
  const implicitResult = await generateImage.execute({ prompt: 'A dog' }, {
    aivax: imageAivaxSingle,
    requestAivax: imageRequest(['AllowReferenceImage']),
    fetch: async () => new Response(pngBytes),
    signal: new AbortController().signal,
    workspacePath: generationWorkspace,
  });
  assert.equal(implicitResult.attachments.length, 2);
  assert.equal(imageRequests.find((request) => request.path === '/api/v1/generations/images').options.body.model, 'flare');

  // Optional size is trimmed and forwarded only when specified.
  imageRequests.length = 0;
  await generateImage.execute({ prompt: 'A cat', size: ' 1024x768 ' }, {
    aivax: imageAivaxSingle,
    requestAivax: imageRequest(['AllowReferenceImage']),
    fetch: async () => new Response(pngBytes),
    signal: new AbortController().signal,
    workspacePath: generationWorkspace,
  });
  assert.equal(imageRequests.find((request) => request.path === '/api/v1/generations/images').options.body.size, '1024x768');
  for (const size of ['1024', '0x512', '63x64', '64x4097', '64x64x64', 1024]) {
    imageRequests.length = 0;
    await assert.rejects(
      generateImage.execute({ prompt: 'A cat', size }, {
        aivax: imageAivaxSingle,
        requestAivax: async () => assert.fail(`Invalid size must not call AIVAX: ${String(size)}`),
        workspacePath: generationWorkspace,
      }),
      /size must be/,
    );
    assert.deepEqual(imageRequests, []);
  }

  // Reference validation happens before any upload.
  for (const referenceImages of [['relative/path.png'], [''], [42], ['/ok.png', '  ']]) {
    await assert.rejects(
      generateImage.execute({ prompt: 'A cat', referenceImages }, {
        aivax: imageAivaxSingle,
        requestAivax: async () => assert.fail('Invalid reference must not call AIVAX.'),
        workspacePath: generationWorkspace,
      }),
      /referenceImages|Reference image/,
    );
  }
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat', referenceImages: Array.from({ length: 17 }, () => 'https://example.com/ref.jpg') }, {
      aivax: imageAivaxSingle,
      requestAivax: async () => assert.fail('Over-cap references must not call AIVAX.'),
      workspacePath: generationWorkspace,
    }),
    /at most 16/,
  );

  // Unsupported and over-limit catalog models reject before uploads.
  imageRequests.length = 0;
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat', referenceImages: ['https://example.com/ref.jpg'] }, {
      aivax: imageAivaxSingle,
      requestAivax: imageRequest([]),
      workspacePath: generationWorkspace,
    }),
    /does not support reference images/,
  );
  assert.deepEqual(imageRequests.map((request) => request.path), ['/api/v1/information/image-models.json']);
  imageRequests.length = 0;
  await assert.rejects(
    generateImage.execute({ prompt: 'A cat', referenceImages: ['https://example.com/a.jpg', 'https://example.com/b.jpg'] }, {
      aivax: imageAivaxSingle,
      requestAivax: imageRequest(['AllowReferenceImage'], { maxReferenceImages: 1 }),
      workspacePath: generationWorkspace,
    }),
    /supports at most 1 reference/,
  );
  assert.deepEqual(imageRequests.map((request) => request.path), ['/api/v1/information/image-models.json']);

  // Voice is optional; omission uses the model default and non-strings reject.
  await assert.rejects(
    generateAudio.execute({ text: 'Hello', voice: 42 }, {
      aivax: audioAivaxSingle,
      requestAivax: async () => assert.fail('Non-string voice must not call AIVAX.'),
    }),
    /voice must be a string/,
  );
  const audioDefault = await generateAudio.execute({ text: 'Hello', model: 'GrokVoice' }, {
    aivax: audioAivaxMulti,
    requestAivax: async (path, options) => {
      assert.equal(path, '/api/v1/generations/speech');
      assert.equal(options.baseUrl, AIVAX_LONG_INFERENCE_BASE_URL);
      assert.deepEqual(options.body, { model: 'GrokVoice', input: 'Hello', format: 'mp3' });
      return { format: 'mp3', mimeType: 'audio/mpeg', data: Buffer.from('audio').toString('base64') };
    },
    workspacePath: generationWorkspace,
  });
  const audioDefaultPath = audioDefault.match(/Saved to: (.+)$/)[1];
  assert.ok(audioDefaultPath.startsWith(join(generationWorkspace, '.aivax', 'generated-audio')));
  assert.equal(readFileSync(audioDefaultPath, 'utf8'), 'audio');
  const audioOutput = await generateAudio.execute({ text: 'Hello', voice: ' onyx ', model: 'GrokVoice' }, {
    aivax: audioAivaxMulti,
    requestAivax: async (path, options) => {
      assert.equal(path, '/api/v1/generations/speech');
      assert.equal(options.baseUrl, AIVAX_LONG_INFERENCE_BASE_URL);
      assert.deepEqual(options.body, { model: 'GrokVoice', input: 'Hello', voice: 'onyx', format: 'mp3' });
      return { format: 'mp3', mimeType: 'audio/mpeg', data: Buffer.from('audio').toString('base64') };
    },
    workspacePath: generationWorkspace,
  });
  const audioPath = audioOutput.match(/Saved to: (.+)$/)[1];
  assert.ok(audioPath.startsWith(join(generationWorkspace, '.aivax', 'generated-audio')));
  assert.equal(readFileSync(audioPath, 'utf8'), 'audio');
  // Single-model audio also resolves when model is omitted.
  const audioImplicit = await generateAudio.execute({ text: 'Hello' }, {
    aivax: audioAivaxSingle,
    requestAivax: async (path, options) => {
      assert.equal(options.body.model, 'GrokVoice');
      return { format: 'mp3', mimeType: 'audio/mpeg', data: Buffer.from('audio').toString('base64') };
    },
    workspacePath: generationWorkspace,
  });
  assert.match(audioImplicit, /GrokVoice/);

  reply({ message: 'The permission "All" cannot be requested.', data: null }, { status: 400, statusText: 'Bad Request' });
  await assert.rejects(
    authorizeAivax({ openExternal: async () => assert.fail('must not open the browser') }),
    (error) => error.message === 'The permission "All" cannot be requested.' && error.status === 400,
  );

  console.log('AIVAX client contract tests passed.');
} finally {
  closeDatabase();
  globalThis.fetch = originalFetch;
  for (const path of materializedAttachmentPaths) rmSync(path, { force: true });
  rmSync(testProfile, { recursive: true, force: true });
}

process.exit(0);
