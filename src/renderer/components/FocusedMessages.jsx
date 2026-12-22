import { Check, CircleHelp, Ellipsis, FileText, HeartPlus, Minus, Reply, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { reactionEmojis } from '../../shared/bot-chat.js';
import { AttachmentImage, AttachmentPdf, AttachmentVideo } from './AttachmentVideo.jsx';
import { AttachmentLightbox, MarkdownSegment, Message, MessageAnchorContext, attachmentOpenProps } from './Message.jsx';
import { Overlay, Presence } from './Overlay.jsx';
import { SecretMessageScope } from './ChatSecret.jsx';
import { ChatErrorAlert } from './ChatErrorAlert.jsx';

const QUICK_REACTIONS = 6;
const calendar = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function timelineDividers(items, lastSeenAt, clock) {
  const today = new Date().toDateString();
  const seenThrough = lastSeenAt ? Date.parse(lastSeenAt) : -Infinity;
  let previousDay;
  let markedUnread = false;

  return items.map(({ sentAt }) => {
    const date = new Date(sentAt ?? NaN);
    if (!Number.isFinite(date.getTime())) return null;
    const day = date.toDateString();
    const unread = !markedUnread && date.getTime() > seenThrough;
    if (day === previousDay && !unread) return null;

    previousDay = day;
    if (unread) markedUnread = true;
    const dayLabel = day === today ? 'Today' : calendar.format(date);
    return `${dayLabel} ${clock.format(date)}${unread ? ' · New messages' : ''}`;
  });
}

export function FocusedMessages({
  items,
  lastSeenAt,
  hourCycle,
  working,
  onOpenFileReference,
  onFileReferenceAction,
  onReact,
  onReply,
  onResume,
}) {
  const [lightboxAttachment, setLightboxAttachment] = useState(null);
  const [picker, setPicker] = useState(null);
  const [resuming, setResuming] = useState(false);
  const pickerRef = useRef(null);
  const clock = useMemo(() => new Intl.DateTimeFormat(undefined, {
    hour: 'numeric', minute: '2-digit', hourCycle,
  }), [hourCycle]);
  const dividers = timelineDividers(items, lastSeenAt, clock);

  useEffect(() => {
    if (!picker) return undefined;
    const controller = new AbortController();
    window.addEventListener('pointerdown', (event) => {
      if (!pickerRef.current?.contains(event.target)) setPicker(null);
    }, { signal: controller.signal });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setPicker(null);
    }, { signal: controller.signal });
    return () => controller.abort();
  }, [picker]);

  function renderBubble({ key, text, attachment }) {
    if (text) {
      return (
        <div key={key} className="focused-bot-bubble">
          <SecretMessageScope>
            <MarkdownSegment
              text={text}
              finalized
              onOpenFileReference={onOpenFileReference}
              onFileReferenceAction={onFileReferenceAction}
            />
          </SecretMessageScope>
        </div>
      );
    }
    if (attachment.kind === 'image_url') {
      return (
        <button
          key={key}
          className="focused-bot-bubble focused-bot-media"
          type="button"
          aria-label={`Open ${attachment.name}`}
          title={attachment.name}
          onClick={() => setLightboxAttachment(attachment)}
        >
          <AttachmentImage attachment={attachment} alt={attachment.name} />
        </button>
      );
    }
    if (attachment.kind === 'video_url') {
      return (
        <div key={key} className="focused-bot-bubble focused-bot-media">
          <AttachmentVideo attachment={attachment} controls preload="metadata" aria-label={attachment.name} />
        </div>
      );
    }
    return (
      <div key={key} className="focused-bot-bubble focused-bot-file" {...attachmentOpenProps(attachment)}>
        {attachment.mime === 'application/pdf' && (
          <AttachmentPdf attachment={attachment} tabIndex={-1} />
        )}
        <span className="attachment-pill">
          <FileText size={13} aria-hidden="true" />
          <span className="attachment-name" title={attachment.path}>{attachment.name}</span>
        </span>
      </div>
    );
  }

  return (
    <>
      {items.map((item, index) => (
        <div key={item.id} className="focused-chat-item">
          {dividers[index] && (
            <div className="new-messages-divider" role="separator" aria-label={dividers[index]}>
              <span>{dividers[index]}</span>
            </div>
          )}
          {item.message ? <Message message={item.message} reaction={item.reaction} /> : item.error ? (
            <div className="error-line">
              <ChatErrorAlert segment={item.error} occurrences={item.occurrences} />
              {item.retryable && (
                <button
                  className="try-again-action"
                  type="button"
                  disabled={resuming}
                  title="Continue from the last confirmed step"
                  onClick={async () => {
                    setResuming(true);
                    try {
                      await onResume?.(item.messageId);
                    } finally {
                      setResuming(false);
                    }
                  }}
                >
                  <RotateCcw size={14} />
                  <span>{resuming ? 'Trying...' : 'Try again'}</span>
                </button>
              )}
            </div>
          ) : item.question ? (
            <article className="message-row focused-bot-row" data-message-id={item.id}>
              <div className={`focused-bot-question${item.question.answered ? '' : ' unanswered'}`}>
                <span className="focused-question-status">
                  <CircleHelp size={13} aria-hidden="true" />
                  {item.question.answered ? 'Answered' : 'Not answered'}
                </span>
                {item.question.items.map(({ question, answer }, index) => (
                  <div key={index} className="focused-question-item">
                    <p>{question}</p>
                    <span className="focused-question-answer">
                      {answer ? <Check size={13} aria-hidden="true" /> : <Minus size={13} aria-hidden="true" />}
                      {answer || 'No answer'}
                    </span>
                  </div>
                ))}
              </div>
            </article>
          ) : (
        <MessageAnchorContext value={item.id}>
          <article
            className={[
              'message-row focused-bot-row',
              items[index - 1]?.bubbles && !dividers[index] && 'consecutive',
              items[index + 1]?.bubbles && !dividers[index + 1] && 'followed-by-message',
            ].filter(Boolean).join(' ')}
            data-message-id={item.id}
          >
            {item.bubbles.map((bubble) => (
              <div key={bubble.key} className="focused-bot-line" data-message-id={bubble.id}>
                <div className="focused-bot-bubble-wrap">
                  {renderBubble(bubble)}
                  {bubble.reaction && (
                    <button
                      type="button"
                      className="message-reaction"
                      aria-label={`Remove reaction ${bubble.reaction}`}
                      title="Remove reaction"
                      onClick={() => onReact?.(bubble.id, null)}
                    >
                      {bubble.reaction}
                    </button>
                  )}
                </div>
                {(bubble.sentAt || onReact || onReply) && (
                  <div className={`focused-bot-actions${picker?.id === bubble.id ? ' open' : ''}`}>
                    {bubble.sentAt && (
                      <time className="focused-bot-sent-time" dateTime={bubble.sentAt}>
                        {Number.isFinite(Date.parse(bubble.sentAt)) ? clock.format(new Date(bubble.sentAt)) : null}
                      </time>
                    )}
                    {onReact && (
                      <button
                        type="button"
                        className="user-message-action"
                        aria-label="React"
                        aria-expanded={picker?.id === bubble.id}
                        title="React"
                        onClick={() => setPicker((current) => (current?.id === bubble.id ? null : { id: bubble.id, expanded: false }))}
                      >
                        <HeartPlus size={15} />
                      </button>
                    )}
                    {onReply && (
                      <button
                        type="button"
                        className="user-message-action"
                        aria-label="Reply"
                        title="Reply"
                        onClick={() => onReply(bubble)}
                      >
                        <Reply size={15} />
                      </button>
                    )}
                    <Presence when={picker?.id === bubble.id ? picker : null}>{(current) => (
                      <Overlay ref={pickerRef} className="reaction-picker" role="toolbar" aria-label="Reactions">
                        {Object.entries(reactionEmojis)
                          .slice(0, current.expanded ? undefined : QUICK_REACTIONS)
                          .map(([emoji, label]) => (
                            <button
                              key={emoji}
                              type="button"
                              className={emoji === bubble.reaction ? 'active' : undefined}
                              aria-label={label}
                              aria-pressed={emoji === bubble.reaction}
                              title={label}
                              onClick={() => {
                                setPicker(null);
                                onReact(bubble.id, emoji === bubble.reaction ? null : emoji);
                              }}
                            >
                              {emoji}
                            </button>
                          ))}
                        {!current.expanded && (
                          <button
                            type="button"
                            className="reaction-picker-more"
                            aria-label="More reactions"
                            title="More reactions"
                            onClick={() => setPicker({ ...current, expanded: true })}
                          >
                            <Ellipsis size={15} />
                          </button>
                        )}
                      </Overlay>
                    )}</Presence>
                  </div>
                )}
              </div>
            ))}
          </article>
            </MessageAnchorContext>
          )}
        </div>
      ))}
      <div role="status">
        {working && (
          <div className="message-row focused-bot-row">
            <span className="focused-bot-bubble focused-bot-typing" role="img" aria-label="Working"><i /><i /><i /></span>
          </div>
        )}
      </div>
      {lightboxAttachment && (
        <AttachmentLightbox attachment={lightboxAttachment} onClose={() => setLightboxAttachment(null)} />
      )}
    </>
  );
}
