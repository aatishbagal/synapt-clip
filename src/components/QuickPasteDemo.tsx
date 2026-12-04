// The animated Quick Paste illustration, inline so it reads the app's colour
// tokens and follows the theme chosen in Settings rather than the system one.
// All motion is CSS inside the SVG; this component only sets the classes that
// pause it, play it once or show the still frame.
import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import rawSvg from "../assets/quickpaste/quickpaste-demo.svg?raw";
import { QUICK_PASTE_ALT, demoClassName, inlineSvg } from "../assets/quickpasteDemo";

const SVG = inlineSvg(rawSvg);

export interface QuickPasteDemoProps {
  /** Play forever (default) or once, stopping on the last frame. */
  loop?: boolean;
  /** Stop the animation where it is. */
  paused?: boolean;
  className?: string;
  /** Accessible name, instead of the default alt text. */
  label?: string;
  /** The host already describes the picture (a caption): hide it from assistive technology. */
  decorative?: boolean;
}

/** True while the document is visible and `el` is at least partly on screen. */
function useOnScreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(false);
  const [docVisible, setDocVisible] = useState(() => document.visibilityState !== "hidden");

  useEffect(() => {
    const onChange = () => setDocVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setInView(entry.isIntersecting);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return inView && docVisible;
}

export function QuickPasteDemo({
  loop = true,
  paused = false,
  className,
  label,
  decorative = false,
}: QuickPasteDemoProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  // Same source as the app's other motion; the SVG's own media query agrees.
  const still = useReducedMotion() === true;

  return (
    <div
      ref={ref}
      className={demoClassName({ loop, paused: paused || !onScreen, still, className })}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : (label ?? QUICK_PASTE_ALT)}
      aria-hidden={decorative ? true : undefined}
      dangerouslySetInnerHTML={{ __html: SVG }}
    />
  );
}
