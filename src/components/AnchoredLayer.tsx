import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { SPRING_GENTLE } from "../animations";

/** Where a row sits inside the panel root, in pixels from its top left. */
export interface RowAnchor {
  /** Left edge for the layer. */
  left: number;
  /** The row's top edge. */
  rowTop: number;
  /** The row's bottom edge, where the layer opens. */
  rowBottom: number;
}

/** Gap kept between the layer and the panel's bottom edge. */
const EDGE_GAP = 8;

/** Where the row of `element` sits inside `root`, or null when either is missing. */
export function anchorFor(root: HTMLElement | null, element: HTMLElement | null): RowAnchor | null {
  if (!root || !element) return null;
  const outer = root.getBoundingClientRect();
  const row = element.getBoundingClientRect();
  return {
    left: row.left - outer.left + 16,
    rowTop: row.top - outer.top,
    rowBottom: row.bottom - outer.top,
  };
}

/** Top edge for a layer of `height` under the row, or above it when it would not fit. */
export function layerTop(anchor: RowAnchor, height: number, boundsHeight: number): number {
  if (anchor.rowBottom + height <= boundsHeight - EDGE_GAP) return anchor.rowBottom;
  return Math.max(EDGE_GAP, anchor.rowTop - height);
}

interface AnchoredLayerProps {
  anchor: RowAnchor;
  /** Called on a mouse press outside the layer. */
  onOutside: () => void;
  role?: string;
  ariaLabel?: string;
  /** Fixed width; menus size to their content when left out. */
  width?: number;
  className?: string;
  children: ReactNode;
}

/**
 * A floating layer directly under a clip row, flipped above the row when the
 * panel's bottom edge is too close. Same entrance as the context menu.
 */
export function AnchoredLayer({
  anchor,
  onOutside,
  role,
  ariaLabel,
  width,
  className,
  children,
}: AnchoredLayerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchor.rowBottom);
  const [above, setAbove] = useState(false);

  // Measured before paint, so the layer never shows in the wrong place first.
  useLayoutEffect(() => {
    const el = ref.current;
    const bounds = el?.offsetParent?.clientHeight ?? window.innerHeight;
    const height = el?.offsetHeight ?? 0;
    const next = layerTop(anchor, height, bounds);
    setTop(next);
    setAbove(next < anchor.rowBottom);
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onOutside]);

  return (
    <motion.div
      ref={ref}
      role={role}
      aria-label={ariaLabel}
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={SPRING_GENTLE}
      className={`absolute z-50 ${className ?? ""}`}
      style={{
        left: anchor.left,
        top,
        width,
        transformOrigin: above ? "bottom left" : "top left",
      }}
    >
      {children}
    </motion.div>
  );
}
