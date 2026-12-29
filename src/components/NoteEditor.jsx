import { useCallback, useEffect, useRef, useState } from 'react';

import { MAX_NOTE_LENGTH, NOTE_SAVE_DELAY_MS, hasUnsavedNote, noteDraft } from '../lib/localDetail.js';
import { failureMessage } from '../lib/toasts.js';

// DESIGN.md > Panel detail: Local: `Note` is saved automatically 600 ms after
// typing stops and shows `Saved` once the write landed. The component is
// reusable from the Git panel (phase 3) because it only knows the saved text
// and an `onSave(nextNote)` callback; the caller maps that to PATCH meta.
//
// The pending save must survive a project switch (ticket 05: "perubahan yang
// belum tersimpan tidak hilang saat pindah project"). App keys this component
// on `project.path`, which remounts it per project: the cleanup of the previous
// mount flushes the pending draft before the new project's editor appears.
// Inside one mount, `onSave` and the confirmed text are kept in refs so the
// debounce timer is not reset by a re-render caused by an unrelated metadata
// patch.
export default function NoteEditor({ note = '', maxLength = MAX_NOTE_LENGTH, onSave, disabled = false }) {
  const [draft, setDraft] = useState(typeof note === 'string' ? note : '');
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState(null);

  const draftRef = useRef(draft);
  // The value the server last confirmed. It only matters until the parent
  // hands down the updated `note` prop, so `Saved` does not blink off between
  // the resolved PATCH and the next render.
  const confirmedRef = useRef(null);
  const onSaveRef = useRef(onSave);
  const timerRef = useRef(null);
  const mountedRef = useRef(true);
  const propNote = typeof note === 'string' ? note : '';
  // `flush` is a stable callback, so it cannot close over the `note` prop or
  // `maxLength`: it reads the latest values through these refs.
  const propNoteRef = useRef(propNote);
  const maxLengthRef = useRef(maxLength);

  const savedText = () => confirmedRef.current ?? propNoteRef.current;

  draftRef.current = draft;
  onSaveRef.current = onSave;
  propNoteRef.current = propNote;
  maxLengthRef.current = maxLength;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Writes the current draft if it differs from what the server last
  // confirmed. Returns the promise so a caller (or the switch path) can await
  // it; a failure keeps the draft on screen and shows `CODE: message`.
  const flush = useCallback(() => {
    clearTimer();
    if (!hasUnsavedNote(savedText(), draftRef.current)) return Promise.resolve(true);

    const value = draftRef.current;
    // A draft over the limit is refused by the server (TECH_SPEC §4.2), and a
    // flush on unmount has no textarea left to show the error on, so it is
    // not sent. The value stays in the draft for the caller to deal with.
    if (noteDraft(savedText(), value, maxLengthRef.current).error) return Promise.resolve(false);
    if (mountedRef.current) {
      setStatus('saving');
      setError(null);
    }

    return Promise.resolve(onSaveRef.current?.(value))
      .then((answer) => {
        if (answer === false) {
          if (mountedRef.current) {
            setStatus('error');
            setError('The note was not saved. Please try again.');
          }
          return false;
        }
        confirmedRef.current = value;
        if (mountedRef.current) setStatus('saved');
        return true;
      })
      .catch((failure) => {
        if (mountedRef.current) {
          setStatus('error');
          setError(failureMessage(failure));
        }
        return false;
      });
  }, [clearTimer]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      // Flushing here is the "do not lose edits when switching projects" rule:
      // the timer for this mount is cancelled and its draft is written now.
      mountedRef.current = false;
      flush();
    };
  }, [flush]);

  // If the parent hands down a different saved note while the textarea holds
  // nothing newer than the old saved text (a rescan, or an Undo that brought
  // the project back), the textarea follows it. After our own save the textarea
  // already holds the new text, so `Saved` is left on screen instead of being
  // reset by the parent's row swap.
  const previousPropRef = useRef(propNote);
  useEffect(() => {
    const previous = previousPropRef.current;
    previousPropRef.current = propNote;

    if (propNote === previous) return;
    if (hasUnsavedNote(previous, draftRef.current)) return;

    confirmedRef.current = null;
    setDraft(propNote);
    setStatus('idle');
    setError(null);
  }, [propNote]);

  function onChange(event) {
    const value = event.target.value;
    setDraft(value);
    setError(null);

    const check = noteDraft(savedText(), value, maxLength);
    if (check.error) {
      // Too long: do not schedule a write the server would refuse with 400.
      clearTimer();
      setStatus('error');
      setError(check.error);
      return;
    }

    if (!hasUnsavedNote(savedText(), value)) {
      clearTimer();
      setStatus('idle');
      return;
    }

    clearTimer();
    setStatus('pending');
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flush();
    }, NOTE_SAVE_DELAY_MS);
  }

  const tooLong = draft.length > maxLength;
  const saved = status === 'saved' && !hasUnsavedNote(savedText(), draft);

  return (
    <div className="flex flex-col gap-1">
      <textarea
        value={draft}
        onChange={onChange}
        disabled={disabled}
        aria-label="Note"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? 'note-editor-error' : 'note-editor-status'}
        rows={4}
        placeholder="Write a note…"
        spellCheck={false}
        className="w-full resize-y rounded-md border border-border-default bg-canvas px-2 py-1.5 text-body-md text-on-surface placeholder:text-muted focus:border-link focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      />

      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {error ? (
            <p id="note-editor-error" role="alert" className="text-body-sm text-danger">
              {error}
            </p>
          ) : (
            <p id="note-editor-status" className="text-body-sm text-muted">
              {status === 'pending' || status === 'saving' ? (
                'Saving…'
              ) : saved ? (
                <span className="text-success">Saved</span>
              ) : (
                'Changes save automatically.'
              )}
            </p>
          )}
        </div>
        {/* The count is only shown near the limit, so a normal note stays
            quiet and an over-limit one shows how much to cut. */}
        {(tooLong || draft.length > maxLength - 200) && (
          <span className={`shrink-0 font-mono text-mono-sm tabular-nums ${tooLong ? 'text-danger' : 'text-muted'}`}>
            {draft.length}/{maxLength}
          </span>
        )}
      </div>
    </div>
  );
}
