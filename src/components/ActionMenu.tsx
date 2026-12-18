import { useEffect, useRef, useState } from "react";
import { usePeerSend } from "../hooks/usePeerSend";
import { MENU_START, actionItems, menuKey, type ActionId, type MenuState } from "../panel/panelKeys";
import type { SynaptPeer } from "../types/synapt";
import { AnchoredLayer, type RowAnchor } from "./AnchoredLayer";

/** How long "Sent" shows before the menu closes by itself. */
const SENT_CLOSE_MS = 1200;

const LABELS: Record<ActionId, string> = {
  copy: "Copy to clipboard",
  edit: "View and edit",
  send: "Send via Synapt",
  delete: "Delete",
};

/** DOM id of a menu entry, for the search field's aria-activedescendant. */
export function actionItemId(kind: "item" | "device", index: number): string {
  return `action-menu-${kind}-${index}`;
}

interface ActionMenuProps {
  anchor: RowAnchor;
  /** Whether View and edit is offered. */
  canEdit: boolean;
  /** Devices from Synapt; empty when Synapt is not running. */
  peers: SynaptPeer[];
  onRun: (item: Exclude<ActionId, "send">) => void;
  onSend: (peerId: string) => Promise<void>;
  onClose: () => void;
  /** The highlighted entry's DOM id, so the search field can announce it. */
  onActiveChange?: (id: string | null) => void;
}

/**
 * The selected row's actions, opened with ArrowRight. The search field keeps
 * focus; this menu takes the arrow keys, Enter and Escape at the document
 * level while it is open, before the field or the receive popup sees them.
 */
export function ActionMenu({
  anchor,
  canEdit,
  peers,
  onRun,
  onSend,
  onClose,
  onActiveChange,
}: ActionMenuProps) {
  const { onlinePeers, send, label, statusOf } = usePeerSend(peers, onSend);
  const items = actionItems({ canEdit, canSend: onlinePeers.length > 0 });
  const [menu, setMenu] = useState<MenuState>(MENU_START);
  const closeTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);

  const sendTo = (peerId: string) => {
    void send(peerId).then((sent) => {
      if (!sent) return;
      closeTimer.current = window.setTimeout(onClose, SENT_CLOSE_MS);
    });
  };

  const run = (item: ActionId) => {
    if (item === "send") return;
    onRun(item);
  };

  // Read by the key listener, which is set up once.
  const latest = useRef({ menu, items, onlinePeers, run, sendTo });
  latest.current = { menu, items, onlinePeers, run, sendTo };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Escape", "Tab"].includes(e.key)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Tab") return;
      const current = latest.current;
      const step = menuKey(current.menu, e.key, current.items, current.onlinePeers.length);
      setMenu(step.state);
      const action = step.action;
      if (action.kind === "close") onClose();
      else if (action.kind === "run") current.run(action.item);
      else if (action.kind === "send") {
        const peer = current.onlinePeers[action.deviceIndex];
        if (peer) current.sendTo(peer.id);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const index = Math.min(menu.index, items.length - 1);
  const activeId =
    menu.level === "devices" ? actionItemId("device", menu.deviceIndex) : actionItemId("item", index);
  useEffect(() => {
    onActiveChange?.(activeId);
  }, [activeId, onActiveChange]);
  useEffect(() => () => onActiveChange?.(null), [onActiveChange]);

  const single = onlinePeers.length === 1 ? onlinePeers[0] : undefined;

  return (
    <AnchoredLayer anchor={anchor} onOutside={onClose} role="menu" ariaLabel="Clip actions" className="menu">
      {items.map((item, i) => {
        const isSend = item === "send";
        const opensList = isSend && onlinePeers.length > 1;
        const sendStatus = single ? statusOf(single.id) : "idle";
        return (
          <div key={item} className="relative">
            {item === "delete" && <div className="menu-separator" />}
            <button
              id={actionItemId("item", i)}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-haspopup={opensList ? "menu" : undefined}
              aria-expanded={opensList ? menu.level === "devices" : undefined}
              data-active={i === index && (menu.level === "main" || isSend)}
              disabled={isSend && sendStatus === "sending"}
              className={`menu-item ${item === "delete" ? "menu-item-danger" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => {
                if (menu.level === "main" && menu.index !== i) setMenu({ ...menu, index: i });
              }}
              onClick={() => {
                if (!isSend) run(item);
                else if (single) sendTo(single.id);
                else setMenu({ level: "devices", index: i, deviceIndex: 0 });
              }}
            >
              <span>{LABELS[item]}</span>
              {isSend && single && (
                <span aria-live="polite" style={{ color: sendStatus === "failed" ? "var(--danger)" : "var(--muted)" }}>
                  {label(single)}
                </span>
              )}
              {opensList && <span style={{ color: "var(--muted)" }}>&gt;</span>}
            </button>
            {opensList && menu.level === "devices" && (
              <div role="menu" aria-label="Send to device" className="menu absolute left-full top-0">
                {onlinePeers.map((peer, d) => {
                  const status = statusOf(peer.id);
                  return (
                    <button
                      key={peer.id}
                      id={actionItemId("device", d)}
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      aria-live="polite"
                      data-active={d === menu.deviceIndex}
                      disabled={status === "sending"}
                      className={`menu-item ${status === "failed" ? "menu-item-danger" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseMove={() => {
                        if (menu.deviceIndex !== d) setMenu({ ...menu, deviceIndex: d });
                      }}
                      onClick={() => sendTo(peer.id)}
                    >
                      <span>{label(peer)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </AnchoredLayer>
  );
}
