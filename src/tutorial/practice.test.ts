// Tests for the Quick Paste tutorial. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { KeyInput } from "../picker/keyboard.ts";
import {
  FAKE_CLIPS,
  SAME_PRESS_MS,
  currentStep,
  hotkeyParts,
  matchesHotkey,
  parsePracticeHotkey,
  practiceArea,
  practiceItems,
  reduce,
  startTutorial,
  tutorialSteps,
  type TutorialConfig,
  type TutorialEvent,
  type TutorialState,
} from "./practice.ts";
import {
  TUTORIAL_COMMANDS,
  isTutorialCommand,
  loadPracticeLayout,
  loadTutorialEnv,
  setPractice,
  type TutorialBridge,
  type TutorialCommand,
} from "./bridge.ts";

const HOTKEY = parsePracticeHotkey("Ctrl+Alt+V", true);
const CONFIG: TutorialConfig = { count: 6, forwardCode: "KeyV", shiftReverses: true, hotkey: HOTKEY };

function key(type: "keydown" | "keyup", k: string, extra: Partial<KeyInput> = {}): KeyInput {
  return {
    type,
    key: k,
    code: extra.code ?? "",
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...extra,
  };
}

/** Feed events in order, failing if one asks to close unexpectedly. */
function run(state: TutorialState, events: TutorialEvent[], config = CONFIG): TutorialState {
  let s = state;
  for (const e of events) {
    const r = reduce(s, e, config);
    assert.equal(r.effect, "none", `unexpected close on ${JSON.stringify(e)}`);
    s = r.state;
  }
  return s;
}

let clock = 1000;
const press = (held: "held" | "released" | "unknown" = "held"): TutorialEvent => ({
  kind: "press",
  source: "native",
  held,
  at: (clock += 500),
});
const keyEvent = (input: KeyInput): TutorialEvent => ({ kind: "key", input, at: (clock += 500) });
const RELEASE = keyEvent(key("keyup", "Alt"));

test("steps: the Accessibility step only when it is needed", () => {
  assert.deepEqual(tutorialSteps(false), ["intro", "open", "move", "release", "escape", "done"]);
  assert.deepEqual(tutorialSteps(true), ["intro", "open", "move", "release", "escape", "permission", "done"]);
});

test("hold, press, press again and let go chooses a fake clip", () => {
  let s = run(startTutorial(false), [{ kind: "next" }]);
  assert.equal(currentStep(s), "open");
  s = run(s, [press()]);
  assert.equal(currentStep(s), "move");
  assert.equal(s.picker?.index, 0);
  assert.ok(s.completed.includes("open"));
  s = run(s, [press()]);
  assert.equal(currentStep(s), "release");
  assert.equal(s.picker?.index, 1);
  // Letting go of Option with Control already up confirms.
  s = run(s, [keyEvent(key("keyup", "Alt"))]);
  assert.equal(s.picker, null);
  assert.equal(s.field, FAKE_CLIPS[1]?.text);
  assert.ok(s.completed.includes("release"));
  assert.equal(s.outcome, "chosen");
});

test("a press on the intro opens the practice at once", () => {
  const s = run(startTutorial(false), [press()]);
  assert.equal(currentStep(s), "move");
  assert.notEqual(s.picker, null);
});

test("arrows move too, and Shift with the key moves back", () => {
  let s = run(startTutorial(false), [{ kind: "next" }, press()]);
  s = run(s, [keyEvent(key("keydown", "ArrowRight"))]);
  assert.equal(currentStep(s), "release");
  assert.equal(s.picker?.index, 1);
  s = run(s, [keyEvent(key("keydown", "\u221a", { code: "KeyV", shiftKey: true, ctrlKey: true, altKey: true }))]);
  assert.equal(s.picker?.index, 0);
});

test("Escape cancels the practice first, then closes the tutorial", () => {
  let s = run(startTutorial(false), [{ kind: "next" }, { kind: "next" }, { kind: "next" }, { kind: "next" }]);
  assert.equal(currentStep(s), "escape");
  s = run(s, [press(), keyEvent(key("keydown", "Escape"))]);
  assert.equal(s.picker, null);
  assert.equal(s.field, "", "cancelling never fills the field");
  assert.ok(s.completed.includes("escape"));
  const closed = reduce(s, keyEvent(key("keydown", "Escape")), CONFIG);
  assert.equal(closed.effect, "close");
});

