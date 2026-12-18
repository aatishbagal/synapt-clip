// Keyboard rules for the clip panel, kept free of React so they can be tested
// on their own. The search input keeps focus the whole time; the panel asks
// these functions what a key means and applies the answer.

/** Tabs that always exist, before the user's and the system categories. */
export const BASE_TAB_IDS = ["all", "pinned", "groups"] as const;

/** Every category tab id in strip order. */
export function categoryOrder(categoryNames: readonly string[]): string[] {
  return [...BASE_TAB_IDS, ...categoryNames];
}

/**
 * The category after (or before, with `back`) the active one. Null at either
 * end: Tab then moves focus as usual, so the search field never traps it.
 */
export function nextCategory(order: readonly string[], active: string, back: boolean): string | null {
  const at = order.indexOf(active);
  if (at < 0) return order[0] ?? null;
  const next = back ? at - 1 : at + 1;
  return next >= 0 && next < order.length ? (order[next] ?? null) : null;
}

/**
 * Whether Tab switches categories. Only from the search field with nothing
 * typed in it (the tabs are hidden while searching) and no other modifier.
 */
export function tabSwitchesCategory(input: {
  inputEmpty: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}): boolean {
  return input.inputEmpty && !input.altKey && !input.ctrlKey && !input.metaKey;
}

/**
 * Row below `index`. -1 means the search field (nothing selected), so ArrowDown
 * from the field selects the first row. Stays on the last row at the end.
 */
export function rowDown(index: number, count: number): number {
  if (count <= 0) return -1;
  return Math.min(Math.max(index, -1) + 1, count - 1);
}

/** Row above `index`; ArrowUp on the first row returns to the search field. */
export function rowUp(index: number, count: number): number {
  if (count <= 0 || index <= 0) return -1;
  return Math.min(index, count) - 1;
}

/**
 * The selected clip after the list changed: kept while that clip is still in
 * the list, otherwise cleared. A selection never moves to a different clip on
 * its own.
 */
export function reconcileSelection(selectedId: number | null, ids: readonly number[]): number | null {
  return selectedId !== null && ids.includes(selectedId) ? selectedId : null;
}

/** Index of the selected clip in the list, or -1. */
export function indexOfId(selectedId: number | null, ids: readonly number[]): number {
  return selectedId === null ? -1 : ids.indexOf(selectedId);
}

/** The clip to select after `removedId` is deleted: the one that takes its place. */
export function neighbourAfterRemoval(removedId: number, ids: readonly number[]): number | null {
  const at = ids.indexOf(removedId);
  if (at < 0) return null;
  const rest = ids.filter((id) => id !== removedId);
  if (rest.length === 0) return null;
  return rest[Math.min(at, rest.length - 1)] ?? null;
}

/**
 * Whether ArrowRight opens the selected row's actions. Only with a row
 * selected and the caret at the end of the search text, so ArrowRight still
 * moves the caret inside the text.
 */
export function arrowRightOpensActions(hasSelection: boolean, caretAtEnd: boolean): boolean {
  return hasSelection && caretAtEnd;
}

/** Whether the caret sits at the end of the text with nothing selected. */
export function caretAtEnd(value: string, selectionStart: number | null, selectionEnd: number | null): boolean {
  if (selectionStart === null || selectionEnd === null) return true;
  return selectionStart === selectionEnd && selectionEnd === value.length;
}

// ---------------------------------------------------------------------------
// Action menu

export type ActionId = "copy" | "edit" | "send" | "delete";

/** The menu's items, in order. Send only with somewhere to send to. */
export function actionItems(opts: { canEdit: boolean; canSend: boolean }): ActionId[] {
  const items: ActionId[] = ["copy"];
  if (opts.canEdit) items.push("edit");
  if (opts.canSend) items.push("send");
  items.push("delete");
  return items;
}

export interface MenuState {
  /** "devices" while the Send via Synapt device list is open. */
  level: "main" | "devices";
  /** Highlighted item in the main list. */
  index: number;
  /** Highlighted device in the device list. */
  deviceIndex: number;
}

export const MENU_START: MenuState = { level: "main", index: 0, deviceIndex: 0 };

export type MenuAction =
  | { kind: "none" }
  | { kind: "close" }
  | { kind: "run"; item: ActionId }
  | { kind: "send"; deviceIndex: number };

export interface MenuStep {
  state: MenuState;
  action: MenuAction;
}

/** Move with wrap. */
export function wrapIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/**
 * What a key does in the action menu. ArrowUp and ArrowDown move with wrap,
 * Enter runs the item, ArrowLeft or Escape closes the topmost level. With more
 * than one device, Send opens a device list (Enter or ArrowRight); with one,
 * it sends straight away.
 */
