// Pure state for the toast queue (DESIGN.md > Keadaan): a success toast
// disappears after four seconds, an error toast stays until the user closes
// it. Every function takes `now` so the four seconds are tested without
// waiting for them, and nothing here touches React or a timer.

// DESIGN.md > Keadaan: `Toast sukses hilang setelah 4 detik.`
export const SUCCESS_TTL_MS = 4000;

// A failure that never reached the API has no envelope from TECH_SPEC §8.2,
// so the toast composes one line from whatever the error carries. Showing
// `undefined: undefined` would be worse than a generic sentence.
export function failureMessage(error) {
  const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'REQUEST_FAILED';
  const text = typeof error?.message === 'string' && error.message !== '' ? error.message : 'Something went wrong. Please try again.';

  return `${code}: ${text}`;
}

export function addToast(toasts, toast) {
  return [...toasts, toast];
}

export function dismissToast(toasts, id) {
  return toasts.filter((toast) => toast.id !== id);
}

// An error has no expiry: `error` toasts are returned as they are, so a
// failing action can never disappear before the user has read it.
export function pruneToasts(toasts, now) {
  return toasts.filter((toast) => toast.kind !== 'success' || now - toast.now < SUCCESS_TTL_MS);
}

// One reducer for the queue, so App and the Toast component cannot disagree
// about what `dismiss`, `action` and `prune` mean. `action` removes the toast
// the same way `dismiss` does: App has already run the callback, so the queue
// only has to let go of the button.
export function reduceToasts(toasts, action) {
  if (action?.type === 'dismiss') return dismissToast(toasts, action.id);
  if (action?.type === 'action') return dismissToast(toasts, action.id);
  if (action?.type === 'prune') return pruneToasts(toasts, action.now);

  return toasts;
}

// App looks the callback up before dispatching the removal, so a toast that
// already expired (or a stale click) answers null instead of crashing.
export function toastAction(toasts, id) {
  const toast = toasts.find((entry) => entry.id === id);

  return toast?.action ?? null;
}
