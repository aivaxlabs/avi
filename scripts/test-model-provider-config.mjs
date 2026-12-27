import assert from 'node:assert/strict';
import { ModelProvider, ModelProviderRegistry } from '../src/main/model-provider.js';
import { defineProvider } from '../src/main/provider-api.js';
import { StreamAccumulator } from '../src/main/streaming.js';
import {
  chatCompletionsApi,
  openAiCompatibleProviderTypes,
  responsesApi,
} from '../src/providers/openai-compatible.js';
import { openAiSubscriptionProviderType } from '../src/providers/openai-subscription.js';

const registry = new ModelProviderRegistry({
  getProviders: () => [],
  providerTypes: openAiCompatibleProviderTypes,
  services: {},
});
const providerInput = {
  id: 'openai-compatible',
  name: 'OpenAI Compatible',
  baseUrl: 'https://example.com',
  interface: 'chat-completions',
  enabled: true,
  models: [
    {
      id: 'gpt-5.6-sol',
      name: 'GPT-5.6 Sol — 400K',
      context: { input: 400_000, output: 128_000 },
    },
    {
      id: 'gpt-5.6-sol',
      name: 'GPT-5.6 Sol — 1M',
      context: { input: 1_000_000, output: 128_000 },
      temperature: '0.7',
      topK: '40',
    },
  ],
};

const normalized = registry.normalizeConfig(providerInput);
assert.equal(Object.hasOwn(normalized, 'temperature'), false);
assert.equal(normalized.models[0].temperature, '');
assert.equal(normalized.models[1].topK, '40');
assert.equal('mediaSizeLimit' in normalized.models[0], false);
assert.equal(registry.normalizeConfig({
  ...providerInput,
  models: [{ ...providerInput.models[0], mediaSizeLimit: null }],
}).models[0].mediaSizeLimit, null);
assert.throws(() => registry.normalizeConfig({
  ...providerInput,
  models: [{ ...providerInput.models[0], mediaSizeLimit: 123 }],
}), /media size limit/);
assert.equal(normalized.models[0].instanceId, 'gpt-5.6-sol');
assert.notEqual(normalized.models[1].instanceId, 'gpt-5.6-sol');
assert.notEqual(normalized.models[0].instanceId, normalized.models[1].instanceId);

const normalizedAgain = registry.normalizeConfig(normalized);
assert.deepEqual(
  normalizedAgain.models.map((model) => model.instanceId),
  normalized.models.map((model) => model.instanceId),
);
const renamed = registry.normalizeConfig({
  ...normalized,
  models: normalized.models.map((model, index) => (
    index === 0 ? { ...model, id: 'gpt-5.6-sol-renamed' } : model
  )),
});
assert.equal(renamed.models[0].instanceId, normalized.models[0].instanceId);
assert.equal(renamed.models[0].id, 'gpt-5.6-sol-renamed');

const provider = registry.createProvider(normalizedAgain);
const models = provider.listModels();
assert.deepEqual(
  models.map((model) => model.modelId),
  ['gpt-5.6-sol', 'gpt-5.6-sol'],
);
assert.equal(models[0].id, 'openai-compatible:gpt-5.6-sol');
assert.equal(models[1].id, `openai-compatible:${normalized.models[1].instanceId}`);
assert.notEqual(models[0].id, models[1].id);

const body = await provider.implementation.createBody({
  provider: provider.config,
  model: models[1],
  messages: [{ role: 'user', content: 'Hello' }],
  reasoningEffort: null,
  tools: [],
  toolHistory: [],
  invocationContext: { auxiliary: true },
});
assert.equal(body.model, 'gpt-5.6-sol');
assert.equal(body.temperature, 0.7);
assert.equal(body.top_k, 40);
assert.equal(normalized.customJson, '');

for (const customJson of ['{', '[]', 'null']) {
  assert.throws(() => registry.normalizeConfig({ ...providerInput, customJson }), /Custom JSON/);
  assert.throws(() => registry.normalizeConfig({
    ...providerInput,
    models: [{ ...providerInput.models[0], customJson }],
  }), /Custom JSON for "GPT-5.6 Sol — 400K"/);
}

