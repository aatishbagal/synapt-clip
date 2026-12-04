import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { FADE_IN, SPRING } from "../animations";
import type { KeyInput } from "../picker/keyboard";
import { formatGuideHotkey, isMacPlatform } from "../panel/shortcuts";
import { pasteSupportView } from "../settings/pasteSettings";
import type { PasteSupport } from "../types/picker";
import { describeError } from "../utils/errors";
import {
  PRACTICE_RENEW_MS,
  loadTutorialEnv,
  setPractice,
  setStrip,
  type TutorialBridge,
  type TutorialEnv,
} from "../tutorial/bridge";
import { lessonLine, passedAnnouncement, passedLabel } from "../tutorial/lessonText";
import {
  LESSONS,
  currentLesson,
  escapeCap,
  hotkeyParts,
  parsePracticeHotkey,
  reduce,
  shortcutCaps,
  startTutorial,
  type KeyCap,
  type Lesson,
  type PracticeHotkey,
  type TutorialConfig,
  type TutorialEvent,
  type TutorialState,
} from "../tutorial/practice";
import { tauriTutorialBridge } from "../tutorial/tauriBridge";

interface QuickPasteTutorialProps {
  onClose: () => void;
  /** For tests and previews; the app uses the Tauri bridge. */
  bridge?: TutorialBridge;
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** How long the tick stays before the next lesson's keys. */
const TICK_MS = 900;
/** How long the finished screen stays before the tutorial closes by itself. */
const DONE_CLOSE_MS = 2500;
/** How long the main key lights for a press the page itself did not see. */
const FLASH_MS = 180;

/** Plain-language state of the shortcut, or null when it works. */
function shortcutNote(env: TutorialEnv): string | null {
  const status = env.status;
  if (status === null || status.registered) return null;
  return `The Quick Paste shortcut is not working right now${status.reason ? ` (${status.reason.replace(/\.$/, "")})` : ""}. You can still try it here.`;
}

/** The keys held down right now, as KeyCap ids, after one key event. */
function keysDown(previous: ReadonlySet<string>, e: KeyboardEvent, hotkey: PracticeHotkey | null): ReadonlySet<string> {
  const next = new Set(previous);
  const down = e.type === "keydown";
  if (e.key === "Escape") {
    if (down) next.add("Escape");
    else next.delete("Escape");
  }
  if (hotkey?.code && e.code === hotkey.code) {
    if (down) next.add(hotkey.code);
    else next.delete(hotkey.code);
  }
  // Modifiers follow the event's own flags, so a missed key-up cannot leave one lit.
  const flags: [string, boolean][] = [
    ["Control", e.ctrlKey],
    ["Alt", e.altKey],
    ["Meta", e.metaKey],
    ["Shift", e.shiftKey],
  ];
  for (const [id, on] of flags) {
    if (on) next.add(id);
    else next.delete(id);
  }
  const same = next.size === previous.size && [...next].every((id) => previous.has(id));
  return same ? previous : next;
}

/**
 * Learn Quick Paste in four short lessons with made-up clips: open it, move
 * the highlight, choose, and close without choosing. The practice Quick Paste
 * appears where Quick Paste opens (a display-only window the app shows); this
 * card shows the shortcut's keys, lights each one while it is held, and ticks
 * each lesson off. While it is open and its window has focus, the real
 * shortcut is sent here instead of opening Quick Paste; nothing is copied,
 * pasted or saved.
 */
export function QuickPasteTutorial({ onClose, bridge: given }: QuickPasteTutorialProps) {
  const bridge = useMemo(() => given ?? tauriTutorialBridge(), [given]);
  const reduceMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const cardRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const mac = isMacPlatform(navigator.userAgent);

  const [env, setEnv] = useState<TutorialEnv | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [support, setSupport] = useState<PasteSupport | null>(null);
  const [permissionAsked, setPermissionAsked] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [state, setState] = useState<TutorialState>(startTutorial);
  const [down, setDown] = useState<ReadonlySet<string>>(() => new Set());
  const [tick, setTick] = useState<{ lesson: Lesson; pass: number } | null>(null);
  const [live, setLive] = useState("");
  const stateRef = useRef(state);
  const configRef = useRef<TutorialConfig | null>(null);

  // `close` and `dispatch` keep one identity for the tutorial's lifetime, so the
  // practice below is started once, not stopped and restarted on every render
  // of the window behind it (which passes a new `onClose` each time).
  const closeRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    closeRef.current = () => {
      if (isPresent) onClose();
    };
  }, [isPresent, onClose]);
  const close = useCallback(() => closeRef.current(), []);

  const dispatch = useCallback(
    (event: TutorialEvent) => {
      const config = configRef.current;
      if (!config) return;
      const result = reduce(stateRef.current, event, config);
      stateRef.current = result.state;
      setState(result.state);
      if (result.effect === "close") close();
    },
    [close],
  );

  // Read the shortcut, count and paste support once.
  useEffect(() => {
    let alive = true;
    loadTutorialEnv(bridge)
      .then((loaded) => {
        if (!alive) return;
        const parsed = parsePracticeHotkey(loaded.settings.hotkey, mac);
        configRef.current = {
          count: loaded.settings.count,
          forwardCode: parsed.code,
          shiftReverses: !parsed.shift,
          hotkey: parsed,
        };
        setSupport(loaded.support);
        setEnv(loaded);
      })
      .catch((err: unknown) => {
        if (alive) setLoadError(describeError(err, "Could not load your Quick Paste settings. Close this and try again."));
      });
    return () => {
      alive = false;
    };
  }, [bridge, mac]);

  // Practice: the real shortcut comes here while this is open. Renewed every
  // minute; the app ends it on its own if that stops.
  useEffect(() => {
    const start = () => {
      setPractice(bridge, true).catch((err: unknown) => console.error("Could not start Quick Paste practice:", err));
    };
    start();
    const renew = window.setInterval(start, PRACTICE_RENEW_MS);
    const unlisten = bridge.onPress((held) => {
      dispatch({ kind: "press", source: "native", held, at: performance.now() });
      // The page does not see the main key of a live shortcut, so light it here.
      const code = configRef.current?.hotkey?.code;
      if (code) {
        setDown((prev) => new Set(prev).add(code));
        window.setTimeout(() => {
          setDown((prev) => {
            const next = new Set(prev);
            next.delete(code);
            return next;
          });
        }, FLASH_MS);
      }
    });
    return () => {
      window.clearInterval(renew);
      setPractice(bridge, false).catch((err: unknown) => console.error("Could not end Quick Paste practice:", err));
      void unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, [bridge, dispatch]);

  // The practice Quick Paste on screen follows the practice state: shown with
  // the highlight while it is open, hidden when it closes or this unmounts.
  const selected = state.picker?.index ?? null;
  useEffect(() => {
    if (env === null) return;
    const theme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    setStrip(bridge, selected, theme).catch((err: unknown) => console.error("Could not show the practice:", err));
  }, [bridge, env, selected]);
  useEffect(
    () => () => {
      setStrip(bridge, null, "dark").catch(() => undefined);
    },
    [bridge],
  );

  // A tick for each lesson passed, then the next lesson's keys.
  useEffect(() => {
    const lesson = state.lastPassed;
    if (state.passes === 0 || lesson === null) return;
    setTick({ lesson, pass: state.passes });
    setLive(passedAnnouncement(lesson));
    const timer = window.setTimeout(() => setTick(null), TICK_MS);
    return () => window.clearTimeout(timer);
  }, [state.passes, state.lastPassed]);

  // A window that hides takes the tutorial with it (Rust ends the practice).
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") close();
    };
    const onBlur = () => setDown(new Set());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
    };
  }, [close]);

  // Focus goes to the card (so a stray Enter presses nothing) and back to
  // where it was when the tutorial closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cardRef.current?.focus();
    return () => {
      if (previous && previous !== document.body && previous.isConnected) previous.focus();
    };
  }, []);

  // Keys: captured so nothing behind the tutorial reacts. While the practice
  // Quick Paste is open every key goes to it; otherwise Escape and the
  // shortcut do, and Tab stays inside the card.
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      setDown((prev) => keysDown(prev, e, configRef.current?.hotkey ?? null));
      const input: KeyInput = {
        type: e.type === "keyup" ? "keyup" : "keydown",
        key: e.key,
        code: e.code,
        repeat: e.repeat,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      };
      const practiceOpen = stateRef.current.picker !== null;
      if (practiceOpen) {
        e.preventDefault();
        e.stopPropagation();
        dispatch({ kind: "key", input, at: performance.now() });
        return;
      }
      const config = configRef.current;
      const isShortcut = config !== null && e.type === "keydown" && config.hotkey !== null && e.code === config.hotkey.code && (e.ctrlKey || e.altKey || e.metaKey);
      if (e.key === "Escape" || isShortcut) {
        e.preventDefault();
        e.stopPropagation();
        dispatch({ kind: "key", input, at: performance.now() });
        return;
      }
      if (e.type === "keydown" && e.key === "Tab" && cardRef.current) {
        const focusable = Array.from(cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) return;
        const active = document.activeElement;
        const inside = active instanceof Node && cardRef.current.contains(active) && active !== cardRef.current;
        if (e.shiftKey && (active === first || !inside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !inside)) {
          e.preventDefault();
          first.focus();
        }
      }
      e.stopPropagation();
    };
    document.addEventListener("keydown", handle, true);
    document.addEventListener("keyup", handle, true);
    return () => {
      document.removeEventListener("keydown", handle, true);
      document.removeEventListener("keyup", handle, true);
    };
  }, [dispatch]);

  const lesson = currentLesson(state);
  const finished = lesson === null && tick === null;
  const wayland = env?.status?.wayland === true;
  const needsPermission = support !== null && pasteSupportView(support, wayland).kind === "needs_permission";

  // The finished screen closes by itself, unless it is asking for permission.
  useEffect(() => {
    if (!finished) return;
    setLive("You're set.");
    doneRef.current?.focus();
    if (needsPermission) return;
    const timer = window.setTimeout(close, DONE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [finished, needsPermission, close]);

  const requestPermission = () => {
    setPermissionError(null);
    bridge
      .call<PasteSupport>("request_paste_permission")
      .then((next) => {
        setPermissionAsked(true);
        setSupport(next);
      })
      .catch((err: unknown) => setPermissionError(describeError(err, "Could not open System Settings. Try again.")));
  };

  const formatted = env ? formatGuideHotkey(env.settings.hotkey, mac) : "";
  const parts = hotkeyParts(formatted);
  const hotkey = configRef.current?.hotkey ?? null;
  const caps = hotkey ? shortcutCaps(hotkey, mac) : [];
  const sticky = state.picker?.held === "released";
  const cardHidden = reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95 };
  const tickHidden = reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 };
  const note = env ? shortcutNote(env) : null;

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-labelledby="quickpaste-tutorial-title"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={FADE_IN.transition}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className="fixed inset-0 flex items-center justify-center"
      style={{ zIndex: 2000, backgroundColor: "var(--backdrop)", padding: 16 }}
    >
      <motion.div
        ref={cardRef}
        tabIndex={-1}
        initial={cardHidden}
        animate={{ opacity: 1, scale: 1 }}
        exit={cardHidden}
        transition={SPRING}
        className="flex flex-col gap-4 overflow-y-auto outline-none"
        style={{
          width: 440,
          maxWidth: "100%",
          maxHeight: "100%",
          backgroundColor: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: 8,
          padding: 24,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="quickpaste-tutorial-title" className="text-sm font-medium" style={{ color: "var(--text)" }}>
            Quick Paste
          </h2>
          <div className="flex items-center gap-2">
            {lesson !== null && (
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {state.lesson + 1} of {LESSONS.length}
              </span>
            )}
            <button type="button" aria-label="Close" title="Close" onClick={close} className="icon-button">
              <X size={14} />
            </button>
          </div>
        </div>

        {loadError ? (
          <p role="alert" className="error-text">
            {loadError}
          </p>
        ) : env === null ? (
          <p className="text-[13px]" style={{ color: "var(--muted)" }}>
            Loading your Quick Paste settings...
          </p>
        ) : finished ? (
          <div className="flex flex-col items-center gap-4">
            <BigTick hidden={tickHidden} />
            <div className="flex flex-col items-center gap-2 text-center">
              <p className="text-sm font-medium" style={{ color: "var(--text)" }}>
                You're set
              </p>
              <p className="text-[13px]" style={{ color: "var(--muted)" }}>
                Press {formatted} in any app.
              </p>
              {wayland && (
                <p className="text-[13px]" style={{ color: "var(--muted)" }}>
                  On this desktop Quick Paste copies the clip, and you paste it with Ctrl+V.
                </p>
              )}
            </div>
            {needsPermission && (
              <PermissionLine
                support={support}
                asked={permissionAsked}
                error={permissionError}
                onEnable={requestPermission}
              />
            )}
            <button ref={doneRef} type="button" className="btn btn-primary self-end" onClick={close}>
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center justify-center gap-2" style={{ minHeight: 96 }}>
              <AnimatePresence mode="wait" initial={false}>
                {tick ? (
                  <motion.div
                    key={`tick-${tick.pass}`}
                    className="flex flex-col items-center gap-2"
                    initial={tickHidden}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0 }}
                    transition={SPRING}
                  >
                    <Check size={56} strokeWidth={2.5} aria-hidden="true" style={{ color: "var(--success)" }} />
                    <span className="text-[13px]" style={{ color: "var(--muted)" }}>
                      {passedLabel(tick.lesson)}
                    </span>
                  </motion.div>
                ) : lesson !== null ? (
                  <motion.div
                    key={`keys-${lesson}`}
                    className="flex items-center gap-2"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={FADE_IN.transition}
                    aria-hidden="true"
                  >
                    <KeyRow caps={caps} down={down} reduceMotion={reduceMotion === true} />
                    {lesson === "close" && (
                      <>
                        <span className="text-xs px-2" style={{ color: "var(--muted)" }}>
                          then
                        </span>
                        <KeyCapView cap={escapeCap(mac)} down={down.has("Escape")} reduceMotion={reduceMotion === true} />
                      </>
                    )}
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>

            <p className="text-sm text-center" style={{ color: "var(--text)", minHeight: 20 }}>
              {lesson !== null && !tick ? lessonLine(lesson, { modifiers: parts.modifiers, key: parts.key, sticky }) : ""}
            </p>
            {note && (
              <p className="text-xs text-center" style={{ color: "var(--warning)" }}>
                {note}
              </p>
            )}

            <div className="flex justify-end">
              <button type="button" className="btn btn-ghost" onClick={() => dispatch({ kind: "skip" })}>
                Skip
              </button>
            </div>
          </>
        )}
        <p role="status" aria-live="polite" className="sr-only">
          {live}
        </p>
      </motion.div>
    </motion.div>
  );
}

