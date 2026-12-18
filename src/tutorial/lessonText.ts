// The words of the Quick Paste tutorial (src/tutorial/practice.test.ts). One
// short line per lesson: the keys on screen do the explaining.
import type { Lesson } from "./practice.ts";

/** How the user's shortcut reads in the lesson lines. */
export interface LessonWords {
  /** Its modifiers, such as Control+Option. Empty for a shortcut without any. */
  modifiers: string;
  /** Its main key, such as V. */
  key: string;
  /** The practice opened without the keys held (let go early), so Enter chooses. */
  sticky: boolean;
}

/** The line under the keys for `lesson`. */
export function lessonLine(lesson: Lesson, w: LessonWords): string {
  const holding = w.modifiers ? `Hold ${w.modifiers} and press ${w.key}` : `Press ${w.key}`;
  switch (lesson) {
    case "open":
      return holding;
    case "move":
      if (w.sticky) return `Press ${w.key} or an arrow key`;
      return w.modifiers ? `Keep holding, press ${w.key} again` : `Press ${w.key} again`;
    case "choose":
      return w.sticky || !w.modifiers ? "Press Enter to choose" : `Let go of ${w.modifiers}`;
    case "close":
      return "Open it again, then press Esc";
  }
}

/** What a screen reader hears when `lesson` is passed. */
export function passedAnnouncement(lesson: Lesson): string {
  switch (lesson) {
    case "open":
      return "Opened.";
    case "move":
      return "Moved.";
    case "choose":
      return "Chosen.";
    case "close":
      return "Closed without choosing.";
  }
}

/** Short name of a lesson, for "Opened" style progress under the tick. */
export function passedLabel(lesson: Lesson): string {
  return passedAnnouncement(lesson).replace(/\.$/, "");
}
