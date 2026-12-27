import { randomUUID } from 'node:crypto';
import { mediaSizeLimitOptions } from '../shared/attachments.js';
import { modelReasoningOptions } from '../shared/model-reasoning.js';
import { isContextLengthCode, normalizeProviderHarness } from './provider-api.js';
import { traceError, traceVerbose } from './trace-log.js';
import { withRequestDiagnostics, reportRequestFailure, captureResponse } from './request-diagnostics.js';
import { storeConversationMedia } from './storage/media-store.js';

const EMPTY_PROVIDER_CONTRIBUTIONS = Object.freeze({
  models: Object.freeze([]),
  tools: Object.freeze([]),
  auxiliaryPanels: Object.freeze([]),
  usageProviders: Object.freeze([]),
});
const SERVER_CONNECT_TIMEOUT_MS = 2 * 60_000;
const NORMAL_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];
const GOAL_RETRY_DELAYS_MS = [1_000, 4_000, 8_000, 30_000, 60_000, 5 * 60_000];
const CONNECTION_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
]);

const isConnectionError = (error) => [error, error?.cause]
  .some((candidate) => candidate && CONNECTION_ERROR_CODES.has(candidate.code));

// Proxies built on Go relay an aborted upstream socket as text, not as an error code. Windows
// reports WSAECONNABORTED with this message, which arrives wrapped in internal_server_error.
const HOST_CONNECTION_ABORTED = 'An established connection was aborted by the software in your host machine';

const MEDIA_CAPABILITIES = {
  image_url: 'images',
  video_url: 'video',
  input_audio: 'audio',
  file: 'pdfFiles',
};

function exportUnsupportedMedia(content, model, conversationId) {
  return content.map((item) => {
    const capability = MEDIA_CAPABILITIES[item?.type];
    if (!capability) return item;

    const media = item[item.type];
    const mime = media?.mime ?? media?.file_data?.match(/^data:([^;,]+)/)?.[1];
    const supported = model.capabilities?.[capability]
      && (item.type !== 'file' || (mime ?? 'application/pdf') === 'application/pdf');
    if (supported) return item;

    const path = (conversationId ? storeConversationMedia(item, conversationId) : item)[item.type]?.path;
    return {
      type: 'text',
      text: path
        ? `This media is not supported as direct input by ${model.name}, so it was exported to: ${path}`
        : `This media is not supported as direct input by ${model.name} and could not be exported.`,
    };
  });
}

function normalizeCustomJson(value, label) {
  const json = String(value ?? '').trim();
  if (!json) return '';

  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return json;
}

function recoverToolArguments(toolCall, candidate) {
  if (!candidate || candidate === toolCall.argumentsText) return false;
  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  } catch {
    return false;
  }
  toolCall.argumentsText = candidate;
  return true;
}

function normalizeAdvancedSettings(descriptor, values) {
  if (!descriptor?.advancedSettings?.length || values === undefined) return {};
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error('Advanced Settings must be an object.');
  }

  const advancedSettings = {};
  for (const { id, label } of descriptor.advancedSettings) {
    if (!Object.hasOwn(values, id)) continue;
    if (typeof values[id] !== 'boolean') throw new Error(`${label} must be a boolean.`);
    advancedSettings[id] = values[id];
  }
  return Object.keys(advancedSettings).length ? { advancedSettings } : {};
}

function normalizeDescriptorField(field, value, label) {
  const fieldValue = field.type === 'json'
    ? normalizeCustomJson(value, label)
    : String(value ?? field.default ?? '');
  if (Array.isArray(field.options) && !field.options.some((option) => option.value === fieldValue)) {
    throw new Error(`Choose a valid value for "${label}".`);
  }
  return fieldValue;
}

export class ModelProvider {
  constructor(config, implementation, services) {
    this.config = config;
    this.implementation = implementation;
    this.services = services;
    this.harness = normalizeProviderHarness(implementation.descriptor?.harness);
  }

  async releaseSession({ conversationId, reason }) {
    if (this.harness.session !== 'stateful' || typeof this.implementation.releaseSession !== 'function') return;
    await this.implementation.releaseSession({
      provider: this.config,
      conversationId,
      reason,
      services: this.services,
    });
  }

  listModels() {
    if (!this.config.enabled) return [];

    const contributedModels = this.getContributions().models;
    const configuredModelIds = new Set(this.config.models.map((model) => model.id));
    const models = [
      ...contributedModels.filter((model) => !configuredModelIds.has(model.id)),
      ...this.config.models,
    ];

    return models.map((model) => ({
      ...model,
      id: `${this.config.id}:${model.instanceId ?? model.id}`,
      modelId: model.modelId ?? model.id,
      providerId: this.config.id,
      providerName: this.config.name,
      interface: this.config.interface,
      endpoint: this.implementation.descriptor.endpoint,
    })).filter((model) => model.enabled !== false);
  }

