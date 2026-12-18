// Optional actions on a What's New entry (`action` in whatsnew.json), kept free
// of React (src/utils/whatsNew.test.ts).

/** The action that opens the Quick Paste tutorial. */
export const QUICKPASTE_TUTORIAL_ACTION = "quickpaste_tutorial";

/** The button text for an entry's action, or null for none or one this version does not know. */
export function whatsNewActionLabel(action: string | null | undefined): string | null {
  return action === QUICKPASTE_TUTORIAL_ACTION ? "See how it works" : null;
}
