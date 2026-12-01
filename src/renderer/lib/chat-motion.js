export function animateConfirmedSend(message, origin) {
  if (!origin || !message?.id || ['queued', 'steered'].includes(message.status)) return;
  requestAnimationFrame(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const scope = origin.chat?.isConnected ? origin.chat : document;
    const target = scope.querySelector(`.user-row[data-message-id="${CSS.escape(message.id)}"] .user-message-content`);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const x = origin.x - (rect.left + rect.width / 2);
    const y = origin.y - (rect.top + rect.height / 2);
    target.animate([
      { transform: `translate(${x}px, ${y}px) scale(.84)`, opacity: .2 },
      { transform: 'none', opacity: 1 },
    ], { duration: 320, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  });
}
