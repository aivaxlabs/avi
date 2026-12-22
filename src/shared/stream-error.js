// 2026-12-20: Keep the persisted Markdown stable so clients can replace just this span with an alert.
export function streamErrorText(segment) {
  const code = segment.code ? ` (${segment.code})` : '';
  const attempt = segment.type === 'retry' ? segment.attempt : segment.retryAttempt;
  const limit = segment.maxAttempts ? `/${segment.maxAttempts}` : '';
  const retry = attempt ? `\n\nRetry attempt ${attempt}${limit}` : '';
  return `\n\n**Streaming error${code}:** ${segment.message}${retry}`;
}
