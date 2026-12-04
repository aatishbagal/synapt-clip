import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { motion, useIsPresent, useReducedMotion } from "motion/react";
import { FADE_IN, SPRING } from "../animations";
import { QuickPasteDemo } from "./QuickPasteDemo";
import { ClipCells } from "../picker/ClipCells";
import { itemLabel, keyHint } from "../picker/design";
import type { KeyInput } from "../picker/keyboard";
import { formatGuideHotkey, isMacPlatform } from "../panel/shortcuts";
import { pasteSupportView } from "../settings/pasteSettings";
import type { PasteSupport, PickerLayout } from "../types/picker";
import { describeError } from "../utils/errors";
import {
  PRACTICE_RENEW_MS,
  loadPracticeLayout,
  loadTutorialEnv,
  setPractice,
  type TutorialBridge,
  type TutorialEnv,
} from "../tutorial/bridge";
import {
  currentStep,
  hotkeyParts,
  isPracticeStep,
  parsePracticeHotkey,
  practiceArea,
  practiceItems,
  reduce,
  startTutorial,
  type TutorialConfig,
  type TutorialEvent,
  type TutorialState,
  type TutorialStep,
} from "../tutorial/practice";
import { tauriTutorialBridge } from "../tutorial/tauriBridge";

interface QuickPasteTutorialProps {
  onClose: () => void;
  /** For tests and previews; the app uses the Tauri bridge. */
  bridge?: TutorialBridge;
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** Footer line height inside the practice box; matches `picker::window::FOOTER_HEIGHT`. */
const FOOTER_HEIGHT = 32;

/** Plain-language state of the shortcut, or null when it works. */
function shortcutNote(env: TutorialEnv): string | null {
  const status = env.status;
  if (status === null || status.registered) return null;
  return `The Quick Paste shortcut is not working right now${status.reason ? ` (${status.reason.replace(/\.$/, "")})` : ""}. You can still try it here.`;
}

/**
 * Practice Quick Paste with made-up clips, in a modal over the window that
 * opened it. Uses the real Quick Paste clip cells and keyboard model with the
 * style and count from Settings. While it is open and its window has focus,
 * the real shortcut is sent here instead of opening Quick Paste; nothing is
 * copied, pasted or saved.
 */
export function QuickPasteTutorial({ onClose, bridge: given }: QuickPasteTutorialProps) {
  const bridge = useMemo(() => given ?? tauriTutorialBridge(), [given]);
  const reduceMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const mac = isMacPlatform(navigator.userAgent);

  const [env, setEnv] = useState<TutorialEnv | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [layout, setLayout] = useState<PickerLayout | null>(null);
  const [support, setSupport] = useState<PasteSupport | null>(null);
  const [permissionAsked, setPermissionAsked] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [state, setState] = useState<TutorialState>(() => startTutorial(false));
  const stateRef = useRef(state);
  const configRef = useRef<TutorialConfig | null>(null);

  const close = useCallback(() => {
    if (isPresent) onClose();
  }, [isPresent, onClose]);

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

  // Read settings, then lay out the practice box the way Quick Paste would.
  useEffect(() => {
    let alive = true;
    loadTutorialEnv(bridge)
      .then(async (loaded) => {
        if (!alive) return;
        const needsPermission =
          loaded.support !== null && loaded.support.needs_permission && !loaded.support.permission_granted;
        const fresh = startTutorial(needsPermission);
        stateRef.current = fresh;
        setState(fresh);
        setSupport(loaded.support);
        const hotkey = loaded.settings.hotkey;
        const parsed = parsePracticeHotkey(hotkey, mac);
        configRef.current = {
          count: loaded.settings.count,
          forwardCode: parsed.code,
          shiftReverses: !parsed.shift,
          hotkey: parsed,
        };
        setEnv(loaded);
        const area = practiceArea(window.innerWidth, window.innerHeight);
        const fitted = await loadPracticeLayout(bridge, loaded.settings, area);
        if (alive) setLayout(fitted);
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
    const unlisten = bridge.onPress((held) => dispatch({ kind: "press", source: "native", held, at: performance.now() }));
    return () => {
      window.clearInterval(renew);
      setPractice(bridge, false).catch((err: unknown) => console.error("Could not end Quick Paste practice:", err));
      void unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, [bridge, dispatch]);

  // A window that hides takes the tutorial with it (Rust ends the practice).
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") close();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [close]);

  // Focus goes back to where it was when the tutorial closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => previous?.focus();
  }, []);

  const step = currentStep(state);
  useEffect(() => {
    primaryRef.current?.focus();
  }, [step, env]);

  // Keys: captured so nothing behind the tutorial reacts. While the practice
  // Quick Paste is open every key goes to it; Escape closes the tutorial only
  // when the practice is closed.
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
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
        const inside = active instanceof Node && cardRef.current.contains(active);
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
  const { modifiers, key } = hotkeyParts(formatted);
  const wayland = env?.status?.wayland === true;
  const view = support ? pasteSupportView(support, wayland) : null;
  const willPaste = env !== null && env.settings.auto_paste && (view === null || view.kind === "ok" || view.kind === "granted");
  const items = env ? practiceItems(env.settings.count) : [];
  const completed = state.completed.includes(step);
  const cardHidden = reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95 };

  const copy = env ? stepText(step, { modifiers, key, formatted, wayland, willPaste, outcome: state.outcome, completed, shiftReverses: configRef.current?.shiftReverses ?? true }) : null;
  const highlighted = state.picker ? items[state.picker.index] : undefined;
  const live =
    state.picker && highlighted ? `${itemLabel(highlighted, "")}, ${state.picker.index + 1} of ${items.length}` : "";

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
        initial={cardHidden}
        animate={{ opacity: 1, scale: 1 }}
        exit={cardHidden}
        transition={SPRING}
        className="flex flex-col gap-4 overflow-y-auto"
        style={{
          width: 600,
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
            {copy?.title ?? "Quick Paste"}
          </h2>
          <button type="button" aria-label="Close" title="Close (Esc)" onClick={close} className="icon-button">
            <X size={14} />
          </button>
        </div>

        {loadError ? (
          <p role="alert" className="error-text">
            {loadError}
          </p>
        ) : env === null || copy === null ? (
          <p className="text-[13px]" style={{ color: "var(--muted)" }}>
            Loading your Quick Paste settings...
          </p>
        ) : (
          <>
            <p className="text-[13px]" style={{ color: "var(--muted)" }}>
              Step {state.index + 1} of {state.steps.length}
            </p>

            <div className="flex flex-col gap-2">
              <p className="text-[13px]" style={{ color: "var(--text)" }}>
                {copy.body}
              </p>
              {copy.extra && (
                <p className="text-[13px]" style={{ color: "var(--muted)" }}>
                  {copy.extra}
                </p>
              )}
              {step === "intro" && shortcutNote(env) && (
                <p className="text-[13px]" style={{ color: "var(--warning)" }}>
                  {shortcutNote(env)}
                </p>
              )}
            </div>

            {step === "intro" && (
              <div className="flex justify-center">
                <div style={{ width: "100%", maxWidth: 320 }}>
                  <QuickPasteDemo decorative />
                </div>
              </div>
            )}

            {isPracticeStep(step) && layout && (
              <PracticeBox
                layout={layout}
                style={env.settings.style}
                items={items}
                state={state}
                hint={keyHint({
                  forwardCode: configRef.current?.forwardCode ?? null,
                  shiftReverses: configRef.current?.shiftReverses ?? true,
                  held: state.picker?.held ?? "released",
                  willPaste,
                  count: items.length,
                })}
                formatted={formatted}
              />
            )}

            {isPracticeStep(step) && (
              <div className="flex flex-col gap-1">
                <span id="quickpaste-practice-field-label" className="text-xs" style={{ color: "var(--muted)" }}>
                  Practice text field
                </span>
                <div
                  role="textbox"
                  aria-readonly="true"
                  aria-labelledby="quickpaste-practice-field-label"
                  className="text-[13px] truncate"
                  style={{
                    minHeight: 32,
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    backgroundColor: "var(--bg)",
                    color: state.field ? "var(--text)" : "var(--muted)",
                  }}
                >
                  {state.field || "The clip you choose appears here"}
                </div>
              </div>
            )}

            {step === "permission" && (
              <PermissionStep
                support={support}
                asked={permissionAsked}
                error={permissionError}
                onEnable={requestPermission}
              />
            )}

            <p role="status" aria-live="polite" className="text-[13px]" style={{ color: "var(--muted)", minHeight: 18 }}>
              {state.picker ? "" : (copy.done ?? "")}
              <span className="sr-only">{live}</span>
            </p>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {state.index > 0 && (
                  <button type="button" className="btn btn-ghost" onClick={() => dispatch({ kind: "back" })}>
                    Back
                  </button>
                )}
                {state.index > 0 && (
                  <button type="button" className="btn btn-ghost" onClick={() => dispatch({ kind: "restart" })}>
                    Start over
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {isPracticeStep(step) && !completed && (
                  <button
                    ref={primaryRef}
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => dispatch({ kind: "next" })}
                  >
                    Skip this step
                  </button>
                )}
                {(!isPracticeStep(step) || completed) && (
                  <button
                    ref={primaryRef}
                    type="button"
                    className="btn btn-primary"
                    onClick={() => dispatch({ kind: "next" })}
                  >
                    {step === "intro" ? "Start practice" : step === "done" ? "Done" : "Next"}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </motion.div>
    </motion.div>
  );
}

interface StepTextInput {
  modifiers: string;
  key: string;
  formatted: string;
  wayland: boolean;
  willPaste: boolean;
  outcome: TutorialState["outcome"];
  completed: boolean;
  shiftReverses: boolean;
}

interface StepText {
  title: string;
  body: string;
  extra?: string;
  /** Shown once the step is done. */
  done?: string;
}

/** The words for each step, written from the user's own shortcut. */
export function stepText(step: TutorialStep, t: StepTextInput): StepText {
  const hold = t.modifiers ? `Hold ${t.modifiers} and press ${t.key}` : `Press ${t.key}`;
  switch (step) {
    case "intro":
      return {
        title: "Quick Paste",
        body: `Quick Paste puts your recent clips one shortcut away. ${hold} to open it, press ${t.key} again to move to the next clip, and let go to paste it where you are typing.`,
        extra: `Your shortcut is ${t.formatted}. You can change it in Settings. This practice uses made-up clips, so nothing is copied or pasted.`,
      };
    case "open":
      return {
        title: "Open Quick Paste",
        body: `${hold}. Keep holding ${t.modifiers || "the keys"} afterwards.`,
        done: "Quick Paste is open.",
      };
    case "move":
      return {
        title: "Move to another clip",
        body: `Still holding ${t.modifiers || "the keys"}, press ${t.key} again to move the highlight to the next clip.`,
        extra: t.shiftReverses ? `Add Shift to move back. The arrow keys work too.` : "The arrow keys work too.",
        done: t.completed ? "The highlight moved." : undefined,
      };
    case "release": {
      const where = t.wayland
        ? "On this desktop Quick Paste only copies the clip, and you paste it yourself with Ctrl+V. Here it appears in the field so you can see which one you chose."
        : t.willPaste
          ? undefined
          : "Right now Quick Paste copies the clip instead of pasting it. It appears in the field here so you can see which one you chose.";
      return {
        title: "Choose a clip",
        body: `Let go of ${t.modifiers || "the keys"} to choose the highlighted clip. It lands in the practice text field below. If you let go early, use the arrow keys and Enter instead.`,
        extra: where,
        done: t.outcome === "chosen" ? "Chosen. In another app it would be pasted where you were typing." : undefined,
      };
    }
    case "escape":
      return {
        title: "Close without choosing",
        body: `Open Quick Paste again with ${t.formatted}, then press Escape. It closes and nothing is pasted.`,
        done: t.completed
          ? "Closed. Nothing was pasted."
          : t.outcome === "chosen"
            ? "That chose a clip. Open it again and press Escape instead."
            : undefined,
      };
    case "permission":
      return {
        title: "Let Quick Paste paste for you",
        body: "On macOS, SynaptClip needs Accessibility permission to paste into other apps. Without it, Quick Paste copies the clip and you paste it yourself.",
      };
    case "done":
      return {
        title: "You are ready",
        body: `Press ${t.formatted} in any app to use Quick Paste. You can open this practice again from Settings.`,
        extra: t.wayland ? "On this desktop the clip is copied, and you paste it with Ctrl+V." : undefined,
      };
  }
}

interface PracticeBoxProps {
  layout: PickerLayout;
  style: TutorialEnv["settings"]["style"];
  items: ReturnType<typeof practiceItems>;
  state: TutorialState;
  hint: string;
  formatted: string;
}

/** The practice Quick Paste, drawn like the real one, or the empty space it opens in. */
function PracticeBox({ layout, style, items, state, hint, formatted }: PracticeBoxProps) {
  const picker = state.picker;
  return (
    <div className="flex justify-center">
      <div
        className="flex flex-col overflow-hidden rounded-lg"
        style={{
          width: layout.width,
          height: layout.height,
          maxWidth: "100%",
          backgroundColor: "var(--bg)",
          border: "1px solid var(--border)",
        }}
      >
        {picker ? (
          <>
            <div className="flex-1 min-h-0">
              <ClipCells
                layout={layout}
                style={style}
                generation={0}
                items={items}
                selected={picker.index}
                onChoose={() => undefined}
                idPrefix="practice-clip"
                label="Practice clips"
              />
            </div>
            <div
              className="flex items-center px-3 text-xs shrink-0"
              style={{ height: FOOTER_HEIGHT, borderTop: "1px solid var(--border)", color: "var(--muted)" }}
            >
              <span className="truncate">{hint}</span>
            </div>
          </>
        ) : (
          <p className="h-full flex items-center justify-center text-[13px] px-3 text-center" style={{ color: "var(--muted)" }}>
            Press {formatted} to open Quick Paste here
          </p>
        )}
      </div>
    </div>
  );
}

interface PermissionStepProps {
  support: PasteSupport | null;
  asked: boolean;
  error: string | null;
  onEnable: () => void;
}

/** Enable asks macOS only when it is clicked. */
function PermissionStep({ support, asked, error, onEnable }: PermissionStepProps) {
  if (support?.permission_granted) {
    return (
      <p className="text-[13px]" style={{ color: "var(--text)" }}>
        Permission granted. Quick Paste can paste for you now.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px]" style={{ color: "var(--text)" }}>
          Accessibility permission
        </span>
        <button type="button" className="btn btn-secondary shrink-0" onClick={onEnable}>
          Enable
        </button>
      </div>
      <p className="text-xs" style={{ color: "var(--muted)" }}>
        {asked
          ? "System Settings is open at Accessibility. Turn on SynaptClip there, then come back."
          : "Enable opens System Settings, Privacy and Security, Accessibility. Turn on SynaptClip there."}
      </p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </div>
  );
}
