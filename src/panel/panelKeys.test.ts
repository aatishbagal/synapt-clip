// Tests for the panel keyboard rules. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  questionOpensGuide,
  MENU_START,
  actionItems,
  arrowRightOpensActions,
  caretAtEnd,
  categoryOrder,
  escapeStep,
  indexOfId,
  menuKey,
  neighbourAfterRemoval,
  nextCategory,
  receivePopupTakesKeys,
  tutorialMayOpen,
  reconcileSelection,
  rowDown,
  rowUp,
  tabSwitchesCategory,
  wrapIndex,
  type PanelLayers,
} from "./panelKeys.ts";

const NOTHING: PanelLayers = {
  whatsNew: false,
  guide: false,
  confirm: false,
  actionMenu: false,
  pane: false,
  receivePopup: false,
  searchText: false,
};

test("ArrowDown from the search field selects the first row and stops at the last", () => {
  assert.equal(rowDown(-1, 3), 0);
  assert.equal(rowDown(0, 3), 1);
  assert.equal(rowDown(2, 3), 2);
  assert.equal(rowDown(-1, 0), -1);
});

test("ArrowUp on the first row returns to the search field", () => {
  assert.equal(rowUp(2, 3), 1);
  assert.equal(rowUp(0, 3), -1);
  assert.equal(rowUp(-1, 3), -1);
  assert.equal(rowUp(5, 3), 2);
});

test("selection is kept only while its clip is still listed", () => {
  assert.equal(reconcileSelection(7, [1, 7, 9]), 7);
  assert.equal(reconcileSelection(7, [1, 9]), null);
  assert.equal(reconcileSelection(null, [1]), null);
  assert.equal(indexOfId(9, [1, 7, 9]), 2);
  assert.equal(indexOfId(null, [1]), -1);
});

test("after a delete the clip that takes its place is selected", () => {
  assert.equal(neighbourAfterRemoval(7, [1, 7, 9]), 9);
  assert.equal(neighbourAfterRemoval(9, [1, 7, 9]), 7);
  assert.equal(neighbourAfterRemoval(1, [1]), null);
  assert.equal(neighbourAfterRemoval(4, [1, 7]), null);
});

test("ArrowRight opens actions only with a selection and the caret at the end", () => {
  assert.equal(arrowRightOpensActions(true, true), true);
  assert.equal(arrowRightOpensActions(true, false), false);
  assert.equal(arrowRightOpensActions(false, true), false);
  assert.equal(caretAtEnd("abc", 3, 3), true);
  assert.equal(caretAtEnd("abc", 1, 1), false);
  assert.equal(caretAtEnd("abc", 0, 3), false);
  assert.equal(caretAtEnd("", 0, 0), true);
});

test("Tab moves through categories without wrapping", () => {
  const order = categoryOrder(["Code", "work"]);
  assert.deepEqual(order, ["all", "pinned", "groups", "Code", "work"]);
  assert.equal(nextCategory(order, "all", false), "pinned");
  assert.equal(nextCategory(order, "pinned", true), "all");
  assert.equal(nextCategory(order, "all", true), null);
  assert.equal(nextCategory(order, "work", false), null);
  assert.equal(nextCategory(order, "gone", false), "all");
});

test("Tab switches categories only from an empty field without modifiers", () => {
  const base = { inputEmpty: true, altKey: false, ctrlKey: false, metaKey: false };
  assert.equal(tabSwitchesCategory(base), true);
  assert.equal(tabSwitchesCategory({ ...base, inputEmpty: false }), false);
  assert.equal(tabSwitchesCategory({ ...base, ctrlKey: true }), false);
  assert.equal(tabSwitchesCategory({ ...base, metaKey: true }), false);
});

test("menu items include Edit and Send only when available", () => {
  assert.deepEqual(actionItems({ canEdit: false, canSend: false }), ["copy", "delete"]);
  assert.deepEqual(actionItems({ canEdit: true, canSend: true }), ["copy", "edit", "send", "delete"]);
});

test("menu arrows wrap", () => {
  const items = actionItems({ canEdit: true, canSend: false });
  const up = menuKey(MENU_START, "ArrowUp", items, 0);
  assert.equal(up.state.index, items.length - 1);
  const down = menuKey(up.state, "ArrowDown", items, 0);
  assert.equal(down.state.index, 0);
  assert.equal(wrapIndex(0, -1, 0), 0);
});

