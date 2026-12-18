// Tests for the picker keyboard model. Run with `npm test` (Node's built-in
// test runner; no extra dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialState,
  onForward,
  onKey,
  onModifiersReleased,
  wrap,
  type KeyInput,
  type KeyboardState,
} from "./keyboard.ts";

const V = "KeyV";

function down(key: string, extra: Partial<KeyInput> = {}): KeyInput {
  return {
    type: "keydown",
    key,
    code: extra.code ?? key,
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...extra,
  };
}

function up(key: string, extra: Partial<KeyInput> = {}): KeyInput {
  return { ...down(key, extra), type: "keyup" };
}

/** Ctrl and Alt still down, as while the shortcut is held. */
const HELD = { ctrlKey: true, altKey: true };

function run(state: KeyboardState, inputs: KeyInput[]) {
  let current = state;
  const actions = [];
  for (const input of inputs) {
    const step = onKey(current, input, V);
    current = step.state;
    actions.push(step.action);
  }
  return { state: current, actions };
}

test("opens on the newest clip, extra presses during opening advance it", () => {
  assert.equal(initialState(5, 0, "held").index, 0);
  assert.equal(initialState(5, 2, "held").index, 2);
  assert.equal(initialState(3, 4, "held").index, 1);
  assert.equal(initialState(0, 3, "held").index, 0);
});

test("wrap handles negatives and empty lists", () => {
  assert.equal(wrap(-1, 5), 4);
  assert.equal(wrap(5, 5), 0);
  assert.equal(wrap(7, 0), 0);
});

test("forward keys move forward with wrap-around", () => {
  const s = initialState(3, 0, "held");
  const { state } = run(s, [
    down("v", { code: V, ...HELD }),
    down("Tab", HELD),
    down("ArrowDown", HELD),
  ]);
  assert.equal(state.index, 0, "three moves on three clips wrap to the start");
  assert.equal(run(s, [down("ArrowRight")]).state.index, 1);
});

test("the shortcut key matches by code, not by the typed character", () => {
  const s = initialState(3, 0, "held");
  // Option+V types a square root sign on macOS; the code is still KeyV.
  assert.equal(onKey(s, down(String.fromCharCode(0x221a), { code: V, ...HELD }), V).state.index, 1);
  assert.equal(onKey(s, down("v", { code: "KeyB" }), V).state.index, 0);
  assert.equal(onKey(s, down("v", { code: V }), null).state.index, 0);
});

test("Shift with the shortcut key moves back, like Shift+Alt+Tab", () => {
  const s = initialState(3, 0, "held");
  const SHIFTED = { code: V, shiftKey: true, ...HELD };
  const { state, actions } = run(s, [down("V", SHIFTED), down("V", SHIFTED)]);
  assert.equal(state.index, 1, "two steps back from the newest wrap to the second");
  assert.ok(actions.every((a) => a.kind === "none"));
  // Letting go of Shift alone keeps the picker open; then plain V goes forward again.
  const after = run(state, [up("Shift", HELD), down("v", { code: V, ...HELD })]);
  assert.equal(after.state.index, 2);
  assert.ok(after.actions.every((a) => a.kind === "none"));
});

test("a shortcut that already uses Shift never reverses", () => {
  const s = initialState(3, 0, "held");
  const step = onKey(s, down("V", { code: V, shiftKey: true, ...HELD }), V, false);
  assert.equal(step.state.index, 1);
});

test("back keys move back with wrap-around", () => {
  const s = initialState(3, 0, "held");
  assert.equal(run(s, [down("Tab", { shiftKey: true, ...HELD })]).state.index, 2);
  assert.equal(run(s, [down("ArrowUp")]).state.index, 2);
  assert.equal(run(s, [down("ArrowLeft"), down("ArrowLeft")]).state.index, 1);
});

