// Functional test view for the paste picker plumbing. Prompt 5 replaces this
// look with the horizontal, vertical and grid designs; the keyboard rules in
// ./keyboard.ts and the commands it calls stay.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { applyTheme, type Theme } from "../App";
import { relativeTime } from "../utils/time";
import type { ChooseResult, PasteSupport, PickerSnapshot } from "../types/picker";
import {
  initialState,
  onForward,
  onKey,
  onModifiersReleased,
  type KeyboardState,
  type PickerAction,
  type Step,
} from "./keyboard";

/** How long a copy-only result stays on screen before the picker closes. */
const COPIED_NOTICE_MS = 1500;

interface Footer {
  text: string;
  /** Show the button that asks for the paste permission. */
  enable?: boolean;
  tone?: "muted" | "warning" | "danger";
}

const EMPTY_STATE: KeyboardState = { count: 0, index: 0, held: "released" };

function defaultFooter(snap: PickerSnapshot): Footer {
  if (snap.paste_note) return { text: snap.paste_note, tone: "warning" };
  return { text: "Release the keys or press Enter to paste. Esc closes.", tone: "muted" };
}

function ageText(seconds: number): string {
  return relativeTime(new Date(Date.now() - seconds * 1000).toISOString());
}

export function PickerView() {
  const [snapshot, setSnapshot] = useState<PickerSnapshot | null>(null);
  const [kb, setKb] = useState<KeyboardState>(EMPTY_STATE);
  const [footer, setFooter] = useState<Footer | null>(null);
  // Listeners read the latest values through refs, so they are set up once.
  const kbRef = useRef(kb);
  const snapRef = useRef(snapshot);
  const closeTimer = useRef<number | null>(null);

  const clearTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const setKeyboard = (next: KeyboardState) => {
    kbRef.current = next;
    setKb(next);
  };

  const take = useCallback((snap: PickerSnapshot | null) => {
    clearTimer();
    snapRef.current = snap;
    setSnapshot(snap);
    setKeyboard(snap ? initialState(snap.items.length, snap.forwards, snap.held) : EMPTY_STATE);
    setFooter(snap ? defaultFooter(snap) : null);
  }, []);

  const choose = useCallback((index: number) => {
    // One confirm per open: later key-ups must not choose again.
    setKeyboard({ ...kbRef.current, index, held: "released" });
    invoke<ChooseResult>("picker_choose", { index })
      .then((result) => {
        switch (result.outcome) {
          case "pasted":
            break;
          case "copied_only":
            setFooter({ text: result.reason, tone: "warning" });
            clearTimer();
            closeTimer.current = window.setTimeout(() => {
              void invoke("picker_cancel");
            }, COPIED_NOTICE_MS);
            break;
          case "permission_required":
            setFooter({ text: result.reason, tone: "warning", enable: true });
            break;
          case "failed":
            setFooter({ text: result.reason, tone: "danger" });
            break;
        }
      })
      .catch((err: unknown) => setFooter({ text: String(err), tone: "danger" }));
  }, []);

  const apply = useCallback(
    (step: Step) => {
      setKeyboard(step.state);
      const action: PickerAction = step.action;
      if (action.kind === "confirm") choose(action.index);
      else if (action.kind === "cancel") {
        clearTimer();
        void invoke("picker_cancel");
      }
    },
    [choose],
  );

  useEffect(() => {
    invoke<Record<string, string>>("get_settings")
      .then((s) => applyTheme((s.theme as Theme | undefined) ?? "dark"))
      .catch(() => applyTheme("dark"));
    invoke<PickerSnapshot | null>("picker_snapshot")
      .then(take)
      .catch(() => take(null));

    const unlisteners = [
      listen<string>("settings:theme_changed", (e) => applyTheme((e.payload as Theme) ?? "dark")),
      listen<PickerSnapshot>("picker:open", (e) => take(e.payload)),
      listen("picker:forward", () => apply(onForward(kbRef.current))),
      listen<number>("picker:modifiers-released", (e) => {
        if (snapRef.current && e.payload === snapRef.current.generation) {
          apply(onModifiersReleased(kbRef.current));
        }
      }),
    ];
    return () => {
      clearTimer();
      for (const u of unlisteners) void u.then((fn) => fn());
    };
  }, [take, apply]);

  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (!snapRef.current) return;
      if (e.type === "keydown" && ["Tab", "Enter", "Escape"].includes(e.key)) e.preventDefault();
      apply(
        onKey(
          kbRef.current,
          {
            type: e.type === "keyup" ? "keyup" : "keydown",
            key: e.key,
            code: e.code,
            repeat: e.repeat,
            shiftKey: e.shiftKey,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            metaKey: e.metaKey,
          },
          snapRef.current.forward_code,
          snapRef.current.shift_reverses,
        ),
      );
    };
    window.addEventListener("keydown", handle);
    window.addEventListener("keyup", handle);
    return () => {
      window.removeEventListener("keydown", handle);
      window.removeEventListener("keyup", handle);
    };
  }, [apply]);

  const requestPermission = () => {
    invoke<PasteSupport>("request_paste_permission")
      .then((support) =>
        setFooter(
          support.permission_granted
            ? { text: "Permission granted. Choose a clip again to paste.", tone: "muted" }
            : {
                text: "System Settings is open at Accessibility. Turn on SynaptClip, then choose a clip again.",
                tone: "warning",
              },
        ),
      )
      .catch((err: unknown) => setFooter({ text: String(err), tone: "danger" }));
  };

  const items = snapshot?.items ?? [];
  const toneColor =
    footer?.tone === "danger"
      ? "var(--danger)"
      : footer?.tone === "warning"
        ? "var(--warning)"
        : "var(--muted)";

  return (
    <div
      className="h-screen flex flex-col overflow-hidden rounded-lg"
      style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)" }}
    >
      <div role="listbox" aria-label="Recent clips" className="flex-1 overflow-hidden">
        {items.length === 0 ? (
          <p className="px-4 py-3 text-xs" style={{ color: "var(--muted)" }}>
            No clips to paste yet
          </p>
        ) : (
          items.map((item, i) => (
            <div
              key={`${snapshot?.generation ?? 0}-${i}`}
              role="option"
              aria-selected={i === kb.index}
              data-selected={i === kb.index}
              className="list-row flex items-center gap-2"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              <span
                className="flex-1 min-w-0 truncate text-[13px]"
                style={{ fontFamily: "monospace", color: "var(--text)" }}
              >
                {item.preview}
              </span>
              <span className="shrink-0 text-xs" style={{ color: "var(--muted)" }}>
                {item.pinned ? "Pinned, " : ""}
                {item.received ? "Received, " : ""}
                {ageText(item.age_seconds)}
              </span>
            </div>
          ))
        )}
      </div>
      {footer && (
        <div
          className="flex items-center gap-2 px-4 text-xs"
          style={{ minHeight: 40, borderTop: "1px solid var(--border)", color: toneColor }}
          role="status"
        >
          <span className="flex-1 min-w-0 truncate">{footer.text}</span>
          {footer.enable && (
            <button type="button" className="btn btn-primary" onClick={requestPermission}>
              Enable
            </button>
          )}
        </div>
      )}
    </div>
  );
}
