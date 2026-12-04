// The Quick Paste tutorial as pure functions (src/tutorial/practice.test.ts).
//
// Four short lessons, each passed by doing it once: open Quick Paste, move the
// highlight, choose a clip, close without choosing. The practice Quick Paste
// uses the real keyboard model (../picker/keyboard.ts) over made-up clips held
// here, in memory; it is drawn where Quick Paste opens by a display-only window
// (src-tauri/src/practice_strip.rs). Nothing is copied or pasted. There is no
// way to fail: a slip only closes the practice, and the lesson waits.
import {
  initialState,
  onForward,
  onKey,
  type HeldState,
  type KeyboardState,
  type KeyInput,
} from "../picker/keyboard.ts";
import type { PickerItem } from "../types/picker.ts";

/** One lesson of the tutorial. */
export type Lesson = "open" | "move" | "choose" | "close";

/** The lessons, in order. */
export const LESSONS: readonly Lesson[] = ["open", "move", "choose", "close"];

/** Made-up clips for the practice. Never real history. */
export const FAKE_CLIPS: readonly { text: string; code: boolean; age: number }[] = [
  { text: "Meeting moved to 3:30 tomorrow", code: false, age: 40 },
  { text: "https://example.com/docs/getting-started", code: false, age: 300 },
  { text: "const total = items.reduce((sum, i) => sum + i.price, 0);", code: true, age: 900 },
  { text: "Thanks, that works for me.", code: false, age: 1800 },
  { text: "42 Elm Street, Springfield", code: false, age: 3600 },
  { text: "#4F8FF7", code: false, age: 7200 },
  { text: "Remember to water the plants", code: false, age: 10800 },
  { text: "git checkout -b feature/notes", code: true, age: 86400 },
  { text: "See you at the station at 9", code: false, age: 172800 },
];

/** The first `count` fake clips as Quick Paste items. */
export function practiceItems(count: number): PickerItem[] {
  return FAKE_CLIPS.slice(0, Math.max(0, count)).map((c) => ({
    preview: c.text,
    age_seconds: c.age,
    pinned: false,
    received: false,
    code: c.code,
  }));
}

/** A stored shortcut read as the keys a webview sees. */
export interface PracticeHotkey {
  /** `KeyboardEvent.code` of the main key, such as KeyV. */
  code: string | null;
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  shift: boolean;
  /** The main key as written in the shortcut, such as V. */
  label: string;
}

/** The `KeyboardEvent.code` of a shortcut's main key: V is KeyV, 1 is Digit1. */
export function keyCode(token: string): string {
  if (/^[A-Za-z]$/.test(token)) return `Key${token.toUpperCase()}`;
  if (/^\d$/.test(token)) return `Digit${token}`;
  return token;
}

/** Read a stored shortcut such as `Ctrl+Alt+V`. */
export function parsePracticeHotkey(hotkey: string, mac: boolean): PracticeHotkey {
  const parts = hotkey.split("+").map((p) => p.trim()).filter((p) => p.length > 0);
  const result: PracticeHotkey = { code: null, ctrl: false, alt: false, meta: false, shift: false, label: "" };
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case "ctrl":
      case "control":
        result.ctrl = true;
        break;
      case "alt":
      case "option":
        result.alt = true;
        break;
      case "shift":
        result.shift = true;
        break;
      case "super":
      case "meta":
      case "cmd":
      case "command":
        result.meta = true;
        break;
      case "commandorcontrol":
      case "cmdorctrl":
        if (mac) result.meta = true;
        else result.ctrl = true;
        break;
      default:
        result.code = keyCode(part);
        result.label = part.length === 1 ? part.toUpperCase() : part;
    }
  }
  return result;
}

/** Whether a key press is the shortcut itself (Shift may be added to move back). */
export function matchesHotkey(input: KeyInput, hotkey: PracticeHotkey | null): boolean {
  if (hotkey === null || hotkey.code === null || input.type !== "keydown") return false;
  if (input.code !== hotkey.code) return false;
  if (input.ctrlKey !== hotkey.ctrl || input.altKey !== hotkey.alt || input.metaKey !== hotkey.meta) return false;
  return hotkey.shift ? input.shiftKey : true;
}

/** One key drawn in the tutorial. */
export interface KeyCap {
  /** What lights it: `KeyboardEvent.key` for a modifier or Escape, `KeyboardEvent.code` for the main key. */
  id: string;
  label: string;
  /** The macOS symbol shown above a modifier's name. */
  glyph?: string;
}

const MAC_MODIFIERS: Record<"ctrl" | "alt" | "shift" | "meta", KeyCap> = {
  ctrl: { id: "Control", label: "control", glyph: "\u2303" },
  alt: { id: "Alt", label: "option", glyph: "\u2325" },
  shift: { id: "Shift", label: "shift", glyph: "\u21e7" },
  meta: { id: "Meta", label: "command", glyph: "\u2318" },
};

const PC_MODIFIERS: Record<"ctrl" | "alt" | "shift" | "meta", KeyCap> = {
  ctrl: { id: "Control", label: "Ctrl" },
  alt: { id: "Alt", label: "Alt" },
  shift: { id: "Shift", label: "Shift" },
  meta: { id: "Meta", label: "Super" },
};

/** The modifier keys of a shortcut, in the order a Mac or PC keyboard names them. */
export function modifierCaps(hotkey: PracticeHotkey, mac: boolean): KeyCap[] {
  const names = mac ? MAC_MODIFIERS : PC_MODIFIERS;
  const order: ("ctrl" | "alt" | "shift" | "meta")[] = mac ? ["ctrl", "alt", "shift", "meta"] : ["ctrl", "meta", "alt", "shift"];
  return order.filter((m) => hotkey[m]).map((m) => names[m]);
}

