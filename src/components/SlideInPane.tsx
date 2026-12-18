import { forwardRef, type ReactNode } from "react";
import { motion } from "motion/react";
import { ArrowLeft } from "lucide-react";
import { DURATION, EASE_STANDARD } from "../animations";

// A full-width spring takes well over 300 ms to settle, so the slide is a
// 200 ms tween on the standard curve; leaving is a little quicker.
const ENTER = { duration: DURATION.medium, ease: EASE_STANDARD };
const EXIT = { duration: DURATION.short, ease: EASE_STANDARD };

interface SlideInPaneProps {
  /** Accessible name of the pane. */
  label: string;
  /** Short title next to Back. */
  title: ReactNode;
  /** Extra controls at the right of the pane's top row. */
  actions?: ReactNode;
  onBack: () => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

/**
 * A full-width view that slides in over the search field, the tabs and the
 * clip list, leaving the panel header visible. Used by the edit pane and the
 * remote clipboard view. The parent wraps it in AnimatePresence; under reduced
 * motion MotionConfig drops the slide and only the fade remains.
 */
export const SlideInPane = forwardRef<HTMLDivElement, SlideInPaneProps>(function SlideInPane(
  { label, title, actions, onBack, onKeyDown, children },
  ref,
) {
  return (
    <motion.div
      ref={ref}
      role="region"
      aria-label={label}
      initial={{ x: "100%", opacity: 0 }}
      animate={{ x: 0, opacity: 1, transition: ENTER }}
      exit={{ x: "100%", opacity: 0, transition: EXIT }}
      onKeyDown={onKeyDown}
      className="absolute inset-0 z-10 flex flex-col"
      style={{ backgroundColor: "var(--bg)" }}
    >
      <div className="flex items-center justify-between gap-2 px-3 pb-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title="Back (Esc)"
            className="icon-button icon-button-labeled shrink-0"
          >
            <ArrowLeft size={12} />
            <span>Back</span>
          </button>
          <span className="text-xs font-medium truncate" style={{ color: "var(--text)" }}>
            {title}
          </span>
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {children}
    </motion.div>
  );
});
