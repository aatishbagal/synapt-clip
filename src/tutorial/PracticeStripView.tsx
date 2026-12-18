// The practice Quick Paste strip: the page of the display-only window that
// shows the tutorial's made-up clips where Quick Paste opens
// (src-tauri/src/practice_strip.rs). It draws the same container and clip
// cells as Quick Paste, listens for what to show, and calls nothing.
import { useEffect, useState } from "react";
import { ClipCells } from "../picker/ClipCells";
import type { PracticeStrip } from "../types/picker";
import { practiceItems } from "./practice";
import { onPracticeStrip } from "./tauriBridge";

/** Height of the footer line; matches `picker::window::FOOTER_HEIGHT`. */
const FOOTER_HEIGHT = 32;

export function PracticeStripView() {
  const [strip, setStrip] = useState<PracticeStrip | null>(null);

  useEffect(() => {
    const unlisten = onPracticeStrip((next) => {
      document.documentElement.setAttribute("data-theme", next.theme);
      setStrip(next);
    });
    return () => {
      void unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, []);

  if (strip === null) return null;
  return (
    <div
      className="h-screen flex flex-col overflow-hidden rounded-lg"
      style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)" }}
    >
      <div className="flex-1 min-h-0">
        <ClipCells
          layout={strip.layout}
          style={strip.style}
          generation={strip.generation}
          items={practiceItems(strip.count)}
          selected={strip.selected}
          onChoose={() => undefined}
          idPrefix="practice-clip"
          label="Practice clips"
        />
      </div>
      <div
        className="flex items-center px-3 text-xs shrink-0"
        style={{ height: FOOTER_HEIGHT, borderTop: "1px solid var(--border)", color: "var(--muted)" }}
      >
        <span className="truncate">Practice with made-up clips. Nothing is pasted.</span>
      </div>
    </div>
  );
}
