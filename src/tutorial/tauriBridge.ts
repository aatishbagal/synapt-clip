// The tutorial's bridge to the app. The only tutorial file that talks to Tauri,
// and it refuses any command that is not on the tutorial's list.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { HeldState } from "../picker/keyboard";
import type { PracticeStrip } from "../types/picker";
import { isTutorialCommand, type TutorialBridge, type TutorialCommand } from "./bridge";

/** Matches `practice::PRESS_EVENT`. */
const PRESS_EVENT = "quickpaste-practice:press";
/** Matches `practice_strip::STRIP_EVENT`. */
const STRIP_EVENT = "quickpaste-practice:strip";

export function tauriTutorialBridge(): TutorialBridge {
  return {
    call<T>(command: TutorialCommand, args?: Record<string, unknown>): Promise<T> {
      if (!isTutorialCommand(command)) {
        return Promise.reject(new Error(`The tutorial cannot call ${String(command)}`));
      }
      return invoke<T>(command, args);
    },
    onPress(handler: (held: HeldState) => void) {
      // Sent with emit_to this window's label.
      return getCurrentWebviewWindow().listen<{ held: HeldState }>(PRESS_EVENT, (e) => handler(e.payload.held));
    },
  };
}

/** The panel's hide notice (`entrance::WILL_HIDE_EVENT`), to close the tutorial with it. */
export function onPanelWillHide(handler: () => void): Promise<() => void> {
  return listen("window:will-hide", handler);
}

/** What the practice strip window draws, sent by the app as the tutorial goes. Listening only. */
export function onPracticeStrip(handler: (strip: PracticeStrip) => void): Promise<() => void> {
  return getCurrentWebviewWindow().listen<PracticeStrip>(STRIP_EVENT, (e) => handler(e.payload));
}
