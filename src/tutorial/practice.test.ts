// Tests for the Quick Paste tutorial. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { KeyInput } from "../picker/keyboard.ts";
import {
  LESSONS,
  SAME_PRESS_MS,
  currentLesson,
  escapeCap,
  hotkeyParts,
  matchesHotkey,
  modifierCaps,
  parsePracticeHotkey,
  practiceItems,
  reduce,
  shortcutCaps,
  startTutorial,
  type TutorialConfig,
  type TutorialEvent,
  type TutorialState,
} from "./practice.ts";
import { lessonLine, passedAnnouncement, passedLabel } from "./lessonText.ts";
import {
  TUTORIAL_COMMANDS,
  isTutorialCommand,
  loadTutorialEnv,
  setPractice,
  setStrip,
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
const ESCAPE = keyEvent(key("keydown", "Escape"));

test("four lessons: open, move, choose, close", () => {
  assert.deepEqual(LESSONS, ["open", "move", "choose", "close"]);
  let s = startTutorial();
  assert.equal(currentLesson(s), "open");
  s = run(s, [press()]);
  assert.equal(currentLesson(s), "move");
  assert.equal(s.picker?.index, 0);
  assert.equal(s.lastPassed, "open");
  s = run(s, [press()]);
  assert.equal(currentLesson(s), "choose");
  assert.equal(s.picker?.index, 1);
  // Letting go of Option with Control already up chooses.
  s = run(s, [RELEASE]);
  assert.equal(s.picker, null);
  assert.equal(currentLesson(s), "close");
  s = run(s, [press(), ESCAPE]);
  assert.equal(s.picker, null);
  assert.equal(currentLesson(s), null);
  assert.equal(s.passes, 4);
  assert.equal(s.lastPassed, "close");
});

test("arrows move too, and Shift with the key moves back", () => {
  let s = run(startTutorial(), [press(), keyEvent(key("keydown", "ArrowRight"))]);
  assert.equal(currentLesson(s), "choose");
  assert.equal(s.picker?.index, 1);
  s = run(s, [keyEvent(key("keydown", "\u221a", { code: "KeyV", shiftKey: true, ctrlKey: true, altKey: true }))]);
  assert.equal(s.picker?.index, 0);
  assert.equal(currentLesson(s), "choose", "moving again passes nothing more");
});

test("a slip only closes the practice and the lesson waits", () => {
  // Letting go during the move lesson chooses at once: not a pass, not a fail.
  let s = run(startTutorial(), [press(), RELEASE]);
  assert.equal(s.picker, null);
  assert.equal(currentLesson(s), "move");
  assert.equal(s.passes, 1);
  // Escape during the choose lesson closes the practice; the lesson stays.
  s = run(s, [press(), press()]);
  assert.equal(currentLesson(s), "choose");
  s = run(s, [ESCAPE]);
  assert.equal(s.picker, null);
  assert.equal(currentLesson(s), "choose");
});

test("Escape with the practice closed leaves the tutorial, except in the close lesson", () => {
  const first = reduce(startTutorial(), ESCAPE, CONFIG);
  assert.equal(first.effect, "close");
  const s = run(startTutorial(), [press(), press(), RELEASE]);
  assert.equal(currentLesson(s), "close");
  const early = reduce(s, ESCAPE, CONFIG);
  assert.equal(early.effect, "none", "an early Escape in the close lesson is not leaving");
  assert.equal(currentLesson(early.state), "close");
  const done = run(s, [press(), ESCAPE]);
  assert.equal(reduce(done, ESCAPE, CONFIG).effect, "close");
});

test("letting go early leaves a sticky practice that Enter chooses", () => {
  let s = run(startTutorial(), [press("released"), press()]);
  assert.equal(currentLesson(s), "choose");
  s = run(s, [RELEASE]);
  assert.notEqual(s.picker, null, "already released: letting go does nothing");
  s = run(s, [keyEvent(key("keydown", "Enter"))]);
  assert.equal(s.picker, null);
  assert.equal(currentLesson(s), "close");
});

test("Wayland: an unknown key state is settled by the first key", () => {
  let s = run(startTutorial(), [press("unknown")]);
  s = run(s, [keyEvent(key("keydown", "ArrowDown", { ctrlKey: true, altKey: true }))]);
  assert.equal(s.picker?.held, "held");
  assert.equal(currentLesson(s), "choose");
  s = run(s, [keyEvent(key("keyup", "Control"))]);
  assert.equal(currentLesson(s), "close");
});

test("the shortcut reaching the page works when it is not registered", () => {
  const v = key("keydown", "\u221a", { code: "KeyV", ctrlKey: true, altKey: true });
  let s = run(startTutorial(), [keyEvent(v)]);
  assert.notEqual(s.picker, null);
  s = run(s, [keyEvent(v)]);
  assert.equal(s.picker?.index, 1);
});

test("one press seen natively and by the page counts once", () => {
  let s = run(startTutorial(), [{ kind: "press", source: "native", held: "held", at: 5000 }]);
  const v = key("keydown", "\u221a", { code: "KeyV", ctrlKey: true, altKey: true });
  s = run(s, [{ kind: "key", input: v, at: 5000 + SAME_PRESS_MS - 1 }]);
  assert.equal(s.picker?.index, 0, "the page's copy of the press is ignored");
  s = run(s, [{ kind: "key", input: v, at: 5000 + SAME_PRESS_MS + 50 }]);
  assert.equal(s.picker?.index, 1);
});

test("Skip moves to the next lesson and closes after the last", () => {
  let s = run(startTutorial(), [press()]);
  const seen: string[] = [];
  for (;;) {
    const lesson = currentLesson(s);
    if (lesson === null) break;
    seen.push(lesson);
    s = run(s, [{ kind: "skip" }]);
    assert.equal(s.picker, null, "skipping closes the practice");
  }
  assert.deepEqual(seen, ["move", "choose", "close"]);
  assert.equal(s.lastPassed, null, "a skipped lesson gets no tick");
  assert.equal(reduce(s, { kind: "skip" }, CONFIG).effect, "close");
});

test("presses do nothing once every lesson is done", () => {
  const s = run(startTutorial(), [{ kind: "skip" }, { kind: "skip" }, { kind: "skip" }, { kind: "skip" }]);
  assert.equal(currentLesson(s), null);
  assert.equal(run(s, [press()]).picker, null);
});

test("shortcut parsing and matching", () => {
  assert.deepEqual(parsePracticeHotkey("Ctrl+Alt+V", false), {
    code: "KeyV", ctrl: true, alt: true, meta: false, shift: false, label: "V",
  });
  assert.deepEqual(parsePracticeHotkey("Super+Shift+1", false), {
    code: "Digit1", ctrl: false, alt: false, meta: true, shift: true, label: "1",
  });
  assert.equal(parsePracticeHotkey("ctrl+alt+v", false).label, "V");
  assert.equal(parsePracticeHotkey("CommandOrControl+Space", true).meta, true);
  assert.equal(parsePracticeHotkey("CommandOrControl+Space", false).ctrl, true);
  assert.equal(parsePracticeHotkey("Alt+Space", false).label, "Space");
  const v = key("keydown", "v", { code: "KeyV", ctrlKey: true, altKey: true });
  assert.ok(matchesHotkey(v, HOTKEY));
  assert.ok(!matchesHotkey({ ...v, altKey: false }, HOTKEY));
  assert.ok(!matchesHotkey({ ...v, type: "keyup" }, HOTKEY));
  assert.ok(!matchesHotkey(v, null));
  assert.deepEqual(hotkeyParts("Control+Option+V"), { modifiers: "Control+Option", key: "V" });
  assert.deepEqual(hotkeyParts("F9"), { modifiers: "", key: "F9" });
});

test("key caps name the keys the way each keyboard does", () => {
  const all = parsePracticeHotkey("Super+Shift+Alt+Ctrl+V", false);
  assert.deepEqual(
    modifierCaps(all, true).map((c) => [c.id, c.label, c.glyph]),
    [
      ["Control", "control", "\u2303"],
      ["Alt", "option", "\u2325"],
      ["Shift", "shift", "\u21e7"],
      ["Meta", "command", "\u2318"],
    ],
  );
  assert.deepEqual(
    modifierCaps(all, false).map((c) => [c.id, c.label, c.glyph]),
    [
      ["Control", "Ctrl", undefined],
      ["Meta", "Super", undefined],
      ["Alt", "Alt", undefined],
      ["Shift", "Shift", undefined],
    ],
  );
  assert.deepEqual(
    shortcutCaps(HOTKEY, true).map((c) => c.id),
    ["Control", "Alt", "KeyV"],
    "the main key lights by its code",
  );
  assert.equal(shortcutCaps(HOTKEY, true)[2]?.label, "V");
  assert.equal(escapeCap(true).label, "esc");
  assert.equal(escapeCap(false).label, "Esc");
  assert.equal(escapeCap(false).id, "Escape");
});

test("one short line per lesson", () => {
  const w = { modifiers: "Control+Option", key: "V", sticky: false };
  assert.equal(lessonLine("open", w), "Hold Control+Option and press V");
  assert.equal(lessonLine("move", w), "Keep holding, press V again");
  assert.equal(lessonLine("choose", w), "Let go of Control+Option");
  assert.equal(lessonLine("close", w), "Open it again, then press Esc");
  const sticky = { ...w, sticky: true };
  assert.equal(lessonLine("move", sticky), "Press V or an arrow key");
  assert.equal(lessonLine("choose", sticky), "Press Enter to choose");
  const bare = { modifiers: "", key: "F9", sticky: false };
  assert.equal(lessonLine("open", bare), "Press F9");
  assert.equal(lessonLine("choose", bare), "Press Enter to choose");
  assert.equal(passedAnnouncement("close"), "Closed without choosing.");
  assert.equal(passedLabel("open"), "Opened");
});

test("fake clips follow the count from Settings", () => {
  for (const count of [3, 6, 9]) assert.equal(practiceItems(count).length, count);
  assert.ok(practiceItems(9).every((i) => !i.pinned && !i.received));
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

function recordingBridge(calls: { command: string; args?: Record<string, unknown> }[]): TutorialBridge {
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
    set_quick_paste_practice: undefined,
    set_quick_paste_practice_strip: undefined,
    request_paste_permission: { can_paste: true, needs_permission: true, permission_granted: true, reason: null },
  };
  return {
    call<T>(command: TutorialCommand, args?: Record<string, unknown>): Promise<T> {
      calls.push({ command, args });
      if (FORBIDDEN.includes(command)) throw new Error(`forbidden command ${command}`);
      return Promise.resolve(answers[command] as T);
    },
    onPress: () => Promise.resolve(() => undefined),
  };
}

test("the tutorial never touches clips, the clipboard or history", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = [];
  const bridge = recordingBridge(calls);
  await loadTutorialEnv(bridge);
  await setPractice(bridge, true);
  let s = startTutorial();
  const steps: TutorialEvent[] = [press(), press(), RELEASE, press(), ESCAPE];
  for (const e of steps) {
    s = run(s, [e]);
    await setStrip(bridge, s.picker?.index ?? null, "dark");
  }
  assert.equal(currentLesson(s), null);
  await bridge.call("request_paste_permission");
  await setPractice(bridge, false);

  for (const { command } of calls) {
    assert.ok(isTutorialCommand(command), `${command} is not a tutorial command`);
    assert.ok(!FORBIDDEN.includes(command), `${command} is forbidden`);
  }
  assert.ok(FORBIDDEN.every((c) => !(TUTORIAL_COMMANDS as readonly string[]).includes(c)));
  assert.equal(calls.filter((c) => c.command === "set_quick_paste_practice").length, 2);
  // The strip gets only an index and a theme: never clip text.
  const strip = calls.filter((c) => c.command === "set_quick_paste_practice_strip");
  assert.deepEqual(
    strip.map((c) => c.args?.selected),
    [0, 1, null, 0, null],
  );
  for (const c of strip) assert.deepEqual(Object.keys(c.args ?? {}).sort(), ["selected", "theme"]);
});

test("only the bridge file talks to the app", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of [
    "./practice.ts",
    "./bridge.ts",
    "./lessonText.ts",
    "./PracticeStripView.tsx",
    "../components/QuickPasteTutorial.tsx",
    "../picker/ClipCells.tsx",
  ]) {
    const source = read(file);
    assert.ok(!source.includes("@tauri-apps/api"), `${file} imports Tauri`);
    assert.ok(!/\binvoke\s*[<(]/.test(source), `${file} calls invoke`);
  }
  const bridge = read("./tauriBridge.ts");
  assert.ok(bridge.includes("if (!isTutorialCommand(command))"), "the Tauri bridge checks the list");
  assert.equal((bridge.match(/\binvoke\s*[<(]/g) ?? []).length, 1, "one invoke, behind the check");
});
