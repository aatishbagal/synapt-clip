// The paste picker: the horizontal, vertical and grid designs over one
// snapshot and the keyboard model in ./keyboard.ts. Rust sizes the window from
// the snapshot's layout before it is shown, so nothing here measures.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { applyTheme, type Theme } from "../App";
import { relativeTime } from "../utils/time";
import type { ChooseResult, PasteSupport, PickerItem, PickerSnapshot } from "../types/picker";
import { useReducedMotion } from "motion/react";
import {
  cellPosition,
  clipAreaOverflow,
  designFor,
  itemFlags,
  itemLabel,
  keyHint,
  type Design,
} from "./design";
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

/** Space around the clips, less the window's 1px outline. */
const AREA_PADDING = 7;
/** Height of the footer line; matches `picker::window::FOOTER_HEIGHT`. */
const FOOTER_HEIGHT = 32;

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
    // No message: the footer shows the key hint.
    setFooter(null);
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
  const footerText =
    footer?.text ??
    (snapshot
      ? keyHint({
          forwardCode: snapshot.forward_code,
          shiftReverses: snapshot.shift_reverses,
          held: kb.held,
          willPaste: snapshot.auto_paste && snapshot.paste_note === null,
          count: items.length,
        })
      : "");

  return (
    <div
      className="h-screen flex flex-col overflow-hidden rounded-lg"
      style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)" }}
    >
      <div className="flex-1 min-h-0">
        {snapshot && items.length > 0 ? (
          <ClipCells
            snapshot={snapshot}
            items={items}
            selected={kb.index}
            onChoose={choose}
          />
        ) : (
          <p
            className="h-full flex items-center justify-center text-[13px]"
            style={{ color: "var(--muted)", padding: AREA_PADDING }}
          >
            Nothing copied yet
          </p>
        )}
      </div>
      <div
        className="flex items-center gap-2 px-3 text-xs shrink-0"
        style={{ height: FOOTER_HEIGHT, borderTop: "1px solid var(--border)", color: toneColor }}
        role="status"
      >
        <span className="flex-1 min-w-0 truncate" title={footerText}>
          {footerText}
        </span>
        {footer?.enable && (
          <button type="button" className="btn btn-primary" onClick={requestPermission}>
            Enable
          </button>
        )}
      </div>
    </div>
  );
}

interface ClipCellsProps {
  snapshot: PickerSnapshot;
  items: PickerItem[];
  selected: number;
  onChoose: (index: number) => void;
}

/**
 * The clips in the cells the snapshot's layout gives. When the layout says the
 * clips do not fit the window, the area scrolls and the highlighted clip is
 * kept in view.
 */
function ClipCells({ snapshot, items, selected, onChoose }: ClipCellsProps) {
  const { layout } = snapshot;
  const design = designFor(snapshot.style);
  const gap = design.cell === "row" ? 0 : 8;
  const reduceMotion = useReducedMotion() === true;
  const areaRef = useRef<HTMLDivElement>(null);
  const scrolls = layout.scroll_x || layout.scroll_y;

  useEffect(() => {
    if (!scrolls) return;
    const cell = areaRef.current?.querySelector<HTMLElement>(`#picker-clip-${selected}`);
    cell?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }, [selected, scrolls, reduceMotion]);

  return (
    <div
      ref={areaRef}
      className="picker-clip-area h-full"
      style={{ padding: AREA_PADDING, scrollPadding: AREA_PADDING, ...clipAreaOverflow(layout) }}
    >
    <div
      role="listbox"
      aria-label="Recent clips"
      aria-activedescendant={`picker-clip-${selected}`}
      className="grid content-start"
      style={{
        gridTemplateColumns: `repeat(${layout.columns}, ${layout.cell_width}px)`,
        gridAutoRows: `${layout.cell_height}px`,
        gap,
        width: "max-content",
        marginInline: "auto",
      }}
    >
      {items.map((item, i) => (
        <ClipCell
          key={`${snapshot.generation}-${i}`}
          id={`picker-clip-${i}`}
          item={item}
          design={design}
          position={cellPosition(i, layout.columns)}
          selected={i === selected}
          onChoose={() => onChoose(i)}
        />
      ))}
    </div>
    </div>
  );
}

interface ClipCellProps {
  id: string;
  item: PickerItem;
  design: Design;
  position: { row: number; column: number };
  selected: boolean;
  onChoose: () => void;
}

function ClipCell({ id, item, design, position, selected, onChoose }: ClipCellProps) {
  const age = ageText(item.age_seconds);
  const meta = [age, ...itemFlags(item)].join(", ");
  const preview = (
    <span
      className={design.cell === "row" ? "text-[13px]" : "text-xs"}
      style={{
        display: "-webkit-box",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: design.previewLines,
        overflow: "hidden",
        overflowWrap: "anywhere",
        lineHeight: design.cell === "row" ? "18px" : "16px",
        fontFamily: item.code ? "monospace" : undefined,
        color: "var(--text)",
      }}
    >
      {item.preview}
    </span>
  );
  const common = {
    id,
    role: "option" as const,
    "aria-selected": selected,
    "aria-label": itemLabel(item, age),
    "data-selected": selected,
    style: { gridRow: position.row, gridColumn: position.column },
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onClick: onChoose,
  };

  if (design.cell === "row") {
    return (
      <div {...common} className="list-row picker-row flex items-center gap-3">
        <span className="flex-1 min-w-0">{preview}</span>
        <span className="shrink-0 text-xs text-right" style={{ color: "var(--muted)" }}>
          {meta}
        </span>
      </div>
    );
  }
  return (
    <div
      {...common}
      data-scale={design.scaleSelected}
      className="picker-card flex flex-col justify-between gap-1 min-w-0"
    >
      {preview}
      <span className="truncate text-xs" style={{ color: "var(--muted)", lineHeight: "16px" }}>
        {meta}
      </span>
    </div>
  );
}
