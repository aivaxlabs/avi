import { isDeepStrictEqual } from 'node:util';
import { fileBase64JsonValue, sendJsonRequest } from '../main/json-request-body.js';
import { applyCustomJson, defineProvider, isContextLengthCode, prepareProviderInvocation } from '../main/provider-api.js';
import { PERSISTENT_DEADLINE } from '../shared/model-reasoning.js';

function streamErrorCode(error) {
  if (isContextLengthCode(error?.type)) return error.type;
  return error?.code ?? (error?.type === 'overloaded_error' ? 'server_is_overloaded' : 'stream_error');
}

function resolveMediaContent(item) {
  const media = item[item.type];
  if (!['image_url', 'video_url'].includes(item.type) || !media?.path) return item;
  try {
    return {
      type: item.type,
      [item.type]: {
        url: fileBase64JsonValue(media.path, media.mime ?? (item.type === 'image_url' ? 'image/png' : 'video/mp4')),
      },
    };
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return {
      type: 'text',
      text: `Previously referenced media is unavailable because its local file no longer exists: ${media.path}. Do not infer its contents.`,
    };
  }
}

function toResponsesContent(content) {
  return content.map(resolveMediaContent).map((item) => {
    if (item.type === 'text') return { type: 'input_text', text: item.text };
    if (item.type === 'image_url') {
      return {
        type: 'input_image',
        image_url: item.image_url?.url,
      };
    }
    if (item.type === 'video_url') {
      return {
        type: 'input_video',
        video_url: item.video_url?.url,
      };
    }
    if (item.type === 'file') {
      return {
        type: 'input_file',
        filename: item.file?.filename,
        file_data: item.file?.file_data,
      };
    }
    return item;
  });
}

function toChatContent(content) {
  return content.map(resolveMediaContent);
}

function savedContinuation(message, model) {
  const saved = message[Symbol.for('avi.providerContinuation')];

  return saved?.model === model.id
    && saved.interface === model.interface
    && Array.isArray(saved.items)
    ? saved.items
    : null;
}

function reasoningDetailsFrom(items) {
  return items?.find((item) => item.type === 'reasoning_details')?.details;
}

function withThinkBlock(content, reasoning) {
  const block = `<think>${reasoning}</think>`;

  return Array.isArray(content)
    ? [{ type: 'text', text: block }, ...content]
    : `${block}${content ?? ''}`;
}

function toResponsesInput(message, model, reasoningReuse) {
  const continuation = reasoningReuse === 'metadata' ? savedContinuation(message, model) : null;
  if (continuation) return continuation;

  const reasoning = reasoningReuse === 'think' ? message.reasoning_content : '';

  if (message.role === 'tool') {
    return [{
      type: 'function_call_output',
      call_id: message.tool_call_id,
      output: message.content,
    }];
  }
  if (message.role === 'assistant' && message.tool_calls?.length) {
    const assistantText = reasoning
      ? withThinkBlock(message.content, reasoning)
      : message.content ?? '';
    return [
      ...(assistantText
        ? [{
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: assistantText }],
          }]
        : []),
      ...message.tool_calls.map((toolCall) => ({
        type: 'function_call',
        call_id: toolCall.id,
        name: toolCall.function.name,
        arguments: toolCall.function.arguments,
      })),
    ];
  }

  const { reasoning_content: _reasoningContent, ...inputMessage } = message;
  const content = reasoning ? withThinkBlock(message.content, reasoning) : message.content;
  if (!content?.length) return [];

  return [{
    ...inputMessage,
    content: Array.isArray(content) ? toResponsesContent(content) : content,
  }];
}

