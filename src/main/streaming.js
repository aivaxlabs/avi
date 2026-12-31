import { streamErrorText } from '../shared/stream-error.js';

export class StreamAccumulator {
  constructor({ segments = [], usage = null } = {}) {
    this.segments = segments.map((segment) => ({ ...segment }));
    this.usage = usage;
    this.error = null;
    this.requestSequence = null;
    this.nextSequence = Math.max(
      0,
      ...this.segments.map((segment) => Number(segment.sequence) || 0),
    ) + 1;
  }

  get content() {
    return this.segments
      .map((segment) => {
        if (segment.type === 'content') return segment.text;
        if (segment.type === 'reasoning') return `<think>${segment.text}</think>`;
        if (segment.type === 'tool-call') {
          return [
            '<tool>',
            `<toolname>${escapeTextualBlock(segment.name || 'tool')}</toolname>`,
            `<toolreason>${escapeTextualBlock(segment.invocationGoal || '')}</toolreason>`,
            '</tool>',
          ].join('');
        }
        if (segment.type === 'error' || segment.type === 'retry') return streamErrorText(segment);
        return '';
      })
      .reduce((content, part, index) => (
        this.segments[index].type === 'reasoning' && content && !content.endsWith('\n')
          ? `${content}\n${part}`
          : content + part
      ), '');
  }