function BigTick({ hidden }: { hidden: { opacity: number; scale?: number } }) {
  return (
    <motion.div initial={hidden} animate={{ opacity: 1, scale: 1 }} transition={SPRING}>
      <Check size={56} strokeWidth={2.5} aria-hidden="true" style={{ color: "var(--success)" }} />
    </motion.div>
  );
}

function KeyRow({ caps, down, reduceMotion }: { caps: KeyCap[]; down: ReadonlySet<string>; reduceMotion: boolean }) {
  return (
    <div className="flex items-center gap-2">
      {caps.map((cap, i) => (
        <div key={cap.id} className="flex items-center gap-2">
          {i > 0 && (
            <span className="text-xs" style={{ color: "var(--muted)" }}>
              +
            </span>
          )}
          <KeyCapView cap={cap} down={down.has(cap.id)} reduceMotion={reduceMotion} />
        </div>
      ))}
    </div>
  );
}

/** One key. Held down: the pressed style (accent border on the hover surface), pushed in a pixel. */
function KeyCapView({ cap, down, reduceMotion }: { cap: KeyCap; down: boolean; reduceMotion: boolean }) {
  const wide = cap.glyph !== undefined || cap.label.length > 1;
  return (
    <div
      className="flex flex-col font-mono"
      style={{
        minWidth: wide ? 80 : 56,
        height: 56,
        padding: 8,
        borderRadius: 8,
        border: `1px solid ${down ? "var(--accent)" : "var(--border)"}`,
        backgroundColor: down ? "var(--surface-hover)" : "var(--bg)",
        color: down ? "var(--text)" : "var(--muted)",
        transform: down && !reduceMotion ? "translateY(1px)" : "none",
        alignItems: wide ? "flex-start" : "center",
        justifyContent: wide ? "space-between" : "center",
        fontSize: wide ? 12 : 18,
      }}
    >
      {cap.glyph && <span style={{ alignSelf: "flex-end", fontSize: 14, lineHeight: 1 }}>{cap.glyph}</span>}
      <span style={{ lineHeight: 1 }}>{cap.label}</span>
    </div>
  );
}

interface PermissionLineProps {
  support: PasteSupport | null;
  asked: boolean;
  error: string | null;
  onEnable: () => void;
}

/** One line and Enable, which asks macOS only when it is clicked. */
function PermissionLine({ support, asked, error, onEnable }: PermissionLineProps) {
  if (support?.permission_granted) {
    return (
      <p className="text-[13px] text-center" style={{ color: "var(--text)" }}>
        Permission granted. Quick Paste can paste for you now.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 w-full">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px]" style={{ color: "var(--text)" }}>
          {asked ? "Turn on SynaptClip in Accessibility, then come back." : "To paste for you, Quick Paste needs Accessibility."}
        </span>
        <button type="button" className="btn btn-secondary shrink-0" onClick={onEnable}>
          Enable
        </button>
      </div>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </div>
  );
}
