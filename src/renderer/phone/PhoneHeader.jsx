import { ArrowLeft, SquarePen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export function PhoneHeader({ title, page, panel, navigation, onBack, onNewChat }) {
  const [update, setUpdate] = useState(() => Boolean(document.documentElement.dataset.phoneUpdate));
  const layer = navigation ? 'navigation' : page ? 'page' : panel ? 'panel' : null;
  const previous = useRef(null);

  useEffect(() => {
    const notify = () => setUpdate(true);
    window.addEventListener('avi:phone-update', notify);
    return () => window.removeEventListener('avi:phone-update', notify);
  }, []);

  useEffect(() => {
    // 2026-12-26: A drawer that opens a destination becomes that destination's entry, not a second Back stop.
    const current = history.state?.aviPhone;
    if (layer && !current) history.pushState({ aviPhone: layer }, '');
    else if (layer && current !== layer) history.replaceState({ aviPhone: layer }, '');
    else if (!layer && current && previous.current) history.back();
    previous.current = layer;
  }, [layer]);

  useEffect(() => {
    function back() {
      if (!layer) return;
      previous.current = null;
      onBack(layer);
    }
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [layer, onBack]);

  return (
    <header className="phone-header" inert={navigation || (panel && !page)}>
      <strong>{title}</strong>
      {page ? (
        <button className="icon-button" type="button" aria-label="Back to chat" onClick={() => onBack('page')}>
          <ArrowLeft size={21} />
        </button>
      ) : (
        <button className="icon-button" type="button" aria-label="New chat" onClick={() => onNewChat()}>
          <SquarePen size={20} />
        </button>
      )}
      {update && <span role="status">Update ready. Close and reopen Avi when you’re done.</span>}
    </header>
  );
}
