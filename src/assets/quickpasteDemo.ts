// Text and class rules for the Quick Paste illustration, kept free of React
// so they can be tested (src/assets/quickpasteDemo.test.ts). The title and
// desc in quickpaste/*.svg repeat these strings for standalone use; the test
// keeps them in step.

/** One-sentence alt text for the animated illustration. */
export const QUICK_PASTE_ALT =
  "Animation of Quick Paste: a row of recent clips opens over an app, the highlight steps from clip to clip, and the chosen clip is pasted into the app's text field.";

/** Longer description of the animated illustration. */
export const QUICK_PASTE_DESCRIPTION =
  "An app window with an empty text field is in front. The Quick Paste picker opens at the bottom centre of the screen with five recent clips in a row, the newest first and highlighted. Pressing the shortcut again moves the highlight one clip to the right, three times. Letting go of the shortcut closes the picker, and the highlighted clip's text appears in the text field. The picture then holds before it starts again.";

/** Alt text for the still frame (quickpaste-demo-static.svg). */
export const QUICK_PASTE_STATIC_ALT =
  "Quick Paste: the picker open over an app, with a row of recent clips and the fourth one highlighted.";

/** What decides the wrapper's classes. */
export interface DemoClassInput {
  /** Play forever (true) or once, holding the last frame (false). */
  loop: boolean;
  /** Stop the timeline where it is. */
  paused: boolean;
  /** Show the still frame instead of the animation. */
  still: boolean;
  className?: string;
}

/**
 * Classes for the element that wraps the inline SVG. The SVG's own style
 * block reads them: qp-once, qp-paused and qp-still.
 */
export function demoClassName({ loop, paused, still, className }: DemoClassInput): string {
  const classes = ["qp-demo"];
  if (!loop) classes.push("qp-once");
  if (paused) classes.push("qp-paused");
  if (still) classes.push("qp-still");
  if (className !== undefined && className.trim() !== "") classes.push(className.trim());
  return classes.join(" ");
}

/**
 * The SVG prepared for inline use: no title or desc (the wrapper carries the
 * accessible name, and an inline title would show as a hover tooltip) and the
 * root hidden from assistive technology instead of being a second image.
 */
export function inlineSvg(raw: string): string {
  return raw
    .replace(/<title>[\s\S]*?<\/title>\s*/, "")
    .replace(/<desc>[\s\S]*?<\/desc>\s*/, "")
    .replace(' role="img"', ' aria-hidden="true" focusable="false"');
}