  getContributions(context = {}) {
    if (!this.config.enabled || typeof this.implementation.getContributions !== 'function') {
      return EMPTY_PROVIDER_CONTRIBUTIONS;
    }

    const contributions = this.implementation.getContributions({
      ...context,
      provider: this.config,
      services: this.services,
    });

    return {
      models: Array.isArray(contributions?.models) ? contributions.models : [],
      tools: Array.isArray(contributions?.tools)
        ? [...new Map(contributions.tools.map((tool) => [tool?.name, tool])).values()]
        : [],
      auxiliaryPanels: Array.isArray(contributions?.auxiliaryPanels)
        ? contributions.auxiliaryPanels
        : [],
      usageProviders: Array.isArray(contributions?.usageProviders)
        ? contributions.usageProviders
        : [],
    };
  }

  async stream({
    model,
    messages,
    tools,
    toolHistory,
    reasoningEffort = null,
    invocationContext = {},
    signal,
    onEvent,
  }) {
    return withRequestDiagnostics({ model: model.modelId, providerId: this.config.id }, async () => {
    if (reasoningEffort && !model.reasoning.includes(reasoningEffort)) {
      throw new Error(`Reasoning effort "${reasoningEffort}" is not supported by ${model.name}.`);
    }

    const exportMedia = (content) => exportUnsupportedMedia(content, model, invocationContext.conversationId);

    // Providers and gateways drop or reject empty tool outputs, leaving their tool calls unanswered.
    const nonEmptyToolOutput = (output) => (
      (typeof output === 'string' ? output.trim() : output?.length) ? output : '<empty>'
    );

    const body = await this.implementation.createBody({
      provider: this.config,
      model,
      messages: messages.map((message) => {
        if (message.role === 'tool') return { ...message, content: nonEmptyToolOutput(message.content) };
        return message.role === 'user' && Array.isArray(message.content)
          ? { ...message, content: exportMedia(message.content) }
          : message;
      }),
      reasoningEffort,
      tools,
      toolHistory: toolHistory?.map((round) => ({
        ...round,
        results: round.results.map((result) => ({
          ...result,
          output: nonEmptyToolOutput(result.output),
          ...(result.mediaContent?.length ? { mediaContent: exportMedia(result.mediaContent) } : {}),
        })),
      })),
      invocationContext: { ...invocationContext, effectiveModelId: model.id },
    });
    invocationContext.onPrepared?.();
    const goalMode = invocationContext.workMode === 'goal';
    const traceOperation = invocationContext.traceOperation
      ?? (invocationContext.quickChat
        ? 'quick-chat'
        : invocationContext.auxiliary
          ? 'auxiliary'
          : 'chat');
    // Providers that retry internally are not replayed in normal chats; Goal mode still recovers from exhausted provider retries.
    const retryDelays = goalMode
      ? GOAL_RETRY_DELAYS_MS
      : this.harness.retries === 'provider' ? [] : NORMAL_RETRY_DELAYS_MS;
    const maxAttempts = goalMode ? Infinity : retryDelays.length + 1;
    let assistantContent = '';
    let completedContinuation = null;
    const continuationItems = new Map();
    const toolCalls = new Map();
    let retryVisible = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const attemptStartedAt = Date.now();
      const attemptController = new AbortController();
      const attemptSignal = AbortSignal.any([signal, attemptController.signal]);
      let connectTimedOut = false;
      let response;
      let retryError = null;
      let streamChunkCount = 0;
      let streamBytes = 0;
      let sseEventCount = 0;
      let receivedDoneMarker = false;
      let receivedOutput = false;
      let receivedTerminalEvent = this.implementation.requiresTerminalEvent !== true;
      let completionEvent = receivedTerminalEvent ? 'not-required' : 'missing';
      const attemptToolKeys = new Set();
      const eventState = {};
      if (this.implementation.descriptor?.advancedSettings?.length) {
        eventState.advancedSettings = { ...this.config.advancedSettings, ...model.advancedSettings };
      }
      const connectTimeout = setTimeout(() => {
        connectTimedOut = true;
        attemptController.abort(new Error('The server did not respond within 2 minutes.'));
      }, SERVER_CONNECT_TIMEOUT_MS);
      traceVerbose('provider.attempt-started', {
        provider_id: this.config.id,
        model: model.modelId,
        attempt,
      });

      try {
        response = await this.implementation.request({
          provider: this.config,
          model,
          body,
          signal: attemptSignal,
          invocationContext,
          services: this.services,
        });
      } catch (error) {
        if (signal.aborted) {
          throw signal.reason instanceof Error ? signal.reason : error;
        }
        if (!connectTimedOut && !(error instanceof TypeError) && !isConnectionError(error)) {
          throw error;
        }
        traceError(connectTimedOut ? 'provider.connect-timeout' : 'provider.transport-error', {
          provider_id: this.config.id,
          model: model.modelId,
          attempt,
          duration_ms: Date.now() - attemptStartedAt,
          ...(!connectTimedOut && {
            error: error instanceof Error ? error.message : String(error),
          }),
        });
        retryError = connectTimedOut
          ? {
              code: 'server_timeout',
              message: 'The server did not respond within 2 minutes.',
            }
          : {
              code: 'provider_error',
              message: error.message || 'The provider connection was interrupted.',
            };
      } finally {
        clearTimeout(connectTimeout);
      }

      if (response) {
        response = captureResponse(response, {
          model: model.modelId,
          providerId: this.config.id,
          method: 'POST',
          url: response.url,
        });
        onEvent({
          type: 'request-connected',
          connectMs: Date.now() - attemptStartedAt,
          ...(eventState.advancedSettings?.normalizeStreamOrder === true ? { normalizeStreamOrder: true } : {}),
        });
      }
      const retryableResponse = response?.status >= 500 && response.status <= 599;
      if (retryableResponse) {
        traceVerbose('provider.retryable-response', {
          provider_id: this.config.id,
          model: model.modelId,
          attempt,
          http_status: response.status,
        });
        retryError = {
          code: `http_${response.status}`,
          message: await response.text() || `${response.status} ${response.statusText}`,
        };
      }

      if (!retryError) {
        if (!response.ok) {
          const responseText = await response.text();
          const error = new Error(responseText || `${response.status} ${response.statusText}`);
          error.status = response.status;
          throw error;
        }
        if (!response.body) {
          throw new Error('The provider returned no streaming body.');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let receivedReasoning = false;
        let activeItemType = null;
        const abortReader = () => {
          reader.cancel(signal.reason).catch(() => {});
        };
        signal.addEventListener('abort', abortReader, { once: true });

        try {
          if (signal.aborted) abortReader();
          while (true) {
            let chunk;
            try {
              chunk = await reader.read();
            } catch (error) {
              if (signal.aborted) {
                throw signal.reason instanceof Error ? signal.reason : error;
              }
              if (!(error instanceof TypeError) && !isConnectionError(error)) throw error;
              traceError('provider.stream-transport-error', {
                provider_id: this.config.id,
                model: model.modelId,
                attempt,
                duration_ms: Date.now() - attemptStartedAt,
                error: error.message,
              });
              retryError = {
                code: 'provider_error',
                message: error.message || 'The provider stream was interrupted.',
              };
              break;
            }
            const { value, done } = chunk;
            if (signal.aborted) {
              throw signal.reason instanceof Error
                ? signal.reason
                : new Error('The request was aborted.');
            }
            if (value?.byteLength) {
              streamChunkCount += 1;
              streamBytes += value.byteLength;
            }
            buffer = (
              buffer + decoder.decode(value ?? new Uint8Array(), { stream: !done })
            ).replaceAll('\r\n', '\n');
            const blocks = buffer.split('\n\n');
            buffer = done ? '' : blocks.pop() ?? '';

            for (const block of blocks) {
              const payload = block
                .split('\n')
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trimStart())
                .join('\n')
                .trim();
              if (!payload) continue;
              if (payload === '[DONE]') {
                receivedDoneMarker = true;
                continue;
              }
              sseEventCount += 1;

              let json;
              try {
                json = JSON.parse(payload);
              } catch (error) {
                traceError('provider.sse-parse-error', {
                  provider_id: this.config.id,
                  model: model.modelId,
                  attempt,
                  error: error instanceof Error ? error.message : String(error),
                });
                throw new Error('The provider returned an invalid SSE payload.');
              }

              let events;
              try {
                events = [...this.implementation.eventsFrom(json, eventState)];
              } catch (error) {
                // Providers that parse tool arguments eagerly fail the whole attempt here.
                if (error?.code !== 'incomplete_tool_call') throw error;
                traceError('provider.incomplete-tool-call', {
                  provider_id: this.config.id,
                  model: model.modelId,
                  attempt,
                  error: error instanceof Error ? error.message : String(error),
                });
                retryError = { code: error.code, message: error.message };
                break;
              }

              for (const event of events) {
                if (event.type === 'stream-complete') {
                  receivedTerminalEvent = true;
                  completionEvent = event.status ?? 'completed';
                  continue;
                }
                if (
                  event.type === 'error'
                  && (
                    event.code === 'server_error'
                    || event.code === 'provider_error'
                    || event.code === 'server_is_overloaded'
                    || event.code === 'overloaded'
                    || event.code === 'gateway_request_timeout'
                    || event.code === 'stream_read_timeout'
                    || event.code === 'upstream_stream_read_error'
                    || event.code === 'smart_route_stream_commit_failure'
                    || event.code === 'service_unavailable'
                    || (
                      event.code === 'internal_server_error'
                      && String(event.message ?? '').includes(HOST_CONNECTION_ABORTED)
                    )
                  )
                ) {
                  retryError = event;
                  break;
                }

                let normalizedEvent = event;
                if (event.type === 'continuation-item') {
                  continuationItems.set(event.index ?? continuationItems.size, event.item);
                  continue;
                }
                if (event.type === 'item-complete') {
                  onEvent({
                    ...event,
                    itemType: event.itemType ?? activeItemType,
                  });
                  activeItemType = null;
                  continue;
                }
                if (event.type === 'continuation') {
                  completedContinuation = event.items;
                  continue;
                }
                const semanticItemType = ['content', 'reasoning', 'tool-call'].includes(event.type)
                  ? event.type
                  : null;
                if (semanticItemType && activeItemType && activeItemType !== semanticItemType) {
                  onEvent({ type: 'item-complete', itemType: activeItemType });
                }
                if (semanticItemType) activeItemType = semanticItemType;
                if (event.type === 'content') {
                  assistantContent += event.text;
                }
                if (event.type === 'tool-call') {
                  const key = event.key ?? event.callId;
                  const providerCallId = typeof event.callId === 'string' && event.callId.trim()
                    ? event.callId
                    : null;
                  const existing = toolCalls.get(key) ?? {
                    key,
                    callId: providerCallId ?? `call_${randomUUID()}`,
                    name: null,
                    argumentsText: '',
                  };
                  const providerName = typeof event.name === 'string' && event.name.trim()
                    ? event.name
                    : null;
                  if (providerCallId && providerCallId !== existing.callId) {
                    const error = new Error(`The provider changed the tool call ID for index "${key}".`);
                    error.code = 'provider_error';
                    throw error;
                  }
                  if (providerName && existing.name && providerName !== existing.name) {
                    const error = new Error(`The provider changed the tool call name for index "${key}".`);
                    error.code = 'provider_error';
                    throw error;
                  }
                  existing.name = providerName ?? existing.name;
                  existing.argumentsText = event.replaceArguments
                    ? event.argumentsText
                    : `${existing.argumentsText}${event.argumentsDelta ?? ''}`;
                  toolCalls.set(key, existing);
                  attemptToolKeys.add(key);
                  normalizedEvent = {
                    ...event,
                    callId: existing.callId,
                    name: existing.name,
                  };
                }
                receivedOutput ||= ['content', 'reasoning', 'tool-call'].includes(event.type);
                receivedReasoning ||= event.type === 'reasoning';
                if (retryVisible && receivedOutput) {
                  onEvent({ type: 'retry-clear' });
                  retryVisible = false;
                }
                if (event.type === 'usage') {
                  const inputTokens = event.usage?.inputTokens;
                  const cachedInputTokens = event.usage?.cachedInputTokens;
                  traceVerbose('provider.inference-usage', {
                    thread_id: invocationContext.conversationId,
                    provider_id: this.config.id,
                    interface: this.config.interface,
                    model: model.modelId,
                    operation: traceOperation,
                    round: invocationContext.traceRound,
                    attempt,
                    message_count: messages?.length ?? 0,
                    tool_count: tools?.length ?? 0,
                    tool_history_count: toolHistory?.length ?? 0,
                    input_tokens: inputTokens,
                    cached_input_tokens: cachedInputTokens,
                    cache_ratio: inputTokens > 0 && cachedInputTokens !== undefined
                      ? cachedInputTokens / inputTokens
                      : null,
                    output_tokens: event.usage?.outputTokens,
                    reasoning_tokens: event.usage?.reasoningTokens,
                    total_tokens: event.usage?.totalTokens,
                  });
                }
                onEvent(normalizedEvent);
                if (event.type === 'error') {
                  const error = new Error(event.message);
                  error.code = event.code;
                  const status = Number(event.status);
                  if (Number.isInteger(status) && status >= 400 && status <= 599) {
                    error.status = status;
                  } else if (isContextLengthCode(event.code)) {
                    error.status = 400;
                  }
                  throw error;
                }
              }
              if (retryError) break;
            }

            if (retryError) {
              await reader.cancel();
              break;
            }
            if (done) break;
          }
        } finally {
          signal.removeEventListener('abort', abortReader);
          try {
            await reader.cancel();
          } catch {
            // Preserve the original parsing/transport error if cancellation also fails.
          }
        }

        if (!retryError && !receivedTerminalEvent) {
          traceError('provider.stream-incomplete', {
            thread_id: invocationContext.conversationId,
            provider_id: this.config.id,
            interface: this.config.interface,
            model: model.modelId,
            operation: traceOperation,
            round: invocationContext.traceRound,
            attempt,
            duration_ms: Date.now() - attemptStartedAt,
            stream_chunk_count: streamChunkCount,
            stream_bytes: streamBytes,
            sse_event_count: sseEventCount,
            done_marker: receivedDoneMarker,
            completion_event: completionEvent,
            tool_count: attemptToolKeys.size,
          });
          const error = new Error('The provider stream ended before its completion event.');
          error.code = 'stream_incomplete';
          if (receivedOutput) throw error;
          retryError = { code: error.code, message: error.message };
        }

        if (!retryError) {
          // A clean stream end must still be complete: reasoning with no final
          // content or tool call means the generation was cut short mid-thought.
          if (
            receivedReasoning
            && assistantContent === ''
            && toolCalls.size === 0
          ) {
            const error = new Error(
              'The generation ended in the middle of reasoning without producing an answer.',
            );
            error.code = 'generation_truncated';
            retryError = { code: error.code, message: error.message };
          } else {
            const incompleteToolCall = [...toolCalls.values()].find((toolCall) => {
              if (!toolCall.name || toolCall.argumentsText.trim() === '') return true;
              try {
                JSON.parse(toolCall.argumentsText);
              } catch {
                const candidate = eventState.toolArgumentCandidates?.get(toolCall.key);
                if (!receivedDoneMarker || !recoverToolArguments(toolCall, candidate)) return true;
                onEvent({ type: 'tool-call', ...toolCall, replaceArguments: true });
              }
              return false;
            });
            if (incompleteToolCall) {
              // A model that never finished emitting its tool call produced no usable
              // turn, so replaying the request is the only way to recover.
              retryError = {
                code: 'incomplete_tool_call',
                message: `The generation ended with an incomplete tool call${
                  incompleteToolCall.name ? ` (${incompleteToolCall.name})` : ''
                }. The stream stopped before the call was finished.`,
              };
            } else {
              if (retryVisible) onEvent({ type: 'retry-clear' });
              return {
                assistantContent,
                continuation: completedContinuation ?? [...continuationItems.entries()]
                  .sort(([left], [right]) => left - right)
                  .map(([, item]) => item),
                toolCalls: [...toolCalls.values()],
              };
            }
          }
        }
      }

      if (response) reportRequestFailure(retryError, response);
      const exhausted = attempt === maxAttempts;
      const displayedMaxAttempts = Number.isFinite(maxAttempts) ? retryDelays.length : null;
      if (exhausted) {
        onEvent({
          type: 'error',
          code: retryError.code,
          message: retryError.message,
          retryAttempt: retryDelays.length,
          maxAttempts: displayedMaxAttempts,
        });
        const error = new Error(retryError.message);
        error.code = 'provider_retry_exhausted';
        throw error;
      }

      // The next attempt regenerates the turn from scratch, so partial output from this one is dropped.
      assistantContent = '';
      completedContinuation = null;
      continuationItems.clear();
      toolCalls.clear();
      onEvent({
        type: 'retry',
        code: retryError.code,
        message: retryError.message,
        attempt,
        maxAttempts: displayedMaxAttempts,
        discardOutput: receivedOutput,
      });
      retryVisible = true;

      const retryDelay = retryDelays[Math.min(attempt - 1, retryDelays.length - 1)];
      traceVerbose('provider.retry-scheduled', {
        provider_id: this.config.id,
        model: model.modelId,
        attempt,
        retry_after_ms: retryDelay,
      });
      await new Promise((resolveDelay, rejectDelay) => {
        const retryTimeout = setTimeout(() => {
          signal.removeEventListener('abort', abortDelay);
          resolveDelay();
        }, retryDelay);
        const abortDelay = () => {
          clearTimeout(retryTimeout);
          rejectDelay(signal.reason instanceof Error
            ? signal.reason
            : new Error('The request was aborted.'));
        };
        signal.addEventListener('abort', abortDelay, { once: true });
        if (signal.aborted) abortDelay();
      });
    }
    });
  }
}

