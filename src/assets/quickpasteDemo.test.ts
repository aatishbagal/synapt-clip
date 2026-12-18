// Tests for the Quick Paste illustration helpers and assets. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  QUICK_PASTE_ALT,
  QUICK_PASTE_DESCRIPTION,
  QUICK_PASTE_STATIC_ALT,
  demoClassName,
  inlineSvg,
} from "./quickpasteDemo.ts";

const animated = readFileSync(new URL("./quickpaste/quickpaste-demo.svg", import.meta.url), "utf8");
const still = readFileSync(new URL("./quickpaste/quickpaste-demo-static.svg", import.meta.url), "utf8");

test("props map to wrapper classes", () => {
  assert.equal(demoClassName({ loop: true, paused: false, still: false }), "qp-demo");
  assert.equal(demoClassName({ loop: false, paused: false, still: false }), "qp-demo qp-once");
  assert.equal(demoClassName({ loop: true, paused: true, still: false }), "qp-demo qp-paused");
  assert.equal(demoClassName({ loop: true, paused: false, still: true }), "qp-demo qp-still");
  assert.equal(
    demoClassName({ loop: false, paused: true, still: true, className: " w-full " }),
    "qp-demo qp-once qp-paused qp-still w-full",
  );
  assert.equal(demoClassName({ loop: true, paused: false, still: false, className: "  " }), "qp-demo");
});

test("the SVG title and desc match the constants", () => {
  assert.ok(animated.includes(`<title>${QUICK_PASTE_ALT}</title>`));
  assert.ok(animated.includes(`<desc>${QUICK_PASTE_DESCRIPTION}</desc>`));
  assert.ok(still.includes(`<title>${QUICK_PASTE_STATIC_ALT}</title>`));
});

test("the inline SVG has no title, desc or image role", () => {
  const svg = inlineSvg(animated);
  assert.ok(!svg.includes("<title>"));
  assert.ok(!svg.includes("<desc>"));
  assert.ok(!svg.includes('role="img"'));
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 560" width="960" height="560" aria-hidden="true"'));
});

test("names are prefixed and nothing loads from outside", () => {
  for (const svg of [animated, still]) {
    for (const [, list] of svg.matchAll(/class="([^"]+)"/g)) {
      for (const name of (list ?? "").split(" ")) assert.match(name, /^qp-/);
    }
    for (const [, name] of svg.matchAll(/@keyframes ([\w-]+)/g)) assert.match(name ?? "", /^qp-/);
    assert.ok(!/\sid="/.test(svg), "no ids, so two copies on one page cannot clash");
    assert.ok(!/<script|href=|url\(|@import|<foreignObject|filter|mask|<image/i.test(svg));
  }
});

test("the static file is the animated one without motion", () => {
  assert.ok(!still.includes("@keyframes"));
  assert.ok(!still.includes("animation"));
  const shapes = (svg: string) => svg.slice(svg.indexOf("</style>")).replace(/qp-a /g, "");
  assert.equal(shapes(still), shapes(animated));
});