const customProvider = registry.createProvider(registry.normalizeConfig({
  ...providerInput,
  customJson: '{"temperature":0.2,"stream_options":{"chunk":1},"metadata":{"a":1,"list":[1,2]},"__proto__":{"polluted":true}}',
  models: [{
    ...providerInput.models[0],
    customJson: '{"metadata":{"b":2,"list":[3]},"model":"override"}',
  }],
}));
for (const api of [chatCompletionsApi, responsesApi]) {
  const customBody = await api.createBody({
    provider: customProvider.config,
    model: customProvider.listModels()[0],
    messages: [{ role: 'user', content: 'Hello' }],
    reasoningEffort: null,
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
  });
  assert.equal(customBody.model, 'override');
  assert.equal(customBody.temperature, 0.2);
  assert.deepEqual(customBody.metadata, { a: 1, list: [3], b: 2 });
  assert.equal(customBody.stream, true);
  if (api === chatCompletionsApi) {
    assert.deepEqual(customBody.stream_options, { include_usage: true, chunk: 1 });
  }
  assert.equal(Object.getPrototypeOf(customBody), Object.prototype);
  assert.equal({}.polluted, undefined);
}

const reasoningModel = { id: 'p:m', modelId: 'm', interface: 'chat-completions' };
const reasoningDetails = [{ type: 'reasoning.encrypted', data: 'opaque', index: 0 }];
const assistantWithDetails = { role: 'assistant', content: 'Answer', reasoning_content: 'Thought' };
Object.defineProperty(assistantWithDetails, Symbol.for('avi.providerContinuation'), {
  value: { model: 'p:m', interface: 'chat-completions', items: [{ type: 'reasoning_details', details: reasoningDetails }] },
});
const reasoningBody = (api, provider, messages = [assistantWithDetails]) => api.createBody({
  provider,
  model: { ...reasoningModel, interface: api === responsesApi ? 'responses' : 'chat-completions' },
  messages,
  reasoningEffort: 'high',
  tools: [],
  toolHistory: [],
  invocationContext: { auxiliary: true },
});

assert.equal((await reasoningBody(chatCompletionsApi, { reasoningFormat: 'default' })).reasoning_effort, 'high');
assert.deepEqual((await reasoningBody(responsesApi, { reasoningFormat: 'default' })).reasoning, { effort: 'high' });
assert.deepEqual((await reasoningBody(chatCompletionsApi, { reasoningFormat: 'modern' })).reasoning, { effort: 'high' });
assert.equal((await reasoningBody(responsesApi, { reasoningFormat: 'qwen' })).thinking_budget, 4_096);

const metadataMessage = (await reasoningBody(chatCompletionsApi, { reasoningReuse: 'metadata' })).messages[0];
assert.deepEqual(metadataMessage.reasoning_details, reasoningDetails);
assert.equal(metadataMessage.reasoning_content, undefined);
const plainAssistant = { role: 'assistant', content: 'Answer', reasoning_content: 'Thought' };
assert.equal((await reasoningBody(chatCompletionsApi, {}, [plainAssistant])).messages[0].reasoning_content, 'Thought');
const thinkMessage = (await reasoningBody(chatCompletionsApi, { reasoningReuse: 'think' })).messages[0];
assert.equal(thinkMessage.content, '<think>Thought</think>Answer');
assert.equal(thinkMessage.reasoning_details, undefined);
const noneMessage = (await reasoningBody(chatCompletionsApi, { reasoningReuse: 'none' })).messages[0];
assert.deepEqual(noneMessage, { role: 'assistant', content: 'Answer' });

assert.deepEqual((await reasoningBody(responsesApi, {}, [plainAssistant])).input[0].content, 'Answer');
assert.equal((await reasoningBody(responsesApi, { reasoningReuse: 'think' }, [plainAssistant])).input[0].content, '<think>Thought</think>Answer');

const streamState = {};
for (const detail of [
  { type: 'reasoning.text', text: 'Hel', index: 0 },
  { type: 'reasoning.text', text: 'lo', index: 0, signature: 'sig' },
  { type: 'reasoning.encrypted', data: 'opaque', index: 1 },
]) {
  chatCompletionsApi.eventsFrom({ choices: [{ delta: { reasoning_details: [detail] } }] }, streamState);
}
assert.deepEqual(streamState.reasoningDetails, [
  { type: 'reasoning.text', text: 'Hello', index: 0, signature: 'sig' },
  { type: 'reasoning.encrypted', data: 'opaque', index: 1 },
]);

