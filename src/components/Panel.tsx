import { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Trash2, Undo2, CheckSquare, X, Keyboard, Settings as SettingsIcon } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { SearchBar } from "./SearchBar";
import { ClipList } from "./ClipList";
import { ClipCard, clipRowId } from "./ClipCard";
import { CategoryTabs } from "./CategoryTabs";
import { GroupsView } from "./GroupsView";
import { ContextMenu } from "./ContextMenu";
import { DevicesSection } from "./DevicesSection";
import { ClipReceivePopup } from "./ClipReceivePopup";
import { CrashPopup, type CrashReport } from "./CrashPopup";
import { WhatsNewModal, type WhatsNewEntry } from "./WhatsNewModal";
import { UpdateNotice } from "./UpdateNotice";
import { useUpdateNotice } from "../hooks/useUpdateNotice";
import { EmptyState } from "./EmptyState";
import { TestBuildBadge } from "./TestBuildBadge";
import { InlineConfirm } from "./InlineConfirm";
import { ActionMenu } from "./ActionMenu";
import { ClipEditPane } from "./ClipEditPane";
import { RemoteBrowseView } from "./RemoteBrowseView";
import type { PeerSnapshot } from "../types/remote";
import type { ChooseResult, PickerSettings } from "../types/picker";
import { ShortcutGuide } from "./ShortcutGuide";
import { QuickPasteTutorial } from "./QuickPasteTutorial";
import { isMacPlatform, shortcutGroups, type ShortcutGroup } from "../panel/shortcuts";
import { parseEnterAction, pasteResultMessage, type EnterAction, type PanelMessage } from "../panel/enterAction";
import { AnchoredLayer, anchorFor, type RowAnchor } from "./AnchoredLayer";
import type { SearchKeyInfo } from "./SearchBar";
import {
  arrowRightOpensActions,
  categoryOrder,
  escapeStep,
  questionOpensGuide,
  indexOfId,
  neighbourAfterRemoval,
  nextCategory,
  receivePopupTakesKeys,
  tutorialMayOpen,
  reconcileSelection,
  rowDown,
  rowUp,
  tabSwitchesCategory,
  type PanelLayers,
} from "../panel/panelKeys";
import { useScrollIntoView } from "../panel/useScrollIntoView";
import { describeError } from "../utils/errors";
import type { Category, Clip } from "../types/clip";
import type { SearchResult } from "../types/search";
import type { BridgeState, SynaptPeer } from "../types/synapt";
import { useEntranceOnShow } from "../hooks/useEntranceOnShow";
import { BRIDGE_REFRESH_MS, sameBridgeState } from "../panel/bridgeState";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PANEL_ENTER, RESULT_ITEM, ITEM_EXIT } from "../animations";

// Only the first rows stagger in; later rows start at once.
const STAGGER_CAP = 8;

interface PanelProps {
  onOpenSettings?: () => void;
}

type ContextState = { x: number; y: number; clip: Clip } | null;

/** A layer opened under a clip row: the action menu or a delete confirmation. */
type RowLayer = { clipId: number; anchor: RowAnchor } | null;

/** Id of the list the search field drives. */
const LIST_ID = "clip-list";

type ReceivedClip = {
  clip_id: number;
  content: string;
  sender_name: string;
};

// How long a clip stays highlighted after the popup's View button jumps to it.
const VIEW_HIGHLIGHT_MS = 1500;

// How long a failed-action message stays before it clears itself.
const ACTION_ERROR_MS = 6000;