const reasoningFormatField = {
  id: 'reasoningFormat',
  label: 'Reasoning effort format',
  type: 'select',
  default: 'default',
  description: 'Controls how the selected reasoning effort is mapped into the request body. Default uses $.reasoning_effort for Chat completions and $.reasoning.effort for Responses.',
  options: [
    { value: 'default', label: 'Default (by interface)' },
    { value: 'modern', label: 'Modern ($.reasoning.effort)' },
    { value: 'anthropic', label: 'Anthropic ($.reasoning.max_tokens)' },
    { value: 'qwen', label: 'Qwen ($.enable_thinking + $.thinking_budget)' },
    { value: 'mistral', label: 'Mistral ($.reasoning_effort + thinking chunks)' },
  ],
};
const reasoningReuseField = {
  id: 'reasoningReuse',
  label: 'Reasoning reuse',
  type: 'select',
  default: 'metadata',
  description: 'Controls how previous assistant reasoning is sent back to the model.',
  options: [
    { value: 'metadata', label: 'Forward as metadata' },
    { value: 'think', label: 'Forward as <think> block' },
    { value: 'none', label: 'Do not forward reasoning' },
  ],
};
const inferenceParameterFields = [
  {
    id: 'temperature',
    label: 'Temperature',
    placeholder: 'Optional, for example 0.7',
    description: 'Sent as temperature only when set.',
  },
  {
    id: 'topK',
    label: 'Top K',
    placeholder: 'Optional, for example 40',
    description: 'Sent as top_k only when set.',
  },
];
const customJsonField = {
  id: 'customJson',
  label: 'Custom JSON',
  type: 'json',
  placeholder: '{\n  "service_tier": "priority"\n}',
  description: 'Object recursively merged into every request body. Model custom JSON is merged after it.',
};
const reasoningBudgets = {
  none: 0,
  minimal: 0,
  low: 512,
  medium: 1_516,
  high: 4_096,
  xhigh: 16_384,
  max: 32_768,
};

function serializeTools(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }));
}

const expiredDeadlineMessage = 'The Persistent deadline expired. Send a new message to continue.';

function latestDeadline(toolHistory) {
  for (let index = toolHistory.length - 1; index >= 0; index--) {
    const deadline = toolHistory[index].continuation?.findLast((item) => item.type === 'reasoning_deadline');
    if (deadline) return deadline;
  }
}