const subscriptionRegistry = new ModelProviderRegistry({
  getProviders: () => [],
  providerTypes: [openAiSubscriptionProviderType],
  services: {},
});
const subscriptionProvider = subscriptionRegistry.createProvider(
  subscriptionRegistry.normalizeConfig({
    id: 'subscription',
    name: 'OpenAI Subscription',
    interface: 'openai-subscription',
  }),
);
const subscriptionModels = subscriptionProvider.listModels();
for (const model of subscriptionModels.filter((entry) => entry.modelId !== 'gpt-6.3-astra')) {
  assert.equal(model.reasoning?.includes('persistent') ?? false, false, model.id);
}
const [astra, astraFast, astra1m, astra1mFast] = [
  'gpt-6-astra',
  'gpt-6-astra-fast',
  'gpt-6-astra-1m',
  'gpt-6-astra-1m-fast',
].map((id) => subscriptionModels.find((model) => model.id === `subscription:${id}`));
assert.deepEqual(
  {
    id: astra.id,
    modelId: astra.modelId,
    name: astra.name,
    context: astra.context,
    reasoning: astra.reasoning,
    capabilities: astra.capabilities,
    serviceTier: astra.serviceTier,
  },
  {
    id: 'subscription:gpt-6-astra',
    modelId: 'gpt-6-astra',
    name: 'GPT-6 Astra',
    context: { input: 272_000, output: 128_000 },
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
    capabilities: { images: true, audio: false, pdfFiles: true },
    serviceTier: undefined,
  },
);
assert.deepEqual(
  {
    id: astraFast.id,
    modelId: astraFast.modelId,
    name: astraFast.name,
    serviceTier: astraFast.serviceTier,
  },
  {
    id: 'subscription:gpt-6-astra-fast',
    modelId: 'gpt-6-astra',
    name: 'GPT-6 Astra (Fast)',
    serviceTier: 'priority',
  },
);

assert.deepEqual(astraFast.context, astra.context);
for (const [model, id, name, serviceTier] of [
  [astra1m, 'gpt-6-astra-1m', 'GPT-6 Astra (1M)', undefined],
  [astra1mFast, 'gpt-6-astra-1m-fast', 'GPT-6 Astra (1M) (Fast)', 'priority'],
]) {
  assert.equal(model.id, `subscription:${id}`);
  assert.equal(model.modelId, 'gpt-6-astra');
  assert.equal(model.name, name);
  assert.equal(model.serviceTier, serviceTier);
  assert.deepEqual(model.context, { input: 872_000, output: 128_000 });
  assert.deepEqual(model.reasoning, astra.reasoning);
  assert.deepEqual(model.capabilities, astra.capabilities);
  const variantBody = await responsesApi.createBody({
    provider: subscriptionProvider.config,
    model,
    messages: [{ role: 'user', content: 'Hello' }],
    reasoningEffort: 'max',
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
  });
  assert.equal(variantBody.model, 'gpt-6-astra');
  assert.equal(variantBody.service_tier, serviceTier);
}

