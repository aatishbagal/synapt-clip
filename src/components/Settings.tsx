import { useCoreUpdate } from '../hooks/useCoreUpdate';
import { CoreUpdateNotice } from './CoreUpdateNotice';
import { useHotkeyInfo } from "../hooks/useHotkeyInfo";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { X } from "lucide-react";
import { Select } from "./Select";
import { InlineConfirm } from "./InlineConfirm";
import { ExperimentalSettings } from "./ExperimentalSettings";
import { EXPERIMENTAL_UI_AVAILABLE } from "../experimental";
import { WhatsNewModal, type WhatsNewEntry } from "./WhatsNewModal";
import { AnimatePresence } from "motion/react";
import type { Category } from "../types/clip";
import { UnderlineLoader } from "./UnderlineLoader";
import { describeError } from "../utils/errors";
import { type UpdateInfo, type UpdateStatus, updateCheckError, updateInstallError } from "../utils/updates";

interface SettingsProps {
  onClose: () => void;
}

interface PlatformInfo {
  backend: string;
  session_type: string;
  gch_installed: boolean;
  os: string;
}

interface BackendStatusInfo {
  backend: string;
  session: string;
  detail: string;
}

type Theme = "dark" | "light" | "system";

/// Where the Updates section's check has got to.
type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "none" }
  | { kind: "installing" }
  | { kind: "error"; message: string };

/// One-line status shown beside the update button.
function updateStatusLabel(state: UpdateState): string {
  switch (state.kind) {
    case "idle":
      return "Updates not checked yet";
    case "checking":
      return "Checking for updates...";
    case "none":
      return "Up to date";
    case "available":
      return `Version ${state.info.version} available`;
    case "installing":
      return "Downloading, SynaptClip will restart when it finishes";
    case "error":
      return state.message;
  }
}

/// The Updates section's starting state, from the cached check.
function stateFromStatus(status: UpdateStatus): UpdateState {
  // A failed check keeps an update found earlier, so offer it.
  if (status.found) return { kind: "available", info: status.found };
  switch (status.outcome?.kind) {
    case "up_to_date":
      return { kind: "none" };
    case "failed":
      return { kind: "error", message: updateCheckError() };
    default:
      return { kind: "idle" };
  }
}

const HISTORY_LIMITS: { value: string; label: string }[] = [
  { value: "50", label: "50" },
  { value: "100", label: "100" },
  { value: "500", label: "500" },
  { value: "1000", label: "1000" },
  { value: "0", label: "Unlimited" },
];

const EXPIRY_OPTIONS: { value: string; label: string }[] = [
  { value: "0", label: "Off" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

// KeyboardEvent.code values, unlike event.key, are unaffected by which
// modifiers are held. This matters on macOS, where holding Option rewrites
// event.key: Option+V reports "\u221a" rather than "V", so a recorder that reads
// event.key stores a combination the OS can never register.
/// How long the recorder stays open with no key pressed before it gives the
/// global hotkey back. The hotkey does nothing while recording, so this bounds
/// how long an abandoned recorder can leave it inert.
const RECORDING_TIMEOUT_MS = 15000;

/// What each built-in category matches, shown under its toggle.
const SYSTEM_CATEGORY_HINTS: Record<string, string> = {
  Links: "URLs starting with http:// or https://",
  Code: "Multi-line text that looks like source code",
  Email: "Email addresses",
  Phone: "Phone numbers in common formats",
  "File Path": "Absolute, ~/ and ./ file paths",
  Color: "Hex colors such as #1a2b3c",
};

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "CapsLock",
  "NumLock",
  "ScrollLock",
]);

const NAMED_KEY_CODES = new Set([
  "Space",
  "Escape",
  "Enter",
  "Tab",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Minus",
  "Equal",
  "Comma",
  "Period",
  "Slash",
  "Backslash",
  "Semicolon",
  "Quote",
  "Backquote",
  "BracketLeft",
  "BracketRight",
]);

// Translate a KeyboardEvent.code into a key name the Tauri global shortcut
// parser accepts. Returns null for codes that cannot terminate a combination.
function codeToShortcutKey(code: string): string | null {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Arrow")) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  if (code.startsWith("Numpad")) return code;
  if (NAMED_KEY_CODES.has(code)) return code;
  return null;
}