/** Every key of a shortcut: its modifiers, then the main key. */
export function shortcutCaps(hotkey: PracticeHotkey, mac: boolean): KeyCap[] {
  const main: KeyCap[] = hotkey.code ? [{ id: hotkey.code, label: hotkey.label }] : [];
  return [...modifierCaps(hotkey, mac), ...main];
}

/** The Escape key. */
export function escapeCap(mac: boolean): KeyCap {
  return { id: "Escape", label: mac ? "esc" : "Esc" };
}

/** Where a shortcut press came from. */
export type PressSource = "native" | "webview";

/** A native press and a webview key-down this close together are one press. */
export const SAME_PRESS_MS = 100;

/** Tutorial state. */
export interface TutorialState {
  /** Index into [`LESSONS`]; `LESSONS.length` once all are done. */
  lesson: number;
  /** The practice Quick Paste, or null while it is closed. */
  picker: KeyboardState | null;
  /** How many lessons have been passed, so each pass can be shown once. */
  passes: number;
  /** The lesson passed last, for the tick and the announcement. */
  lastPassed: Lesson | null;
  lastPress: { source: PressSource; at: number } | null;
}

/** What the tutorial needs to know besides its own state. */
export interface TutorialConfig {
  /** Number of fake clips shown, the count from Settings. */
  count: number;
  /** `KeyboardEvent.code` of the shortcut's main key. */
  forwardCode: string | null;
  /** Whether adding Shift to the shortcut moves back. */
  shiftReverses: boolean;
  hotkey: PracticeHotkey | null;
}

/** Something that happened in the tutorial. */
export type TutorialEvent =
  | { kind: "press"; source: PressSource; held: HeldState; at: number }
  | { kind: "key"; input: KeyInput; at: number }
  | { kind: "skip" };

/** What the component must do after an event. */
export type TutorialEffect = "none" | "close";

export interface TutorialResult {
  state: TutorialState;
  effect: TutorialEffect;
}

/** The tutorial when it opens. */
export function startTutorial(): TutorialState {
  return { lesson: 0, picker: null, passes: 0, lastPassed: null, lastPress: null };
}

/** The lesson on screen, or null once every lesson is done. */
export function currentLesson(state: TutorialState): Lesson | null {
  return LESSONS[state.lesson] ?? null;
}

const NONE = (state: TutorialState): TutorialResult => ({ state, effect: "none" });

/** Pass `lesson` if it is the one on screen. */
function pass(state: TutorialState, lesson: Lesson): TutorialState {
  if (currentLesson(state) !== lesson) return state;
  return { ...state, lesson: state.lesson + 1, passes: state.passes + 1, lastPassed: lesson };
}

function press(
  state: TutorialState,
  config: TutorialConfig,
  source: PressSource,
  held: HeldState,
  at: number,
): TutorialResult {
  const last = state.lastPress;
  if (last && last.source !== source && at - last.at < SAME_PRESS_MS) return NONE(state);
  const next: TutorialState = { ...state, lastPress: { source, at } };
  if (currentLesson(next) === null) return NONE(next);

  if (next.picker === null) {
    return NONE(pass({ ...next, picker: initialState(config.count, 0, held) }, "open"));
  }
  const moved = onForward(next.picker).state;
  const after = { ...next, picker: moved };
  return NONE(moved.index !== next.picker.index ? pass(after, "move") : after);
}

function key(state: TutorialState, config: TutorialConfig, input: KeyInput, at: number): TutorialResult {
  if (state.picker === null) {
    if (matchesHotkey(input, config.hotkey)) {
      // The shortcut reached the page, so it is not live: practise with it anyway.
      return press(state, config, "webview", "held", at);
    }
    // Escape closes the tutorial, except in the lesson that asks for Escape,
    // where an early press is not taken as wanting to leave.
    if (input.type === "keydown" && input.key === "Escape" && !input.repeat && currentLesson(state) !== "close") {
      return { state, effect: "close" };
    }
    return NONE(state);
  }

  const isShortcutKey = input.type === "keydown" && config.forwardCode !== null && input.code === config.forwardCode;
  if (isShortcutKey) {
    const last = state.lastPress;
    if (last && last.source === "native" && at - last.at < SAME_PRESS_MS) return NONE(state);
  }
  let next: TutorialState = isShortcutKey ? { ...state, lastPress: { source: "webview", at } } : state;
  const picker = next.picker;
  if (picker === null) return NONE(next);
  const result = onKey(picker, input, config.forwardCode, config.shiftReverses);
  next = { ...next, picker: result.state };
  if (result.state.index !== picker.index) next = pass(next, "move");

  if (result.action.kind === "confirm") {
    next = pass({ ...next, picker: null }, "choose");
  } else if (result.action.kind === "cancel") {
    next = pass({ ...next, picker: null }, "close");
  }
  return NONE(next);
}

/** Apply one event. */
export function reduce(state: TutorialState, event: TutorialEvent, config: TutorialConfig): TutorialResult {
  switch (event.kind) {
    case "press":
      return press(state, config, event.source, event.held, event.at);
    case "key":
      return key(state, config, event.input, event.at);
    case "skip":
      if (currentLesson(state) === null) return { state, effect: "close" };
      return NONE({ ...state, lesson: state.lesson + 1, picker: null, lastPassed: null });
  }
}

/** The shortcut split for the lesson text: modifiers ("Control+Option") and the key ("V"). */
export function hotkeyParts(formatted: string): { modifiers: string; key: string } {
  const parts = formatted.split("+").filter((p) => p.length > 0);
  const key = parts.pop() ?? "";
  return { modifiers: parts.join("+"), key };
}