test("letting go early leaves a sticky practice that Enter chooses", () => {
  let s = run(startTutorial(false), [{ kind: "next" }, press("released")]);
  s = run(s, [RELEASE]);
  assert.notEqual(s.picker, null, "already released: letting go does nothing");
  s = run(s, [keyEvent(key("keydown", "Enter"))]);
  assert.equal(s.field, FAKE_CLIPS[0]?.text);
});

test("Wayland: an unknown key state is settled by the first key", () => {
  let s = run(startTutorial(false), [{ kind: "next" }, press("unknown")]);
  s = run(s, [keyEvent(key("keydown", "ArrowDown", { ctrlKey: true, altKey: true }))]);
  assert.equal(s.picker?.held, "held");
  s = run(s, [keyEvent(key("keyup", "Control"))]);
  assert.equal(s.field, FAKE_CLIPS[1]?.text);
});

test("the shortcut reaching the page works when it is not registered", () => {
  const v = key("keydown", "\u221a", { code: "KeyV", ctrlKey: true, altKey: true });
  let s = run(startTutorial(false), [{ kind: "next" }, keyEvent(v)]);
  assert.notEqual(s.picker, null);
  s = run(s, [keyEvent(v)]);
  assert.equal(s.picker?.index, 1);
});

test("one press seen natively and by the page counts once", () => {
  let s = run(startTutorial(false), [{ kind: "next" }]);
  s = run(s, [{ kind: "press", source: "native", held: "held", at: 5000 }]);
  const v = key("keydown", "\u221a", { code: "KeyV", ctrlKey: true, altKey: true });
  s = run(s, [{ kind: "key", input: v, at: 5000 + SAME_PRESS_MS - 1 }]);
  assert.equal(s.picker?.index, 0, "the page's copy of the press is ignored");
  s = run(s, [{ kind: "key", input: v, at: 5000 + SAME_PRESS_MS + 50 }]);
  assert.equal(s.picker?.index, 1);
});

test("presses do nothing on the Accessibility and last steps", () => {
  let s = startTutorial(true);
  for (let i = 0; i < 5; i += 1) s = run(s, [{ kind: "next" }]);
  assert.equal(currentStep(s), "permission");
  s = run(s, [press()]);
  assert.equal(s.picker, null);
});

test("Back, Start over and the last Next", () => {
  // The press moved on to "move"; Back returns to "open".
  let s = run(startTutorial(false), [{ kind: "next" }, press(), { kind: "back" }]);
  assert.equal(currentStep(s), "open");
  assert.equal(s.picker, null, "leaving a step closes the practice");
  s = run(s, [press(), press(), RELEASE, { kind: "restart" }]);
  assert.equal(currentStep(s), "intro");
  assert.equal(s.field, "");
  assert.deepEqual(s.completed, []);
  for (let i = 0; i < 5; i += 1) s = run(s, [{ kind: "next" }]);
  assert.equal(currentStep(s), "done");
  assert.equal(reduce(s, { kind: "next" }, CONFIG).effect, "close");
});

test("every practice step can be skipped", () => {
  let s = startTutorial(false);
  const seen: string[] = [];
  while (currentStep(s) !== "done") {
    seen.push(currentStep(s));
    s = run(s, [{ kind: "next" }]);
  }
  assert.deepEqual(seen, ["intro", "open", "move", "release", "escape"]);
});

test("shortcut parsing and matching", () => {
  assert.deepEqual(parsePracticeHotkey("Ctrl+Alt+V", false), { code: "KeyV", ctrl: true, alt: true, meta: false, shift: false });
  assert.deepEqual(parsePracticeHotkey("Super+Shift+1", false), { code: "Digit1", ctrl: false, alt: false, meta: true, shift: true });
  assert.equal(parsePracticeHotkey("CommandOrControl+Space", true).meta, true);
  assert.equal(parsePracticeHotkey("CommandOrControl+Space", false).ctrl, true);
  const v = key("keydown", "v", { code: "KeyV", ctrlKey: true, altKey: true });
  assert.ok(matchesHotkey(v, HOTKEY));
  assert.ok(!matchesHotkey({ ...v, altKey: false }, HOTKEY));
  assert.ok(!matchesHotkey({ ...v, type: "keyup" }, HOTKEY));
  assert.ok(!matchesHotkey(v, null));
});

test("fake clips follow the count from Settings", () => {
  for (const count of [3, 6, 9]) assert.equal(practiceItems(count).length, count);
  assert.ok(practiceItems(9).every((i) => !i.pinned && !i.received));
});