export function Panel({ onOpenSettings }: PanelProps) {
  // Read from the binary rather than a constant here, so the header cannot
  // drift from Cargo.toml and tauri.conf.json on a version bump.
  const [version, setVersion] = useState("");
  const [clips, setClips] = useState<Clip[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [activeQuery, setActiveQuery] = useState("");
  // The keyboard selection, by clip id, so it never slides onto another clip
  // when the list changes under it.
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<string>("all");
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkMode, setBulkMode] = useState(false);
  const [setupWarning, setSetupWarning] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState(0);
  // Last failed action, in plain language. Every handler reports here so a
  // failure is never only a console line.
  const [actionMessage, setActionMessage] = useState<PanelMessage | null>(null);
  const setActionError = useCallback((text: string | null) => {
    setActionMessage(text === null ? null : { tone: "danger", text });
  }, []);
  const [confirmClear, setConfirmClear] = useState(false);
  const report = useCallback((err: unknown, fallback: string) => {
    setActionError(describeError(err, fallback));
  }, [setActionError]);
  // What Enter does with the selected clip; read in the key handler.
  const enterActionRef = useRef<EnterAction>("copy");
  // The keyboard shortcut guide's content while it is open.
  const [guide, setGuide] = useState<ShortcutGroup[] | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextState>(null);
  const [receivePopup, setReceivePopup] = useState<ReceivedClip | null>(null);
  const [crashReport, setCrashReport] = useState<CrashReport | null>(null);
  // The latest release notes and the running version they are shown for.
  const [whatsNew, setWhatsNew] = useState<{ entry: WhatsNewEntry; version: string } | null>(null);
  const [scrollToClipId, setScrollToClipId] = useState<number | null>(null);
  // The Quick Paste tutorial, asked for from What's New. It opens only once
  // What's New has finished closing and no crash report is up.
  const [tutorialRequested, setTutorialRequested] = useState(false);
  const [whatsNewOnScreen, setWhatsNewOnScreen] = useState(false);
  const tutorialOpen = tutorialMayOpen({
    requested: tutorialRequested,
    whatsNewOnScreen: whatsNewOnScreen || whatsNew !== null,
    crashReport: crashReport !== null,
    guide: false,
  });
  // Lowest priority: never shown over the crash report, What's New or the tutorial.
  const updateNotice = useUpdateNotice(crashReport !== null || whatsNew !== null || tutorialRequested);
  const [bridgeState, setBridgeState] = useState<BridgeState>({
    active: false,
    peers: [],
    api_version: null,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchListRef = useRef<HTMLDivElement>(null);
  const [actionMenu, setActionMenu] = useState<RowLayer>(null);
  const [pendingDelete, setPendingDelete] = useState<RowLayer>(null);
  // The highlighted action menu entry, announced through the search field.
  const [menuActiveId, setMenuActiveId] = useState<string | null>(null);
  // The clip open in the view and edit pane.
  const [editClip, setEditClip] = useState<Clip | null>(null);
  // The device whose clipboard is open in the browse view.
  const [browsePeer, setBrowsePeer] = useState<{ id: string; name: string } | null>(null);
  // Offline devices whose last list is still kept in memory by the backend.
  const [cachedPeerIds, setCachedPeerIds] = useState<ReadonlySet<string>>(new Set());
  const paneOpen = editClip !== null || browsePeer !== null;
  const editOpenRef = useRef(false);
  editOpenRef.current = paneOpen;
  // Bumped to clear the search field from here.
  const [clearSearchRequest, setClearSearchRequest] = useState(0);
  // A clip to select as soon as it shows up in the list (a just-saved edit).
  const pendingSelectRef = useRef<number | null>(null);
  // Everything the slide-in pane covers; inert while a pane is open.
  const coveredRef = useRef<HTMLDivElement>(null);
  const entrance = useEntranceOnShow(PANEL_ENTER);

  const reloadCategories = useCallback(() => {
    invoke<Category[]>("get_categories")
      .then(setCategories)
      .catch((err) => console.error("Failed to load categories:", err));
  }, []);

  const loadClipsForTab = useCallback((tab: string) => {
    setLoading(true);
    if (tab === "all") {
      Promise.all([
        invoke<Clip[]>("get_clips", { category: null, limit: 500 }),
        invoke<number[]>("get_ranked_clips", { limit: 500 }),
      ])
        .then(([fetchedClips, rankedIds]) => {
          const byId = new Map(fetchedClips.map((c) => [c.id, c]));
          const ordered: Clip[] = [];
          for (const id of rankedIds) {
            const clip = byId.get(id);
            if (clip) ordered.push(clip);
          }
          for (const clip of fetchedClips) {
            if (!ordered.some((c) => c.id === clip.id)) ordered.push(clip);
          }
          setClips(ordered);
        })
        .catch((err) =>
          setActionError(
            describeError(err, "Could not load your clipboard history. Close and reopen the panel to try again."),
          ),
        )
        .finally(() => setLoading(false));
    } else {
      const loader =
        tab === "pinned"
          ? invoke<Clip[]>("get_pinned_clips")
          : tab === "groups"
            ? invoke<Clip[]>("get_clips", { category: null, limit: 500 })
            : invoke<Clip[]>("get_clips", { category: tab, limit: 500 });
      loader
        .then(setClips)
        .catch((err) =>
          setActionError(
            describeError(err, "Could not load your clipboard history. Close and reopen the panel to try again."),
          ),
        )
        .finally(() => setLoading(false));
    }
  }, []);

  useEffect(() => {
    loadClipsForTab(activeTab);
  }, [activeTab, loadClipsForTab]);

  useEffect(() => {
    invoke<string>("get_app_version").then(setVersion).catch(() => setVersion(""));
  }, []);

  // Show the latest release notes once per version, on the first launch after
  // an update. A fresh install never gets here before onboarding, which marks
  // the current version as seen.
  useEffect(() => {
    (async () => {
      try {
        const [versions, lastSeen, current] = await Promise.all([
          invoke<WhatsNewEntry[]>("get_whats_new"),
          invoke<string | null>("get_last_seen_version"),
          invoke<string>("get_app_version"),
        ]);
        const latest = versions[0];
        if (lastSeen !== current && latest) {
          setWhatsNewOnScreen(true);
          setWhatsNew({ entry: latest, version: current });
        }
      } catch (err) {
        console.error("Failed to load release notes:", err);
      }
    })();
  }, []);

  const dismissWhatsNew = useCallback(() => {
    if (whatsNew) {
      // A failed write only means the notes show again next launch.
      invoke("set_last_seen_version", { version: whatsNew.version }).catch((err) =>
        console.error("Failed to record seen release notes:", err),
      );
    }
    setWhatsNew(null);
  }, [whatsNew]);

  const openChangelog = useCallback(() => {
    invoke("open_changelog").catch((err) =>
      report(err, "Could not open the changelog in your browser."),
    );
  }, [report]);

  // Offer to report a crash from the previous session, unless crash report
  // prompts are turned off in Settings. A missing setting means on.
  useEffect(() => {
    (async () => {
      const settings = await invoke<Record<string, string>>("get_settings").catch(() => null);
      enterActionRef.current = parseEnterAction(settings?.panel_enter_action);
      if (settings?.crash_reports_enabled === "false") return;
      const report = await invoke<CrashReport | null>("check_crash_log").catch(() => null);
      if (report) setCrashReport(report);
    })();
  }, []);

  useEffect(() => {
    if (!actionMessage) return;
    const timer = setTimeout(() => setActionMessage(null), ACTION_ERROR_MS);
    return () => clearTimeout(timer);
  }, [actionMessage]);

  // Drop the highlight once the user has had a moment to spot the clip.
  useEffect(() => {
    if (scrollToClipId == null) return;
    const timer = setTimeout(() => setScrollToClipId(null), VIEW_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [scrollToClipId]);

  useEffect(() => {
    invoke<BridgeState>("get_bridge_state")
      .then(setBridgeState)
      .catch(() =>
        setBridgeState({ active: false, peers: [], api_version: null }),
      );

    const unlistenBridge = listen<BridgeState>("bridge-state-changed", (e) =>
      setBridgeState(e.payload),
    );
    const unlistenReceived = listen<ReceivedClip>("clip-received", (e) => {
      loadClipsForTab(activeTab);
      setReceivePopup({
        clip_id: e.payload.clip_id,
        content: e.payload.content ?? "",
        sender_name: e.payload.sender_name,
      });
    });

    return () => {
      unlistenBridge.then((fn) => fn());
      unlistenReceived.then((fn) => fn());
    };
  }, [activeTab, loadClipsForTab]);

  // Rust only announces Synapt starting or stopping, not a device going offline
  // or coming back. While the panel has focus (it hides when it loses it), read
  // the cached state again so device rows and the remote view stay current.
  // The read is from memory in Rust; nothing is asked over the network.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const read = () => {
      invoke<BridgeState>("get_bridge_state")
        .then((next) => setBridgeState((prev) => (sameBridgeState(prev, next) ? prev : next)))
        .catch(() => undefined);
    };
    const start = () => {
      if (timer !== null) return;
      read();
      timer = setInterval(read, BRIDGE_REFRESH_MS);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const win = getCurrentWindow();
    win
      .isFocused()
      .then((focused) => {
        if (focused) start();
      })
      .catch(() => undefined);
    const unlistenFocus = win.onFocusChanged(({ payload: focused }) => {
      if (focused) start();
      else stop();
    });
    return () => {
      stop();
      unlistenFocus.then((fn) => fn()).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    reloadCategories();

    const unlistenNew = listen<Clip>("clip:new", (event) => {
      setClips((prev) => {
        if (activeTab !== "all") return prev;
        // A saved edit is added here as soon as it is saved, so the event can
        // arrive for a clip that is already listed.
        if (prev.some((c) => c.id === event.payload.id)) return prev;
        return [event.payload, ...prev];
      });
    });
    const unlistenRestored = listen<Clip>("clip:restored", (event) => {
      setClips((prev) => {
        if (prev.some((c) => c.id === event.payload.id)) return prev;
        return [event.payload, ...prev];
      });
      setUndoStack((n) => Math.max(0, n - 1));
    });
    const unlistenSetup = listen<{ message: string }>(
      "watcher:setup_required",
      (event) => {
        setSetupWarning(event.payload.message);
      },
    );

    return () => {
      unlistenNew.then((fn) => fn());
      unlistenRestored.then((fn) => fn());
      unlistenSetup.then((fn) => fn());
    };
  }, [activeTab, reloadCategories]);

  const handleCopy = useCallback((id: number) => {
    invoke("copy_clip", { id }).catch((err) =>
      report(err, "Could not copy the clip. Try again."),
    );
  }, [report]);

  // Enter (and the action menu's Copy): copy, then hide the panel once the
  // clip is on the clipboard. A click keeps the panel open, as before.
  const copyAndHide = useCallback((id: number) => {
    invoke("copy_clip", { id })
      .then(() => invoke("hide_window"))
      .catch((err) => report(err, "Could not copy the clip. Try again."));
  }, [report]);

  // Enter on a clip: copy and hide, or paste into the app that was in front,
  // per the panel_enter_action setting. A paste that is not possible still
  // copies, keeps the panel open and says why.
  const enterOnClip = useCallback((id: number) => {
    if (enterActionRef.current === "copy") {
      copyAndHide(id);
      return;
    }
    invoke<ChooseResult>("paste_clip_from_panel", { id })
      .then((result) => setActionMessage(pasteResultMessage(result)))
      .catch((err) => report(err, "Could not paste the clip. Try again."));
  }, [copyAndHide, report]);

  useEffect(() => {
    const unlisten = listen<string>("settings:panel_enter_action_changed", (e) => {
      enterActionRef.current = parseEnterAction(e.payload);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const focusSearch = useCallback(() => {
    inputRef.current?.focus();
  }, []);

  // The guide reads the shortcuts from settings each time it opens. Modals
  // never stack: it waits while What's New or a crash report is up.
  const blockingModal = whatsNew !== null || crashReport !== null || tutorialRequested;
  const openGuide = useCallback(() => {
    if (blockingModal) return;
    void Promise.all([
      invoke<Record<string, string>>("get_settings").catch(() => null),
      invoke<PickerSettings>("get_paste_picker_settings").catch(() => null),
    ]).then(([settings, picker]) => {
      setGuide(
        shortcutGroups({
          mac: isMacPlatform(navigator.userAgent),
          enterAction: enterActionRef.current,
          panelHotkey: settings?.hotkey || "Super+Shift+V",
          pickerHotkey: picker?.hotkey || null,
          pickerPastes: picker?.auto_paste ?? true,
        }),
      );
    });
  }, [blockingModal]);

  const closeGuide = useCallback(() => {
    setGuide(null);
    focusSearch();
  }, [focusSearch]);

  /** Where the clip's row is on screen, for a layer opened under it. */
  const rowAnchor = useCallback((clipId: number): RowAnchor | null => {
    return anchorFor(rootRef.current, document.getElementById(clipRowId(clipId)));
  }, []);

  const handleDelete = useCallback((id: number) => {
    setClips((prev) => prev.filter((c) => c.id !== id));
    setSearchResults((prev) => prev.filter((r) => r.clip_id !== id));
    setUndoStack((n) => n + 1);
    invoke("delete_clip", { id }).catch((err) => {
      setUndoStack((n) => Math.max(0, n - 1));
      report(err, "Could not delete the clip. Reopen the panel to see your current history.");
    });
  }, [report]);

  // Every single-clip delete asks first, inline under its row. Undo stays.
  const requestDelete = useCallback((id: number) => {
    setContextMenu(null);
    setActionMenu(null);
    const anchor = rowAnchor(id) ?? { left: 16, rowTop: 0, rowBottom: 96 };
    setPendingDelete({ clipId: id, anchor });
  }, [rowAnchor]);

  const handleUndo = useCallback(() => {
    invoke<Clip | null>("undo_delete").catch((err) =>
      report(err, "Could not restore the deleted clip."),
    );
  }, [report]);

  // Clearing cannot be undone, so it asks first, inline, like every other
  // destructive action in the panel.
  const handleClearHistory = useCallback(() => {
    setConfirmClear(false);
    invoke<number>("clear_history")
      .then(() => {
        setClips((prev) => prev.filter((c) => c.pinned));
        setUndoStack(0);
      })
      .catch((err) => report(err, "Could not clear your history. Try again."));
  }, [report]);

  const toggleSelect = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBulkDelete = useCallback(() => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setClips((prev) => prev.filter((c) => !selectedIds.has(c.id)));
    setUndoStack((n) => n + ids.length);
    invoke("bulk_delete", { clipIds: ids })
      .catch((err) => report(err, "Could not delete the selected clips. Reopen the panel to see your current history."))
      .finally(() => {
        setSelectedIds(new Set());
        setBulkMode(false);
      });
  }, [selectedIds, report]);

  const handleTogglePin = useCallback(
    (clip: Clip) => {
      invoke<boolean>("toggle_pin", { clipId: clip.id })
        .then((nowPinned) => {
          setClips((prev) =>
            prev.map((c) => (c.id === clip.id ? { ...c, pinned: nowPinned } : c)),
          );
          if (activeTab === "pinned") loadClipsForTab("pinned");
        })
        .catch((err) => report(err, "Could not change whether this clip is pinned. Try again."));
    },
    [activeTab, loadClipsForTab, report],
  );

  const handleAssignCategory = useCallback(
    (clip: Clip, category: string | null) => {
      invoke("assign_category", { clipId: clip.id, category })
        .then(() => {
          setClips((prev) =>
            prev.map((c) => (c.id === clip.id ? { ...c, category } : c)),
          );
          reloadCategories();
        })
        .catch((err) => report(err, "Could not change the clip's category. Try again."));
    },
    [reloadCategories, report],
  );

  const handleDeleteCategory = useCallback(
    (name: string) => {
      invoke("delete_category", { name })
        .then(() => {
          reloadCategories();
          if (activeTab === name) setActiveTab("all");
          else setClips((prev) =>
            prev.map((c) => (c.category === name ? { ...c, category: null } : c)),
          );
        })
        .catch((err) => report(err, "Could not delete the category. Try again."));
    },
    [activeTab, reloadCategories, report],
  );

  const handleResults = useCallback((results: SearchResult[], query: string) => {
    setSearchResults(results);
    setIsSearching(true);
    setActiveQuery(query);
    // The best match starts selected, so Enter copies it.
    setSelectedId(results[0]?.clip_id ?? null);
    setActionMenu(null);
  }, []);

  const handleClearSearch = useCallback(() => {
    setSearchResults([]);
    setIsSearching(false);
    setActiveQuery("");
    setSelectedId(null);
    setActionMenu(null);
  }, []);

  const switchTab = useCallback((tab: string) => {
    setActiveTab(tab);
    setSelectedIds(new Set());
    setSelectedId(null);
    setActionMenu(null);
  }, []);

  const handleEscape = useCallback(() => {
    if (isSearching) handleClearSearch();
    else invoke("hide_window").catch((err) => console.error("Failed to hide the panel:", err));
  }, [isSearching, handleClearSearch]);

  const clipsById = new Map(clips.map((c) => [c.id, c] as const));

  // The rows the arrow keys move through, top to bottom. Groups and bulk
  // selection are mouse-driven, so they have none.
  const visibleIds: number[] = isSearching
    ? searchResults.map((r) => r.clip_id).filter((id) => clipsById.has(id))
    : bulkMode || activeTab === "groups" || loading
      ? []
      : clips.map((c) => c.id);
  const visibleKey = visibleIds.join(",");

  // Drop a selection whose clip left the list instead of letting it point at
  // whatever took its place.
  useEffect(() => {
    const ids = visibleKey === "" ? [] : visibleKey.split(",").map(Number);
    const pending = pendingSelectRef.current;
    if (pending !== null && ids.includes(pending)) {
      pendingSelectRef.current = null;
      setSelectedId(pending);
    } else {
      setSelectedId((prev) => reconcileSelection(prev, ids));
    }
    setActionMenu((menu) => (menu && ids.includes(menu.clipId) ? menu : null));
  }, [visibleKey]);

  useScrollIntoView(searchListRef, isSearching ? selectedId : null);

  const layers: PanelLayers = {
    whatsNew: whatsNew !== null,
    guide: guide !== null,
    confirm: pendingDelete !== null || confirmClear,
    actionMenu: actionMenu !== null || contextMenu !== null,
    pane: paneOpen,
    receivePopup: receivePopup !== null,
    searchText: isSearching,
  };

  const openActions = useCallback((clipId: number) => {
    const anchor = rowAnchor(clipId);
    if (!anchor) return;
    setContextMenu(null);
    setActionMenu({ clipId, anchor });
  }, [rowAnchor]);

  const handleSearchKey = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, info: SearchKeyInfo): boolean => {
      const count = visibleIds.length;
      const index = indexOfId(selectedId, visibleIds);
      switch (e.key) {
        case "ArrowDown":
          if (count === 0) return false;
          setSelectedId(visibleIds[rowDown(index, count)] ?? null);
          return true;
        case "ArrowUp": {
          if (index < 0) return false;
          const next = rowUp(index, count);
          setSelectedId(next < 0 ? null : (visibleIds[next] ?? null));
          return true;
        }
        case "ArrowRight":
          if (!arrowRightOpensActions(index >= 0, info.caretAtEnd) || selectedId === null) return false;
          openActions(selectedId);
          return true;
        case "Enter":
          if (selectedId === null || index < 0) return false;
          enterOnClip(selectedId);
          return true;
        case "Tab": {
          if (bulkMode || !tabSwitchesCategory({ inputEmpty: info.query === "", altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey })) {
            return false;
          }
          const next = nextCategory(categoryOrder(categories.map((c) => c.name)), activeTab, e.shiftKey);
          if (next === null) return false;
          switchTab(next);
          return true;
        }
        case "Escape": {
          // Higher layers take Escape before the field sees it; what is left
          // here is the search text, then the panel itself.
          const step = escapeStep(layers);
          return step !== "clear_search" && step !== "hide_panel";
        }
        case "?":
          if (!questionOpensGuide({ key: e.key, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, query: info.query }, layers)) {
            return false;
          }
          openGuide();
          return true;
        default:
          return false;
      }
    },
    // layers is rebuilt every render from the state listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleKey, selectedId, bulkMode, categories, activeTab, openActions, enterOnClip, openGuide, switchTab, isSearching, whatsNew, guide, pendingDelete, confirmClear, actionMenu, contextMenu, receivePopup, paneOpen],
  );

  // A hidden panel comes back without menus or confirmations left open, and
  // with focus in the search field.
  useEffect(() => {
    const unlisten = listen("window:will-hide", () => {
      setGuide(null);
      // The tutorial ends with the panel; Rust ends its practice too.
      setTutorialRequested(false);
      setActionMenu(null);
      setPendingDelete(null);
      setContextMenu(null);
      // An open edit pane keeps its text and focus across a hide.
      if (!editOpenRef.current) focusSearch();
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, [focusSearch]);

  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    const id = pendingDelete.clipId;
    // Keep the keyboard on the row that takes the deleted one's place.
    if (selectedId === id) setSelectedId(neighbourAfterRemoval(id, visibleIds));
    setPendingDelete(null);
    handleDelete(id);
    focusSearch();
    // visibleIds is derived from state already listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDelete, selectedId, visibleKey, handleDelete, focusSearch]);

  const cancelDelete = useCallback(() => {
    setPendingDelete(null);
    focusSearch();
  }, [focusSearch]);

  const closeActionMenu = useCallback(() => {
    setActionMenu(null);
  }, []);

  const openEdit = useCallback((id: number) => {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    setActionMenu(null);
    setContextMenu(null);
    setPendingDelete(null);
    setSelectedId(id);
    setEditClip(clip);
  }, [clips]);

  // Back on the row the pane was opened from, with focus in the search field.
  const closeEdit = useCallback(() => {
    setEditClip(null);
    requestAnimationFrame(focusSearch);
  }, [focusSearch]);

  // A saved edit is the newest clip: show it at the top of All and select it.
  const handleEditSaved = useCallback(
    (saved: Clip, copied: boolean, copyRequested: boolean) => {
      setEditClip(null);
      if (isSearching) setClearSearchRequest((n) => n + 1);
      if (activeTab !== "all") switchTab("all");
      setClips((prev) => (prev.some((c) => c.id === saved.id) ? prev : [saved, ...prev]));
      pendingSelectRef.current = saved.id;
      if (copyRequested && !copied) {
        setActionError("The clip was saved, but it could not be copied. Select it and press Enter to copy it.");
      }
      requestAnimationFrame(focusSearch);
    },
    [isSearching, activeTab, switchTab, focusSearch],
  );

  // Keyboard and screen readers cannot reach what the pane covers.
  useEffect(() => {
    coveredRef.current?.toggleAttribute("inert", paneOpen);
  }, [paneOpen]);

  // Which offline devices can still be browsed: those with a kept list. Asked
  // again whenever the device list changes or the browse view closes.
  const offlineKey = bridgeState.active
    ? bridgeState.peers.filter((p) => !p.online).map((p) => p.id).join(",")
    : "";
  useEffect(() => {
    if (browsePeer !== null) return;
    let current = true;
    const ids = offlineKey === "" ? [] : offlineKey.split(",");
    Promise.all(
      ids.map((peerId) =>
        invoke<PeerSnapshot | null>("get_cached_peer_clips", { peerId })
          .then((snap) => (snap ? peerId : null))
          .catch(() => null),
      ),
    ).then((found) => {
      if (current) setCachedPeerIds(new Set(found.filter((id): id is string => id !== null)));
    });
    return () => {
      current = false;
    };
  }, [offlineKey, browsePeer]);

  const openBrowse = useCallback((peer: SynaptPeer) => {
    setActionMenu(null);
    setContextMenu(null);
    setPendingDelete(null);
    setBrowsePeer({ id: peer.id, name: peer.name });
  }, []);

  const closeBrowse = useCallback(() => {
    setBrowsePeer(null);
    requestAnimationFrame(focusSearch);
  }, [focusSearch]);

  const browsedPeer = browsePeer
    ? bridgeState.peers.find((p) => p.id === browsePeer.id)
    : undefined;

  const emptyStateFor = (tab: string): { title: string; detail: string } => {
    if (tab === "pinned") {
      return { title: "No pinned clips", detail: "Right-click a clip and choose Pin to keep it here." };
    }
    if (tab === "all") {
      return { title: "No clips yet", detail: "Copy something and it will appear here." };
    }
    return {
      title: `No clips in ${tab} yet`,
      detail: "Right-click a clip to add it to this category.",
    };
  };

  const onCardRightClick = (clip: Clip, e: React.MouseEvent) => {
    const rect = rootRef.current?.getBoundingClientRect();
    const x = e.clientX - (rect?.left ?? 0);
    const y = e.clientY - (rect?.top ?? 0);
    setActionMenu(null);
    setContextMenu({ x, y, clip });
  };

  return (
    <motion.div
      ref={rootRef}
      initial={PANEL_ENTER.initial}
      animate={entrance}
      tabIndex={-1}
      className="flex flex-col w-screen h-screen overflow-hidden focus:outline-none relative"
      style={{
        backgroundColor: "var(--bg)",
        color: "var(--text)",
        borderRadius: "8px",
      }}
    >
      <div
        className="flex items-center justify-between px-3 shrink-0"
        style={{ height: "40px", backgroundColor: "var(--bg)" }}
      >
        <div className="flex items-center gap-2">
          <img
            src="/assets/images/logo/png/SynaptV2_White_PNG.png"
            alt="SynaptClip"
            className="h-4 w-4"
          />
          <span className="text-xs font-medium">SynaptClip</span>
          <span className="text-xs" style={{ color: "var(--muted)" }}>
            {version && `v${version}`}
          </span>
        </div>

        <div className="flex items-center gap-1 min-w-0">
          <TestBuildBadge />
          {bulkMode ? (
            <>
              <button
                type="button"
                onClick={handleBulkDelete}
                disabled={selectedIds.size === 0}
                className="icon-button icon-button-labeled icon-button-danger"
              >
                <Trash2 size={12} />
                <span>Delete selected ({selectedIds.size})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setBulkMode(false);
                  setSelectedIds(new Set());
                }}
                className="icon-button icon-button-labeled"
              >
                <X size={12} />
                <span>Cancel</span>
              </button>
            </>
          ) : (
            <>
              {undoStack > 0 && (
                <button
                  type="button"
                  onClick={handleUndo}
                  title="Undo last delete"
                  className="icon-button icon-button-labeled"
                >
                  <Undo2 size={12} />
                  <span>Undo</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setBulkMode(true)}
                title="Select multiple clips"
                className="icon-button icon-button-labeled"
              >
                <CheckSquare size={12} />
                <span>Select</span>
              </button>
              <button
                type="button"
                onClick={openGuide}
                title="Keyboard shortcuts (?)"
                aria-label="Keyboard shortcuts"
                className="icon-button"
              >
                <Keyboard size={14} />
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                title="Clear history"
                aria-label="Clear history"
                className="icon-button"
              >
                <Trash2 size={14} />
              </button>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="Settings"
                  aria-label="Settings"
                  className="icon-button"
                >
                  <SettingsIcon size={14} />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {confirmClear && (
        <div className="shrink-0 px-3 pb-2">
          <InlineConfirm
            message="Clear all clips except pinned ones? This cannot be undone."
            confirmLabel="Clear history"
            onConfirm={handleClearHistory}
            onCancel={() => setConfirmClear(false)}
          />
        </div>
      )}

      {actionMessage && (
        <div className="flex items-start justify-between gap-2 px-4 pb-2 shrink-0">
          <p
            role="alert"
            className="error-text flex-1"
            style={actionMessage.tone === "warning" ? { color: "var(--warning)" } : undefined}
          >
            {actionMessage.text}
          </p>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            aria-label="Dismiss message"
            className="icon-button shrink-0"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {setupWarning && (
        <div
          className="flex items-start justify-between gap-2 px-3 py-2 shrink-0 text-xs"
          style={{
            backgroundColor: "var(--warning-bg)",
            borderBottom: "1px solid var(--warning-border)",
            color: "var(--warning-text)",
          }}
        >
          <span className="flex-1">{setupWarning}</span>
          <button
            type="button"
            onClick={() => setSetupWarning(null)}
            aria-label="Dismiss warning"
            className="shrink-0 rounded p-1"
            style={{ color: "var(--warning-text)" }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div className="relative flex-1 min-h-0 flex flex-col">
      <div ref={coveredRef} className="flex-1 min-h-0 flex flex-col">
      <SearchBar
        clearRequest={clearSearchRequest}
        inputRef={inputRef}
        onResults={handleResults}
        onClear={handleClearSearch}
        onEscape={handleEscape}
        onError={(err) => report(err, "Search failed. Try again.")}
        onKey={handleSearchKey}
        controls={visibleIds.length > 0 ? LIST_ID : undefined}
        activeDescendant={menuActiveId ?? (selectedId !== null ? clipRowId(selectedId) : undefined)}
      />

      {!isSearching && (
        <CategoryTabs
          categories={categories}
          active={activeTab}
          onChange={switchTab}
          onDeleteCategory={handleDeleteCategory}
        />
      )}

      {bridgeState.active && (
        <DevicesSection
          peers={bridgeState.peers}
          onSendLatest={async (peerId) => {
            await invoke("send_latest_clip_to_peer", { peerId });
          }}
          onBrowse={openBrowse}
          cachedPeerIds={cachedPeerIds}
        />
      )}

      {isSearching ? (
        searchResults.length === 0 ? (
          <EmptyState
            title={`No clips match \u201c${activeQuery}\u201d`}
            detail="Check the spelling, or try a shorter search."
          />
        ) : (
          <div
            ref={searchListRef}
            id={LIST_ID}
            role="listbox"
            aria-label="Search results"
            className="flex-1 overflow-y-auto relative"
          >
            <AnimatePresence mode="popLayout">
              {searchResults.map((result, idx) => {
                const clip = clipsById.get(result.clip_id);
                if (!clip) return null;
                return (
                  <motion.div
                    key={result.clip_id}
                    {...RESULT_ITEM(idx < STAGGER_CAP ? idx : 0)}
                    exit={ITEM_EXIT}
                  >
                    <ClipCard
                      clip={clip}
                      onCopy={handleCopy}
                      onDelete={requestDelete}
                      matchPositions={result.match_positions}
                      selected={result.clip_id === selectedId}
                      onRightClick={(e) => onCardRightClick(clip, e)}
                      onOpen={openEdit}
                    />
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )
      ) : activeTab === "groups" ? (
        <GroupsView onCopy={handleCopy} />
      ) : (
        <ClipList
          // Remount per tab so the old tab's rows do not fade out over the new
          // tab's rows; the new list staggers in on its own.
          key={activeTab}
          clips={clips}
          onCopy={handleCopy}
          onDelete={requestDelete}
          loading={loading}
          emptyTitle={emptyStateFor(activeTab).title}
          emptyDetail={emptyStateFor(activeTab).detail}
          bulkMode={bulkMode}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onRightClick={onCardRightClick}
          scrollToId={scrollToClipId}
          selectedId={selectedId}
          listId={LIST_ID}
          onOpen={openEdit}
        />
      )}
      </div>

      <AnimatePresence>
        {editClip && (
          <ClipEditPane
            key={editClip.id}
            clip={editClip}
            onClose={closeEdit}
            onSaved={handleEditSaved}
          />
        )}
        {browsePeer && (
          <RemoteBrowseView
            key={browsePeer.id}
            peerId={browsePeer.id}
            deviceName={browsedPeer?.name ?? browsePeer.name}
            online={bridgeState.active && (browsedPeer?.online ?? false)}
            onClose={closeBrowse}
          />
        )}
      </AnimatePresence>
      </div>

      {/* Popups and notices: a click on them never counts as leaving a pane. */}
      <div data-keep-pane className="contents">
      {/* Pinned under the list in its own space, so it never covers clips. */}
      <AnimatePresence>
        {updateNotice.visible && updateNotice.info && (
          <UpdateNotice
            key="update-notice"
            appName="SynaptClip"
            version={updateNotice.info.version}
            installing={updateNotice.installing}
            error={updateNotice.error}
            onInstall={updateNotice.install}
            onDismiss={updateNotice.dismiss}
            margin="8px 12px 12px"
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {crashReport && (
          <CrashPopup
            key="crash-popup"
            report={crashReport}
            onSend={() => setCrashReport(null)}
            onDismiss={() => setCrashReport(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {/* Waits while the tutorial is open; the clip is already in history. */}
        {receivePopup && !tutorialRequested && (
          <ClipReceivePopup
            key={receivePopup.clip_id}
            clip_id={receivePopup.clip_id}
            content={receivePopup.content}
            sender_name={receivePopup.sender_name}
            keysEnabled={receivePopupTakesKeys(layers)}
            onCopy={() => setReceivePopup(null)}
            onView={() => {
              // A received clip always lands in the full history, which the other
              // tabs may filter out, so jump back to All before scrolling to it.
              setActiveTab("all");
              setScrollToClipId(receivePopup.clip_id);
              setReceivePopup(null);
            }}
            onDismiss={() => setReceivePopup(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {guide && !blockingModal && (
          <ShortcutGuide key="shortcut-guide" groups={guide} onClose={closeGuide} />
        )}
      </AnimatePresence>

      <AnimatePresence onExitComplete={() => setWhatsNewOnScreen(false)}>
        {whatsNew && (
          <WhatsNewModal
            key="whats-new"
            title="SynaptClip was updated"
            data={whatsNew.entry}
            onDismiss={dismissWhatsNew}
            onSeeAll={openChangelog}
            onAction={() => setTutorialRequested(true)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {tutorialOpen && (
          <QuickPasteTutorial
            key="quickpaste-tutorial"
            onClose={() => {
              setTutorialRequested(false);
              focusSearch();
            }}
          />
        )}
      </AnimatePresence>
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          clip={contextMenu.clip}
          categories={categories}
          onClose={() => setContextMenu(null)}
          onCopy={() => handleCopy(contextMenu.clip.id)}
          onPin={() => handleTogglePin(contextMenu.clip)}
          onCategoryAssign={(cat) => handleAssignCategory(contextMenu.clip, cat)}
          onDelete={() => requestDelete(contextMenu.clip.id)}
          peers={bridgeState.active ? bridgeState.peers : []}
          onSendToDevice={async (peerId) => {
            await invoke("send_clip_to_peer", {
              peerId,
              content: contextMenu.clip.content,
            });
          }}
        />
      )}

      {actionMenu && (
        <ActionMenu
          key={actionMenu.clipId}
          anchor={actionMenu.anchor}
          canEdit={true}
          peers={bridgeState.active ? bridgeState.peers : []}
          onActiveChange={setMenuActiveId}
          onClose={closeActionMenu}
          onRun={(item) => {
            const id = actionMenu.clipId;
            setActionMenu(null);
            if (item === "copy") copyAndHide(id);
            else if (item === "edit") openEdit(id);
            else if (item === "delete") requestDelete(id);
          }}
          onSend={async (peerId) => {
            const clip = clipsById.get(actionMenu.clipId);
            if (!clip) throw new Error("Clip not found");
            await invoke("send_clip_to_peer", { peerId, content: clip.content });
          }}
        />
      )}

      {pendingDelete && (
        <AnchoredLayer
          key={pendingDelete.clipId}
          anchor={pendingDelete.anchor}
          onOutside={cancelDelete}
          width={400}
        >
          <InlineConfirm
            message="Delete this clip? You can undo it from the header."
            confirmLabel="Delete"
            onConfirm={confirmDelete}
            onCancel={cancelDelete}
          />
        </AnchoredLayer>
      )}
    </motion.div>
  );
}
