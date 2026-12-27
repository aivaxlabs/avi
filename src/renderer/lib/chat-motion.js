import { useCallback, useLayoutEffect, useRef } from 'react';

export function useSendMotion({
  onSend,
  pendingSendRef,
  scrollRef,
  conversationId,
  messages,
  messagesLoaded,
}) {
  const localSendRef = useRef(null);
  const originRef = pendingSendRef ?? localSendRef;

  // 2026-12-27: Measure after scroll alignment and before paint. Either the event or the
  // send reply can mount the row first, so only the first commit with this ID owns the flight.
  useLayoutEffect(() => {
    const origin = originRef.current;
    if (!origin) return;
    if (origin.conversationId && origin.conversationId !== conversationId) {
      originRef.current = null;
      return;
    }
    if (!messagesLoaded) return;
    const message = messages.findLast((item) => item.id === origin.messageId);
    if (!message) return;
    originRef.current = null;
    if (message.hidden || ['queued', 'steered'].includes(message.status)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const target = scrollRef.current?.querySelector(
      `.user-row[data-message-id="${CSS.escape(message.id)}"] .user-message-content`,
    );
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const x = origin.x - (rect.left + rect.width / 2);
    const y = origin.y - (rect.top + rect.height / 2);
    target.animate([
      { transform: `translate(${x}px, ${y}px) scale(.84)`, opacity: .2 },
      { transform: 'none', opacity: 1 },
    ], { duration: 320, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  }, [conversationId, messages, messagesLoaded, originRef, scrollRef]);

  return useCallback(async ({ sendOrigin, ...payload }) => {
    if (!sendOrigin || !crypto.randomUUID) return onSend(payload);

    const messageId = crypto.randomUUID();
    const origin = { ...sendOrigin, messageId, conversationId };
    originRef.current = origin;
    const result = await onSend({ ...payload, messageId });
    if (!result && originRef.current === origin) originRef.current = null;
    return result;
  }, [conversationId, onSend, originRef]);
}