const budgets = {
  'persistent-30min': 30,
  'persistent-1h': 60,
  'persistent-2h': 120,
  'persistent-4h': 240,
  'persistent-8h': 480,
  'persistent-12h': 720,
  persistent: 1440,
};
for (const modelId of ['gpt-6-sol', 'gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.3-astra']) {
  for (const suffix of ['', '-fast', '-1m', '-1m-fast']) {
    const model = subscriptionProvider.listModels().find(
      (entry) => entry.id === `subscription:${modelId}${suffix}`,
    );
    assert.ok(model, `Missing ${modelId}${suffix}`);
    assert.equal(model.modelId, modelId);
    assert.deepEqual(model.context, {
      input: suffix.includes('1m') ? 872_000 : 272_000,
      output: 128_000,
    });
    assert.deepEqual(
      model.reasoning,
      modelId === 'gpt-6.3-astra' ? [...astra.reasoning, ...Object.keys(budgets)] : astra.reasoning,
    );
    assert.deepEqual(model.capabilities, astra.capabilities);
    const variantBody = await openAiSubscriptionProviderType.createBody({
      provider: subscriptionProvider.config,
      model,
      messages: [{ role: 'user', content: 'Hello' }],
      reasoningEffort: 'max',
      tools: [],
      toolHistory: [],
      invocationContext: { auxiliary: true },
    });
    assert.equal(variantBody.model, modelId);
    assert.deepEqual(variantBody.reasoning, { effort: 'max' });
    assert.equal(variantBody.service_tier, suffix.endsWith('fast') ? 'priority' : undefined);

    if (modelId === 'gpt-6.3-astra') {
      for (const effort of ['low', 'medium', 'high', 'xhigh']) {
        const ordinaryBody = await openAiSubscriptionProviderType.createBody({
          provider: subscriptionProvider.config,
          model,
          messages: [{ role: 'user', content: 'Hello' }],
          reasoningEffort: effort,
          tools: [],
          toolHistory: [],
          invocationContext: { auxiliary: true },
        });
        assert.deepEqual(ordinaryBody.reasoning, { effort });
        assert.equal(ordinaryBody.tools?.some((tool) => tool.type === 'clock') ?? false, false);
      }

      const temporalItems = [
        { type: 'reasoning_deadline', deadline: '2099-01-01T00:00:00Z', reason: 'activated', id: 'rd_1' },
        { type: 'current_time_reminder', current_time: '2098-12-31T01:00:00Z' },
        { type: 'clock_call', call_id: 'cc_1' },
        { type: 'clock_call_output', call_id: 'cc_1', output: '2098-12-31T01:00:00Z' },
      ];
      const persistentBody = await openAiSubscriptionProviderType.createBody({
        provider: subscriptionProvider.config,
        model,
        messages: [{ role: 'user', content: 'Hello' }],
        reasoningEffort: 'persistent',
        tools: [{
          name: 'lookup',
          description: 'Look up a value',
          inputSchema: { type: 'object', properties: {} },
        }],
        toolHistory: [{ continuation: temporalItems, toolCalls: [], results: [] }],
        invocationContext: { auxiliary: true },
      });
      assert.equal(persistentBody.model, modelId);
      assert.equal(persistentBody.store, false);
      assert.ok(persistentBody.include.includes('reasoning.encrypted_content'));
      assert.deepEqual(persistentBody.reasoning, { effort: 'disabled' });
      assert.equal(persistentBody.input.at(-1).role, 'developer');
      assert.equal(persistentBody.service_tier, suffix.endsWith('fast') ? 'priority' : undefined);
      assert.ok(persistentBody.tools.some((tool) => tool.type === 'function' && tool.name === 'lookup'));
      assert.equal(persistentBody.tools.some((tool) => tool.type === 'clock'), false);
      assert.deepEqual(persistentBody.input.slice(1, -1), temporalItems);
    }
  }
}

const persistentOptions = {
  provider: subscriptionProvider.config,
  model: subscriptionModels.find((model) => model.modelId === 'gpt-6.3-astra'),
  reasoningEffort: 'persistent',
  messages: [{ role: 'user', content: 'Compacted checkpoint' }],
  tools: [],
  toolHistory: [],
  invocationContext: { auxiliary: true },
};
const customModel = { id: 'custom', name: 'Custom', reasoning: ['persistent', 'max'] };
const customConfig = registry.normalizeConfig({
  ...providerInput,
  interface: 'responses',
  models: [customModel],
  reasoningReuse: 'none',
  reasoningFormat: 'qwen',
  customJson: JSON.stringify({
    reasoning: { effort: 'low', summary: 'auto' },
    reasoning_effort: 'low',
    truncation: 'auto',
    include: ['message.input_image.image_url'],
  }),
});
const responsesProvider = registry.createProvider(registry.normalizeConfig(customConfig));
const [configuredModel] = responsesProvider.listModels();
assert.deepEqual(configuredModel.reasoning, ['max', 'persistent']);
assert.deepEqual(registry.normalizeConfig({ ...providerInput, models: [customModel] }).models[0].reasoning, ['max']);
const deadline = { type: 'reasoning_deadline', deadline: '2099-01-01T00:00:00Z', id: 'rd_1', reason: 'activated' };
const continuation = [deadline, { type: 'message', role: 'assistant', phase: 'commentary', content: [] }];
const customBody = await responsesProvider.implementation.createBody({
  ...persistentOptions,
  model: configuredModel,
  provider: responsesProvider.config,
  toolHistory: [{ continuation, toolCalls: [], results: [] }],
});
assert.deepEqual(customBody.reasoning, {
  summary: 'auto',
  experimental: { persistent: { deadline: '24h' } },
});
assert.deepEqual(customBody.tools, [{ type: 'clock' }]);
assert.deepEqual(customBody.input.slice(1), continuation);
assert.deepEqual(customBody.include, ['message.input_image.image_url', 'reasoning.encrypted_content']);
for (const field of ['reasoning_effort', 'thinking_budget', 'enable_thinking', 'truncation']) {
  assert.equal(Object.hasOwn(customBody, field), false);
}
const turnStartedAt = Date.now() - 60_000;
for (const [reasoningEffort, minutes] of Object.entries(budgets)) {
  const codexCheckpoint = await openAiSubscriptionProviderType.createBody({
    ...persistentOptions,
    reasoningEffort,
    invocationContext: { auxiliary: true, turnStartedAt },
  });
  assert.ok(codexCheckpoint.input.at(-1).content.includes(new Date(turnStartedAt + minutes * 60_000).toISOString()));
  assert.equal(codexCheckpoint.tools, undefined);
  assert.deepEqual(codexCheckpoint.reasoning, { effort: 'disabled' });
}
await assert.rejects(openAiSubscriptionProviderType.createBody({
  ...persistentOptions,
  invocationContext: { auxiliary: true, turnStartedAt: 0 },
}), /Persistent deadline expired/);
const checkpoint = responsesApi.continuationAfterCompaction({
  reasoningEffort: 'persistent',
  toolHistory: [
    { continuation: [deadline, { type: 'reasoning', encrypted_content: 'old' }] },
    { continuation: [] },
  ],
});
const compactedContinuation = responsesApi.continuationAfterCompaction({
  reasoningEffort: 'persistent',
  toolHistory: [{ continuation: [] }],
  previous: checkpoint,
});
const resumed = await responsesApi.createBody({
  ...persistentOptions,
  invocationContext: { auxiliary: true, compactedContinuation },
});
assert.deepEqual(resumed.input.slice(1), [deadline]);
assert.deepEqual(resumed.tools, [{ type: 'clock' }]);
await assert.rejects(responsesApi.createBody({
  ...persistentOptions,
  invocationContext: {
    auxiliary: true,
    compactedContinuation: [{ ...deadline, deadline: '2000-01-01T00:00:00Z' }],
  },
}), /Persistent deadline expired/);
const expiredEvents = openAiSubscriptionProviderType.eventsFrom({
  type: 'response.incomplete',
  response: {
    incomplete_details: { reason: 'reasoning_deadline_exceeded' },
  },
});
assert.ok(expiredEvents.some((event) => event.type === 'error' && event.code === 'reasoning_deadline_exceeded'));