export class ModelProviderRegistry {
  #providerTypes;

  constructor({ getProviders, providerTypes, services, routerService = null }) {
    this.getProviders = getProviders;
    this.#providerTypes = providerTypes;
    this.services = services;
    this.routerService = routerService;
  }

  get providerTypes() {
    const types = typeof this.#providerTypes === 'function'
      ? this.#providerTypes()
      : this.#providerTypes;
    return new Map((types ?? []).map((type) => [type.descriptor.id, type]));
  }

  listTypes() {
    return [...this.providerTypes.values()].map((type) => ({
      ...type.descriptor,
      supportsModelListing: type.descriptor.supportsModelListing === true,
      harness: normalizeProviderHarness(type.descriptor.harness),
    }));
  }

  async releaseSessions({ conversationId, reason }) {
    await Promise.all(this.getProviders().map(async (config) => {
      if (!this.providerTypes.has(config.interface)) return;
      try {
        await this.createProvider(config).releaseSession({ conversationId, reason });
      } catch (error) {
        traceError('provider.release-session-error', {
          provider_id: config.id,
          interface: config.interface,
          thread_id: conversationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }));
  }

  normalizeConfig(value) {
    const provider = value && typeof value === 'object' ? value : {};
    const interfaceId = String(provider.interface ?? '').trim();
    const implementation = this.providerTypes.get(interfaceId);
    const name = String(provider.name ?? '').trim();
    const baseUrl = String(provider.baseUrl ?? '').trim().replace(/\/+$/, '');

    if (!name) {
      throw new Error('Provider name is required.');
    }
    if (!implementation) {
      throw new Error('Choose a supported provider interface.');
    }
    if (implementation.descriptor.connection === 'custom') {
      try {
        const url = new URL(baseUrl);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
      } catch {
        throw new Error('Provider base URL must be a valid HTTP or HTTPS URL.');
      }
    }

    const modelInstanceIds = new Set();
    const models = implementation.descriptor.models === 'managed'
      ? []
      : Array.isArray(provider.models)
        ? provider.models.map((model) => {
            const id = String(model?.id ?? '').trim();
            const modelName = String(model?.name ?? '').trim();
            if (!id || !modelName) {
              throw new Error('Every model requires an ID and a name.');
            }
            const persistedInstanceId = String(model?.instanceId ?? '').trim();
            let instanceId = persistedInstanceId || id;
            if (modelInstanceIds.has(instanceId) && persistedInstanceId) {
              throw new Error(`Model instance ID "${instanceId}" is duplicated in this provider.`);
            }
            while (modelInstanceIds.has(instanceId)) instanceId = randomUUID();
            modelInstanceIds.add(instanceId);

            const inputContext = model?.context?.input === '' || model?.context?.input == null
              ? null
              : Number(model.context.input);
            const outputContext = model?.context?.output === '' || model?.context?.output == null
              ? null
              : Number(model.context.output);
            if (
              (inputContext !== null && (!Number.isInteger(inputContext) || inputContext <= 0))
              || (outputContext !== null && (!Number.isInteger(outputContext) || outputContext <= 0))
            ) {
              throw new Error(`Context limits for "${modelName}" must be positive integers.`);
            }
            if (
              model?.mediaSizeLimit !== undefined
              && !mediaSizeLimitOptions.some((option) => option.value === model.mediaSizeLimit)
            ) {
              throw new Error(`Choose a valid media size limit for "${modelName}".`);
            }
            const customJson = normalizeCustomJson(model?.customJson, `Custom JSON for "${modelName}"`);
            const modelFields = Object.fromEntries((implementation.descriptor.modelFields ?? []).map((field) => [
              field.id,
              normalizeDescriptorField(field, model?.[field.id], `${field.label} for "${modelName}"`),
            ]));

            return {
              id,
              instanceId,
              name: modelName,
              enabled: model?.enabled !== false,
              capabilities: {
                images: Boolean(model?.capabilities?.images),
                audio: Boolean(model?.capabilities?.audio),
                pdfFiles: Boolean(model?.capabilities?.pdfFiles),
                video: Boolean(model?.capabilities?.video),
              },
              context: {
                input: inputContext,
                output: outputContext,
              },
              reasoning: modelReasoningOptions(interfaceId).filter((effort) => model?.reasoning?.includes(effort)),
              ...(model?.mediaSizeLimit !== undefined ? { mediaSizeLimit: model.mediaSizeLimit } : {}),
              ...(customJson ? { customJson } : {}),
              ...normalizeAdvancedSettings(implementation.descriptor, model?.advancedSettings),
              ...modelFields,
            };
          })
        : [];
    const fields = Object.fromEntries((implementation.descriptor.fields ?? []).map((field) => [
      field.id,
      normalizeDescriptorField(field, provider[field.id], field.label),
    ]));

    return {
      id: String(provider.id ?? '').trim() || crypto.randomUUID(),
      name,
      baseUrl: implementation.descriptor.connection === 'custom' ? baseUrl : '',
      interface: interfaceId,
      apiKey: implementation.descriptor.connection === 'custom'
        ? String(provider.apiKey ?? '').trim()
        : '',
      ...fields,
      ...normalizeAdvancedSettings(implementation.descriptor, provider.advancedSettings),
      enabled: provider.enabled !== false,
      models,
    };
  }

  createProvider(config) {
    const implementation = this.providerTypes.get(config.interface);
    if (!implementation) {
      throw new Error(`Provider interface "${config.interface}" is unavailable.`);
    }
    const fields = Object.fromEntries((implementation.descriptor.fields ?? []).map((field) => [
      field.id,
      config[field.id] ?? field.default ?? '',
    ]));
    const credentials = this.services.credentials?.get(config.id) ?? {};
    return new ModelProvider({ ...config, ...fields, ...credentials }, implementation, this.services);
  }

  listModels() {
    return [
      ...this.getProviders().flatMap((config) => {
        if (!this.providerTypes.has(config.interface)) return [];
        try {
          return this.createProvider(config).listModels();
        } catch (error) {
          traceError('provider.list-models-error', {
            provider_id: config.id,
            interface: config.interface,
            error: error instanceof Error ? error.message : String(error),
          });
          return [];
        }
      }),
      ...(this.routerService?.listModels() ?? []),
    ];
  }

  listGlobalTools(context = {}) {
    return [...new Map(this.getProviders().flatMap((config) => {
      if (!this.providerTypes.has(config.interface)) return [];
      try {
        return this.createProvider(config)
          .getContributions(context)
          .tools
          .filter((tool) => tool.globallyAvailable === true)
          .map((tool) => [tool.name, tool]);
      } catch (error) {
        traceError('provider.contributions-error', {
          provider_id: config.id,
          interface: config.interface,
          error: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    })).values()];
  }

  resolve(modelId) {
    if (typeof modelId === 'string' && modelId.startsWith('@')) {
      return this.routerService?.resolve(modelId) ?? null;
    }
    for (const config of this.getProviders()) {
      if (!this.providerTypes.has(config.interface)) continue;
      try {
        const provider = this.createProvider(config);
        const model = provider.listModels().find((item) => item.id === modelId);
        if (model) return { provider, model };
      } catch (error) {
        traceError('provider.resolve-error', {
          provider_id: config.id,
          interface: config.interface,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return null;
  }

  async getState(providerId) {
    const config = this.getProviders().find((provider) => provider.id === providerId);
    if (!config) throw new Error('Provider not found.');
    if (!this.providerTypes.has(config.interface)) return {};
    const provider = this.createProvider(config);
    return typeof provider.implementation.getState === 'function'
      ? provider.implementation.getState({
          provider: provider.config,
          services: this.services,
        })
      : {};
  }

  async listAvailableModels(providerId) {
    const config = this.getProviders().find((provider) => provider.id === providerId);
    if (!config) throw new Error('Provider not found.');
    const provider = this.createProvider(config);
    if (
      provider.implementation.descriptor.supportsModelListing !== true
      || typeof provider.implementation.listAvailableModels !== 'function'
    ) {
      throw new Error('This provider does not support model listing.');
    }

    const models = await provider.implementation.listAvailableModels({
      provider: provider.config,
      services: this.services,
    });
    if (!Array.isArray(models)) throw new Error('The provider returned an invalid model list.');
    return [...new Set(models
      .map((model) => String(model?.id ?? '').trim())
      .filter(Boolean))]
      .sort((left, right) => left.localeCompare(right))
      .map((id) => ({ id }));
  }

  async invokeAction(providerId, action, input) {
    const config = this.getProviders().find((provider) => provider.id === providerId);
    if (!config) throw new Error('Provider not found.');
    if (!this.providerTypes.has(config.interface)) {
      throw new Error(`Provider interface "${config.interface}" is unavailable.`);
    }
    const provider = this.createProvider(config);
    if (typeof provider.implementation.invokeAction !== 'function') {
      throw new Error('This provider does not expose settings actions.');
    }
    return provider.implementation.invokeAction({
      provider: provider.config,
      action,
      input,
      services: this.services,
    });
  }

  async refresh(providerId) {
    const config = this.getProviders().find((provider) => provider.id === providerId);
    if (!config || !this.providerTypes.has(config.interface)) return;
    const provider = this.createProvider(config);
    if (typeof provider.implementation.refresh === 'function') {
      await provider.implementation.refresh({
        provider: provider.config,
        services: this.services,
      });
    }
  }

  async remove(providerId) {
    const config = this.getProviders().find((provider) => provider.id === providerId);
    if (!config || !this.providerTypes.has(config.interface)) return;
    const provider = this.createProvider(config);
    if (typeof provider.implementation.remove === 'function') {
      await provider.implementation.remove({
        provider: provider.config,
        services: this.services,
      });
    }
  }

  listUsageProviders() {
    return this.getProviders().flatMap((config) => {
      if (!this.providerTypes.has(config.interface)) return [];
      try {
        const provider = this.createProvider(config);
        return provider.getContributions().usageProviders.map((usageProvider) => ({
          id: `${provider.config.id}:${usageProvider.id}`,
          title: usageProvider.title,
          source: 'provider',
          providerId: provider.config.id,
        }));
      } catch (error) {
        traceError('provider.usage-providers-error', {
          provider_id: config.id,
          interface: config.interface,
          error: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    });
  }

  resolveUsageProvider(usageProviderId) {
    if (typeof usageProviderId !== 'string' || !usageProviderId) return null;
    const config = this.getProviders().find((provider) => (
      usageProviderId.startsWith(`${provider.id}:`)
    ));
    if (!config || !this.providerTypes.has(config.interface)) return null;
    try {
      const provider = this.createProvider(config);
      const prefix = `${provider.config.id}:`;
      const usageProvider = provider.getContributions().usageProviders.find(
        (item) => item.id === usageProviderId.slice(prefix.length),
      );
      return usageProvider ? { usageProvider, provider } : null;
    } catch (error) {
      traceError('provider.resolve-usage-provider-error', {
        provider_id: config.id,
        interface: config.interface,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async readUsageProvider(usageProviderId) {
    const selection = this.resolveUsageProvider(usageProviderId);
    if (!selection || typeof selection.usageProvider.load !== 'function') {
      throw new Error('The usage provider is unavailable.');
    }
    return selection.usageProvider.load();
  }

  listAuxiliaryPanels(context = {}) {
    return this.getProviders().flatMap((config) => {
      if (!this.providerTypes.has(config.interface)) return [];
      try {
        const provider = this.createProvider(config);
        return provider.getContributions(context).auxiliaryPanels.map((panel) => ({
          id: `${provider.config.id}:${panel.id}`,
          title: panel.title,
          icon: panel.icon ?? null,
          providerId: provider.config.id,
          providerName: provider.config.name,
        }));
      } catch (error) {
        traceError('provider.auxiliary-panels-error', {
          provider_id: config.id,
          interface: config.interface,
          error: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    });
  }

  resolveAuxiliaryPanel(panelId, context = {}) {
    if (typeof panelId !== 'string' || !panelId) return null;
    const config = this.getProviders().find((provider) => (
      panelId.startsWith(`${provider.id}:`)
    ));
    if (!config || !this.providerTypes.has(config.interface)) return null;
    try {
      const provider = this.createProvider(config);
      const prefix = `${provider.config.id}:`;
      const panel = provider.getContributions(context).auxiliaryPanels.find(
        (item) => item.id === panelId.slice(prefix.length),
      );
      return panel ? { panel, provider } : null;
    } catch (error) {
      traceError('provider.resolve-auxiliary-panel-error', {
        provider_id: config.id,
        interface: config.interface,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async readAuxiliaryPanel(panelId, context = {}) {
    const selection = this.resolveAuxiliaryPanel(panelId, context);
    const panel = selection?.panel;
    if (!panel || typeof panel.load !== 'function') {
      throw new Error('The provider panel is unavailable.');
    }
    return panel.load(context);
  }

  async invokeAuxiliaryPanelAction(panelId, action, input, context = {}) {
    const selection = this.resolveAuxiliaryPanel(panelId, context);
    const panel = selection?.panel;
    if (!panel || typeof panel.invokeAction !== 'function') {
      throw new Error('The provider panel action is unavailable.');
    }
    return panel.invokeAction(action, input, context);
  }
}

