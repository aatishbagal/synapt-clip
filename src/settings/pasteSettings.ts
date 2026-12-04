// Options, wording and small decisions for the Panel and Paste picker sections
// of Settings, free of React (src/settings/pasteSettings.test.ts).
import type { HotkeyErrorKind, PasteSupport } from "../types/picker.ts";

export interface Option {
  value: string;
  label: string;
}

export const POSITION_OPTIONS: Option[] = [
  { value: "bottom_center", label: "Bottom center" },
  { value: "top_center", label: "Top center" },
  { value: "near_cursor", label: "Near cursor" },
];

export const COUNT_OPTIONS: Option[] = [
  { value: "3", label: "3 clips" },
  { value: "6", label: "6 clips" },
  { value: "9", label: "9 clips" },
];

export const STYLE_OPTIONS: Option[] = [
  { value: "horizontal", label: "Horizontal" },
  { value: "vertical", label: "Vertical" },
  { value: "grid", label: "Grid" },
];

export const SCREEN_OPTIONS: Option[] = [
  { value: "cursor", label: "Screen with cursor" },
  { value: "primary", label: "Primary screen" },
];

export const ENTER_OPTIONS: Option[] = [
  { value: "copy", label: "Copy" },
  { value: "paste", label: "Paste" },
];

/** The stored `window_screen`, cursor for anything missing or unknown. */
export function parseScreen(raw: string | null | undefined): "cursor" | "primary" {
  return raw === "primary" ? "primary" : "cursor";
}

/** A switch as the settings table stores it. */
export function boolSetting(value: boolean): string {
  return value ? "true" : "false";
}

const HOTKEY_KINDS: readonly HotkeyErrorKind[] = ["invalid", "conflict", "registration_failed"];

/** Plain words for a refused paste picker shortcut. */
export function hotkeyErrorMessage(error: unknown, isMac: boolean): string {
  const kind =
    typeof error === "object" && error !== null ? (error as { kind?: unknown }).kind : undefined;
  if (typeof kind !== "string" || !(HOTKEY_KINDS as readonly string[]).includes(kind)) {
    return "Could not change the shortcut. Try again.";
  }
  switch (kind as HotkeyErrorKind) {
    case "invalid":
      return isMac
        ? "A shortcut needs Control, Option or Cmd plus one other key."
        : "A shortcut needs Ctrl, Alt or Super plus one other key.";
    case "conflict":
      return "That shortcut already opens the SynaptClip panel. Choose a different one.";
    case "registration_failed":
      return "The system or another app already uses that shortcut. Choose a different one.";
  }
}

/** What Settings says about automatic paste on this computer. */
export type PasteSupportView =
  /** macOS without Accessibility permission: show Enable. */
  | { kind: "needs_permission" }
  /** macOS with the permission: a quiet line. */
  | { kind: "granted" }
  /** Paste cannot work here; clips are only copied. */
  | { kind: "limited"; text: string }
  /** Works with nothing to say. */
  | { kind: "ok" };

const WAYLAND_TEXT =
  "This desktop does not let apps paste into other apps, so clips are only copied.";

/** Decide what to show from `get_paste_support`. `wayland` is a native Wayland session. */
export function pasteSupportView(support: PasteSupport, wayland: boolean): PasteSupportView {
  if (support.needs_permission) {
    return support.permission_granted ? { kind: "granted" } : { kind: "needs_permission" };
  }
  if (wayland) return { kind: "limited", text: WAYLAND_TEXT };
  if (!support.can_paste) {
    return {
      kind: "limited",
      text: support.reason
        ? `${support.reason.replace(/\.$/, "")}. Clips are only copied.`
        : "Automatic paste is not available here, so clips are only copied.",
    };
  }
  return { kind: "ok" };
}

/** The caption under the Enter key row when Paste is chosen but cannot work. */
export function enterPasteCaption(view: PasteSupportView): string | null {
  switch (view.kind) {
    case "needs_permission":
      return "Paste needs Accessibility permission, which you can turn on under Paste picker. Until then Enter copies the clip.";
    case "limited":
      return `${view.text.replace(/\.$/, "")}. Enter copies the clip instead.`;
    default:
      return null;
  }
}
