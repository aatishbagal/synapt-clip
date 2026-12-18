// Tests for the bridge state comparison. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameBridgeState } from "./bridgeState.ts";
import type { BridgeState, SynaptPeer } from "../types/synapt.ts";

function peer(id: string, online: boolean, extra: Partial<SynaptPeer> = {}): SynaptPeer {
  return { id, name: `Device ${id}`, ip: "10.0.0.2", port: 1, online, last_seen: "2026-12-04T12:00:00Z", ...extra };
}

function state(peers: SynaptPeer[], active = true): BridgeState {
  return { active, peers, api_version: "1" };
}

test("a device going offline is a change", () => {
  assert.equal(sameBridgeState(state([peer("a", true)]), state([peer("a", false)])), false);
});

test("added, removed, renamed or reordered devices are changes", () => {
  assert.equal(sameBridgeState(state([peer("a", true)]), state([peer("a", true), peer("b", true)])), false);
  assert.equal(sameBridgeState(state([peer("a", true)]), state([peer("a", true, { name: "New" })])), false);
  assert.equal(sameBridgeState(state([peer("a", true), peer("b", true)]), state([peer("b", true), peer("a", true)])), false);
  assert.equal(sameBridgeState(state([]), state([], false)), false);
});

test("a new last-seen time or address alone is not a change", () => {
  assert.equal(
    sameBridgeState(state([peer("a", true)]), state([peer("a", true, { last_seen: "2026-12-04T12:01:00Z", ip: "10.0.0.3" })])),
    true,
  );
});