const astraFastBody = await responsesApi.createBody({
  provider: subscriptionProvider.config,
  model: astraFast,
  messages: [{ role: 'user', content: 'Hello' }],
  reasoningEffort: 'max',
  tools: [],
  toolHistory: [],
  invocationContext: { auxiliary: true },
});
assert.equal(astraFastBody.model, 'gpt-6-astra');
assert.equal(astraFastBody.reasoning.effort, 'max');
assert.equal(astraFastBody.service_tier, 'priority');

for (const api of [chatCompletionsApi, responsesApi]) {
  const emptyBody = await api.createBody({
    provider: provider.config,
    model: models[0],
    messages: [{ role: 'user', content: 'Hello' }],
    reasoningEffort: null,
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
  });
  assert.equal(Object.hasOwn(emptyBody, 'temperature'), false);
  assert.equal(Object.hasOwn(emptyBody, 'top_k'), false);

  const configuredBody = await api.createBody({
    provider: provider.config,
    model: models[1],
    messages: [{ role: 'user', content: 'Hello' }],
    reasoningEffort: null,
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
  });
  assert.equal(configuredBody.temperature, 0.7);
  assert.equal(configuredBody.top_k, 40);

  const outputField = api === chatCompletionsApi ? 'max_completion_tokens' : 'max_output_tokens';
  assert.equal(configuredBody[outputField], 128_000);

  const unlimitedBody = await api.createBody({
    provider: provider.config,
    model: { ...models[0], context: { input: 400_000, output: null } },
    messages: [{ role: 'user', content: 'Hello' }],
    reasoningEffort: null,
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
  });
  assert.equal(Object.hasOwn(unlimitedBody, outputField), false);
}

assert.throws(
  () => registry.normalizeConfig({
    ...normalized,
    models: normalized.models.map((model) => ({
      ...model,
      instanceId: 'duplicated-instance',
    })),
  }),
  /Model instance ID "duplicated-instance" is duplicated/,
);

assert.throws(
  () => defineProvider({
    descriptor: { id: 'listing-without-handler', name: 'Listing', supportsModelListing: true },
    createBody() {},
    request() {},
    eventsFrom() {},
  }),
  /listAvailableModels/,
);

