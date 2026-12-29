// Pure rules for the project detail panel (DESIGN.md > Panel detail: Local and
// Git). The editors are React, but every limit and comparison lives here so
// it can be tested with node:test, without a DOM framework (AGENTS.md).
// TECH_SPEC §4.2 is the source of the numbers: the server refuses these values
// with 400 VALIDATION_ERROR, and the client must refuse them first so the user
// sees the message next to the input instead of a toast after a round trip.
import { relativeTime } from './time.js';

export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 24;
export const MAX_NOTE_LENGTH = 2000;

// DESIGN.md > Panel detail: Local: the note is saved 600 ms after the last
// keystroke.
export const NOTE_SAVE_DELAY_MS = 600;

// DESIGN.md > Panel detail: `Convert to Git Repo` needs a confirmation and
// runs POST /api/git/init (ticket 04). The tooltip explains what pressing it
// will do; the confirmation dialog is the one that spells out there is no
// commit.
export const CONVERT_TO_GIT_HINT = 'Create a Git repository in this folder.';

// DESIGN.md > Layout: the drawer is the 768–1023px window width. The bounds are
// named so a change to the breakpoint is one edit, not a search.
export const DRAWER_MIN_WIDTH = 768;
export const DRAWER_MAX_WIDTH = 1023;
export const DESKTOP_MIN_WIDTH = 1024;

// A hand-edited projects-meta.json can hold anything; the UI must not crash on
// it, so every helper reads the list through this.
function tagList(tags) {
  return Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [];
}

// Validates one new tag and returns `{ tags, error }`. On error `tags` is a
// copy of the list as it was, so the caller can show the message and keep the
// saved tags untouched. The rules mirror `validateTags` in
// server/metaService.js: trimmed, lowercased, unique ignoring case, at most 24
// characters, at most 10 tags.
export function tagDraft(tags, input) {
  const current = tagList(tags);
  const unchanged = [...current];
  const tag = typeof input === 'string' ? input.trim().toLowerCase() : '';

  if (tag === '') return { tags: unchanged, error: 'Enter a tag name.' };
  if (tag.length > MAX_TAG_LENGTH) {
    return { tags: unchanged, error: `Tags can be at most ${MAX_TAG_LENGTH} characters long.` };
  }
  if (current.includes(tag)) return { tags: unchanged, error: `The tag "${tag}" is already on this project.` };
  if (current.length >= MAX_TAGS) {
    return { tags: unchanged, error: `A project can have at most ${MAX_TAGS} tags.` };
  }

  return { tags: [...current, tag], error: null };
}

// DESIGN.md > Panel detail: Tags: the input is disabled with a hint once the
// tenth tag is on, because there is nothing left it could accept.
export function tagsAtLimit(tags) {
  return tagList(tags).length >= MAX_TAGS;
}

// Removing a tag is never refused: it only ever makes the list shorter and
// more valid. Returns a new array so React sees a changed reference.
export function removeTag(tags, tag) {
  const target = typeof tag === 'string' ? tag.trim().toLowerCase() : '';
  return tagList(tags).filter((entry) => entry.toLowerCase() !== target);
}

// Validates the note text. The draft is always returned so the textarea keeps
// what was typed even when it is too long; `error` blocks the save instead.
export function noteDraft(saved, value, maxLength = MAX_NOTE_LENGTH) {
  const fallback = typeof saved === 'string' ? saved : '';

  if (typeof value !== 'string') return { note: fallback, error: null };
  if (value.length > maxLength) {
    return { note: value, error: `The note can be at most ${maxLength} characters long.` };
  }

  return { note: value, error: null };
}

// True while the textarea holds something the server has not confirmed yet.
// A missing value counts as an empty note, because that is what the server
// stores for an untouched project (TECH_SPEC §4.2).
export function hasUnsavedNote(saved, draft) {
  const left = typeof saved === 'string' ? saved : '';
  const right = typeof draft === 'string' ? draft : '';

  return left !== right;
}

// The `Convert to Git Repo` button is only meaningful for a Local folder that
// actually has no `.git`. A failed read has no known folder to convert, and a
// Git repo is already there. Ticket 04 makes it run POST /api/git/init behind
// the confirmation dialog; this decides whether the button is shown at all.
export function canConvertToGit(project) {
  if (!project || project.error) return false;
  if (project.type === 'git') return false;

  return !project.git;
}

// Which detail panel a project gets. DESIGN.md keeps the two apart: a Local
// project must never show HEAD Commit or Changed Files, and a Git project must
// never show the Local summary box.
export function panelKind(project) {
  if (!project) return null;

  return project.type === 'local' ? 'local' : 'git';
}

// DESIGN.md > Panel detail: Local, summary box: `waktu perubahan terakhir`.
// `relativeTime` answers null for a missing or unparsable date, and "just now"
// would be a lie, so the text says the time is unknown instead.
export function updatedLabel(project, now) {
  const time = relativeTime(project?.lastActivity, now);

  return time ? `Updated ${time}` : 'Updated at an unknown time';
}

// True when a window width falls in the 768–1023px range where the detail
// panel is a drawer instead of a column (DESIGN.md > Layout). The App uses
// `matchMedia` for the actual switch; this exists so the bounds are tested.
export function isDrawerWidth(width) {
  return typeof width === 'number' && width >= DRAWER_MIN_WIDTH && width <= DRAWER_MAX_WIDTH;
}
