import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence } from "motion/react";
import { Select } from "./Select";
import { QuickPasteTutorial } from "./QuickPasteTutorial";
import { Row, RowLabel, Section, ToggleRow } from "./SettingsLayout";
import { describeError } from "../utils/errors";
import { RECORDING_TIMEOUT_MS, formatHotkey, readCombo } from "../settings/hotkeys";
import {
  COUNT_OPTIONS,
  ENTER_OPTIONS,
  POSITION_OPTIONS,
  SCREEN_OPTIONS,
  STYLE_OPTIONS,
  boolSetting,
  enterPasteCaption,
  hotkeyErrorMessage,
  parseScreen,
  pasteSupportView,
  type PasteSupportView,
} from "../settings/pasteSettings";
import { parseEnterAction, type EnterAction } from "../panel/enterAction";
import type {
  PasteSupport,
  PickerSettings,
  PickerStatus,
  PlacementSupport,
} from "../types/picker";

const SAVE_FALLBACK = "Could not save this setting. Try again.";

interface PasteSettingsProps {
  isMac: boolean;
}

/**
 * The Panel section (screen choice, Enter key) and the Paste picker section.
 * Every control saves on change; a failed save puts the stored value back and
 * says so under the row.
 */
export function PasteSettings({ isMac }: PasteSettingsProps) {
  const [tutorialOpen, setTutorialOpen] = useState(false);
  // WebKit does not focus a button on click, so the tutorial cannot always
  // hand focus back by itself: send it to Show tutorial when it closes.
  const tutorialButton = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<PickerSettings | null>(null);
  const [screen, setScreen] = useState<"cursor" | "primary">("cursor");
  const [enterAction, setEnterAction] = useState<EnterAction>("copy");
  const [placement, setPlacement] = useState<PlacementSupport | null>(null);
  const [status, setStatus] = useState<PickerStatus | null>(null);
  const [support, setSupport] = useState<PasteSupport | null>(null);
  const [errors, setErrors] = useState<Record<string, string | null>>({});

  const refreshStatus = useCallback(() => {
    invoke<PickerStatus>("get_paste_picker_status").then(setStatus).catch(() => setStatus(null));
  }, []);
  const refreshSupport = useCallback(() => {
    invoke<PasteSupport>("get_paste_support").then(setSupport).catch(() => setSupport(null));
  }, []);

  useEffect(() => {
    invoke<PickerSettings>("get_paste_picker_settings").then(setPicker).catch(() => setPicker(null));
    invoke<Record<string, string>>("get_settings")
      .then((s) => {
        setScreen(parseScreen(s.window_screen));
        setEnterAction(parseEnterAction(s.panel_enter_action));
      })
      .catch(() => undefined);
    invoke<PlacementSupport>("get_window_placement_support").then(setPlacement).catch(() => setPlacement(null));
    refreshStatus();
    refreshSupport();
    const unlisten = listen<PickerSettings>("settings:paste_picker_changed", (e) => setPicker(e.payload));
    // Coming back from System Settings after granting the permission.
    window.addEventListener("focus", refreshSupport);
    return () => {
      void unlisten.then((fn) => fn());
      window.removeEventListener("focus", refreshSupport);
    };
  }, [refreshStatus, refreshSupport]);

  const setError = (key: string, text: string | null) => setErrors((e) => ({ ...e, [key]: text }));

  /** Show `value` at once, save it, and put `previous` back if saving fails. */
  const save = <T,>(key: string, stored: string, value: T, previous: T, apply: (v: T) => void) => {
    apply(value);
    setError(key, null);
    invoke("set_setting", { key, value: stored }).catch((err: unknown) => {
      apply(previous);
      setError(key, describeError(err, SAVE_FALLBACK));
    });
  };

  const savePicker = <K extends keyof PickerSettings>(field: K, key: string, value: PickerSettings[K]) => {
    if (!picker) return;
    const stored = typeof value === "boolean" ? boolSetting(value) : String(value);
    save(key, stored, value, picker[field], (v) => setPicker((p) => (p ? { ...p, [field]: v } : p)));
  };

  const view: PasteSupportView | null = support ? pasteSupportView(support, status?.wayland ?? false) : null;
  const enterCaption = enterAction === "paste" && view ? enterPasteCaption(view) : null;
  const placementBlocked = placement !== null && !placement.supported;

  return (
    <>
      <Section title="Panel">
        <div className="flex items-center justify-between gap-3">
          <RowLabel
            label="Open on"
            sublabel={
              placementBlocked
                ? placement?.reason ?? "Your system decides where SynaptClip opens."
                : "Which screen the panel, the settings window and Quick Paste appear on."
            }
          />
          <Select
            label="Open on"
            value={screen}
            options={SCREEN_OPTIONS}
            disabled={placementBlocked}
            onChange={(v) => save("window_screen", v, parseScreen(v), screen, setScreen)}
          />
        </div>
        <RowError text={errors.window_screen} />

        <div className="flex items-center justify-between gap-3">
          <RowLabel label="Enter key" sublabel="Choose what Enter does with the selected clip." />
          <Select
            label="Enter key"
            value={enterAction}
            options={ENTER_OPTIONS}
            onChange={(v) => save("panel_enter_action", v, parseEnterAction(v), enterAction, setEnterAction)}
          />
        </div>
        {enterCaption && (
          <p className="text-[11px]" style={{ color: "var(--warning)" }}>
            {enterCaption}
          </p>
        )}
        <RowError text={errors.panel_enter_action} />
      </Section>

      <Section title="Quick Paste">
        <PickerHotkeyRow isMac={isMac} status={status} onChanged={refreshStatus} />

        <div className="flex items-center justify-between gap-3">
          <RowLabel label="Tutorial" sublabel="Try Quick Paste with made-up clips. Nothing is copied or pasted." />
          <button
            ref={tutorialButton}
            type="button"
            className="btn btn-secondary shrink-0"
            onClick={() => setTutorialOpen(true)}
          >
            Show tutorial
          </button>
        </div>

        {picker === null ? (
          <p className="text-xs" style={{ color: "var(--muted)" }}>
            Loading the Quick Paste settings...
          </p>
        ) : (
          <>
            <Row label="Position">
              <Select
                label="Position"
                value={picker.position}
                options={POSITION_OPTIONS}
                onChange={(v) => savePicker("position", "paste_picker_position", v as PickerSettings["position"])}
              />
            </Row>
            <RowError text={errors.paste_picker_position} />

            <Row label="Number of clips">
              <Select
                label="Number of clips"
                value={String(picker.count)}
                options={COUNT_OPTIONS}
                onChange={(v) => savePicker("count", "paste_picker_count", Number(v))}
              />
            </Row>
            <RowError text={errors.paste_picker_count} />

            <Row label="Design">
              <Select
                label="Design"
                value={picker.style}
                options={STYLE_OPTIONS}
                onChange={(v) => savePicker("style", "paste_picker_style", v as PickerSettings["style"])}
              />
            </Row>
            <RowError text={errors.paste_picker_style} />

            <ToggleRow
              label="Include pinned clips"
              sublabel="Pinned clips can appear among the recent ones."
              checked={picker.include_pinned}
              onChange={(v) => savePicker("include_pinned", "paste_picker_include_pinned", v)}
            />
            <RowError text={errors.paste_picker_include_pinned} />

            <ToggleRow
              label="Include clips received from other devices"
              sublabel="Clips sent to this device through Synapt can appear."
              checked={picker.include_received}
              onChange={(v) => savePicker("include_received", "paste_picker_include_received", v)}
            />
            <RowError text={errors.paste_picker_include_received} />

            <ToggleRow
              label="Paste automatically"
              sublabel="Paste the chosen clip into the app you were using. When off, it is only copied."
              checked={picker.auto_paste}
              onChange={(v) => savePicker("auto_paste", "paste_picker_auto_paste", v)}
            />
            <RowError text={errors.paste_picker_auto_paste} />
          </>
        )}

        {view && <PasteSupportNote view={view} onChanged={setSupport} />}
      </Section>

      <AnimatePresence>
        {tutorialOpen && (
          <QuickPasteTutorial
            key="quickpaste-tutorial"
            onClose={() => {
              setTutorialOpen(false);
              tutorialButton.current?.focus();
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function RowError({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p role="alert" className="error-text">
      {text}
    </p>
  );
}

interface PasteSupportNoteProps {
  view: PasteSupportView;
  onChanged: (support: PasteSupport) => void;
}

/** Whether automatic paste works here, with Enable when macOS needs the permission. */
function PasteSupportNote({ view, onChanged }: PasteSupportNoteProps) {
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  if (view.kind === "ok") return null;
  if (view.kind === "granted") {
    return (
      <p className="text-[11px]" style={{ color: "var(--muted)" }}>
        Permission granted
      </p>
    );
  }
  if (view.kind === "limited") {
    return (
      <p className="text-[11px]" style={{ color: "var(--muted)" }}>
        {view.text}
      </p>
    );
  }
  const enable = () => {
    setError(null);
    invoke<PasteSupport>("request_paste_permission")
      .then((support) => {
        setAsked(true);
        onChanged(support);
      })
      .catch((err: unknown) => setError(describeError(err, "Could not open System Settings. Try again.")));
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs" style={{ color: "var(--warning)" }}>
          Automatic paste needs Accessibility permission
        </span>
        <button type="button" className="btn btn-secondary shrink-0" onClick={enable}>
          Enable
        </button>
      </div>
      <p className="text-[11px]" style={{ color: "var(--muted)" }}>
        {asked
          ? "System Settings is open at Accessibility. Turn on SynaptClip there, then come back."
          : "Enable opens System Settings, Privacy and Security, Accessibility. Turn on SynaptClip there. Until then clips are only copied."}
      </p>
      <RowError text={error} />
    </div>
  );
}

interface PickerHotkeyRowProps {
  isMac: boolean;
  status: PickerStatus | null;
  onChanged: () => void;
}

/**
 * The paste picker shortcut. Works like the panel's recorder: focusing it
 * pauses both global shortcuts so the current one can be recorded, Escape
 * cancels, and the old shortcut stays if the new one is refused.
 */
function PickerHotkeyRow({ isMac, status, onChanged }: PickerHotkeyRowProps) {
  const [recording, setRecording] = useState(false);
  const [preview, setPreview] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const feedbackTimer = useRef<number | null>(null);
  const hotkey = status?.hotkey ?? null;

  useEffect(
    () => () => {
      if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current);
    },
    [],
  );

  const showFeedback = (text: string, ok: boolean) => {
    setFeedback({ text, ok });
    if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current);
    // A refusal stays until the next try; a success goes after a moment.
    if (ok) feedbackTimer.current = window.setTimeout(() => setFeedback(null), 2000);
  };

  const start = () => {
    setRecording(true);
    setPreview("");
    invoke("pause_hotkey").catch(() => {
      // Recording still works for combinations other than the current ones.
    });
  };

  const stop = useCallback(() => {
    setRecording(false);
    setPreview("");
    invoke("resume_hotkey").then(onChanged).catch(onChanged);
  }, [onChanged]);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setTimeout(stop, RECORDING_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [recording, stop]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    const step = readCombo(e, isMac);
    if (step.kind === "cancel") {
      stop();
      return;
    }
    if (step.kind === "preview") {
      setPreview(step.text);
      return;
    }
    setRecording(false);
    setPreview("");
    // A saved shortcut is registered by the backend, which also puts the
    // panel shortcut back; on a refusal the stored ones are restored.
    invoke("set_paste_picker_hotkey", { hotkey: step.combo })
      .then(() => {
        showFeedback("Shortcut updated", true);
        onChanged();
      })
      .catch((err: unknown) => {
        showFeedback(hotkeyErrorMessage(err, isMac), false);
        invoke("resume_hotkey").then(onChanged).catch(onChanged);
      });
  };

  if (status?.wayland) {
    return (
      <div className="flex flex-col gap-1">
        <Row label="Shortcut">
          <span className="text-xs" style={{ color: "var(--text)" }}>
            {hotkey ?? "Not set"}
          </span>
        </Row>
        <p className="text-[11px]" style={{ color: "var(--muted)" }}>
          Your desktop manages this shortcut. Change it in your desktop's keyboard shortcut settings.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <RowLabel label="Shortcut" sublabel="Opens Quick Paste. Press it again to move to the next clip." />
        <input
          type="text"
          readOnly
          value={recording ? preview || "Press a key combination..." : hotkey ? formatHotkey(hotkey, isMac) : ""}
          disabled={status === null}
          onFocus={start}
          onBlur={() => {
            if (recording) stop();
          }}
          onKeyDown={onKeyDown}
          aria-label="Quick Paste shortcut. Focus and press a key combination to change it. Escape cancels."
          className="input shrink-0"
          style={{ borderColor: recording ? "var(--accent)" : undefined, width: 200 }}
        />
      </div>
      {feedback && (
        <p
          role={feedback.ok ? "status" : "alert"}
          className="text-xs"
          style={{ color: feedback.ok ? "var(--success)" : "var(--danger)" }}
        >
          {feedback.text}
        </p>
      )}
      {status && !status.registered && (
        <p className="text-[11px]" style={{ color: "var(--warning)" }}>
          {(status.reason ?? "The shortcut is not active").replace(/\.$/, "")}. Try a different combination.
        </p>
      )}
    </div>
  );
}
