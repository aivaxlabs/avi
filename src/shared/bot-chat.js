export const userMessageDeliveredResult = 'Message delivered to the user.';
export const userReactionDeliveredResult = 'Reaction delivered to the user.';

export const reactionEmojis = Object.freeze({
  '❤️': 'Heart',
  '👍': 'Thumbs up',
  '👎': 'Thumbs down',
  '😂': 'Laughing',
  '😮': 'Surprised',
  '😢': 'Sad',
  '👀': 'Looking',
  '💔': 'Broken heart',
  '🎉': 'Celebrate',
  '🙏': 'Thanks',
  '🔥': 'Fire',
  '✅': 'Done',
});

export const reactionEnvelopePattern = /^<reaction\b([^>]*)>\s*([\s\S]*?)\s*<\/reaction>$/;

export function quoteMatches(text, quote) {
  const normalize = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return normalize(text).includes(normalize(quote));
}
