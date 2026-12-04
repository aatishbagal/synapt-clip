// The look of each picker design, kept free of React so it can be tested
// (src/picker/design.test.ts). Sizes are not here: Rust sends them in the
// snapshot's layout, the one place they are defined.
import type { HeldState } from "./keyboard.ts";
import type { PickerItem, PickerLayout, PickerStyle } from "../types/picker.ts";

/** How one design draws its clips. */
export interface Design {
  /** Cards with a fill, or rows like the panel's clip list. */
  cell: "card" | "row";
  /** Most lines of preview before it is clamped. */
  previewLines: number;
  /** Whether the selected cell grows a little. */
  scaleSelected: boolean;
}

/** The design for a picker style. */
export function designFor(style: PickerStyle): Design {
  switch (style) {
    case "horizontal":
      return { cell: "card", previewLines: 3, scaleSelected: true };
    case "vertical":
      return { cell: "row", previewLines: 2, scaleSelected: false };
    case "grid":
      return { cell: "card", previewLines: 2, scaleSelected: false };
  }
}

/** Row and column of the cell at `index`, both from 1, for CSS grid placement. */
export function cellPosition(index: number, columns: number): { row: number; column: number } {
  const perRow = Math.max(1, columns);
  return { row: Math.floor(index / perRow) + 1, column: (index % perRow) + 1 };
}

/** CSS overflow for the clip area: it scrolls only along an axis the layout says does not fit. */
export function clipAreaOverflow(
  layout: Pick<PickerLayout, "scroll_x" | "scroll_y">,
): { overflowX: "auto" | "hidden"; overflowY: "auto" | "hidden" } {
  return {
    overflowX: layout.scroll_x ? "auto" : "hidden",
    overflowY: layout.scroll_y ? "auto" : "hidden",
  };
}

/** The label of a key from its `KeyboardEvent.code`: KeyV is V, Digit1 is 1. */
export function keyLabel(code: string | null): string | null {
  if (code === null || code === "") return null;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1] ?? code;
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(code);
  if (digit) return digit[1] ?? code;
  return code;
}

/** What the key hint line needs to know. */
export interface HintInput {
  forwardCode: string | null;
  shiftReverses: boolean;
  held: HeldState;
  /** False when choosing only copies (paste off or not possible here). */
  willPaste: boolean;
  /** Number of clips shown; with none, only Escape does anything. */
  count: number;
}

/**
 * The small muted line under the clips, written from the actual keys, for
 * example "V next, Shift back, release to paste, Esc cancel".
 */
export function keyHint({ forwardCode, shiftReverses, held, willPaste, count }: HintInput): string {
  if (count === 0) return "Esc closes";
  const verb = willPaste ? "paste" : "copy";
  if (held === "released") return `Arrows move, Enter to ${verb}, Esc cancel`;
  const key = keyLabel(forwardCode);
  const parts: string[] = [];
  if (key) {
    parts.push(`${key} next`);
    if (shiftReverses) parts.push("Shift back");
  } else {
    parts.push("Arrows move");
  }
  parts.push(`release to ${verb}`, "Esc cancel");
  return parts.join(", ");
}

/** The muted labels after a clip's age. */
export function itemFlags(item: Pick<PickerItem, "pinned" | "received">): string[] {
  const flags: string[] = [];
  if (item.pinned) flags.push("Pinned");
  if (item.received) flags.push("Received");
  return flags;
}

/** The accessible name of a clip: its preview, then its age and labels. */
export function itemLabel(item: PickerItem, age: string): string {
  const text = item.preview.length > 120 ? `${item.preview.slice(0, 120)}...` : item.preview;
  return [text || "Empty clip", age, ...itemFlags(item)].filter((p) => p !== "").join(", ");
}
