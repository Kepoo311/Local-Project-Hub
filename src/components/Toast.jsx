import { useEffect } from 'react';
import { X } from 'lucide-react';

import { SUCCESS_TTL_MS } from '../lib/toasts.js';

// DESIGN.md > Elevation: a toast is `surface` with the same 1px edge as a menu,
// no shadow. It sits bottom-left so it never covers the detail panel's actions.
const TONE = {
  success: 'border-success/30 bg-success-tint text-success',
  error: 'border-danger/30 bg-danger-tint text-danger',
};

// DESIGN.md > Aksesibilitas: `Toast memakai aria-live.` The region is always in
// the DOM so a screen reader announces the first toast too; `polite` keeps it
// from interrupting whatever the user is typing. Each toast is a plain child,
// because a nested `role="alert"` would override that politeness.
//
// The expiry is driven by the tested machine in src/lib/toasts.js, not by a
// per-toast timer: one interval asks the parent to prune, so a success toast
// that was already visible when the component mounted still goes on time.
export default function Toast({ toasts, onDismiss }) {
  const hasSuccess = toasts.some((toast) => toast.kind === 'success');

  useEffect(() => {
    if (!hasSuccess) return undefined;

    const timer = setInterval(() => {
      onDismiss({ type: 'prune', now: Date.now() });
    }, SUCCESS_TTL_MS / 4);

    return () => clearInterval(timer);
  }, [hasSuccess, onDismiss]);

  return (
    <div aria-live="polite" aria-atomic="false" className="pointer-events-none fixed bottom-4 left-4 z-50 flex flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex max-w-[24rem] items-center gap-3 rounded-md border px-3 py-2 text-body-sm ${TONE[toast.kind] ?? TONE.error}`}
        >
          <span className="min-w-0 flex-1 break-words">{toast.message}</span>
          {/* DESIGN.md > Keadaan: `Hide` and `Remove from List` offer `Undo` here.
              The label names what it undoes, so a screen reader user with two
              toasts open can tell the buttons apart. */}
          {toast.action && (
            <button
              type="button"
              onClick={() => onDismiss({ type: 'action', id: toast.id })}
              aria-label={`${toast.action.label} ${toast.undoLabel ?? 'this action'}`}
              className="shrink-0 rounded-sm border border-current/30 px-2 py-0.5 text-label-sm font-medium underline-offset-2 transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-link"
            >
              {toast.action.label}
            </button>
          )}
          {/* An error never expires on its own, so closing it is the only way it
              can go; a success can be dismissed early too. */}
          <button
            type="button"
            onClick={() => onDismiss({ type: 'dismiss', id: toast.id })}
            aria-label="Dismiss notification"
            title="Dismiss"
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-current transition-colors hover:bg-surface-hover"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