export const responsesApi = {
  requiresTerminalEvent: true,
  continuationAfterCompaction({ reasoningEffort, toolHistory, previous }) {
    if (reasoningEffort !== 'persistent') return;
    // 2026-12-11: the summary replaces tool rounds, not the server's absolute cutoff.
    const deadline = latestDeadline(toolHistory);
    return deadline ? [deadline] : previous;
  },
  async createBody({
    provider,
    model,
    messages,
    reasoningEffort,
    tools,
    toolHistory,
    invocationContext,
  }) {
    const prepared = await prepareProviderInvocation(invocationContext);
    const serializedTools = serializeTools(tools);
    const persistent = reasoningEffort === 'persistent';
    const reasoningReuse = persistent ? 'metadata' : provider.reasoningReuse || 'metadata';
    const compacted = persistent ? invocationContext?.compactedContinuation : null;
    const deadline = persistent && (latestDeadline(toolHistory) ?? compacted?.[0]);
    if (deadline && Date.parse(deadline.deadline) <= Date.now()) {
      const error = new Error(expiredDeadlineMessage);
      error.code = 'reasoning_deadline_exceeded';
      throw error;
    }

    const body = applyCustomJson({
      model: model.modelId,
      ...inferenceRequestFields(model),
      ...(model.context?.output ? { max_output_tokens: model.context.output } : {}),
      ...(prepared.dynamicContext ? { instructions: prepared.dynamicContext } : {}),
      input: [
        ...messages.flatMap((message) => toResponsesInput(message, model, reasoningReuse)),
        ...(compacted ?? []),
        ...toolHistory.flatMap((round) => {
          const continuation = reasoningReuse === 'metadata' ? round.continuation ?? [] : [];
          const assistantText = reasoningReuse === 'think' && round.reasoningContent
            ? withThinkBlock(round.assistantContent, round.reasoningContent)
            : round.assistantContent;

          return [
            ...continuation,
            ...(assistantText && !continuation.some((item) => item.type === 'message')
              ? [{
                  type: 'message',
                  role: 'assistant',
                  content: [{ type: 'output_text', text: assistantText }],
                }]
              : []),
            ...round.toolCalls
              .filter((toolCall) => !continuation.some((item) => (
                item.type === 'function_call' && item.call_id === toolCall.callId
              )))
              .map((toolCall) => ({
                type: 'function_call',
                call_id: toolCall.callId,
                name: toolCall.name,
                arguments: toolCall.argumentsText,
              })),
            ...round.results.flatMap((result) => [
              {
                type: 'function_call_output',
                call_id: result.callId,
                output: result.output,
              },
              ...(result.mediaContent?.length
                ? [{
                    type: 'message',
                    role: 'user',
                    content: toResponsesContent(result.mediaContent),
                  }]
                : []),
            ]),
            ...(round.messages ?? []).filter((message) => message.content?.length).map((message) => ({
              ...message,
              content: Array.isArray(message.content)
                ? toResponsesContent(message.content)
                : message.content,
            })),
          ];
        }),
      ],
      ...(serializedTools.length > 0
        ? {
            tools: serializedTools.map((tool) => ({
              type: 'function',
              ...tool,
              strict: false,
            })),
          }
        : {}),
      stream: true,
      store: false,
      ...reasoningRequestFields(persistent ? null : reasoningEffort, provider.reasoningFormat, 'modern'),
      ...(model.serviceTier ? { service_tier: model.serviceTier } : {}),
    }, provider, model);
    if (!persistent) return body;

    // 2026-12-11: custom JSON can specify a fixed effort or truncation, both incompatible with Persistent.
    delete body.reasoning_effort;
    delete body.truncation;
    body.store = false;
    body.reasoning = {
      ...body.reasoning,
      experimental: {
        ...body.reasoning?.experimental,
        persistent: { deadline: PERSISTENT_DEADLINE },
      },
    };
    delete body.reasoning.effort;
    body.include = [...new Set([...(body.include ?? []), 'reasoning.encrypted_content'])];
    body.tools ??= [];
    if (!body.tools.some((tool) => tool.type === 'clock')) body.tools.push({ type: 'clock' });
    return body;
  },
  eventsFrom(payload) {
    if (payload?.type === 'response.output_text.delta' && payload.delta) {
      return [{ type: 'content', text: payload.delta }];
    }
    if (
      [
        'response.reasoning_summary_text.delta',
        'response.reasoning_text.delta',
        'response.reasoning.delta',
      ].includes(payload?.type)
      && payload.delta
    ) {
      return [{ type: 'reasoning', text: payload.delta }];
    }
    if (payload?.type === 'response.output_item.added' && payload.item?.type === 'function_call') {
      return [{
        type: 'tool-call',
        key: payload.item.id ?? `response:${payload.output_index ?? 0}`,
        callId: payload.item.call_id ?? null,
        name: payload.item.name ?? null,
        argumentsText: payload.item.arguments ?? '',
        replaceArguments: true,
      }];
    }
    if (payload?.type === 'response.function_call_arguments.delta') {
      return [{
        type: 'tool-call',
        key: payload.item_id ?? `response:${payload.output_index ?? 0}`,
        argumentsDelta: payload.delta ?? '',
      }];
    }
    if (payload?.type === 'response.output_item.done') {
      const itemType = payload.item?.type === 'function_call'
        ? 'tool-call'
        : payload.item?.type === 'reasoning'
          ? 'reasoning'
          : 'content';
      return [
        ...(payload.item?.type === 'function_call'
          ? [{
              type: 'tool-call',
              key: payload.item.id ?? `response:${payload.output_index ?? 0}`,
              callId: payload.item.call_id ?? null,
              name: payload.item.name ?? null,
              argumentsText: payload.item.arguments ?? '',
              replaceArguments: true,
            }]
          : []),
        {
          type: 'continuation-item',
          index: payload.output_index,
          item: payload.item,
        },
        { type: 'item-complete', itemType },
      ];
    }
    if (payload?.type === 'response.function_call_arguments.done') {
      const item = payload.item ?? payload;
      return [{
        type: 'tool-call',
        key: item.id ?? payload.item_id ?? `response:${payload.output_index ?? 0}`,
        callId: item.call_id ?? null,
        name: item.name ?? null,
        argumentsText: item.arguments ?? payload.arguments ?? '',
        replaceArguments: true,
      }];
    }
    if (['response.completed', 'response.done', 'response.incomplete'].includes(payload?.type)) {
      const usage = payload.response?.usage;
      const events = Array.isArray(payload.response?.output)
        ? [{ type: 'continuation', items: payload.response.output }]
        : [];
      if (usage) {
        events.push({ type: 'usage', usage: normalizeUsage(usage) });
      }
      if (payload.type === 'response.incomplete') {
        const reason = payload.response?.incomplete_details?.reason;
        const expired = reason === 'reasoning_deadline_exceeded';
        events.push({
          type: 'error',
          code: expired ? reason : 'response_incomplete',
          message: expired
            ? expiredDeadlineMessage
            : reason ?? 'The provider returned an incomplete response.',
        });
      } else {
        events.push({ type: 'stream-complete', status: payload.type });
      }
      return events;
    }
    if (payload?.type === 'response.failed' || payload?.type === 'error' || payload?.error) {
      const error = payload.response?.error ?? payload.error ?? payload;
      return [{
        type: 'error',
        code: streamErrorCode(error),
        message: error?.message ?? error?.error ?? 'The provider returned an error while streaming.',
        status: error?.status ?? error?.status_code ?? payload?.status,
      }];
    }
    return [];
  },
};

