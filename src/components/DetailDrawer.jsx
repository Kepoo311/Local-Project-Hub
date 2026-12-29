import { useEffect, useRef } from 'react';

import { DetailContent } from './DetailPanel.jsx';

// DESIGN.md > Layout: at 768–1023px the table is full width and the detail
// panel appears from the right, 400px wide, when a row is clicked. From 1024px
// up the panel is the permanent 30% column (DetailPanel), so this wrapper is
// `lg:hidden` and never doubles it.
//
// Accessibility (DESIGN.md > Aksesibilitas): Esc closes, the dialog locks
// focus, and focus goes back to the row that opened it on close. A modal
// dialog rather than a plain aside because it overlays the table and must not
// be reachable by Tab behind the backdrop.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function DetailDrawer({ open, onClose, project, now, ...rest }) {
  const panelRef = useRef(null);
  // The row (or name button) that opened the drawer, so focus returns to it
  // when the drawer closes. Captured when `open` flips to true.
  const triggerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    triggerRef.current = document.activeElement;
    // The close button is rendered by DetailContent, so it is looked up once
    // the drawer has mounted.
    panelRef.current?.querySelector('button[aria-label="Close details"]')?.focus();

    return () => {
      if (triggerRef.current instanceof HTMLElement && document.contains(triggerRef.current)) {
        triggerRef.current.focus();
      }
    };
  }, [open]);

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose?.();
      return;
    }

    if (event.key !== 'Tab') return;

    const focusable = panelRef.current?.querySelectorAll(FOCUSABLE);
    if (!focusable?.length) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-30 lg:hidden">
      {/* The backdrop is a plain div, not a button: the close button is the
          keyboard path, and a full-screen button would swallow the click on
          the panel itself. Clicking outside is a mouse convenience only. */}
      <div aria-hidden="true" onClick={() => onClose?.()} className="absolute inset-0 bg-canvas/75" />

      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={project ? `Details for ${project.name}` : 'Project details'}
        onKeyDown={onKeyDown}
        className="absolute inset-y-0 right-0 flex w-[400px] max-w-full min-h-0 flex-col gap-4 overflow-y-auto border-l border-border-default bg-surface p-4"
      >
        <DetailContent project={project} now={now} onClose={onClose} {...rest} />
      </aside>
    </div>
  );
}
