import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { describeChatError } from '../lib/chat-error.js';

export function ChatErrorAlert({ segment, occurrences = 1 }) {
  const [expanded, setExpanded] = useState(false);
  const { type, message, details } = describeChatError(segment);
  const retries = segment.retryAttempt ?? 0;
  const limit = segment.maxAttempts ? `/${segment.maxAttempts}` : '';

  return (
    <div className="chat-error-alert">
      <div role={segment.type === 'retry' ? 'status' : 'alert'}>
        <div className="chat-error-heading">
          <CircleAlert size={16} aria-hidden="true" />
          <strong>{type}</strong>
        </div>
        <p>{message}</p>
      </div>
      <div className="chat-error-meta">
        {occurrences > 1 && <span>{occurrences} occurrences</span>}
        <span>{segment.type === 'retry'
          ? `Retrying ${segment.attempt}${limit}`
          : `${retries} ${retries === 1 ? 'retry' : 'retries'}`}</span>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Hide details' : 'Show details'}
        </button>
      </div>
      {expanded && <pre>{JSON.stringify(details, null, 2)}</pre>}
    </div>
  );
}