function singleFieldReasoning(state, index, delta, detailsText, partsReasoning) {
  // 2026-12-25: Equivalent streams can split the same text at different offsets.
  // Once selected, a missing field means no new text, not a switch to another copy.
  const fields = state.reasoningFields ??= new Map();
  const sources = [delta.reasoning_content, delta.reasoning, detailsText, partsReasoning];
  if (!fields.has(index)) {
    const source = sources.findIndex((text) => typeof text === 'string' && text.length > 0);
    if (source < 0) return '';
    fields.set(index, source);
  }
  const text = sources[fields.get(index)];
  return typeof text === 'string' ? text : '';
}

export const chatCompletionsApi = {
  async createBody({
    provider,
    model,
    messages,
    reasoningEffort,
    tools,
    toolHistory,
    invocationContext,
  }) {
    const prepared = await prepareProviderInvocation(invocationContext);
    const serializedTools = serializeTools(tools);

    return applyCustomJson({
      model: model.modelId,
      ...inferenceRequestFields(model),
      ...(model.context?.output ? { max_completion_tokens: model.context.output } : {}),
      messages: [
        ...(prepared.dynamicContext
          ? [{ role: 'system', content: prepared.dynamicContext }]
          : []),
        ...messages.map((message) => toChatReasoningMessage({
          ...message,
          content: Array.isArray(message.content)
            ? toChatContent(message.content)
            : message.content,
        }, provider, reasoningDetailsFrom(savedContinuation(message, model)))),
        ...toolHistory.flatMap((round) => [
          toChatReasoningMessage({
            role: 'assistant',
            content: round.assistantContent || null,
            ...(round.reasoningContent ? { reasoning_content: round.reasoningContent } : {}),
            ...(round.toolCalls.length > 0
              ? {
                  tool_calls: round.toolCalls.map((toolCall) => ({
                    id: toolCall.callId,
                    type: 'function',
                    function: {
                      name: toolCall.name,
                      arguments: toolCall.argumentsText,
                    },
                  })),
                }
              : {}),
          }, provider, reasoningDetailsFrom(round.continuation)),
          ...round.results.map((result) => ({
            role: 'tool',
            tool_call_id: result.callId,
            content: result.output,
          })),
          ...round.results
            .filter((result) => result.mediaContent?.length)
            .map((result) => ({ role: 'user', content: toChatContent(result.mediaContent) })),
          ...(round.messages ?? []).map((message) => ({
            ...message,
            content: Array.isArray(message.content)
              ? toChatContent(message.content)
              : message.content,
          })),
        ]),
      ],
      ...(serializedTools.length > 0
        ? {
            tools: serializedTools.map((tool) => ({
              type: 'function',
              function: {
                ...tool,
                strict: false,
              },
            })),
          }
        : {}),
      stream: true,
      stream_options: { include_usage: true },
      ...reasoningRequestFields(reasoningEffort, provider.reasoningFormat, 'chat'),
    }, provider, model);
  },
  eventsFrom(payload, state = {}) {
    const events = [];

    if (payload?.error) {
      events.push({
        type: 'error',
        code: streamErrorCode(payload.error),
        message: payload.error.message ?? payload.error.error ?? String(payload.error),
        status: payload.error.status ?? payload.error.status_code ?? payload.status,
      });
    }

    for (const choice of payload?.choices ?? []) {
      const delta = choice?.delta;
      if (!delta) continue;

      const incomingDetails = Array.isArray(delta.reasoning_details) ? delta.reasoning_details : [];
      if (incomingDetails.length > 0) {
        const details = state.reasoningDetails ??= [];
        for (const detail of incomingDetails) {
          const last = details.at(-1);
          const textField = { 'reasoning.text': 'text', 'reasoning.summary': 'summary' }[detail?.type];
          if (textField && last?.type === detail.type && last.index === detail.index) {
            Object.assign(last, { ...detail, [textField]: `${last[textField] ?? ''}${detail[textField] ?? ''}` });
          } else {
            details.push({ ...detail });
          }
        }
        events.push({ type: 'continuation', items: [{ type: 'reasoning_details', details }] });
      }
      const detailsText = incomingDetails
        .map((item) => item?.text ?? item?.summary ?? '')
        .filter(Boolean)
        .join('');
      const contentParts = Array.isArray(delta.content) ? delta.content : [];
      const partsReasoning = contentParts
        .filter((part) => part?.type === 'thinking')
        .flatMap((part) => Array.isArray(part.thinking) ? part.thinking : [part.thinking])
        .map((item) => typeof item === 'string' ? item : item?.text ?? '')
        .join('');
      const reasoning = state.advancedSettings?.singleReasoningField === true
        ? singleFieldReasoning(state, choice.index ?? 0, delta, detailsText, partsReasoning)
        : detailsText || delta.reasoning || delta.reasoning_content || partsReasoning;
      const content = typeof delta.content === 'string'
        ? delta.content
        : contentParts
          .filter((part) => part?.type === 'text')
          .map((part) => part.text ?? '')
          .join('');

      if (reasoning) {
        events.push({ type: 'reasoning', text: reasoning });
      }
      if (content) {
        events.push({ type: 'content', text: content });
      }
      const recoverArguments = state.advancedSettings?.recoverDuplicatedToolCallArguments === true;
      if (recoverArguments && choice.finish_reason && !['tool_calls', 'stop'].includes(choice.finish_reason)) {
        state.toolArgumentCandidates = null;
      }
      const calls = delta.tool_calls ?? [];
      for (const [position, toolCall] of calls.entries()) {
        if (!Number.isInteger(toolCall.index) || toolCall.index < 0) {
          events.push({
            type: 'error',
            code: 'provider_error',
            message: 'The provider returned a tool call without a valid non-negative integer index.',
          });
          continue;
        }
        const key = `chat:${choice.index ?? 0}:${toolCall.index}`;
        const argumentsDelta = toolCall.function?.arguments ?? '';
        if (recoverArguments && typeof argumentsDelta !== 'string') state.toolArgumentCandidates = null;
        if (recoverArguments && state.toolArgumentCandidates !== null && argumentsDelta) {
          // 2026-12-25: Some gateways repeat entire entries. Until fixed upstream, only
          // consider adjacent copies in one array; repeated text across events can be intentional.
          const candidates = state.toolArgumentCandidates ??= new Map();
          const duplicate = position > 0 && isDeepStrictEqual(calls[position - 1], toolCall);
          if (!duplicate) candidates.set(key, (candidates.get(key) ?? '') + argumentsDelta);
        }
        events.push({
          type: 'tool-call',
          key,
          callId: typeof toolCall.id === 'string' && toolCall.id.trim() ? toolCall.id : null,
          name: typeof toolCall.function?.name === 'string' && toolCall.function.name.trim()
            ? toolCall.function.name
            : null,
          argumentsDelta,
        });
      }
      if (choice.finish_reason === 'error') {
        events.push({
          type: 'error',
          code: 'stream_error',
          message: 'The provider returned an error while streaming.',
        });
      }
    }

    if (payload?.usage) {
      events.push({ type: 'usage', usage: normalizeUsage(payload.usage) });
    }

    return events;
  },
};

