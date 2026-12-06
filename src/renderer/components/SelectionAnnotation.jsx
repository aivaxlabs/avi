import { useEffect, useRef, useState } from 'react';
import { Overlay } from './Overlay.jsx';

export function SelectionAnnotation({ selection, placeholder, onSubmit, onClose }) {
  const [comment, setComment] = useState('');
  const input = useRef(null);
  const form = useRef(null);

  useEffect(() => {
    input.current.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const element = form.current;
    const position = () => {
      const { height, width } = element.getBoundingClientRect();
      element.style.left = `${Math.max(8, Math.min(selection.left, window.innerWidth - width - 8))}px`;
      element.style.top = `${Math.max(8, Math.min(selection.top, window.innerHeight - height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [selection.left, selection.top]);

  return (
    <Overlay
      as="form"
      ref={form}
      className="git-review-annotation"
      aria-label="Annotate selected code"
      onSubmit={(event) => {
        event.preventDefault();
        if (comment.trim()) onSubmit(comment.trim());
      }}
    >
      <blockquote>{selection.content.trim()}</blockquote>
      <textarea ref={input} aria-label="Review comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder={placeholder} rows={3} />
      <footer>
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="submit" disabled={!comment.trim()}>Add to chat</button>
      </footer>
    </Overlay>
  );
}