export function menuKey(
  state: MenuState,
  key: string,
  items: readonly ActionId[],
  deviceCount: number,
): MenuStep {
  const none: MenuStep = { state, action: { kind: "none" } };
  if (state.level === "devices") {
    switch (key) {
      case "ArrowDown":
        return { state: { ...state, deviceIndex: wrapIndex(state.deviceIndex, 1, deviceCount) }, action: { kind: "none" } };
      case "ArrowUp":
        return { state: { ...state, deviceIndex: wrapIndex(state.deviceIndex, -1, deviceCount) }, action: { kind: "none" } };
      case "Enter":
        return deviceCount > 0
          ? { state, action: { kind: "send", deviceIndex: state.deviceIndex } }
          : none;
      case "ArrowLeft":
      case "Escape":
        return { state: { ...state, level: "main" }, action: { kind: "none" } };
      default:
        return none;
    }
  }
  const item = items[state.index];
  switch (key) {
    case "ArrowDown":
      return { state: { ...state, index: wrapIndex(state.index, 1, items.length) }, action: { kind: "none" } };
    case "ArrowUp":
      return { state: { ...state, index: wrapIndex(state.index, -1, items.length) }, action: { kind: "none" } };
    case "ArrowRight":
      return item === "send" && deviceCount > 1
        ? { state: { ...state, level: "devices", deviceIndex: 0 }, action: { kind: "none" } }
        : none;
    case "Enter":
      if (item === undefined) return none;
      if (item === "send") {
        if (deviceCount > 1) {
          return { state: { ...state, level: "devices", deviceIndex: 0 }, action: { kind: "none" } };
        }
        return deviceCount === 1 ? { state, action: { kind: "send", deviceIndex: 0 } } : none;
      }
      return { state, action: { kind: "run", item } };
    case "ArrowLeft":
    case "Escape":
      return { state, action: { kind: "close" } };
    default:
      return none;
  }
}

// ---------------------------------------------------------------------------
// Escape ladder

/** What is open, topmost first in the order Escape closes them. */
export interface PanelLayers {
  whatsNew: boolean;
  guide: boolean;
  confirm: boolean;
  actionMenu: boolean;
  pane: boolean;
  receivePopup: boolean;
  searchText: boolean;
}

export type EscapeStep =
  | "close_whats_new"
  | "close_guide"
  | "cancel_confirm"
  | "close_action_menu"
  | "close_pane"
  | "dismiss_receive_popup"
  | "clear_search"
  | "hide_panel";

/** Escape closes the topmost thing only. */
export function escapeStep(layers: PanelLayers): EscapeStep {
  if (layers.whatsNew) return "close_whats_new";
  if (layers.guide) return "close_guide";
  if (layers.confirm) return "cancel_confirm";
  if (layers.actionMenu) return "close_action_menu";
  if (layers.pane) return "close_pane";
  if (layers.receivePopup) return "dismiss_receive_popup";
  if (layers.searchText) return "clear_search";
  return "hide_panel";
}

/**
 * Whether the receive popup may answer Enter and Escape. It stays visible
 * under a higher layer but does not take its keys, so Enter in an editor or a
 * menu never copies the received clip.
 */
export function receivePopupTakesKeys(layers: PanelLayers): boolean {
  return !layers.whatsNew && !layers.guide && !layers.confirm && !layers.actionMenu && !layers.pane;
}

/** What decides whether the Quick Paste tutorial may open now. */
export interface TutorialGate {
  /** The tutorial was asked for and is waiting. */
  requested: boolean;
  /** What's New is on screen, including its closing animation. */
  whatsNewOnScreen: boolean;
  /** A crash report is shown. */
  crashReport: boolean;
  /** The keyboard shortcut guide is open. */
  guide: boolean;
}

/**
 * Modals never stack. The order is crash report, What's New, tutorial, guide:
 * the tutorial waits until What's New has fully closed and the crash report is
 * dismissed, and never opens over the guide.
 */
export function tutorialMayOpen(gate: TutorialGate): boolean {
  return gate.requested && !gate.whatsNewOnScreen && !gate.crashReport && !gate.guide;
}

/** Whether any layer above the search field is open. */
export function anyLayerOpen(layers: PanelLayers): boolean {
  return (
    layers.whatsNew ||
    layers.guide ||
    layers.confirm ||
    layers.actionMenu ||
    layers.pane ||
    layers.receivePopup
  );
}

/** The parts of a key press that decide whether "?" opens the guide. */
export interface GuideKeyInput {
  /** The typed character, so it works on every layout. */
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** The search text. */
  query: string;
}

/**
 * "?" opens the shortcut guide only from an empty search field with nothing
 * else open; with text it types normally. Shift is allowed, since "?" needs it
 * on most layouts. IME composition is filtered out before this.
 */
export function questionOpensGuide(input: GuideKeyInput, layers: PanelLayers): boolean {
  return (
    input.key === "?" &&
    !input.ctrlKey &&
    !input.altKey &&
    !input.metaKey &&
    input.query === "" &&
    !anyLayerOpen(layers)
  );
}
