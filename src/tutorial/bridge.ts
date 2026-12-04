// Everything the Quick Paste tutorial may ask of the app, kept free of Tauri so
// the flow can run against a fake in tests (src/tutorial/practice.test.ts).
// None of these read or write clips, the clipboard or history, and none paste.
import type { HeldState } from "../picker/keyboard.ts";
import type { PasteSupport, PickerSettings, PickerStatus } from "../types/picker.ts";

/** The only commands the tutorial can call. */
export const TUTORIAL_COMMANDS = [
  "get_paste_picker_settings",
  "get_paste_picker_status",
  "get_paste_support",
  "set_quick_paste_practice",
  "set_quick_paste_practice_strip",
  "request_paste_permission",
] as const;

/** A command the tutorial can call. */
export type TutorialCommand = (typeof TUTORIAL_COMMANDS)[number];

/** Whether `command` is on the tutorial's list. */
export function isTutorialCommand(command: string): command is TutorialCommand {
  return (TUTORIAL_COMMANDS as readonly string[]).includes(command);
}

/** How the tutorial reaches the app. */
export interface TutorialBridge {
  call<T>(command: TutorialCommand, args?: Record<string, unknown>): Promise<T>;
  /** A press of the Quick Paste shortcut sent to this window during practice. */
  onPress(handler: (held: HeldState) => void): Promise<() => void>;
}

/** What the tutorial reads when it opens. */
export interface TutorialEnv {
  settings: PickerSettings;
  status: PickerStatus | null;
  support: PasteSupport | null;
}

/** Read the settings, shortcut status and paste support. Only settings must succeed. */
export async function loadTutorialEnv(bridge: TutorialBridge): Promise<TutorialEnv> {
  const [settings, status, support] = await Promise.all([
    bridge.call<PickerSettings>("get_paste_picker_settings"),
    bridge.call<PickerStatus>("get_paste_picker_status").catch(() => null),
    bridge.call<PasteSupport>("get_paste_support").catch(() => null),
  ]);
  return { settings, status, support };
}

/** Start or renew practice for this window. */
export function setPractice(bridge: TutorialBridge, on: boolean): Promise<void> {
  return bridge.call<void>("set_quick_paste_practice", { on });
}

/**
 * Show the practice Quick Paste where Quick Paste opens, with clip `selected`
 * highlighted, or hide it with null. `theme` is this page's: light or dark.
 */
export function setStrip(bridge: TutorialBridge, selected: number | null, theme: string): Promise<void> {
  return bridge.call<void>("set_quick_paste_practice_strip", { selected, theme });
}

/** How often practice is renewed while the tutorial is open (the app's timeout is 3 minutes). */
export const PRACTICE_RENEW_MS = 60_000;
