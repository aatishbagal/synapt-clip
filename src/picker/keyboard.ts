// Keyboard model of the paste picker, kept free of React and the DOM so every
// rule can be tested on its own (src/picker/keyboard.test.ts).
//
// The picker works like Alt+Tab: it opens with the newest clip highlighted
// while the shortcut's modifiers are still held, the shortcut key and the
// arrows move the highlight, and letting go of the modifiers confirms. If the
// modifiers were already up when the picker appeared (a quick tap), it stays
// open until Enter, a click or Escape, so nothing is ever pasted unseen.

/** Whether the shortcut's modifier keys are still held. */
export type HeldState = "held" | "released" | "unknown";

/** Picker keyboard state. */
export interface KeyboardState {
  /** Number of clips shown. */
  count: number;
  /** Highlighted clip, 0 is the newest. */
  index: number;
  /**
   * "held": releasing the modifiers confirms. "released": sticky, only Enter,
   * click or Escape act. "unknown": the session cannot read the key state, so
   * a modifier key-up seen by the window counts as the release.
   */
  held: HeldState;
}

/** What the picker should do after an input. */
export type PickerAction =
  | { kind: "none" }
  | { kind: "confirm"; index: number }
  | { kind: "cancel" };

/** The subset of a KeyboardEvent the model reads. */
export interface KeyInput {
  type: "keydown" | "keyup";
  key: string;
  code: string;
  repeat: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** Result of feeding one input to the model. */
export interface Step {
  state: KeyboardState;
  action: PickerAction;
}

const NONE: PickerAction = { kind: "none" };

const MODIFIER_KEYS = new Set(["Control", "Alt", "AltGraph", "Meta", "OS", "Shift"]);

/** Keys that move forward, besides the shortcut's own key. */
const FORWARD_KEYS = new Set(["ArrowDown", "ArrowRight"]);
/** Keys that move back. */
const BACK_KEYS = new Set(["ArrowUp", "ArrowLeft"]);

/** Wrap `index` into 0..count. */
export function wrap(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}

/** State when the picker opens. `forwards` counts shortcut presses already seen. */
export function initialState(count: number, forwards: number, held: HeldState): KeyboardState {
  return { count, index: wrap(forwards, count), held };
}

/** Move the highlight by `delta`, wrapping around. */
export function move(state: KeyboardState, delta: number): KeyboardState {
  return { ...state, index: wrap(state.index + delta, state.count) };
}

/** Confirm the highlighted clip, or cancel when there is nothing to choose. */
function confirm(state: KeyboardState): PickerAction {
  return state.count > 0 ? { kind: "confirm", index: state.index } : { kind: "cancel" };
}

/** The shortcut was pressed again while open (delivered by the native side). */
export function onForward(state: KeyboardState): Step {
  return { state: move(state, 1), action: NONE };
}

/** The native side saw the modifiers go up. */
export function onModifiersReleased(state: KeyboardState): Step {
  if (state.held === "released") return { state, action: NONE };
  const next: KeyboardState = { ...state, held: "released" };
  return { state: next, action: confirm(state) };
}

function anyModifier(input: KeyInput): boolean {
  return input.ctrlKey || input.altKey || input.metaKey || input.shiftKey;
}

/**
 * Feed one key event. `forwardCode` is the `KeyboardEvent.code` of the
 * shortcut's main key; the code is used rather than the typed character
 * because the stored shortcut names physical keys and Option+V types a
 * different character on macOS. With `shiftReverses`, adding Shift to the
 * shortcut moves back, like Shift+Alt+Tab; it is off when the shortcut
 * itself uses Shift.
 */
export function onKey(
  state: KeyboardState,
  input: KeyInput,
  forwardCode: string | null,
  shiftReverses = true,
): Step {
  if (input.type === "keyup") {
    if (!MODIFIER_KEYS.has(input.key) || state.held === "released") {
      return { state, action: NONE };
    }
    if (anyModifier(input)) return { state, action: NONE };
    return onModifiersReleased(state);
  }

  // Without a native key state, the first key press tells whether the
  // shortcut's modifiers are still down.
  if (state.held === "unknown" && !MODIFIER_KEYS.has(input.key)) {
    const held: HeldState = input.ctrlKey || input.altKey || input.metaKey ? "held" : "released";
    state = { ...state, held };
  }

  if (input.key === "Escape") {
    return { state, action: input.repeat ? NONE : { kind: "cancel" } };
  }
  if (input.key === "Enter") {
    // A held Enter repeats; repeats never confirm.
    return { state, action: input.repeat ? NONE : confirm(state) };
  }
  if (input.key === "Tab") {
    return { state: move(state, input.shiftKey ? -1 : 1), action: NONE };
  }
  if (BACK_KEYS.has(input.key)) return { state: move(state, -1), action: NONE };
  if (FORWARD_KEYS.has(input.key)) return { state: move(state, 1), action: NONE };
  if (forwardCode !== null && input.code === forwardCode) {
    const delta = shiftReverses && input.shiftKey ? -1 : 1;
    return { state: move(state, delta), action: NONE };
  }
  return { state, action: NONE };
}
