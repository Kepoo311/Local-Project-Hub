import { useState } from 'react';
import { Plus, X } from 'lucide-react';

import { tagClasses } from '../lib/badges.js';
import { MAX_TAGS, tagDraft, tagsAtLimit, removeTag } from '../lib/localDetail.js';
import { failureMessage } from '../lib/toasts.js';

// DESIGN.md > Panel detail: Local: `Tags`: tags that can be removed and an
// input to add one. The component is reusable from the Git panel (phase 3)
// because it only knows about a list and an `onSave(nextTags)` callback; the
// caller maps that to PATCH /api/projects/meta.
//
// Validation lives in `tagDraft` so an empty, duplicate, too-long or
// eleventh tag is refused next to the input instead of after a round trip to
// the server (ticket 05: "ditolak dengan pesan di dekat input, bukan gagal
// diam-diam").
export default function TagsEditor({ tags = [], variant = 'git', onSave, disabled = false }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  const list = Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [];
  const atLimit = tagsAtLimit(list);
  const blocked = disabled || pending;

  async function save(nextTags) {
    setPending(true);
    setError(null);

    try {
      // App's `patchMeta` resolves false on a failed write after pushing the
      // error toast, so a `false` here is not an exception: keep the input so
      // the user can retry without retyping.
      const answer = await onSave?.(nextTags);
      return answer !== false;
    } catch (failure) {
      setError(failureMessage(failure));
      return false;
    } finally {
      setPending(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (blocked || atLimit) return;

    const result = tagDraft(list, input);
    if (result.error) {
      setError(result.error);
      return;
    }

    if (await save(result.tags)) setInput('');
  }

  async function remove(tag) {
    if (blocked) return;
    await save(removeTag(list, tag));
  }

  return (
    <div className="flex flex-col gap-2">
      {list.length > 0 ? (
        <ul aria-label="Tags" className="flex flex-wrap gap-1">
          {list.map((tag) => (
            <li
              key={tag}
              className={`inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-0.5 text-label-xs ${tagClasses(variant)}`}
            >
              <span className="truncate" title={tag}>
                {tag}
              </span>
              <button
                type="button"
                onClick={() => remove(tag)}
                disabled={blocked}
                aria-label={`Remove tag ${tag}`}
                title={`Remove tag ${tag}`}
                className="inline-flex shrink-0 items-center justify-center rounded-sm opacity-70 transition-opacity hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-body-sm text-muted">No tags yet.</p>
      )}

      <form onSubmit={submit} noValidate className="flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setError(null);
            }}
            disabled={blocked || atLimit}
            aria-label="Add tag"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'tags-editor-error' : atLimit ? 'tags-editor-limit' : undefined}
            placeholder={atLimit ? 'Tag limit reached' : 'Add a tag'}
            spellCheck={false}
            className="h-8 min-w-0 flex-1 rounded-md border border-border-default bg-canvas px-2 text-body-md text-on-surface placeholder:text-muted focus:border-link focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={blocked || atLimit || input.trim() === ''}
            title="Add tag"
            className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-border-default bg-secondary px-2 text-label-md text-on-surface transition-colors hover:bg-secondary-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus size={14} aria-hidden="true" />
            Add
          </button>
        </div>

        {error && (
          <p id="tags-editor-error" role="alert" className="text-body-sm text-danger">
            {error}
          </p>
        )}

        {atLimit && !error && (
          <p id="tags-editor-limit" className="text-body-sm text-muted">
            A project can have at most {MAX_TAGS} tags. Remove one to add another.
          </p>
        )}
      </form>
    </div>
  );
}
