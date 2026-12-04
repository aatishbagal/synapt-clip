// The words for each Quick Paste tutorial step (src/tutorial/practice.test.ts).
import type { TutorialState, TutorialStep } from "./practice.ts";

export interface StepTextInput {
  modifiers: string;
  key: string;
  formatted: string;
  wayland: boolean;
  willPaste: boolean;
  outcome: TutorialState["outcome"];
  completed: boolean;
  shiftReverses: boolean;
}

export interface StepText {
  title: string;
  body: string;
  extra?: string;
  /** Shown once the step is done. */
  done?: string;
}

/** The words for each step, written from the user's own shortcut. */
export function stepText(step: TutorialStep, t: StepTextInput): StepText {
  const hold = t.modifiers ? `Hold ${t.modifiers} and press ${t.key}` : `Press ${t.key}`;
  switch (step) {
    case "intro":
      return {
        title: "Quick Paste",
        body: `Quick Paste puts your recent clips one shortcut away. ${hold} to open it, press ${t.key} again to move to the next clip, and let go to paste it where you are typing.`,
        extra: `Your shortcut is ${t.formatted}. You can change it in Settings. This practice uses made-up clips, so nothing is copied or pasted.`,
      };
    case "open":
      return {
        title: "Open Quick Paste",
        body: `${hold}. Keep holding ${t.modifiers || "the keys"} afterwards.`,
        done: t.completed ? "Quick Paste is open." : undefined,
      };
    case "move":
      return {
        title: "Move to another clip",
        body: `Still holding ${t.modifiers || "the keys"}, press ${t.key} again to move the highlight to the next clip.`,
        extra: t.shiftReverses ? `Add Shift to move back. The arrow keys work too.` : "The arrow keys work too.",
        done: t.completed ? "The highlight moved." : undefined,
      };
    case "release": {
      const where = t.wayland
        ? "On this desktop Quick Paste only copies the clip, and you paste it yourself with Ctrl+V. Here it appears in the field so you can see which one you chose."
        : t.willPaste
          ? undefined
          : "Right now Quick Paste copies the clip instead of pasting it. It appears in the field here so you can see which one you chose.";
      return {
        title: "Choose a clip",
        body: `Let go of ${t.modifiers || "the keys"} to choose the highlighted clip. It lands in the practice text field below. If you let go early, use the arrow keys and Enter instead.`,
        extra: where,
        done: t.outcome === "chosen" ? "Chosen. In another app it would be pasted where you were typing." : undefined,
      };
    }
    case "escape":
      return {
        title: "Close without choosing",
        body: `Open Quick Paste again with ${t.formatted}, then press Escape. It closes and nothing is pasted.`,
        done: t.completed
          ? "Closed. Nothing was pasted."
          : t.outcome === "chosen"
            ? "That chose a clip. Open it again and press Escape instead."
            : undefined,
      };
    case "permission":
      return {
        title: "Let Quick Paste paste for you",
        body: "On macOS, SynaptClip needs Accessibility permission to paste into other apps. Without it, Quick Paste copies the clip and you paste it yourself.",
      };
    case "done":
      return {
        title: "You are ready",
        body: `Press ${t.formatted} in any app to use Quick Paste. You can open this practice again from Settings.`,
        extra: t.wayland ? "On this desktop the clip is copied, and you paste it with Ctrl+V." : undefined,
      };
  }
}
