// Small decisions about the Synapt bridge state, free of React.
import type { BridgeState } from "../types/synapt.ts";

/** How often the open panel re-reads the bridge state, so devices going offline show up. */
export const BRIDGE_REFRESH_MS = 5000;

/**
 * Whether two bridge states show the same thing: same active flag and the same
 * devices in the same order with the same name and online flag. Addresses and
 * last-seen times are left out because nothing in the panel draws them.
 */
export function sameBridgeState(a: BridgeState, b: BridgeState): boolean {
  if (a.active !== b.active || a.peers.length !== b.peers.length) return false;
  return a.peers.every((p, i) => {
    const q = b.peers[i];
    return q !== undefined && p.id === q.id && p.name === q.name && p.online === q.online;
  });
}