const originalFetch = globalThis.fetch;
const listingRequests = [];
globalThis.fetch = async (url, options) => {
  listingRequests.push({ url: String(url), authorization: options.headers.Authorization });
  return new Response(JSON.stringify({
    data: [{ id: 'zeta' }, { id: 'alpha' }, { id: 'alpha' }, { id: '' }, {}],
  }), { status: 200 });
};
try {
  const listingProviders = [
    { ...normalized, id: 'chat-root', baseUrl: 'https://example.com', apiKey: 'secret' },
    { ...normalized, id: 'chat-v1', baseUrl: 'https://example.com/v1/' },
    { ...normalized, id: 'chat-full', baseUrl: 'https://example.com/v1/chat/completions' },
    { ...normalized, id: 'responses-full', interface: 'responses', baseUrl: 'https://example.com/api/v1/responses' },
  ];
  const listingRegistry = new ModelProviderRegistry({
    getProviders: () => listingProviders,
    providerTypes: openAiCompatibleProviderTypes,
    services: {},
  });
  assert.equal(listingRegistry.listTypes().every((type) => type.supportsModelListing === true), true);
  assert.deepEqual(await listingRegistry.listAvailableModels('chat-root'), [{ id: 'alpha' }, { id: 'zeta' }]);
  await listingRegistry.listAvailableModels('chat-v1');
  await listingRegistry.listAvailableModels('chat-full');
  await listingRegistry.listAvailableModels('responses-full');
  assert.deepEqual(listingRequests.map((request) => request.url), [
    'https://example.com/v1/models',
    'https://example.com/v1/models',
    'https://example.com/v1/models',
    'https://example.com/api/v1/models',
  ]);
  assert.equal(listingRequests[0].authorization, 'Bearer secret');
  assert.equal(listingRequests[1].authorization, undefined);

  globalThis.fetch = async () => new Response('denied', { status: 401 });
  await assert.rejects(() => listingRegistry.listAvailableModels('chat-root'), /HTTP 401/);

  const subscriptionListingRegistry = new ModelProviderRegistry({
    getProviders: () => [{ id: 'subscription', interface: openAiSubscriptionProviderType.descriptor.id }],
    providerTypes: [openAiSubscriptionProviderType],
    services: {},
  });
  assert.equal(subscriptionListingRegistry.listTypes()[0].supportsModelListing, false);
  await assert.rejects(
    () => subscriptionListingRegistry.listAvailableModels('subscription'),
    /does not support model listing/,
  );
} finally {
  globalThis.fetch = originalFetch;
}

const chatCompletionsType = openAiCompatibleProviderTypes.find((type) => type.descriptor.id === 'chat-completions');
assert.deepEqual(chatCompletionsType.descriptor.advancedSettings.map((setting) => setting.id), [
  'singleReasoningField',
  'recoverDuplicatedToolCallArguments',
  'normalizeStreamOrder',
]);
assert.equal(openAiCompatibleProviderTypes.find((type) => type.descriptor.id === 'responses').descriptor.advancedSettings, undefined);

const singleFieldModel = { id: 'single-field-model', name: 'Single Field Model' };
const normalizeSingleField = (providerSettings, modelSettings) => registry.normalizeConfig({
  ...providerInput,
  ...(providerSettings !== undefined ? { advancedSettings: providerSettings } : {}),
  models: [{ ...singleFieldModel, ...(modelSettings !== undefined ? { advancedSettings: modelSettings } : {}) }],
});
const unsetSingleField = normalizeSingleField(undefined, undefined);
assert.equal(Object.hasOwn(unsetSingleField, 'advancedSettings'), false);
assert.equal(Object.hasOwn(unsetSingleField.models[0], 'advancedSettings'), false);
assert.deepEqual(normalizeSingleField({ singleReasoningField: false }, undefined).advancedSettings, { singleReasoningField: false });
assert.deepEqual(normalizeSingleField({ singleReasoningField: true }, { singleReasoningField: false }).models[0].advancedSettings, { singleReasoningField: false });
assert.throws(() => normalizeSingleField({ singleReasoningField: 'yes' }, undefined), /Use a single reasoning field must be a boolean/);
assert.throws(() => normalizeSingleField(undefined, []), /Advanced Settings must be an object/);
const responsesSingleField = registry.normalizeConfig({
  ...providerInput,
  interface: 'responses',
  advancedSettings: { singleReasoningField: true },
  models: [{ ...singleFieldModel, advancedSettings: { singleReasoningField: true } }],
});
assert.equal(Object.hasOwn(responsesSingleField, 'advancedSettings'), false);
assert.equal(Object.hasOwn(responsesSingleField.models[0], 'advancedSettings'), false);

