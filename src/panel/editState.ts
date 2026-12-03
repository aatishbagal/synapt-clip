// Decisions for the clip edit pane, free of React so they can be tested.

/** Mirrors `edit::ClipEditErrorKind`. */
export type ClipEditErrorKind =
  | "empty_content"
  | "too_large"
  | "original_not_found"
  | "clip_not_found"
  | "other";

/** Mirrors `edit::ClipEditError`. */
export interface ClipEditError {
  kind: ClipEditErrorKind;
  message: string;
}

/** Whether the text differs from what was loaded. An exact compare, like the backend's. */
export function isDirty(original: string | null, current: string): boolean {
  return original !== null && current !== original;
}

export type LeaveDecision = "leave" | "confirm" | "wait";

/**
 * What a request to leave the pane (Back, Escape, a click outside) does:
 * wait while a save is in flight, ask when there are unsaved changes, and
 * otherwise leave at once.
 */
export function leaveDecision(state: { dirty: boolean; saving: boolean }): LeaveDecision {
  if (state.saving) return "wait";
  return state.dirty ? "confirm" : "leave";
}

/** True for an error object from the edit commands. */
export function isClipEditError(value: unknown): value is ClipEditError {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { kind?: unknown; message?: unknown };
  return typeof v.kind === "string" && typeof v.message === "string";
}

/** Plain wording for a failed save, saying what to do next. */
export function saveErrorMessage(error: unknown): string {
  const kind = isClipEditError(error) ? error.kind : "other";
  switch (kind) {
    case "empty_content":
      return "The clip is empty. Type something to save it.";
    case "too_large":
      return "This clip is too large to save. Edited clips can be up to 1 MB.";
    case "original_not_found":
    case "clip_not_found":
      return "The clip you were editing was deleted, so the edit cannot be saved. Copy your text before you go back.";
    default:
      return "Could not save the clip. Try again.";
  }
}

/** Plain wording for a clip that could not be opened. */
export function loadErrorMessage(error: unknown): string {
  const kind = isClipEditError(error) ? error.kind : "other";
  if (kind === "clip_not_found" || kind === "original_not_found") {
    return "This clip no longer exists. It may have been deleted.";
  }
  return "Could not open this clip. Go back and try again.";
}

/** What the pane says after a save that did not create a new clip. */
export function unchangedMessage(copyRequested: boolean, copied: boolean): string {
  if (!copyRequested) return "Nothing changed, so nothing was saved.";
  return copied
    ? "Nothing changed, so nothing was saved. The text was copied."
    : "Nothing changed, so nothing was saved, and the text could not be copied.";
}

/**
 * Number of characters as people count them (code points), counted without
 * copying the text, so a clip near the 1 MB limit stays cheap to count.
 */
export function characterCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // A high surrogate followed by a low one is a single character.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

/** "1 character", "1,204 characters". */
export function characterCountLabel(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "character" : "characters"}`;
}
