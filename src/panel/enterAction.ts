// What Enter does with the selected clip in the panel, kept free of React so
// it can be tested (src/panel/enterAction.test.ts).
import type { ChooseResult } from "../types/picker.ts";

/** The `panel_enter_action` setting. */
export type EnterAction = "copy" | "paste";

/** The stored value, or copy for anything missing or unknown. */
export function parseEnterAction(raw: string | null | undefined): EnterAction {
  return raw === "paste" ? "paste" : "copy";
}

/** A line for the panel after a paste that did not happen as asked. */
export interface PanelMessage {
  tone: "danger" | "warning";
  text: string;
}

/**
 * What the panel shows after `paste_clip_from_panel`. Nothing when the paste
 * was sent (the panel is already hidden). When the clip was only copied, the
 * backend's reason already says the clip is on the clipboard.
 */
export function pasteResultMessage(result: ChooseResult): PanelMessage | null {
  switch (result.outcome) {
    case "pasted":
      return null;
    case "copied_only":
    case "permission_required":
      return { tone: "warning", text: result.reason };
    case "failed":
      return { tone: "danger", text: result.reason };
  }
}
