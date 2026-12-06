import { ChevronDown, LockKeyhole } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { DropdownMenu, DropdownMenuItem } from './DropdownMenu.jsx';

const SecretScope = createContext(null);

export function SecretMessageScope({ children }) {
  const [revealCount, setRevealCount] = useState(0);
  return <SecretScope value={{ revealCount, setRevealCount }}>{children}</SecretScope>;
}

export function ChatSecret({ value, inline }) {
  const scope = useContext(SecretScope);
  const revealCount = scope?.revealCount ?? 0;
  const [override, setOverride] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef(null);
  const menuItem = useRef(null);
  const valueId = useId();
  const visible = override?.revealCount === revealCount ? override.visible : revealCount > 0;
  const Element = inline ? 'span' : 'div';

  useEffect(() => {
    if (menuOpen) menuItem.current?.focus();
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    trigger.current?.focus();
  }

  async function copyValue() {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Could not copy secret');
    }
  }

  return (
    <Element className={`chat-secret${inline ? ' is-inline' : ''}`}>
      <span className="chat-secret-label"><LockKeyhole size={13} aria-hidden="true" />Secret</span>
      <span className="chat-secret-actions">
        <button type="button" disabled={!value} onClick={copyValue}>
          {copyStatus === 'Copied' ? 'Copied' : 'Copy'}
        </button>
        <span className="chat-secret-view" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
        }} onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            event.stopPropagation();
            closeMenu();
          } else if (scope && value && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            setMenuOpen(true);
          }
        }}>
          <button type="button" disabled={!value} aria-expanded={visible} aria-controls={valueId}
            onClick={() => setOverride({ revealCount, visible: !visible })}>
            {visible ? 'Hide' : 'View'}
          </button>
          {scope && <button ref={trigger} type="button" disabled={!value}
            aria-label="Secret visibility options" aria-haspopup="menu" aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}>
            <ChevronDown size={13} aria-hidden="true" />
          </button>}
          {menuOpen && <DropdownMenu as="span" className="chat-secret-menu" role="menu" aria-label="Secret visibility options">
            <DropdownMenuItem ref={menuItem} role="menuitem" onClick={() => {
              scope.setRevealCount((count) => count + 1);
              closeMenu();
            }}>View all</DropdownMenuItem>
          </DropdownMenu>}
        </span>
      </span>
      <code id={valueId} hidden={!visible}>{visible ? value : null}</code>
      {copyStatus && copyStatus !== 'Copied' && <span role="status">{copyStatus}</span>}
    </Element>
  );
}