test("native forward events move like the shortcut key", () => {
  const s = initialState(2, 0, "held");
  assert.equal(onForward(s).state.index, 1);
  assert.equal(onForward(onForward(s).state).state.index, 0);
});

test("releasing every held modifier confirms the highlighted clip", () => {
  const s = initialState(5, 0, "held");
  const { actions } = run(s, [
    down("v", { code: V, ...HELD }),
    up("Alt", { ctrlKey: true }),
    up("Control"),
  ]);
  assert.deepEqual(actions, [
    { kind: "none" },
    { kind: "none" },
    { kind: "confirm", index: 1 },
  ]);
});

test("releasing Shift after Shift+Tab does not confirm while Ctrl and Alt are held", () => {
  const s = initialState(5, 0, "held");
  const { actions } = run(s, [down("Tab", { shiftKey: true, ...HELD }), up("Shift", HELD)]);
  assert.deepEqual(actions, [{ kind: "none" }, { kind: "none" }]);
});

test("a native release confirms once", () => {
  const s = initialState(3, 1, "held");
  const first = onModifiersReleased(s);
  assert.deepEqual(first.action, { kind: "confirm", index: 1 });
  assert.equal(first.state.held, "released");
  assert.deepEqual(onModifiersReleased(first.state).action, { kind: "none" });
});

test("sticky: modifiers already released at open never confirm on key-up", () => {
  const s = initialState(3, 0, "released");
  const { state, actions } = run(s, [
    down("Tab"),
    down("Control"),
    up("Control"),
    up("Alt"),
  ]);
  assert.equal(state.index, 1);
  assert.ok(actions.every((a) => a.kind === "none"));
  assert.deepEqual(onModifiersReleased(s).action, { kind: "none" });
  assert.deepEqual(onKey(state, down("Enter"), V).action, { kind: "confirm", index: 1 });
});

test("Enter confirms, Escape cancels", () => {
  const s = initialState(3, 2, "held");
  assert.deepEqual(onKey(s, down("Enter", HELD), V).action, { kind: "confirm", index: 2 });
  assert.deepEqual(onKey(s, down("Escape", HELD), V).action, { kind: "cancel" });
});

test("repeats move but never confirm", () => {
  const s = initialState(3, 0, "released");
  const repeatV = down("v", { code: V, repeat: true });
  const { state } = run(s, [repeatV, repeatV, repeatV, repeatV]);
  assert.equal(state.index, 1, "four repeated presses on three clips");
  assert.deepEqual(onKey(s, down("Enter", { repeat: true }), V).action, { kind: "none" });
  assert.deepEqual(onKey(s, down("Escape", { repeat: true }), V).action, { kind: "none" });
});

test("an empty list cancels instead of confirming", () => {
  const s = initialState(0, 0, "held");
  assert.deepEqual(onKey(s, down("Enter"), V).action, { kind: "cancel" });
  assert.deepEqual(onModifiersReleased(s).action, { kind: "cancel" });
});

test("unknown key state: a modifier key-up still confirms", () => {
  const s = initialState(3, 0, "unknown");
  assert.deepEqual(onKey(s, up("Control"), V).action, { kind: "confirm", index: 0 });
});

test("unknown key state: the first key press decides held or sticky", () => {
  const s = initialState(3, 0, "unknown");
  const sticky = onKey(s, down("Tab", { shiftKey: true }), V).state;
  assert.equal(sticky.held, "released");
  assert.deepEqual(onKey(sticky, up("Shift"), V).action, { kind: "none" });
  const held = onKey(s, down("Tab", HELD), V).state;
  assert.equal(held.held, "held");
  assert.deepEqual(onKey(held, up("Control"), V).action, { kind: "confirm", index: 1 });
});

test("other keys do nothing", () => {
  const s = initialState(3, 1, "held");
  const step = onKey(s, down("a", { code: "KeyA" }), V);
  assert.equal(step.state.index, 1);
  assert.deepEqual(step.action, { kind: "none" });
});
