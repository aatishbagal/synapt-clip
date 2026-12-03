// The keyboard shortcut guide's content, in one place so it cannot drift from
// the code (src/panel/shortcuts.test.ts). Every entry was checked against the
// key handling it describes: the panel (Panel.tsx handleSearchKey and
// panelKeys.ts), the action menu (ActionMenu.tsx), the edit pane
// (ClipEditPane.tsx), the global shortcuts (src-tauri hotkey.rs) and the paste
// picker (src/picker/keyboard.ts). Change it whenever a shortcut changes.
import type { EnterAction } from "./enterAction.ts";

export interface Shortcut {
  /** What the shortcut does. */
  description: string;
  /** The keys, shown as plain monospace text. */
  keys: string;
}

export interface ShortcutGroup {
  title: string;
  shortcuts: Shortcut[];
}

/** Whether this is a Mac, for modifier names (Command, Option, Control). */
export function isMacPlatform(userAgent: string): boolean {
  return /Mac|iPhone|iPad/.test(userAgent);
}

/** Platform name of a modifier a stored shortcut can contain, or null. */
function modifierName(token: string, mac: boolean): string | null {
  switch (token.toLowerCase()) {
    case "ctrl":
    case "control":
      return mac ? "Control" : "Ctrl";
    case "alt":
    case "option":
      return mac ? "Option" : "Alt";
    case "shift":
      return "Shift";
    case "super":
    case "meta":
    case "cmd":
    case "command":
      return mac ? "Command" : "Super";
    default:
      return null;
  }
}

/** A stored shortcut such as `Ctrl+Alt+V` as `Control+Option+V` on a Mac. */
export function formatGuideHotkey(hotkey: string, mac: boolean): string {
  return hotkey
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => modifierName(part, mac) ?? part)
    .join("+");
}

/** The non-modifier key of a stored shortcut, such as V, or null. */
export function mainKey(hotkey: string): string | null {
  const parts = hotkey.split("+").map((p) => p.trim()).filter((p) => p.length > 0);
  const last = parts[parts.length - 1];
  return last && modifierName(last, false) === null ? last : null;
}

/** What the guide needs from settings. */
export interface GuideInput {
  mac: boolean;
  /** `panel_enter_action`. */
  enterAction: EnterAction;
  /** The stored panel shortcut, or null when none is set. */
  panelHotkey: string | null;
  /** The stored paste picker shortcut, or null when none is set. */
  pickerHotkey: string | null;
  /** Whether the picker pastes, or only copies. */
  pickerPastes: boolean;
}

/** The guide's groups. */
export function shortcutGroups(input: GuideInput): ShortcutGroup[] {
  const { mac, enterAction, panelHotkey, pickerHotkey, pickerPastes } = input;
  const key = pickerHotkey ? mainKey(pickerHotkey) : null;
  const shiftReverses = pickerHotkey !== null && !/(^|\+)\s*shift\s*(\+|$)/i.test(pickerHotkey);
  const pickerVerb = pickerPastes ? "Paste" : "Copy";

  const picker: Shortcut[] = [
    { description: "Open the paste picker", keys: pickerHotkey ? formatGuideHotkey(pickerHotkey, mac) : "Not set" },
  ];
  if (key) {
    picker.push({ description: "Next clip in the picker, while holding the other keys", keys: key });
    if (shiftReverses) {
      picker.push({ description: "Previous clip in the picker", keys: `Shift+${key}` });
    }
  }
  picker.push(
    { description: "Move in the picker", keys: "Arrows / Tab" },
    { description: `${pickerVerb} the highlighted clip`, keys: "Release the keys / Enter" },
    { description: "Close the picker", keys: "Escape" },
  );

  return [
    {
      title: "Panel",
      shortcuts: [
        { description: "Move through clips", keys: "Up / Down" },
        {
          description:
            enterAction === "paste"
              ? "Paste the clip into the app you were using"
              : "Copy the clip and close the panel",
          keys: "Enter",
        },
        { description: "Show actions for a clip", keys: "Right" },
        { description: "Close the actions", keys: "Left" },
        { description: "Switch category when the search is empty", keys: "Tab / Shift+Tab" },
        { description: "Close what is on top, clear the search, then hide the panel", keys: "Escape" },
        { description: "Show these shortcuts when the search is empty", keys: "?" },
      ],
    },
    {
      title: "Editing",
      shortcuts: [
        { description: "Save as a new clip and copy it", keys: mac ? "Command+Enter" : "Ctrl+Enter" },
        { description: "Leave the editor", keys: "Escape" },
      ],
    },
    {
      title: "Windows",
      shortcuts: [
        { description: "Show the panel from anywhere", keys: panelHotkey ? formatGuideHotkey(panelHotkey, mac) : "Not set" },
        ...picker,
      ],
    },
  ];
}
