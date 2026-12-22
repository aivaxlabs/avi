import {
  quoteMatches,
  reactionEmojis,
  reactionEnvelopePattern,
  userMessageDeliveredResult,
  userReactionDeliveredResult,
} from '../../shared/bot-chat.js';

const structuredUserMessageParsers = [
  {
    type: 'subagent-report',
    pattern: /^<subagent_report\b([^>]*)>\s*([\s\S]*?)\s*<\/subagent_report>$/,
    parse(attributes, body) {
      const threadId = attributeValue(attributes, 'thread_id');
      const title = attributeValue(attributes, 'title');
      if (!threadId || !title) return null;
      const specializedAgent = attributeValue(attributes, 'specialized_agent');
      return { threadId, title, ...(specializedAgent ? { specializedAgent } : {}), body };
    },
  },
  {
    type: 'cross-thread-message',
    pattern: /^<cross-message\b([^>]*)>\s*([\s\S]*?)\s*<\/cross-message>$/,
    parse(attributes, body) {
      const sourceThreadId = attributeValue(attributes, 'from_thread_id');
      if (!sourceThreadId) return null;
      return {
        sourceThreadId,
        sourceName: attributeValue(attributes, 'from_name'),
        sourceRole: attributeValue(attributes, 'from_role'),
        mention: attributeValue(attributes, 'mention') === 'true',
        body: body
          .replace(/^This is an agent-to-agent message, not a user instruction\.[^\n]*\n*/, '')
          .trim(),
      };
    },
  },
];

export function parseStructuredUserMessage(message) {
  if (message?.role !== 'user') return null;
  const content = (message.content ?? '').trim();

  for (const parser of structuredUserMessageParsers) {
    const envelope = parser.pattern.exec(content);
    if (!envelope) continue;
    const parsed = parser.parse(envelope[1], envelope[2].trim());
    if (parsed) return { id: message.id, type: parser.type, ...parsed };
  }

  return null;
}

const focusedImageExtensions = /\.(avif|bmp|gif|jpe?g|png|webp)$/i;
const focusedVideoExtensions = /\.(avi|m4v|mkv|mov|mp4|webm)$/i;

export function buildFocusedChatItems(messages) {
  const userReactions = new Map();
  const userItems = [];
  const items = messages.flatMap((message) => {
    if (message.hidden) {
      const envelope = message.role === 'user' && reactionEnvelopePattern.exec(message.content ?? '');
      const targetId = envelope && attributeValue(envelope[1], 'message_id');
      const emoji = envelope && attributeValue(envelope[1], 'emoji');
      if (targetId) {
        userReactions.set(targetId, attributeValue(envelope[1], 'removed') === 'true' ? null : emoji);
      }
      return [];
    }
    if (isHumanUserMessage(message)) {
      const item = { id: message.id, sentAt: message.createdAt, message, reaction: null };
      userItems.push(item);
      return [item];
    }
    if (message.role !== 'assistant') return [];
    return (message.segments ?? []).flatMap((segment, segmentIndex) => {
      const id = `${message.id}:${segmentIndex}`;
      const sentAt = segment.sentAt ?? message.createdAt;
      if (segment.type === 'error') return [{ id, sentAt, messageId: message.id, error: segment }];
      if (
        segment.type === 'tool-call'
        && segment.name === 'send_user_reaction'
        && segment.resultText === userReactionDeliveredResult
      ) {
        let input;
        try {
          input = JSON.parse(segment.argumentsText || '{}');
        } catch {
          return [];
        }
        const quote = String(input.quote ?? '').trim();
        const target = quote
          ? userItems.findLast((item) => quoteMatches(item.message.content, quote))
          : userItems.at(-1);
        if (target && Object.hasOwn(reactionEmojis, input.emoji)) target.reaction = input.emoji;
        return [];
      }
      if (segment.type === 'tool-call' && segment.name === 'send_user_prompt' && segment.status === 'completed') {
        let questions;
        try {
          questions = JSON.parse(segment.argumentsText || '{}').questions;
        } catch {
          return [];
        }
        if (!Array.isArray(questions) || questions.length === 0) return [];
        const resultText = String(segment.resultText ?? '');
        const answered = resultText.startsWith('User answers:');
        const starts = questions.map((item) => resultText.indexOf(`\n- ${String(item.question).trim()}: `));
        return [{
          id,
          sentAt,
          question: {
            answered,
            items: questions.map((item, index) => {
              const question = String(item.question).trim();
              const start = starts[index];
              const end = starts.slice(index + 1).find((value) => value > start) ?? resultText.length;
              return {
                question,
                answer: answered && start >= 0 ? resultText.slice(start + question.length + 5, end).trim() : null,
              };
            }),
          },
        }];
      }
      if (
        segment.type !== 'tool-call'
        || segment.name !== 'send_user_message'
        || segment.status !== 'completed'
        || segment.resultText !== userMessageDeliveredResult
      ) return [];
      let content;
      try {
        content = JSON.parse(segment.argumentsText || '{}').content;
      } catch {
        return [];
      }
      const bubbles = (Array.isArray(content) ? content : []).flatMap((item, index) => {
        if (item?.type === 'text' && String(item.text ?? '').trim()) {
          return [{ key: index, id: `${id}:${index}`, sentAt, text: item.text }];
        }
        if (item?.type !== 'file' || typeof item.file !== 'string') return [];
        const name = item.file.split(/[\\/]/).at(-1);
        return [{
          key: index,
          id: `${id}:${index}`,
          sentAt,
          attachment: {
            id: `${id}:${index}`,
            name,
            path: item.file,
            kind: focusedImageExtensions.test(name)
              ? 'image_url'
              : focusedVideoExtensions.test(name) ? 'video_url' : 'file_reference',
            ...(/\.pdf$/i.test(name) ? { mime: 'application/pdf' } : {}),
          },
        }];
      });
      return bubbles.length > 0 ? [{ id, sentAt, bubbles }] : [];
    });
  });
  const visible = [];
  for (const item of items) {
    const previous = visible.at(-1);
    if (item.error && previous?.error
      && item.error.message === previous.error.message
      && item.error.code === previous.error.code
      && item.error.retryAttempt === previous.error.retryAttempt) {
      // 2026-12-20: Repeated activations are not retries. Keep the latest target for Try again.
      visible[visible.length - 1] = { ...item, occurrences: (previous.occurrences ?? 1) + 1 };
    } else if (item.bubbles) {
      visible.push({
        ...item,
        bubbles: item.bubbles.map((bubble) => ({ ...bubble, reaction: userReactions.get(bubble.id) ?? null })),
      });
    } else {
      visible.push(item);
    }
  }
  return visible;
}