const reasoningTexts = (events) => events.filter((event) => event.type === 'reasoning').map((event) => event.text);
const collectChatEvents = (state, payloads) => payloads.flatMap((payload) => chatCompletionsApi.eventsFrom(payload, state));
const singleFieldState = () => ({ advancedSettings: { singleReasoningField: true } });
const delayedAliasPayloads = [
  { choices: [{ index: 0, delta: { reasoning_content: 'Hel', reasoning: 'Hel' } }] },
  { choices: [{ index: 0, delta: { reasoning: 'lo' } }] },
  { choices: [{ index: 0, delta: { reasoning_content: 'lo', reasoning: 'lo', content: 'Answer' } }] },
];
assert.deepEqual(reasoningTexts(collectChatEvents(singleFieldState(), delayedAliasPayloads)), ['Hel', 'lo']);
assert.deepEqual(reasoningTexts(collectChatEvents({}, delayedAliasPayloads)), ['Hel', 'lo', 'lo']);
assert.deepEqual(
  reasoningTexts(collectChatEvents({ advancedSettings: { singleReasoningField: false } }, delayedAliasPayloads)),
  ['Hel', 'lo', 'lo'],
);

const metadataEvents = collectChatEvents(singleFieldState(), [
  { choices: [{ index: 0, delta: { reasoning_content: 'Hel' } }] },
  { choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.text', text: 'lo', index: 0 }], reasoning_content: 'lo' } }] },
]);
assert.deepEqual(reasoningTexts(metadataEvents), ['Hel', 'lo']);
assert.deepEqual(
  metadataEvents.filter((event) => event.type === 'continuation').at(-1).items,
  [{ type: 'reasoning_details', details: [{ type: 'reasoning.text', text: 'lo', index: 0 }] }],
);

const choiceEvents = collectChatEvents(singleFieldState(), [
  { choices: [{ index: 0, delta: { reasoning_content: 'A0' } }, { index: 1, delta: { reasoning: 'B1' } }] },
  { choices: [{ index: 0, delta: { reasoning: 'x0' } }, { index: 1, delta: { reasoning_content: 'y1', reasoning: 'y1' } }] },
]);
assert.deepEqual(reasoningTexts(choiceEvents), ['A0', 'B1', 'y1']);

const singleFieldSse = [
  ...delayedAliasPayloads,
  { choices: [{ index: 0, delta: { content: 'Answer', tool_calls: [{ index: 0, id: 'call_1', function: { name: 'lookup', arguments: '{"q":1}' } }] } }] },
].map((payload) => `data: ${JSON.stringify(payload)}`).join('\n\n') + '\n\ndata: [DONE]\n\n';
const streamWithPreferences = async (providerSettings, modelSettings, sse = singleFieldSse) => {
  const preferenceProvider = registry.createProvider(normalizeSingleField(providerSettings, modelSettings));
  const events = [];
  const result = await new ModelProvider(preferenceProvider.config, {
    descriptor: { ...chatCompletionsType.descriptor, harness: { retries: 'provider' } },
    createBody: chatCompletionsApi.createBody,
    eventsFrom: chatCompletionsApi.eventsFrom,
    request: async () => new Response(sse, { status: 200 }),
  }, {}).stream({
    model: preferenceProvider.listModels()[0],
    messages: [{ role: 'user', content: 'Hello' }],
    tools: [],
    toolHistory: [],
    invocationContext: { auxiliary: true },
    signal: new AbortController().signal,
    onEvent: (event) => events.push(event),
  });
  return { events, result };
};
for (const [providerSettings, modelSettings, expected] of [
  [{ singleReasoningField: true }, undefined, ['Hel', 'lo']],
  [{ singleReasoningField: true }, { singleReasoningField: false }, ['Hel', 'lo', 'lo']],
  [undefined, { singleReasoningField: true }, ['Hel', 'lo']],
  [undefined, undefined, ['Hel', 'lo', 'lo']],
]) {
  const { events: streamedEvents } = await streamWithPreferences(providerSettings, modelSettings);
  assert.deepEqual(reasoningTexts(streamedEvents), expected);
  assert.deepEqual(streamedEvents.filter((event) => event.type === 'content').map((event) => event.text), ['Answer', 'Answer']);
  assert.ok(streamedEvents.some((event) => event.type === 'tool-call' && event.name === 'lookup'));
}

const recoverArguments = { recoverDuplicatedToolCallArguments: true };
const noRecovery = { recoverDuplicatedToolCallArguments: false };
const fragment = (index, text) => ({
  index,
  id: `call_${index}`,
  function: { name: 'lookup', arguments: text },
});
function toolStream(...groups) {
  const frames = groups.map((tool_calls) => ({ choices: [{ index: 0, delta: { tool_calls } }] }));
  frames.push({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
  return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
}
const prefix = fragment(0, '{"q":');
const suffix = fragment(0, '1}');
const repeat = fragment(1, 'ha');
const duplicateStream = toolStream(
  [prefix, prefix, fragment(1, '{"text":"')],
  [repeat, repeat],
  [suffix, fragment(1, '"}')],
);
const recovered = await streamWithPreferences(recoverArguments, undefined, duplicateStream);
const displayed = new StreamAccumulator();
for (const event of recovered.events) displayed.apply(event);
const expectedArguments = ['{"q":1}', '{"text":"haha"}'];
assert.deepEqual(recovered.result.toolCalls.map((call) => call.argumentsText), expectedArguments);
assert.deepEqual(displayed.segments.filter((s) => s.type === 'tool-call').map((s) => s.argumentsText), expectedArguments);
assert.deepEqual(recovered.events.filter((e) => e.replaceArguments).map((e) => e.callId), ['call_0']);
for (const [provider, model, stream] of [
  [undefined, undefined, duplicateStream],
  [recoverArguments, noRecovery, duplicateStream],
  [undefined, recoverArguments, toolStream([prefix], [prefix], [suffix])],
  [recoverArguments, undefined, toolStream([prefix, { ...prefix, type: 'function' }], [suffix])],
  [recoverArguments, undefined, toolStream([prefix, prefix])],
  [recoverArguments, undefined, toolStream([prefix], [fragment(0, {})], [suffix])],
  [recoverArguments, undefined, duplicateStream.replace('"finish_reason":"tool_calls"', '"finish_reason":"length"')],
  [recoverArguments, undefined, duplicateStream.replace('data: [DONE]', '')],
]) {
  await assert.rejects(streamWithPreferences(provider, model, stream), /incomplete tool call/);
}

const orderedStream = { normalizeStreamOrder: true };
const interleaved = [
  { reasoning_content: 'First ' },
  { content: 'Check ' },
  { reasoning_content: 'step' },
  { content: 'the rea' },
  { tool_calls: [prefix, fragment(1, '{}')] },
  { content: 'soning.' },
  { tool_calls: [suffix] },
].map((delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`).join('') + toolStream();
for (const [defaults, override, enabled] of [
  [undefined, undefined, false],
  [orderedStream, undefined, true],
  [orderedStream, { normalizeStreamOrder: false }, false],
  [undefined, orderedStream, true],
]) {
  const { events, result } = await streamWithPreferences(defaults, override, interleaved);
  const stream = new StreamAccumulator();
  for (const event of events) stream.apply(event);
  assert.equal(result.assistantContent, 'Check the reasoning.');
  if (!enabled) {
    assert.deepEqual(stream.segments.map((item) => item.type), [
      'reasoning', 'content', 'reasoning', 'content', 'tool-call', 'tool-call', 'content',
    ]);
    continue;
  }
  assert.deepEqual(stream.segments.map((item) => item.text ?? item.callId), [
    'First step', 'Check the reasoning.', 'call_0', 'call_1',
  ]);
  assert.deepEqual(stream.segments.slice(2).map((item) => item.argumentsText), ['{"q":1}', '{}']);
  assert.ok(stream.content.startsWith('<think>First step</think>Check the reasoning.<tool>'));
}

const reordered = new StreamAccumulator();
const connect = { type: 'request-connected', normalizeStreamOrder: true };
reordered.apply(connect);
reordered.apply({ type: 'tool-call', key: 'first', callId: 'first', name: 'lookup' });
const originalTool = reordered.segments[0];
reordered.apply({ type: 'content', text: 'one' });
reordered.apply({ type: 'reasoning', text: 'A' });
reordered.apply({ type: 'tool-call', key: 'first', argumentsDelta: '{}' });
assert.equal(reordered.segments[2], originalTool);
assert.deepEqual(reordered.segments.map((segment) => segment.sequence), [1, 2, 3]);
reordered.apply(connect);
reordered.apply({ type: 'content', text: 'two' });
reordered.apply({ type: 'reasoning', text: 'B' });
reordered.apply({ type: 'retry', attempt: 1, message: 'retrying' });
reordered.apply(connect);
reordered.apply({ type: 'retry-clear' });
reordered.apply({ type: 'content', text: 'three' });
reordered.apply({ type: 'reasoning', text: 'C' });
assert.deepEqual(reordered.segments.map((item) => item.text ?? item.callId), [
  'A', 'one', 'first', 'B', 'two', 'C', 'three',
]);

console.log('model provider config tests passed');
