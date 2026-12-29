import { Search } from 'lucide-react';
import { useEffect, useRef } from 'react';

// A `/` is only a shortcut when it is not meant as a character: inside any
// field it belongs to that field, and with a modifier it is a browser command.
function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;

  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable;
}

// DESIGN.md > Top bar: icon on the left, `/` hint on the right, filters while
// typing, `/` focuses it and `Esc` clears it. The value lives in App because the
// table it filters does.
export default function SearchBox({ value, onChange }) {
  const inputRef = useRef(null);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      // Without this the browser would also type the slash into nothing, and in
      // Firefox the quick-find bar would open on top of ours.
      event.preventDefault();
      inputRef.current?.focus();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="relative flex w-full items-center">
      <Search size={16} className="pointer-events-none absolute left-2 text-muted" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onChange('');
        }}
        aria-label="Search projects, tags, or notes"
        placeholder="Search projects, tags, or notes..."
        // WebKit's own cancel button would sit under the `/` hint; Esc is the
        // clear gesture DESIGN.md documents.
        className="h-8 w-full rounded-md border border-border-default bg-canvas pl-8 pr-8 text-body-md text-on-surface transition-colors placeholder:text-muted focus:border-link [&::-webkit-search-cancel-button]:appearance-none"
      />
      <kbd
        aria-hidden="true"
        className="pointer-events-none absolute right-2 inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border-default bg-surface px-1 font-mono text-mono-sm text-muted"
      >
        /
      </kbd>
    </div>
  );
}
