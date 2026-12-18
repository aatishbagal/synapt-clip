// Shared layout pieces of the Settings window.

interface SectionProps {
  title: string;
  children: React.ReactNode;
}

export function Section({ title, children }: SectionProps) {
  return (
    <div className="flex flex-col gap-2">
      {/* gap-2 supplies the heading's 8px bottom margin, so it is zeroed here. */}
      <h2 className="section-heading mb-0">{title}</h2>
      <div
        className="flex flex-col gap-2 px-3 py-2 rounded"
        style={{
          backgroundColor: "var(--surface)",
          border: "1px solid var(--border)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

interface RowProps {
  label: string;
  children: React.ReactNode;
}

export function Row({ label, children }: RowProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs" style={{ color: "var(--text)" }}>
        {label}
      </span>
      {children}
    </div>
  );
}

interface LabelProps {
  label: string;
  /** Muted line under the label. */
  sublabel?: string;
}

/** A label with an optional muted line under it. */
export function RowLabel({ label, sublabel }: LabelProps) {
  return (
    <span className="flex flex-col min-w-0">
      <span className="text-xs" style={{ color: "var(--text)" }}>
        {label}
      </span>
      {sublabel && (
        <span className="text-[11px]" style={{ color: "var(--muted)" }}>
          {sublabel}
        </span>
      )}
    </span>
  );
}

interface ToggleRowProps extends LabelProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

/** A switch with its label and sublabel; the whole row toggles it. */
export function ToggleRow({ label, sublabel, checked, onChange, disabled }: ToggleRowProps) {
  return (
    <label className="flex items-center justify-between gap-3 cursor-pointer">
      <RowLabel label={label} sublabel={sublabel} />
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        style={{ accentColor: "var(--accent)" }}
      />
    </label>
  );
}