export const openAiCompatibleProviderTypes = [
  defineProvider({
    descriptor: {
      id: 'responses',
      name: 'OpenAI Compatible',
      description: 'Responses API',
      endpoint: '/v1/responses',
      icon: 'server',
      connection: 'custom',
      models: 'custom',
      supportsModelListing: true,
      fields: [reasoningFormatField, reasoningReuseField, customJsonField],
      modelFields: inferenceParameterFields,
    },
    ...responsesApi,
    request: (context) => requestOpenAiCompatible(context, '/v1/responses'),
    listAvailableModels: (context) => listOpenAiCompatibleModels(context, '/v1/responses'),
  }),
  defineProvider({
    descriptor: {
      id: 'chat-completions',
      name: 'OpenAI Compatible',
      description: 'Chat completions API',
      endpoint: '/v1/chat/completions',
      icon: 'server',
      connection: 'custom',
      models: 'custom',
      supportsModelListing: true,
      fields: [reasoningFormatField, reasoningReuseField, customJsonField],
      modelFields: inferenceParameterFields,
      advancedSettings: [
        {
          id: 'singleReasoningField',
          label: 'Use a single reasoning field',
          description: 'Read only the first non-empty reasoning field for each response. This prevents repeats when multiple fields carry the same text. Leave off if fields contain different parts of the reasoning.',
        },
        {
          id: 'recoverDuplicatedToolCallArguments',
          label: 'Recover duplicated tool call arguments',
          description: 'If tool arguments are invalid JSON, try removing consecutive identical entries within the same streaming event. Valid JSON is never changed. Review recovered arguments before approval.',
        },
        {
          id: 'normalizeStreamOrder',
          label: 'Normalize stream order',
          description: 'Show and save reasoning first, then text, then tool calls within each request. Use the same order in conversation history. Leave off if the model intentionally interleaves them.',
        },
      ],
    },
    ...chatCompletionsApi,
    request: (context) => requestOpenAiCompatible(context, '/v1/chat/completions'),
    listAvailableModels: (context) => listOpenAiCompatibleModels(context, '/v1/chat/completions'),
  }),
];