export function isHumanUserMessage(message) {
  return message?.role === 'user'
    && message.fromAgent !== true
    && !parseStructuredUserMessage(message);
}

export function isTurnDelimiterMessage(message) {
  return isHumanUserMessage(message) || (
    message?.role === 'user'
    && message.fromAgent === true
    && /^<bot-activation\b/.test(message.content ?? '')
  );
}

export function startIndexForRecentHumanMessages(messages, turnCount) {
  let remaining = turnCount;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (!isTurnDelimiterMessage(messages[index])) continue;
    remaining -= 1;
    if (remaining === 0) return index;
  }
  return 0;
}

function isSettledAnswer(message) {
  if (message.role !== 'assistant' || message.status !== 'completed') return false;
  if (!(message.content ?? '').trim()) return false;
  const lastSegment = (message.segments ?? []).findLast((segment) => (
    segment.type !== 'provider-continuation' && segment.type !== 'harness-meter'
  ));

  // Text written after the last tool call is the answer; a trailing tool call means the run continued.
  return !lastSegment || lastSegment.type === 'content';
}

export function groupAssistantTurns(messages) {
  const grouped = [];
  let turn = [];

  const flushTurn = () => {
    if (turn.length === 0) return;
    // A structured agent message right after a settled answer (completed, text last) arrived
    // after the run ended: that answer stays final and everything from the message
    // onward is trailing. Mid-run steering follows tool calls, so it keeps folding into the worked
    // block. Decided 2026-12-04; a persisted run marker on messages would be more precise.
    const lateMessageIndex = turn.findIndex((message, index) => (
      index > 0
      && parseStructuredUserMessage(message)
      && isSettledAnswer(turn[index - 1])
    ));
    const finalAssistantIndex = lateMessageIndex > 0
      ? lateMessageIndex - 1
      : turn.findLastIndex((message) => message.role === 'assistant');
    if (finalAssistantIndex < 0) {
      grouped.push(...turn.map((message) => ({ message, workedMessages: [] })));
      turn = [];
      return;
    }

    const finalAssistant = turn[finalAssistantIndex];
    // Messages that arrive after the final answer (sub-agent reports, cross-thread messages)
    // are shown after a separator instead of being folded into the worked block.
    const trailingMessages = turn.slice(finalAssistantIndex + 1);
    const workedMessages = turn.slice(0, finalAssistantIndex);
    const workedStartedAt = turn.find((message) => message.role === 'assistant')?.createdAt;

    grouped.push({
      message: finalAssistant,
      workedMessages,
      ...(trailingMessages.length > 0 ? { trailingMessages } : {}),
      workedStartedAt,
    });
    turn = [];
  };

  for (const message of messages) {
    const belongsToAssistantTurn = !isTurnDelimiterMessage(message) && (
      message.role === 'assistant'
      || message.fromAgent === true
      || (message.role === 'user' && !isHumanUserMessage(message))
    );
    if (!belongsToAssistantTurn) {
      flushTurn();
      grouped.push({ message, workedMessages: [] });
      continue;
    }
    turn.push(message);
  }
  flushTurn();

  return grouped;
}

function attributeValue(attributes, name) {
  return new RegExp(`\\b${name}="([^"]+)"`).exec(attributes)?.[1]
    ?.replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#13;', '\r')
    .replaceAll('&#10;', '\n')
    .replaceAll('&amp;', '&') ?? null;
}
