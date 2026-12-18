// The clips of Quick Paste in the three designs, shared by the Quick Paste
// window (./PickerView.tsx) and the practice in the tutorial. Draws only: the
// layout comes from Rust and choosing is the caller's business.
import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { relativeTime } from "../utils/time";
import type { PickerItem, PickerLayout, PickerStyle } from "../types/picker";
import { cellPosition, clipAreaOverflow, designFor, itemFlags, itemLabel, type Design } from "./design";

/** Space around the clips, less the window's 1px outline. */
export const AREA_PADDING = 7;

function ageText(seconds: number): string {
  return relativeTime(new Date(Date.now() - seconds * 1000).toISOString());
}

/** What the clip cells draw. */
export interface ClipCellsProps {
  /** Cells and scrolling, from Rust (`picker::window::picker_layout`). */
  layout: PickerLayout;
  style: PickerStyle;
  /** Changes on every open, so cells from an earlier open are not reused. */
  generation: number;
  items: PickerItem[];
  selected: number;
  onChoose: (index: number) => void;
  /** Prefix for cell ids, so two lists in one page never share an id. */
  idPrefix?: string;
  /** Accessible name of the list. */
  label?: string;
}

/**
 * The clips in the cells the snapshot's layout gives. When the layout says the
 * clips do not fit the window, the area scrolls and the highlighted clip is
 * kept in view.
 */
export function ClipCells({
  layout,
  style,
  generation,
  items,
  selected,
  onChoose,
  idPrefix = "picker-clip",
  label = "Recent clips",
}: ClipCellsProps) {
  const design = designFor(style);
  const gap = design.cell === "row" ? 0 : 8;
  const reduceMotion = useReducedMotion() === true;
  const areaRef = useRef<HTMLDivElement>(null);
  const scrolls = layout.scroll_x || layout.scroll_y;

  useEffect(() => {
    if (!scrolls) return;
    const cell = areaRef.current?.querySelector<HTMLElement>(`#${idPrefix}-${selected}`);
    cell?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }, [selected, scrolls, reduceMotion, idPrefix]);

  return (
    <div
      ref={areaRef}
      className="picker-clip-area h-full"
      style={{ padding: AREA_PADDING, scrollPadding: AREA_PADDING, ...clipAreaOverflow(layout) }}
    >
    <div
      role="listbox"
      aria-label={label}
      aria-activedescendant={`${idPrefix}-${selected}`}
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
          key={`${generation}-${i}`}
          id={`${idPrefix}-${i}`}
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
