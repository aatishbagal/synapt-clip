import { useCallback, useEffect, useRef, useState } from "react";
import type { SynaptPeer } from "../types/synapt";

export type PeerSendStatus = "idle" | "sending" | "sent" | "failed";

/** How long "Sent" shows before the device leaves the list. */
const SENT_MS = 1200;
/** How long "Could not send" shows before the device can be tried again. */
const FAILED_MS = 3000;

/**
 * Sending one clip to devices from a menu: per-device status, a device leaves
 * the list once it has the clip, and a failure can be retried after a moment.
 * Shared by the context menu and the action menu.
 */
export function usePeerSend(peers: SynaptPeer[], onSend: ((peerId: string) => Promise<void>) | undefined) {
  const [status, setStatus] = useState<Record<string, PeerSendStatus>>({});
  const [sentPeers, setSentPeers] = useState<Set<string>>(new Set());
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending) window.clearTimeout(t);
    };
  }, []);

  const onlinePeers = peers.filter((p) => p.online && !sentPeers.has(p.id));

  const send = useCallback(
    async (peerId: string): Promise<boolean> => {
      if (!onSend || (status[peerId] ?? "idle") !== "idle") return false;
      setStatus((prev) => ({ ...prev, [peerId]: "sending" }));
      try {
        await onSend(peerId);
        setStatus((prev) => ({ ...prev, [peerId]: "sent" }));
        timers.current.push(
          window.setTimeout(() => setSentPeers((prev) => new Set(prev).add(peerId)), SENT_MS),
        );
        return true;
      } catch {
        setStatus((prev) => ({ ...prev, [peerId]: "failed" }));
        timers.current.push(
          window.setTimeout(() => setStatus((prev) => ({ ...prev, [peerId]: "idle" })), FAILED_MS),
        );
        return false;
      }
    },
    [onSend, status],
  );

  const label = useCallback(
    (peer: SynaptPeer): string => {
      switch (status[peer.id] ?? "idle") {
        case "sending":
          return "Sending...";
        case "sent":
          return "Sent";
        case "failed":
          return `Could not send to ${peer.name}`;
        default:
          return peer.name;
      }
    },
    [status],
  );

  const statusOf = useCallback((peerId: string): PeerSendStatus => status[peerId] ?? "idle", [status]);

  return { onlinePeers, send, label, statusOf };
}