  apply(event) {
    if (event.type === 'request-connected') {
      // 2026-12-26: A retry can reuse the round number, but not the next segment sequence.
      this.requestSequence = event.normalizeStreamOrder ? this.nextSequence : null;
      return;
    }
    if (['retry', 'error', 'context-compression', 'provider-continuation'].includes(event.type)) {
      this.requestSequence = null;
    }
    if (event.type === 'usage') {
      const previous = this.usage ?? {};
      this.usage = {
        ...(previous.requests ? { requests: previous.requests } : {}),
        inputTokens: (previous.inputTokens ?? 0) + (event.usage.inputTokens ?? 0),
        outputTokens: (previous.outputTokens ?? 0) + (event.usage.outputTokens ?? 0),
        cachedInputTokens:
          (previous.cachedInputTokens ?? 0) + (event.usage.cachedInputTokens ?? 0),
        reasoningTokens:
          (previous.reasoningTokens ?? 0) + (event.usage.reasoningTokens ?? 0),
        totalTokens: (previous.totalTokens ?? 0) + (event.usage.totalTokens ?? 0),
      };
      return;
    }
    if (event.type === 'retry-clear') {
      this.segments = this.segments.filter((segment) => segment.type !== 'retry');
      return;
    }
    if (event.type === 'item-complete') {
      const last = this.segments.at(-1);
      if (['content', 'reasoning'].includes(last?.type) && last.status === 'streaming') {
        last.status = 'completed';
      }
      return;
    }
    if (event.type === 'retry') {
      const existing = this.segments.find((segment) => segment.type === 'retry');
      if (existing) {
        existing.code = event.code;
        existing.message = event.message;
        existing.attempt = event.attempt;
        existing.maxAttempts = event.maxAttempts;
        return;
      }
      const last = this.segments.at(-1);
      if (['running', 'streaming'].includes(last?.status)) {
        last.status = 'completed';
      }
      this.segments.push({
        id: `retry-${this.nextSequence}`,
        sequence: this.nextSequence,
        type: 'retry',
        code: event.code,
        message: event.message,
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        status: 'streaming',
      });
      this.nextSequence += 1;
      return;
    }
    if (event.type === 'tool-call') {
      const last = this.segments.at(-1);
      if (last?.status === 'streaming') {
        last.status = 'completed';
      }

      const existing = this.segments.find((segment) => (
        !segment.compacted && segment.type === 'tool-call' && segment.key === event.key
        && (this.requestSequence === null || segment.requestSequence === this.requestSequence)
      ));
      if (existing) {
        existing.callId = typeof event.callId === 'string' && event.callId.trim()
          ? event.callId
          : existing.callId;
        existing.name = typeof event.name === 'string' && event.name.trim()
          ? event.name
          : existing.name;
        existing.argumentsText = event.replaceArguments
          ? event.argumentsText
          : `${existing.argumentsText}${event.argumentsDelta ?? ''}`;
        if (event.workspacePath) existing.workspacePath = event.workspacePath;
        existing.invocationGoal = event.invocationGoal ?? existing.invocationGoal;
        existing.requiresHumanApproval =
          event.requiresHumanApproval ?? existing.requiresHumanApproval;
        existing.isMcp = event.isMcp ?? existing.isMcp;
        existing.mcpServerName = event.mcpServerName ?? existing.mcpServerName;
        return;
      }

      this.segments.push({
        id: `tool-call-${this.nextSequence}`,
        sequence: this.nextSequence,
        type: 'tool-call',
        ...(this.requestSequence !== null ? { requestSequence: this.requestSequence } : {}),
        key: event.key,
        callId: event.callId,
        name: event.name,
        argumentsText: event.argumentsText ?? event.argumentsDelta ?? '',
        ...(event.workspacePath && { workspacePath: event.workspacePath }),
        invocationGoal: event.invocationGoal ?? '',
        requiresHumanApproval: event.requiresHumanApproval ?? false,
        isMcp: event.isMcp ?? false,
        mcpServerName: event.mcpServerName ?? null,
        status: 'running',
      });
      this.nextSequence += 1;
      return;
    }
    if (event.type === 'tool-result') {
      const toolCall = this.segments.find((segment) => (
        !segment.compacted && segment.type === 'tool-call' && segment.callId === event.callId
      ));
      if (toolCall) {
        toolCall.status = event.isError ? 'error' : 'completed';
        if (event.errorKind) toolCall.errorKind = event.errorKind;
        toolCall.resultText = event.output;
        if (event.sentAt) toolCall.sentAt = event.sentAt;
        if (event.mediaContent?.length) toolCall.mediaContent = event.mediaContent;
      }
      return;
    }
    if (event.type === 'provider-continuation') {
      if (!event.items?.length) return;
      this.segments.push({
        id: `provider-continuation-${this.nextSequence}`,
        sequence: this.nextSequence,
        type: 'provider-continuation',
        round: event.round,
        model: event.model,
        interface: event.interface,
        items: event.items,
        status: 'completed',
      });
      this.nextSequence += 1;
      return;
    }
    if (event.type === 'context-compression') {
      const last = this.segments.at(-1);
      if (['running', 'streaming'].includes(last?.status)) {
        last.status = 'completed';
      }
      this.segments.push({
        ...event,
        id: event.id ?? `context-compression-${this.nextSequence}`,
        sequence: this.nextSequence,
      });
      this.nextSequence += 1;
      return;
    }
    if (event.type === 'error') {
      this.error = { code: event.code, message: event.message };
      const retry = this.segments.find((segment) => segment.type === 'retry');
      if (retry) {
        retry.type = 'error';
        retry.code = event.code;
        retry.message = event.message;
        retry.retryAttempt = event.retryAttempt ?? retry.attempt;
        retry.maxAttempts = event.maxAttempts ?? retry.maxAttempts;
        delete retry.attempt;
        retry.status = 'completed';
        return;
      }
      const last = this.segments.at(-1);
      if (['running', 'streaming'].includes(last?.status)) {
        last.status = 'completed';
      }
      this.segments.push({
        id: `error-${this.nextSequence}`,
        sequence: this.nextSequence,
        type: 'error',
        code: event.code,
        message: event.message,
        ...(event.retryAttempt != null ? { retryAttempt: event.retryAttempt, maxAttempts: event.maxAttempts } : {}),
        status: 'completed',
      });
      this.nextSequence += 1;
      return;
    }
    if (!['content', 'reasoning'].includes(event.type) || !event.text) return;

    const last = this.segments.at(-1);
    let position = this.segments.length;
    if (this.requestSequence !== null) {
      // 2026-12-26: Insert late text before tools and late reasoning before both.
      // Never search past this attempt or change the identities of already visible tools.
      while (position > 0) {
        const previous = this.segments[position - 1];
        if (previous.requestSequence !== this.requestSequence) break;
        if (previous.type === event.type) {
          previous.text += event.text;
          return;
        }
        if (previous.type === 'reasoning') break;
        position -= 1;
      }
    } else if (last?.type === event.type && last.status === 'streaming' && last.requestSequence == null) {
      last.text += event.text;
      return;
    }
    const atEnd = position === this.segments.length;
    if (atEnd && last?.status === 'streaming') {
      last.status = 'completed';
    }
    const sequence = this.segments[position]?.sequence ?? this.nextSequence;
    for (let index = position; index < this.segments.length; index++) {
      this.segments[index].sequence += 1;
    }
    this.segments.splice(position, 0, {
      id: `${event.type}-${this.nextSequence}`,
      sequence,
      ...(this.requestSequence !== null ? { requestSequence: this.requestSequence } : {}),
      type: event.type,
      text: event.text,
      status: atEnd ? 'streaming' : 'completed',
    });
    this.nextSequence += 1;
  }

  finish() {
    for (const segment of this.segments) {
      if (['running', 'streaming'].includes(segment.status)) {
        segment.status = 'completed';
      }
    }
  }
}

function escapeTextualBlock(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