function inferenceRequestFields(model) {
  return [
    ['temperature', model.temperature],
    ['top_k', model.topK],
  ].reduce((fields, [requestKey, value]) => {
    const input = String(value ?? '').trim();
    if (!input) return fields;

    const numericValue = Number(input);
    if (!Number.isFinite(numericValue)) {
      throw new Error(`${requestKey === 'top_k' ? 'Top K' : 'Temperature'} must be a valid number.`);
    }
    fields[requestKey] = numericValue;
    return fields;
  }, {});
}

function reasoningRequestFields(reasoningEffort, format, interfaceFormat) {
  if (!reasoningEffort) return {};
  const budget = reasoningBudgets[reasoningEffort] ?? 0;

  return {
    chat: { reasoning_effort: reasoningEffort },
    modern: { reasoning: { effort: reasoningEffort } },
    anthropic: { reasoning: { max_tokens: budget } },
    qwen: {
      enable_thinking: budget > 0,
      thinking_budget: budget,
    },
    mistral: { reasoning_effort: reasoningEffort },
  }[!format || format === 'default' ? interfaceFormat : format];
}

function toChatReasoningMessage({ reasoning_content: reasoning, ...message }, provider, reasoningDetails) {
  const reasoningReuse = provider.reasoningReuse || 'metadata';
  if (reasoningReuse === 'none') return message;
  if (reasoningReuse === 'think') {
    return reasoning ? { ...message, content: withThinkBlock(message.content, reasoning) } : message;
  }
  if (reasoningDetails?.length) return { ...message, reasoning_details: reasoningDetails };
  if (!reasoning) return message;
  if (provider.reasoningFormat !== 'mistral') return { ...message, reasoning_content: reasoning };

  return {
    ...message,
    content: [
      { type: 'thinking', thinking: [{ type: 'text', text: reasoning }], closed: true },
      ...(Array.isArray(message.content)
        ? message.content
        : message.content
          ? [{ type: 'text', text: message.content }]
          : []),
    ],
  };
}

function openAiCompatibleEndpoint(baseUrl, interfacePath, path) {
  const trimmedUrl = baseUrl.replace(/\/+$/, '');
  const rootUrl = trimmedUrl.endsWith(interfacePath)
    ? trimmedUrl.slice(0, -interfacePath.length)
    : trimmedUrl;

  return rootUrl.endsWith('/v1')
    ? `${rootUrl}${path.slice(3)}`
    : `${rootUrl}${path}`;
}

async function listOpenAiCompatibleModels({ provider }, interfacePath) {
  const response = await fetch(openAiCompatibleEndpoint(provider.baseUrl, interfacePath, '/v1/models'), {
    headers: {
      Accept: 'application/json',
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Model listing failed with HTTP ${response.status}.`);

  const payload = await response.json().catch(() => null);
  if (!Array.isArray(payload?.data)) throw new Error('The provider returned an invalid model list.');
  return payload.data.map((model) => ({ id: model?.id }));
}

function requestOpenAiCompatible({ provider, model, body, signal }, interfacePath) {
  return sendJsonRequest(openAiCompatibleEndpoint(provider.baseUrl, interfacePath, interfacePath), {
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    },
    value: body,
    signal,
    logContext: { model: model?.modelId, providerId: provider.id },
  });
}

function normalizeUsage(usage) {
  const inputTokens = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? usage.completion_tokens ?? 0;

  return {
    inputTokens,
    outputTokens,
    cachedInputTokens:
      usage.input_tokens_details?.cached_tokens
      ?? usage.prompt_tokens_details?.cached_tokens
      ?? 0,
    reasoningTokens:
      usage.output_tokens_details?.reasoning_tokens
      ?? usage.completion_tokens_details?.reasoning_tokens
      ?? 0,
    totalTokens: usage.total_tokens ?? inputTokens + outputTokens,
  };
}
