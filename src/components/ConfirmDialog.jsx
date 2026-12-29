import { useEffect, useId, useRef } from 'react';

// The small confirmation dialog DESIGN.md > Keadaan asks for
// (`Convert to Git Repo` memerlukan konfirmasi). It is the same modal pattern
// as DetailDrawer and SettingsModal: role=dialog + aria-modal, Esc closes, Tab
// is trapped inside, and focus goes back to the control that opened it
// (DESIGN.md > Aksesibilitas).
//
// DESIGN.md > Elevation: `Latar belakang modal memakai canvas dengan opasitas
// 75%`; the dialog itself is `surface` with the 1px border, no shadow.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ConfirmDialog({
  open = true,
  title,
  message,
  detail = null,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  onConfirm,
  onClose,
}) {
  const dialogRef = useRef(null);
  // The button that opened the dialog, so focus returns to it on close.
  const triggerRef = useRef(null);
  const cancelRef = useRef(null);
  const titleId = useId();
  const detailId = useId();

  useEffect(() => {
    if (!open) return undefined;

    triggerRef.current = document.activeElement;
    // Cancel takes the first focus: the destructive-looking action is the one
    // the user must reach for on purpose, and Esc/Cancel run nothing.
    cancelRef.current?.focus();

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

    const focusable = dialogRef.current?.querySelectorAll(FOCUSABLE);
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 p-8">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        className="flex w-[420px] max-w-full flex-col gap-4 rounded-lg border border-border-default bg-surface p-6"
      >
        <h2 id={titleId} className="text-title-md text-on-surface">
          {title}
        </h2>

        <p className="break-words text-body-sm text-muted">{message}</p>

        {detail && (
          <p
            id={detailId}
            className="break-all rounded-md border border-border-default bg-canvas px-3 py-2 font-mono text-mono-sm text-on-surface"
          >
            {detail}
          </p>
        )}

        <div className="flex items-center justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={() => onClose?.()}
            className="h-8 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => onConfirm?.()}
            className="h-8 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
