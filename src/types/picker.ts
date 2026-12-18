/** Picker style. Mirrors `picker::settings::PickerStyle`. */
export type PickerStyle = "horizontal" | "vertical" | "grid";

/** One clip as the picker sees it. Mirrors `picker::items::PickerItem`. */
export interface PickerItem {
  /** Short preview with whitespace collapsed. Never the full text. */
  preview: string;
  /** Seconds since the clip was captured. */
  age_seconds: number;
  /** Whether the clip is pinned. */
  pinned: boolean;
  /** Whether the clip came from another device. */
  received: boolean;
  /** Whether the clip is in the "Code" category, shown in monospace. */
  code: boolean;
}

/** Cells and window size for the clips shown. Mirrors `picker::window::PickerLayout`. */
export interface PickerLayout {
  width: number;
  height: number;
  columns: number;
  rows: number;
  cell_width: number;
  cell_height: number;
  /** The clips are wider than the window and scroll sideways. */
  scroll_x: boolean;
  /** The clips are taller than the window and scroll up and down. */
  scroll_y: boolean;
}

/** What the picker gets when it opens. Mirrors `picker::PickerSnapshot`. */
export interface PickerSnapshot {
  /** Increases on every open. */
  generation: number;
  /** Clips, newest first. */
  items: PickerItem[];
  /** Configured style. */
  style: PickerStyle;
  /** `KeyboardEvent.code` of the shortcut's main key, which moves forward. */
  forward_code: string | null;
  /** Whether adding Shift to the shortcut moves back (false when the shortcut uses Shift). */
  shift_reverses: boolean;
  /** Shortcut presses received since this open began. */
  forwards: number;
  /** Whether choosing also pastes. */
  auto_paste: boolean;
  /** Whether the shortcut's modifiers were down when the picker opened. */
  held: "held" | "released" | "unknown";
  /** Why choosing will only copy, when it will. */
  paste_note: string | null;
  /** How the clips are laid out; the window is already this size. */
  layout: PickerLayout;
}

/** Whether automatic paste works. Mirrors `platform::paste::PasteSupport`. */
export interface PasteSupport {
  can_paste: boolean;
  needs_permission: boolean;
  permission_granted: boolean;
  reason: string | null;
}

/** Result of `picker_choose`. Mirrors `picker::ChooseResult`. */
export type ChooseResult =
  | { outcome: "pasted" }
  | { outcome: "copied_only"; reason: string }
  | { outcome: "permission_required"; reason: string }
  | { outcome: "failed"; reason: string };

/** Picker position. Mirrors `picker::settings::PickerPosition`. */
export type PickerPosition = "bottom_center" | "top_center" | "near_cursor";

/** Every paste picker preference. Mirrors `picker::settings::PickerSettings`. */
export interface PickerSettings {
  hotkey: string;
  position: PickerPosition;
  count: number;
  include_pinned: boolean;
  include_received: boolean;
  style: PickerStyle;
  auto_paste: boolean;
}

/** Whether the picker shortcut is live. Mirrors `picker::PickerStatus`. */
export interface PickerStatus {
  registered: boolean;
  /** The Wayland desktop owns the binding. */
  wayland: boolean;
  hotkey: string | null;
  reason: string | null;
}

/** Mirrors `hotkey::HotkeyErrorKind`. */
export type HotkeyErrorKind = "invalid" | "conflict" | "registration_failed";

/** Mirrors `hotkey::HotkeyError`. */
export interface HotkeyError {
  kind: HotkeyErrorKind;
  message: string;
}

/** Whether windows can be placed on a chosen screen. Mirrors `window_placement::PlacementSupport`. */
export interface PlacementSupport {
  supported: boolean;
  reason: string | null;
}

/** What the practice Quick Paste strip draws. Mirrors `practice_strip::PracticeStrip`. */
export interface PracticeStrip {
  /** Increases each time the strip opens. */
  generation: number;
  style: PickerStyle;
  /** Number of made-up clips, the count from Settings. */
  count: number;
  layout: PickerLayout;
  /** The highlighted clip. */
  selected: number;
  theme: "light" | "dark";
}