// Stored combinations use the plugin's names (Ctrl, Alt, Shift, Super). macOS
// users expect to read them back as the glyph-free names Apple uses.
function formatHotkey(combo: string, isMac: boolean): string {
  return combo
    .split("+")
    .map((part) => {
      const token = part.trim();
      if (!isMac) return token;
      if (token === "Super") return "Cmd";
      if (token === "Alt") return "Option";
      if (token === "Ctrl") return "Control";
      return token;
    })
    .join(" + ");
}

function parseExcluded(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === "string");
    }
  } catch {
    // ignore parse failure, return empty
  }
  return [];
}

export function Settings({ onClose }: SettingsProps) {
  const [historyLimit, setHistoryLimit] = useState("500");
  const [expiryDays, setExpiryDays] = useState("0");
  const [theme, setTheme] = useState<Theme>("dark");
  const [hotkey, setHotkey] = useState("Super+Shift+V");
  const shortcut = useHotkeyInfo();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [excludedInput, setExcludedInput] = useState("");
  const [platform, setPlatform] = useState<PlatformInfo | null>(null);

  // --- Categories ---
  const [categories, setCategories] = useState<Category[]>([]);
  const [systemNames, setSystemNames] = useState<string[]>([]);
  const [categoryEnabled, setCategoryEnabled] = useState<Record<string, boolean>>({});
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<string | null>(null);
  // A setting that fails to save is reported at the top of Settings rather
  // than only in the console, so the user knows the change did not stick.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [hotkeyPreview, setHotkeyPreview] = useState("");
  const [hotkeyActive, setHotkeyActive] = useState(true);
  const [hotkeyFeedback, setHotkeyFeedback] = useState<{ msg: string; ok: boolean } | null>(null);
  const hotkeyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [backendStatus, setBackendStatus] = useState<BackendStatusInfo | null>(null);
  const [logPath, setLogPath] = useState<string>("");
  // Null until a crash has actually been recorded, so the row stays hidden on
  // a healthy install.
  const [crashLogPath, setCrashLogPath] = useState<string | null>(null);
  const [crashReports, setCrashReports] = useState(true);
  const [releaseNotes, setReleaseNotes] = useState<WhatsNewEntry | null>(null);

  const coreUpdate = useCoreUpdate();
  const checkCoreUpdate = coreUpdate.check;
  const [appVersion, setAppVersion] = useState("");
  const [updateState, setUpdateState] = useState<UpdateState>({ kind: "idle" });
  const [autoUpdate, setAutoUpdate] = useState(true);

  const updateBusy =
    coreUpdate.checking || updateState.kind === "checking" || updateState.kind === "installing";
  const updateTone =
    updateState.kind === "available"
      ? "var(--text)"
      : updateState.kind === "error"
        ? "var(--danger)"
        : "var(--muted)";

  const checkForUpdate = useCallback(async () => {
    setUpdateState({ kind: "checking" });
    const coreCheck = checkCoreUpdate();
    try {
      const info = await invoke<UpdateInfo | null>("check_for_update");
      setUpdateState(info ? { kind: "available", info } : { kind: "none" });
    } catch (e) {
      setUpdateState({ kind: "error", message: updateCheckError(e) });
    } finally {
      await coreCheck;
    }
  }, [checkCoreUpdate]);

  const toggleAutoUpdate = (enabled: boolean) => {
    setAutoUpdate(enabled);
    invoke("set_setting", {
      key: "auto_update_check",
      value: String(enabled),
    }).catch((err) => {
      setAutoUpdate(!enabled);
      setSaveError(describeError(err, "Could not save that setting. Try again."));
    });
  };

  const showReleaseNotes = () => {
    invoke<WhatsNewEntry[]>("get_whats_new")
      .then((versions) => setReleaseNotes(versions[0] ?? null))
      .catch((err) => setSaveError(describeError(err, "Could not load the release notes.")));
  };

  const openChangelog = () => {
    invoke("open_changelog").catch((err) =>
      setSaveError(describeError(err, "Could not open the changelog in your browser.")),
    );
  };

  const toggleCrashReports = (enabled: boolean) => {
    setCrashReports(enabled);
    invoke("set_setting", {
      key: "crash_reports_enabled",
      value: String(enabled),
    }).catch((err) => {
      setCrashReports(!enabled);
      setSaveError(describeError(err, "Could not save that setting. Try again."));
    });
  };

  const installUpdate = useCallback(async () => {
    setUpdateState({ kind: "installing" });
    try {
      // Succeeds by restarting into the new version, so nothing follows it.
      await invoke("install_update");
    } catch (e) {
      setUpdateState({ kind: "error", message: updateInstallError(e) });
    }
  }, []);

  useEffect(() => {
    invoke<Record<string, string>>("get_settings")
      .then((s) => {
        setHistoryLimit(s.history_limit ?? "500");
        setExpiryDays(s.expiry_days ?? "0");
        setTheme(((s.theme as Theme) ?? "dark"));
        setHotkey(s.hotkey ?? "Super+Shift+V");
        setExcluded(parseExcluded(s.excluded_apps));
        setCrashReports(s.crash_reports_enabled !== "false");
        const auto = s.auto_update_check !== "false";
        setAutoUpdate(auto);
        // Show the cached result without a network call. Check only when
        // there is no recent result and automatic checks are on; the button
        // always checks.
        invoke<UpdateStatus>("get_update_status")
          .catch(() => null)
          .then((cached) => {
            if (cached) setUpdateState(stateFromStatus(cached));
            if (auto && (!cached || cached.stale)) void checkForUpdate();
          });
      })
      .catch((err) =>
        setSaveError(describeError(err, "Could not load your settings. The values shown are defaults.")),
      );

    invoke<string>("get_app_version")
      .then(setAppVersion)
      .catch(() => setAppVersion(""));

    invoke<PlatformInfo>("get_platform_info")
      .then(setPlatform)
      .catch((err) => console.error("Failed to load platform info:", err));

    invoke<boolean>("get_autostart")
      .then(setAutostart)
      .catch(() => setAutostart(false));

    invoke<BackendStatusInfo>("get_backend_status")
      .then(setBackendStatus)
      .catch((err) => console.error("Failed to load backend status:", err));

    invoke<string>("get_log_path")
      .then(setLogPath)
      .catch(() => {});

    invoke<string | null>("get_crash_log_path")
      .then(setCrashLogPath)
      .catch(() => setCrashLogPath(null));

    invoke<boolean>("get_hotkey_status")
      .then(setHotkeyActive)
      .catch(() => setHotkeyActive(true));
  }, []);

  // The startup check runs in the background, so surface its result if Settings
  // happens to be open when it lands.
  useEffect(() => {
    const unlisten = listen<UpdateInfo>("update-available", (event) => {
      setUpdateState({ kind: "available", info: event.payload });
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, []);

  const refreshHotkeyStatus = useCallback(() => {
    invoke<boolean>("get_hotkey_status")
      .then(setHotkeyActive)
      .catch(() => setHotkeyActive(true));
  }, []);

  const persist = useCallback((key: string, value: string) => {
    setSaveError(null);
    invoke("set_setting", { key, value }).catch((err) =>
      setSaveError(describeError(err, "Could not save that setting. Try again.")),
    );
  }, []);

  const handleHistoryLimit = (v: string) => {
    setHistoryLimit(v);
    persist("history_limit", v);
  };

  const handleExpiryDays = (v: string) => {
    setExpiryDays(v);
    persist("expiry_days", v);
  };

  const handleTheme = (v: Theme) => {
    setTheme(v);
    persist("theme", v);
  };

  const handleAddExcluded = () => {
    const trimmed = excludedInput.trim();
    if (!trimmed || excluded.includes(trimmed)) return;
    const next = [...excluded, trimmed];
    setExcluded(next);
    setExcludedInput("");
    persist("excluded_apps", JSON.stringify(next));
  };

  const handleRemoveExcluded = (app: string) => {
    const next = excluded.filter((a) => a !== app);
    setExcluded(next);
    persist("excluded_apps", JSON.stringify(next));
  };

  const isMac = platform?.os === "macos";

  const showHotkeyFeedback = (msg: string, ok: boolean) => {
    setHotkeyFeedback({ msg, ok });
    if (hotkeyFeedbackTimer.current) clearTimeout(hotkeyFeedbackTimer.current);
    hotkeyFeedbackTimer.current = setTimeout(() => setHotkeyFeedback(null), 2000);
  };

  const reloadCategories = useCallback(async () => {
    const rows = await invoke<Category[]>("get_categories").catch(() => []);
    setCategories(rows);

    const names = await invoke<string[]>("get_system_categories").catch(() => []);
    setSystemNames(names);

    const flags: Record<string, boolean> = {};
    for (const name of names) {
      flags[name] = await invoke<boolean>("get_system_category_enabled", {
        category: name,
      }).catch(() => true);
    }
    setCategoryEnabled(flags);
  }, []);

  useEffect(() => {
    void reloadCategories();
  }, [reloadCategories]);

  const toggleSystemCategory = (name: string, enabled: boolean) => {
    setCategoryEnabled((prev) => ({ ...prev, [name]: enabled }));
    invoke("set_system_category_enabled", { category: name, enabled }).catch(() => {
      // Put the switch back if the write did not land.
      setCategoryEnabled((prev) => ({ ...prev, [name]: !enabled }));
    });
  };

  const deleteUserCategory = (name: string) => {
    invoke("delete_category", { name })
      .then(() => {
        setConfirmDeleteCategory(null);
        void reloadCategories();
      })
      .catch((err) => setSaveError(describeError(err, "Could not delete the category. Try again.")));
  };

  // Entering and leaving recording mode must bracket the global hotkey. On
  // Windows the OS claims the registered combination at the message loop, so
  // while the shortcut is live the recorder can never observe the user pressing
  // it -- the panel opens instead. Releasing it first lets the keydown handler
  // see every combination, including the one already in use.
  const startRecording = useCallback(() => {
    setRecordingHotkey(true);
    setHotkeyPreview("");
    invoke("pause_hotkey").catch(() => {
      // Recording still works for combinations other than the current one.
    });
  }, []);

  const stopRecording = useCallback(() => {
    setRecordingHotkey(false);
    setHotkeyPreview("");
    invoke("resume_hotkey")
      .then(refreshHotkeyStatus)
      .catch(refreshHotkeyStatus);
  }, [refreshHotkeyStatus]);

  // The hotkey is inert while recording, so a recorder left open by accident
  // would silently disable it. Give up after a while and put it back.
  useEffect(() => {
    if (!recordingHotkey) return;
    const timer = setTimeout(stopRecording, RECORDING_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [recordingHotkey, stopRecording]);

  const handleHotkeyKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!recordingHotkey) return;
    e.preventDefault();
    e.stopPropagation();

    const stored: string[] = [];
    const shown: string[] = [];
    if (e.ctrlKey) {
      stored.push("Ctrl");
      shown.push(isMac ? "Control" : "Ctrl");
    }
    if (e.altKey) {
      stored.push("Alt");
      shown.push(isMac ? "Option" : "Alt");
    }
    if (e.shiftKey) {
      stored.push("Shift");
      shown.push("Shift");
    }
    if (e.metaKey) {
      stored.push("Super");
      shown.push(isMac ? "Cmd" : "Super");
    }

    // Escape with nothing held cancels recording rather than being captured.
    if (e.code === "Escape" && stored.length === 0) {
      stopRecording();
      return;
    }

    const key = MODIFIER_CODES.has(e.code) ? null : codeToShortcutKey(e.code);

    // Only modifiers are down so far. Show them so the user can see the
    // recorder responding, but wait for a key that can end the combination.
    if (key === null) {
      setHotkeyPreview(shown.length > 0 ? `${shown.join(" + ")} + ...` : "");
      return;
    }

    if (stored.length === 0) {
      setHotkeyPreview("Hold a modifier key as well");
      return;
    }

    const combo = [...stored, key].join("+");
    setHotkey(combo);
    setHotkeyPreview("");
    setRecordingHotkey(false);
    // set_setting registers the captured combination, which supersedes the
    // paused one, so this path deliberately does not call resume_hotkey. If it
    // fails nothing is registered, so fall back to restoring the old hotkey.
    invoke("set_setting", { key: "hotkey", value: combo })
      .then(() => {
        showHotkeyFeedback("Hotkey updated", true);
        refreshHotkeyStatus();
      })
      .catch(() => {
        showHotkeyFeedback(
          "Could not register hotkey - try a different combination",
          false,
        );
        invoke("resume_hotkey")
          .then(refreshHotkeyStatus)
          .catch(refreshHotkeyStatus);
      });
  };

  const handleToggleAutostart = (checked: boolean) => {
    setAutostart(checked);
    invoke("set_autostart", { enabled: checked }).catch((err) => {
      setAutostart(!checked);
      setSaveError(describeError(err, "Could not change the start-on-login setting. Try again."));
    });
  };

  const renderBackendStatus = () => {
    if (!platform) return null;
    if (platform.backend === "wlr") {
      return (
        <p className="text-xs" style={{ color: "var(--muted)" }}>
          wlroots Wayland - native support active
        </p>
      );
    }
    if (platform.backend === "gch") {
      return (
        <div className="flex flex-col gap-1">
          <p className="text-xs" style={{ color: "var(--muted)" }}>
            GNOME Wayland - using Clipboard History extension
          </p>
          <p className="text-xs" style={{ color: "var(--muted)" }}>
            Status:{" "}
            <span
              style={{
                color: platform.gch_installed
                  ? "var(--success)"
                  : "var(--warning)",
              }}
            >
              {platform.gch_installed ? "Installed" : "Not installed"}
            </span>
          </p>
          {!platform.gch_installed && (
            <a
              href="https://extensions.gnome.org/extension/4839/clipboard-history/"
              target="_blank"
              rel="noreferrer"
              className="text-xs hover:underline"
              style={{ color: "var(--accent)" }}
            >
              Install Clipboard History extension
            </a>
          )}
        </div>
      );
    }
    if (
      platform.backend === "arboard" &&
      platform.session_type === "wayland"
    ) {
      return (
        <p className="text-xs" style={{ color: "var(--muted)" }}>
          Wayland session detected - using XWayland fallback (set
          GDK_BACKEND=x11)
        </p>
      );
    }
    return (
      <p className="text-xs" style={{ color: "var(--muted)" }}>
        {platform.session_type.toUpperCase()} - using Arboard polling backend
      </p>
    );
  };

  return (
    <div
      className="flex flex-col w-screen h-screen overflow-hidden"
      style={{
        backgroundColor: "var(--bg)",
        color: "var(--text)",
        borderRadius: "8px",
      }}
    >
      <div
        className="flex items-center justify-between px-3 shrink-0"
        style={{
          height: "40px",
          borderBottom: "1px solid var(--border)",
          backgroundColor: "var(--bg)",
        }}
      >
        <div className="flex items-center gap-2">
          <img
            src="/assets/images/logo/png/SynaptV2_White_PNG.png"
            alt="SynaptClip"
            className="h-4 w-4"
          />
          <span className="text-xs font-medium">SynaptClip Settings</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Close"
          aria-label="Close settings"
          className="icon-button"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-6">
        {saveError && (
          <p role="alert" className="error-text">
            {saveError}
          </p>
        )}
        <Section title="History">
          <Row label="History limit">
            <Select
              value={historyLimit}
              options={HISTORY_LIMITS}
              onChange={handleHistoryLimit}
            />
          </Row>
          <Row label="Auto-expiry">
            <Select
              value={expiryDays}
              options={EXPIRY_OPTIONS}
              onChange={handleExpiryDays}
            />
          </Row>
        </Section>

        <Section title="Clipboard">
          <div className="flex flex-col gap-2">
            <p className="text-xs" style={{ color: "var(--muted)" }}>
              Excluded apps - clips from these source apps will be ignored.
            </p>
            <div className="flex flex-wrap gap-1">
              {excluded.length === 0 && (
                <span className="text-xs" style={{ color: "var(--muted)" }}>
                  No apps excluded.
                </span>
              )}
              {excluded.map((app) => (
                <span
                  key={app}
                  className="flex items-center gap-1 text-xs rounded"
                  style={{
                    backgroundColor: "var(--surface-hover)",
                    padding: "0 4px 0 8px",
                  }}
                >
                  {app}
                  <button
                    type="button"
                    onClick={() => handleRemoveExcluded(app)}
                    aria-label={`Stop excluding ${app}`}
                    className="icon-button"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={excludedInput}
                onChange={(e) => setExcludedInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddExcluded();
                  }
                }}
                placeholder="App identifier, e.g. com.1password.1password"
                aria-label="App to exclude"
                className="input flex-1"
              />
              <button
                type="button"
                onClick={handleAddExcluded}
                disabled={excludedInput.trim().length === 0}
                className="btn btn-secondary"
              >
                Add
              </button>
            </div>
          </div>
        </Section>

        <Section title="Categories">
          {systemNames.map((name) => (
            <div key={name} className="flex flex-col">
              <Row label={name}>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={categoryEnabled[name] ?? true}
                    onChange={(e) => toggleSystemCategory(name, e.target.checked)}
                    style={{ accentColor: "var(--accent)" }}
                  />
                </label>
              </Row>
              <span className="text-[11px]" style={{ color: "var(--muted)" }}>
                {SYSTEM_CATEGORY_HINTS[name] ?? ""}
              </span>
            </div>
          ))}
          <p className="text-[11px]" style={{ color: "var(--muted)" }}>
            Disabling a category stops auto-tagging new clips. Existing tagged clips
            are not affected.
          </p>

          <div
            className="flex flex-col gap-2"
            style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}
          >
            <h3 className="section-heading mb-0">Your categories</h3>
            {categories.filter((c) => c.is_system === 0).length === 0 ? (
              <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                No custom categories yet. Right-click a clip to add it to a category.
              </p>
            ) : (
              categories
                .filter((c) => c.is_system === 0)
                .map((cat) => (
                  <div key={cat.id} className="flex flex-col gap-2">
                    <Row label={cat.name}>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCategory(cat.name)}
                        className="btn btn-destructive"
                      >
                        Delete
                      </button>
                    </Row>
                    {confirmDeleteCategory === cat.name && (
                      <InlineConfirm
                        message={`Delete category "${cat.name}"? Clips in this category will not be deleted.`}
                        onConfirm={() => deleteUserCategory(cat.name)}
                        onCancel={() => setConfirmDeleteCategory(null)}
                      />
                    )}
                  </div>
                ))
            )}
          </div>
        </Section>

        <Section title="Appearance">
          <Row label="Theme">
            <div className="flex items-center gap-3">
              {(["dark", "light", "system"] as Theme[]).map((t) => (
                <label
                  key={t}
                  className="flex items-center gap-1 text-xs cursor-pointer"
                  style={{ color: "var(--text)" }}
                >
                  <input
                    type="radio"
                    name="theme"
                    value={t}
                    checked={theme === t}
                    onChange={() => handleTheme(t)}
                    style={{ accentColor: "var(--accent)" }}
                  />
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </label>
              ))}
            </div>
          </Row>
        </Section>

        <Section title="Keyboard">
          <Row label="Global hotkey">
            {shortcut.info?.wayland ? (
              <div className="flex flex-col items-end gap-2">
                <span className="text-xs">{shortcut.info.trigger ?? "Shortcut not active"}</span>
                <button
                  type="button"
                  disabled={shortcut.busy}
                  onClick={() => { void shortcut.configure(); }}
                  className="btn btn-secondary"
                >
                  {shortcut.busy ? "Waiting for desktop..." : "Configure shortcut"}
                </button>
              </div>
            ) : <input
              type="text"
              value={
                recordingHotkey
                  ? hotkeyPreview || "Press a key combination..."
                  : formatHotkey(hotkey, isMac)
              }
              readOnly
              disabled={shortcut.info === null}
              onFocus={startRecording}
              onBlur={() => {
                if (recordingHotkey) stopRecording();
              }}
              onKeyDown={handleHotkeyKeyDown}
              aria-label="Global hotkey. Focus and press a key combination to change it."
              className="input"
              style={{
                borderColor: recordingHotkey ? "var(--accent)" : undefined,
                width: "200px",
              }}
            />}
          </Row>
          {hotkeyFeedback && (
            <p
              role={hotkeyFeedback.ok ? "status" : "alert"}
              className="text-xs"
              style={{
                color: hotkeyFeedback.ok ? "var(--success)" : "var(--danger)",
              }}
            >
              {hotkeyFeedback.msg}
            </p>
          )}
          {!shortcut.info?.wayland && !hotkeyActive && (
            <p role="alert" style={{ color: "var(--warning)", fontSize: 12 }}>
              Hotkey inactive. The combination is most likely already claimed by
              the system or another application. Try a different one.
            </p>
          )}
          {shortcut.info?.wayland && (
            <p className="text-xs" style={{ color: "var(--muted)" }}>
              Your desktop manages this shortcut and may ask for permission.
            </p>
          )}
          {(shortcut.error || shortcut.info?.error) && (
            <p role="alert" className="error-text">
              {shortcut.error || shortcut.info?.error}
            </p>
          )}
        </Section>

        <Section title="System">
          <Row label="Start on login">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autostart}
                onChange={(e) => handleToggleAutostart(e.target.checked)}
                style={{ accentColor: "var(--accent)" }}
              />
            </label>
          </Row>
        </Section>

        <Section title="Clipboard capture">
          {renderBackendStatus()}
          {backendStatus && (
            <p className="text-xs" style={{ color: "var(--muted)" }}>
              {backendStatus.detail}
            </p>
          )}
        </Section>

        <Section title="Updates">
          <div className="flex flex-col gap-2">
            <div className="flex flex-col">
              <p className="text-xs" style={{ color: "var(--text)" }}>
                SynaptClip
              </p>
              <p className="text-xs" style={{ color: "var(--muted)" }}>
                Version {appVersion}
              </p>
              <button type="button" onClick={showReleaseNotes} className="btn btn-secondary self-start mt-1">
                See release notes
              </button>
            </div>

            <div
              className="flex items-center justify-between gap-3 pt-2"
              style={{ borderTop: "1px solid var(--border)" }}
            >
              <span className="flex items-center gap-2 min-w-0">
                {updateBusy && <UnderlineLoader state="active" width={16} />}
                <span className="text-xs truncate" style={{ color: updateTone }}>
                  {updateStatusLabel(updateState)}
                </span>
              </span>
              {updateState.kind === "available" ? (
                <button
                  type="button"
                  onClick={installUpdate}
                  className="btn btn-primary shrink-0"
                >
                  Install and restart
                </button>
              ) : (
                <button
                  type="button"
                  onClick={checkForUpdate}
                  disabled={updateBusy}
                  className="btn btn-secondary shrink-0"
                >
                  {updateState.kind === "idle" ? "Check for updates" : "Check again"}
                </button>
              )}
            </div>

            {updateState.kind === "available" && updateState.info.notes && (
              <p className="text-xs" style={{ color: "var(--muted)" }}>
                {updateState.info.notes}
              </p>
            )}

            <CoreUpdateNotice status={coreUpdate.status} checking={coreUpdate.checking} error={coreUpdate.error} />

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoUpdate}
                onChange={(e) => toggleAutoUpdate(e.target.checked)}
                style={{ accentColor: "var(--accent)" }}
              />
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                Check for updates automatically
              </span>
            </label>
          </div>
        </Section>

        <Section title="Diagnostics">
          <div className="flex flex-col gap-2">
            <Row label="Log file">
              <input
                type="text"
                value={logPath}
                readOnly
                className="rounded px-2 py-1 text-xs"
                style={{
                  backgroundColor: "var(--bg)",
                  color: "var(--muted)",
                  border: "1px solid var(--border)",
                  width: "260px",
                  fontFamily: "monospace",
                }}
              />
            </Row>
            {crashLogPath && (
              <Row label="Crash log">
                <input
                  type="text"
                  value={crashLogPath}
                  readOnly
                  className="rounded px-2 py-1 text-xs"
                  style={{
                    backgroundColor: "var(--bg)",
                    color: "var(--muted)",
                    border: "1px solid var(--border)",
                    width: "260px",
                    fontFamily: "monospace",
                  }}
                />
              </Row>
            )}
            <p className="text-xs" style={{ color: "var(--muted)" }}>
              Share {crashLogPath ? "these files" : "this file"} when reporting issues.
            </p>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={crashReports}
                onChange={(e) => toggleCrashReports(e.target.checked)}
                style={{ accentColor: "var(--accent)" }}
              />
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                Offer to email a crash report after a crash
              </span>
            </label>
          </div>
        </Section>

        {EXPERIMENTAL_UI_AVAILABLE && (
          <Section title="Experimental">
            <ExperimentalSettings />
          </Section>
        )}
      </div>

      <AnimatePresence>
        {releaseNotes && (
          <WhatsNewModal
            key="whats-new"
            title="What's new in SynaptClip"
            data={releaseNotes}
            onDismiss={() => setReleaseNotes(null)}
            onSeeAll={openChangelog}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

interface SectionProps {
  title: string;
  children: React.ReactNode;
}

function Section({ title, children }: SectionProps) {
  return (
    <div className="flex flex-col gap-2">
      {/* gap-2 supplies the heading's 8px bottom margin, so it is zeroed here. */}
      <h2 className="section-heading mb-0">{title}</h2>
      <div
        className="flex flex-col gap-2 px-3 py-2 rounded"
        style={{
          backgroundColor: "var(--surface)",
          border: "1px solid var(--border)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

interface RowProps {
  label: string;
  children: React.ReactNode;
}

function Row({ label, children }: RowProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs" style={{ color: "var(--text)" }}>
        {label}
      </span>
      {children}
    </div>
  );
}