test("practice area fits the panel and the settings window", () => {
  assert.deepEqual(practiceArea(680, 480), { width: 552, height: 160 });
  assert.deepEqual(practiceArea(540, 620), { width: 460, height: 300 });
  assert.equal(practiceArea(300, 200).height, 152);
  assert.deepEqual(hotkeyParts("Control+Option+V"), { modifiers: "Control+Option", key: "V" });
  assert.deepEqual(hotkeyParts("F9"), { modifiers: "", key: "F9" });
});

// Isolation: the whole flow runs against a bridge that records every call.
// Anything that reads or writes clips, the clipboard or history, or pastes,
// fails the test.
const FORBIDDEN = [
  "picker_choose",
  "picker_cancel",
  "picker_snapshot",
  "paste_clip_from_panel",
  "copy_to_clipboard",
  "get_clips",
  "get_ranked_clips",
  "set_setting",
  "delete_clip",
  "clear_history",
];

function recordingBridge(calls: string[]): TutorialBridge {
  const answers: Record<TutorialCommand, unknown> = {
    get_paste_picker_settings: {
      hotkey: "Ctrl+Alt+V",
      position: "bottom_center",
      count: 6,
      include_pinned: false,
      include_received: false,
      style: "grid",
      auto_paste: true,
    },
    get_paste_picker_status: { registered: true, wayland: false, hotkey: "Ctrl+Alt+V", reason: null },
    get_paste_support: { can_paste: false, needs_permission: true, permission_granted: false, reason: "r" },
    quick_paste_practice_layout: {
      width: 560, height: 200, columns: 3, rows: 2, cell_width: 176, cell_height: 72, scroll_x: false, scroll_y: false,
    },
    set_quick_paste_practice: undefined,
    request_paste_permission: { can_paste: true, needs_permission: true, permission_granted: true, reason: null },
  };
  return {
    call<T>(command: TutorialCommand): Promise<T> {
      calls.push(command);
      if (FORBIDDEN.includes(command)) throw new Error(`forbidden command ${command}`);
      return Promise.resolve(answers[command] as T);
    },
    onPress: () => Promise.resolve(() => undefined),
  };
}

test("the tutorial never touches clips, the clipboard or history", async () => {
  const calls: string[] = [];
  const bridge = recordingBridge(calls);
  const env = await loadTutorialEnv(bridge);
  await loadPracticeLayout(bridge, env.settings, practiceArea(680, 480));
  await setPractice(bridge, true);
  let s = run(startTutorial(true), [
    { kind: "next" },
    press(),
    press(),
    RELEASE,
    { kind: "next" },
    press(),
    keyEvent(key("keydown", "Escape")),
    { kind: "next" },
  ]);
  assert.equal(currentStep(s), "permission");
  await bridge.call("request_paste_permission");
  s = run(s, [{ kind: "next" }, { kind: "restart" }]);
  await setPractice(bridge, false);

  for (const c of calls) {
    assert.ok(isTutorialCommand(c), `${c} is not a tutorial command`);
    assert.ok(!FORBIDDEN.includes(c), `${c} is forbidden`);
  }
  assert.ok(FORBIDDEN.every((c) => !(TUTORIAL_COMMANDS as readonly string[]).includes(c)));
  assert.deepEqual(calls.filter((c) => c === "set_quick_paste_practice").length, 2);
});

test("only the bridge file talks to the app", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of ["./practice.ts", "./bridge.ts", "../components/QuickPasteTutorial.tsx", "../picker/ClipCells.tsx"]) {
    const source = read(file);
    assert.ok(!source.includes("@tauri-apps/api"), `${file} imports Tauri`);
    assert.ok(!/\binvoke\s*[<(]/.test(source), `${file} calls invoke`);
  }
  const bridge = read("./tauriBridge.ts");
  assert.ok(bridge.includes("if (!isTutorialCommand(command))"), "the Tauri bridge checks the list");
  assert.equal((bridge.match(/\binvoke\s*[<(]/g) ?? []).length, 1, "one invoke, behind the check");
});

test("the open step says Quick Paste is open only after it was opened", async () => {
  const { stepText } = await import("./stepText.ts");
  const base = {
    modifiers: "Control+Option",
    key: "V",
    formatted: "Control+Option+V",
    wayland: false,
    willPaste: true,
    outcome: null,
    shiftReverses: true,
  };
  assert.equal(stepText("open", { ...base, completed: false }).done, undefined);
  assert.equal(stepText("open", { ...base, completed: true }).done, "Quick Paste is open.");
});
