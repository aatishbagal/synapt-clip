// The Quick Paste tutorial as pure functions (src/tutorial/practice.test.ts).
//
// The practice Quick Paste uses the real keyboard model (../picker/keyboard.ts)
// over made-up clips held here, in memory. Choosing a clip only writes its
// text into the tutorial's own practice field: nothing is copied or pasted.
import {
  initialState,
  onForward,
  onKey,
  type HeldState,
  type KeyboardState,
  type KeyInput,
} from "../picker/keyboard.ts";
import type { PickerItem } from "../types/picker.ts";

/** One screen of the tutorial. */
export type TutorialStep = "intro" | "open" | "move" | "release" | "escape" | "permission" | "done";

/** Steps where the practice Quick Paste can be opened. */
const PRACTICE_STEPS: ReadonlySet<TutorialStep> = new Set(["open", "move", "release", "escape"]);

/** Whether `step` asks the user to press keys. */
export function isPracticeStep(step: TutorialStep): boolean {
  return PRACTICE_STEPS.has(step);
}

/** The steps, in order. The Accessibility step only shows when macOS still needs the permission. */
export function tutorialSteps(needsPermission: boolean): TutorialStep[] {
  return ["intro", "open", "move", "release", "escape", ...(needsPermission ? (["permission"] as const) : []), "done"];
}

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
  const result: PracticeHotkey = { code: null, ctrl: false, alt: false, meta: false, shift: false };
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

/** Where a shortcut press came from. */
export type PressSource = "native" | "webview";

/** A native press and a webview key-down this close together are one press. */
export const SAME_PRESS_MS = 100;

/** Tutorial state. */
export interface TutorialState {
  steps: TutorialStep[];
  index: number;
  /** The practice Quick Paste, or null while it is closed. */
  picker: KeyboardState | null;
  /** What the practice text field shows. */
  field: string;
  /** Steps the user has completed. */
  completed: TutorialStep[];
  /** What happened last, for the step text. */
  outcome: "chosen" | "cancelled" | null;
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
  | { kind: "next" }
  | { kind: "back" }
  | { kind: "restart" };

/** What the component must do after an event. */
export type TutorialEffect = "none" | "close";

export interface TutorialResult {
  state: TutorialState;
  effect: TutorialEffect;
}

/** The tutorial when it opens. */
export function startTutorial(needsPermission: boolean): TutorialState {
  return {
    steps: tutorialSteps(needsPermission),
    index: 0,
    picker: null,
    field: "",
    completed: [],
    outcome: null,
    lastPress: null,
  };
}

/** The step on screen. */
export function currentStep(state: TutorialState): TutorialStep {
  return state.steps[state.index] ?? "done";
}

function complete(state: TutorialState, step: TutorialStep): TutorialStep[] {
  return state.completed.includes(step) ? state.completed : [...state.completed, step];
}

function goTo(state: TutorialState, step: TutorialStep): TutorialState {
  const index = state.steps.indexOf(step);
  return index < 0 ? state : { ...state, index };
}

const NONE = (state: TutorialState): TutorialResult => ({ state, effect: "none" });

function press(
  state: TutorialState,
  config: TutorialConfig,
  source: PressSource,
  held: HeldState,
  at: number,
): TutorialResult {
  const last = state.lastPress;
  if (last && last.source !== source && at - last.at < SAME_PRESS_MS) return NONE(state);
  let next: TutorialState = { ...state, lastPress: { source, at } };
  const step = currentStep(next);
  if (step !== "intro" && !isPracticeStep(step)) return NONE(next);

  if (next.picker === null) {
    next = { ...next, picker: initialState(config.count, 0, held), outcome: null };
    if (step === "intro" || step === "open") {
      next = goTo({ ...next, completed: complete(next, "open") }, "move");
    }
    return NONE(next);
  }
  const moved = onForward(next.picker).state;
  next = { ...next, picker: moved };
  if (step === "move") next = goTo({ ...next, completed: complete(next, "move") }, "release");
  return NONE(next);
}

function key(state: TutorialState, config: TutorialConfig, input: KeyInput, at: number): TutorialResult {
  if (state.picker === null) {
    if (matchesHotkey(input, config.hotkey)) {
      // The shortcut reached the page, so it is not live: practise with it anyway.
      return press(state, config, "webview", "held", at);
    }
    if (input.type === "keydown" && input.key === "Escape" && !input.repeat) {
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
  const step = currentStep(next);
  next = { ...next, picker: result.state };
  if (result.state.index !== picker.index && step === "move") {
    next = goTo({ ...next, completed: complete(next, "move") }, "release");
  }

  const action = result.action;
  if (action.kind === "confirm") {
    const chosen = FAKE_CLIPS[action.index]?.text ?? "";
    next = { ...next, picker: null, field: chosen, outcome: "chosen" };
    if (step === "open" || step === "move" || step === "release") {
      next = goTo({ ...next, completed: complete(next, "release") }, "release");
    }
  } else if (action.kind === "cancel") {
    next = { ...next, picker: null, outcome: "cancelled" };
    if (step === "escape") next = { ...next, completed: complete(next, "escape") };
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
    case "next":
      if (state.index >= state.steps.length - 1) return { state, effect: "close" };
      return NONE({ ...state, index: state.index + 1, picker: null, outcome: null });
    case "back":
      return NONE({ ...state, index: Math.max(0, state.index - 1), picker: null, outcome: null });
    case "restart":
      return NONE(startTutorial(state.steps.includes("permission")));
  }
}

/** The practice area in a window of this size: room for the card's practice box. */
export function practiceArea(innerWidth: number, innerHeight: number): { width: number; height: number } {
  // A 600px card at most, 16px from the window edges, 24px padding inside,
  // and about 240px of text, field and buttons around the practice box.
  const cardWidth = Math.min(600, innerWidth - 32);
  return {
    width: Math.max(0, cardWidth - 48),
    height: Math.max(152, innerHeight - 32 - 48 - 240),
  };
}

/** The shortcut split for the step text: modifiers ("Control+Option") and the key ("V"). */
export function hotkeyParts(formatted: string): { modifiers: string; key: string } {
  const parts = formatted.split("+").filter((p) => p.length > 0);
  const key = parts.pop() ?? "";
  return { modifiers: parts.join("+"), key };
}
