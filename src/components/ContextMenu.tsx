import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { motion } from "motion/react";
import { SPRING_GENTLE } from "../animations";
import { usePeerSend } from "../hooks/usePeerSend";
import type { Category, Clip } from "../types/clip";
import type { SynaptPeer } from "../types/synapt";

interface ContextMenuProps {
  x: number;
  y: number;
  clip: Clip;
  categories: Category[];
  onClose: () => void;
  onCopy: () => void;
  onPin: () => void;
  onCategoryAssign: (category: string | null) => void;
  onDelete: () => void;
  peers?: SynaptPeer[];
  onSendToDevice?: (peerId: string) => Promise<void>;
}

export function ContextMenu({
  x,
  y,
  clip,
  categories,
  onClose,
  onCopy,
  onPin,
  onCategoryAssign,
  onDelete,
  peers,
  onSendToDevice,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [showSubmenu, setShowSubmenu] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const { onlinePeers, send, label, statusOf } = usePeerSend(peers ?? [], onSendToDevice);
  // System categories the user has switched off. They stay listed so the set of
  // categories does not shift around, but cannot be assigned by hand.
  const [disabledSystem, setDisabledSystem] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const off = new Set<string>();
      for (const cat of categories.filter((c) => c.is_system === 1)) {
        const on = await invoke<boolean>("get_system_category_enabled", {
          category: cat.name,
        }).catch(() => true);
        if (!on) off.add(cat.name);
      }
      if (!cancelled) setDisabledSystem(off);
    })();
    return () => {
      cancelled = true;
    };
  }, [categories]);

  const showSendSection = onlinePeers.length > 0 && !!onSendToDevice;

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    // Escape closes the menu, as it does for every other popup.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={SPRING_GENTLE}
      role="menu"
      aria-label="Clip actions"
      className="menu absolute z-50"
      style={{ transformOrigin: "top left", left: x, top: y }}
    >
      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={() => {
          onCopy();
          onClose();
        }}
      >
        <span>Copy</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={() => {
          onPin();
          onClose();
        }}
      >
        <span>{clip.pinned ? "Unpin" : "Pin"}</span>
      </button>

      <div
        onMouseEnter={() => setShowSubmenu(true)}
        onMouseLeave={() => setShowSubmenu(false)}
        className="relative"
      >
        <button
          type="button"
          role="menuitem"
          // Click or Enter opens the submenu too, so it is reachable without hover.
          onClick={() => setShowSubmenu((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={showSubmenu}
          className="menu-item"
          data-active={showSubmenu}
        >
          <span>Assign Category</span>
          <span style={{ color: "var(--muted)" }}>&gt;</span>
        </button>

        {showSubmenu && (
          <div role="menu" aria-label="Categories" className="menu absolute left-full top-0">
            {categories.length === 0 && (
              <div className="px-3 py-1.5 text-xs" style={{ color: "var(--muted)" }}>
                No categories yet
              </div>
            )}
            {categories.map((cat) => {
              const off = disabledSystem.has(cat.name);
              return (
                <button
                  key={cat.name}
                  type="button"
                  role="menuitem"
                  disabled={off}
                  className="menu-item"
                  onClick={() => {
                    if (off) return;
                    onCategoryAssign(cat.name);
                    onClose();
                  }}
                >
                  <span>{cat.name}</span>
                  {clip.category === cat.name && (
                    <span style={{ color: "var(--muted)" }}>active</span>
                  )}
                  {off && <span style={{ color: "var(--muted)" }}>off</span>}
                </button>
              );
            })}
            <button
              type="button"
              role="menuitem"
              className="menu-item menu-item-muted"
              onClick={() => {
                onCategoryAssign(null);
                onClose();
              }}
            >
              <span>Remove category</span>
            </button>
            <div className="menu-separator px-3 py-1.5">
              <input
                type="text"
                value={newCategory}
                placeholder="New category..."
                aria-label="New category name"
                onChange={(e) => setNewCategory(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newCategory.trim()) {
                    onCategoryAssign(newCategory.trim());
                    onClose();
                  }
                }}
                onClick={(e) => e.stopPropagation()}
                className="w-full text-xs px-2 py-1 rounded outline-none"
                style={{
                  backgroundColor: "var(--bg)",
                  border: "1px solid var(--border)",
                  color: "var(--text)",
                }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="menu-separator" />

      <button
        type="button"
        role="menuitem"
        className="menu-item menu-item-danger"
        onClick={() => {
          onDelete();
          onClose();
        }}
      >
        <span>Delete</span>
      </button>

      {showSendSection && (
        <>
          <div className="menu-separator" />
          <div className="px-3 py-1.5 text-[11px]" style={{ color: "var(--muted)" }}>
            Send to device
          </div>
          {onlinePeers.map((peer) => {
            const status = statusOf(peer.id);
            return (
              <button
                key={peer.id}
                type="button"
                role="menuitem"
                className={status === "failed" ? "menu-item menu-item-danger" : "menu-item"}
                disabled={status === "sending"}
                aria-live="polite"
                onClick={() => {
                  void send(peer.id);
                }}
              >
                <span>{label(peer)}</span>
              </button>
            );
          })}
        </>
      )}
    </motion.div>
  );
}
