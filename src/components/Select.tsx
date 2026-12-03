import { useEffect, useRef, useState } from "react";

interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Accessible name for the trigger, such as the row's label. */
  label?: string;
}

/// Custom dropdown that renders its popup inside the webview so it inherits the
/// app theme. Native <select> popups are OS-controlled and render with a white
/// background on Linux/Windows dark themes.
export function Select({ value, options, onChange, disabled, label }: SelectProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Arrow keys move between options; the open list starts on the current one.
  const focusOption = (index: number) => {
    const count = options.length;
    if (count === 0) return;
    optionRefs.current[((index % count) + count) % count]?.focus();
  };
  const currentIndex = Math.max(0, options.findIndex((o) => o.value === value));

  useEffect(() => {
    if (open) focusOption(currentIndex);
    // Only when the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const selectedLabel = options.find((o) => o.value === value)?.label ?? value;

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  return (
    <div
      ref={ref}
      style={{ position: "relative", display: "inline-block", minWidth: 140 }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => !disabled && setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!disabled && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        disabled={disabled}
        aria-label={label ? `${label}: ${selectedLabel}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          width: "100%",
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: 4,
          color: "var(--text)",
          padding: "8px 12px",
          fontSize: 13,
          textAlign: "left",
          cursor: disabled ? "not-allowed" : "pointer",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          opacity: disabled ? 0.4 : 1,
        }}
      >
        <span>{selectedLabel}</span>
        <svg
          width="10"
          height="6"
          viewBox="0 0 10 6"
          fill="none"
          style={{ flexShrink: 0 }}
        >
          <path
            d={open ? "M1 5L5 1L9 5" : "M1 1L5 5L9 1"}
            stroke="var(--muted)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={label}
          onKeyDown={(e) => {
            const at = optionRefs.current.findIndex((el) => el === document.activeElement);
            if (e.key === "ArrowDown") {
              e.preventDefault();
              focusOption(at + 1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              focusOption(at - 1);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            background: "var(--surface)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            zIndex: 1000,
            overflow: "hidden",
          }}
        >
          {options.map((opt, i) => (
            <button
              key={opt.value}
              ref={(el) => {
                optionRefs.current[i] = el;
              }}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              onClick={() => {
                onChange(opt.value);
                close();
              }}
              style={{
                width: "100%",
                padding: "8px 12px",
                background:
                  opt.value === value ? "var(--surface-hover)" : "transparent",
                color: opt.value === value ? "var(--accent)" : "var(--text)",
                border: "none",
                textAlign: "left",
                fontSize: 13,
                cursor: "pointer",
                display: "block",
              }}
              onMouseEnter={(e) => {
                if (opt.value !== value)
                  e.currentTarget.style.background = "var(--surface-hover)";
              }}
              onMouseLeave={(e) => {
                if (opt.value !== value)
                  e.currentTarget.style.background = "transparent";
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