test("menu Enter runs the item and ArrowLeft or Escape closes", () => {
  const items = actionItems({ canEdit: false, canSend: false });
  assert.deepEqual(menuKey(MENU_START, "Enter", items, 0).action, { kind: "run", item: "copy" });
  assert.deepEqual(menuKey(MENU_START, "ArrowLeft", items, 0).action, { kind: "close" });
  assert.deepEqual(menuKey(MENU_START, "Escape", items, 0).action, { kind: "close" });
  assert.deepEqual(menuKey(MENU_START, "x", items, 0).action, { kind: "none" });
});

test("send goes straight to the only device, or opens the device list", () => {
  const items = actionItems({ canEdit: false, canSend: true });
  const onSend = { ...MENU_START, index: items.indexOf("send") };
  assert.deepEqual(menuKey(onSend, "Enter", items, 1).action, { kind: "send", deviceIndex: 0 });
  assert.deepEqual(menuKey(onSend, "ArrowRight", items, 1).action, { kind: "none" });

  const opened = menuKey(onSend, "Enter", items, 3);
  assert.equal(opened.state.level, "devices");
  const viaArrow = menuKey(onSend, "ArrowRight", items, 3);
  assert.equal(viaArrow.state.level, "devices");

  const moved = menuKey(opened.state, "ArrowUp", items, 3);
  assert.equal(moved.state.deviceIndex, 2);
  assert.deepEqual(menuKey(moved.state, "Enter", items, 3).action, { kind: "send", deviceIndex: 2 });

  const back = menuKey(moved.state, "Escape", items, 3);
  assert.equal(back.state.level, "main");
  assert.deepEqual(back.action, { kind: "none" });
  assert.equal(menuKey(moved.state, "ArrowLeft", items, 3).state.level, "main");
});

test("Escape closes the topmost layer only", () => {
  assert.equal(escapeStep(NOTHING), "hide_panel");
  assert.equal(escapeStep({ ...NOTHING, searchText: true }), "clear_search");
  assert.equal(escapeStep({ ...NOTHING, searchText: true, receivePopup: true }), "dismiss_receive_popup");
  assert.equal(escapeStep({ ...NOTHING, receivePopup: true, pane: true }), "close_pane");
  assert.equal(escapeStep({ ...NOTHING, pane: true, actionMenu: true }), "close_action_menu");
  assert.equal(escapeStep({ ...NOTHING, actionMenu: true, confirm: true }), "cancel_confirm");
  assert.equal(escapeStep({ ...NOTHING, confirm: true, guide: true }), "close_guide");
  assert.equal(escapeStep({ ...NOTHING, guide: true, whatsNew: true }), "close_whats_new");
});

test("the receive popup gives up its keys under any higher layer", () => {
  assert.equal(receivePopupTakesKeys({ ...NOTHING, receivePopup: true }), true);
  assert.equal(receivePopupTakesKeys({ ...NOTHING, receivePopup: true, pane: true }), false);
  assert.equal(receivePopupTakesKeys({ ...NOTHING, receivePopup: true, actionMenu: true }), false);
  assert.equal(receivePopupTakesKeys({ ...NOTHING, receivePopup: true, confirm: true }), false);
});

test("? opens the guide only from an empty field with nothing open", () => {
  const closed = { whatsNew: false, guide: false, confirm: false, actionMenu: false, pane: false, receivePopup: false, searchText: false };
  const q = { key: "?", ctrlKey: false, altKey: false, metaKey: false, query: "" };
  assert.equal(questionOpensGuide(q, closed), true);
  assert.equal(questionOpensGuide({ ...q, query: "a" }, closed), false);
  assert.equal(questionOpensGuide({ ...q, ctrlKey: true }, closed), false);
  assert.equal(questionOpensGuide({ ...q, metaKey: true }, closed), false);
  assert.equal(questionOpensGuide({ ...q, key: "/" }, closed), false);
  assert.equal(questionOpensGuide(q, { ...closed, actionMenu: true }), false);
  assert.equal(questionOpensGuide(q, { ...closed, receivePopup: true }), false);
  assert.equal(questionOpensGuide(q, { ...closed, whatsNew: true }), false);
});

test("the tutorial waits for What's New, a crash report and the guide", () => {
  const gate = { requested: true, whatsNewOnScreen: false, crashReport: false, guide: false };
  assert.equal(tutorialMayOpen(gate), true);
  assert.equal(tutorialMayOpen({ ...gate, requested: false }), false);
  assert.equal(tutorialMayOpen({ ...gate, whatsNewOnScreen: true }), false, "What's New still closing");
  assert.equal(tutorialMayOpen({ ...gate, crashReport: true }), false);
  assert.equal(tutorialMayOpen({ ...gate, guide: true }), false);
});
