import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import type { ClipSummary, PeerSnapshot, RemoteClipErrorKind } from "../types/remote";
import {
  browseErrorMessage,
  clearsList,
  copyErrorMessage,
  filterClips,
  lastUpdatedText,
  offlineText,
  oneLinePreview,
  relativeFrom,
  remoteErrorKind,
} from "../panel/remoteMessages";
import { indexOfId, reconcileSelection, rowDown, rowUp } from "../panel/panelKeys";
import { useScrollIntoView } from "../panel/useScrollIntoView";
import { SlideInPane } from "./SlideInPane";

/** How long "Copied" stays after a copy. */
const COPIED_MS = 1500;
/** How often the relative times are refreshed while the view is open. */
const CLOCK_MS = 30000;

const LIST_ID = "remote-clip-list";

function remoteRowId(id: number): string {
  return `remote-clip-${id}`;
}

interface RemoteBrowseViewProps {
  peerId: string;
  /** The device's name as Synapt's peer list gives it. */
  deviceName: string;
  /** Whether the device is online now (changes while the view is open). */
  online: boolean;
  onClose: () => void;
}

/**
 * Another device's recent clips, fetched through Synapt. Shows the snapshot
 * kept in memory at once and fetches a fresh one in the background. Nothing
 * here is stored anywhere but React state, which goes when the view closes.
 */
export function RemoteBrowseView({ peerId, deviceName, online, onClose }: RemoteBrowseViewProps) {
  const [snapshot, setSnapshot] = useState<PeerSnapshot | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<RemoteClipErrorKind | null>(null);
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ tone: "muted" | "danger"; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Bumped per fetch; an answer is used only if it is still the latest one
  // and the view is still open for this device.
  const requestRef = useRef(0);
  const openRef = useRef(true);
  const noticeTimer = useRef<number | null>(null);

  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(id);
  }, []);

  const name = snapshot?.device_name || deviceName;

  const refresh = useCallback(() => {
    const request = ++requestRef.current;
    setFetching(true);
    // A copy message about the old list no longer applies.
    setNotice(null);
    invoke<PeerSnapshot>("browse_peer_clips", { peerId, limit: null, query: null })
      .then((fresh) => {
        if (!openRef.current || request !== requestRef.current || fresh.peer_id !== peerId) return;
        setSnapshot(fresh);
        setError(null);
        setNow(Date.now());
      })
      .catch((err: unknown) => {
        if (!openRef.current || request !== requestRef.current) return;
        const kind = remoteErrorKind(err);
        setError(kind);
        // Sharing was turned off: the backend dropped its copy, so does the view.
        if (clearsList(kind)) setSnapshot(null);
      })
      .finally(() => {
        if (openRef.current && request === requestRef.current) setFetching(false);
      });
  }, [peerId]);

  // The kept snapshot first, without any network call, then a fresh one
  // when the device is online.
  useEffect(() => {
    let current = true;
    invoke<PeerSnapshot | null>("get_cached_peer_clips", { peerId })
      .then((cached) => {
        // A fetch that already answered is newer than the cache.
        if (current && cached && cached.peer_id === peerId) setSnapshot((s) => s ?? cached);
      })
      .catch(() => undefined);
    if (online) refresh();
    filterRef.current?.focus();
    return () => {
      current = false;
    };
    // Only on open; Refresh and coming online fetch again explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId]);

  // A device that comes back online while the view is open gets fetched.
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) refresh();
    wasOnline.current = online;
  }, [online, refresh]);

  const clips: ClipSummary[] = snapshot ? filterClips(snapshot.clips, filter) : [];
  const ids = clips.map((c) => c.id);
  const idsKey = ids.join(",");

  // Keep the selection on its clip, or move to the first match.
  useEffect(() => {
    const list = idsKey === "" ? [] : idsKey.split(",").map(Number);
    setSelectedId((prev) => reconcileSelection(prev, list) ?? list[0] ?? null);
  }, [idsKey]);

  useScrollIntoView(listRef, selectedId);

  const showNotice = (tone: "muted" | "danger", text: string) => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setNotice({ tone, text });
    if (tone === "muted") {
      noticeTimer.current = window.setTimeout(() => setNotice(null), COPIED_MS);
    }
  };

  const copy = (clip: ClipSummary) => {
    if (clip.content_truncated) {
      showNotice("danger", copyErrorMessage("content_truncated"));
      return;
    }
    invoke("copy_remote_clip", { peerId, clipId: clip.id })
      .then(() => {
        if (openRef.current) showNotice("muted", "Copied");
      })
      .catch((err: unknown) => {
        if (openRef.current) showNotice("danger", copyErrorMessage(remoteErrorKind(err)));
      });
  };

  const handleFilterKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const index = indexOfId(selectedId, ids);
    if (e.key === "ArrowDown" && ids.length > 0) {
      e.preventDefault();
      setSelectedId(ids[rowDown(index, ids.length)] ?? null);
    } else if (e.key === "ArrowUp" && index >= 0) {
      e.preventDefault();
      const next = rowUp(index, ids.length);
      setSelectedId(next < 0 ? null : (ids[next] ?? null));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const clip = clips[index];
      if (clip) copy(clip);
    }
  };

  const handlePaneKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  // Outside presses go back, except on popups and notices over the panel.
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || paneRef.current?.contains(target) || target.closest("[data-keep-pane]")) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const statusLine = !online
    ? snapshot
      ? offlineText(snapshot.fetched_at, now)
      : "Device is offline."
    : snapshot
      ? lastUpdatedText(snapshot.fetched_at, now)
      : null;

  return (
    <SlideInPane
      ref={paneRef}
      label={`Clipboard of ${name}`}
      title={name}
      onBack={onClose}
      onKeyDown={handlePaneKey}
      actions={
        <button
          type="button"
          className="btn btn-secondary flex items-center gap-2"
          onClick={refresh}
          disabled={!online || fetching}
          title={online ? "Get the latest clips" : "The device is offline, so the list cannot be updated."}
        >
          <RefreshCw size={12} aria-hidden />
          <span>Refresh</span>
        </button>
      }
    >
      <div className="flex flex-col gap-2 px-3 pb-2 shrink-0">
        <div className="flex items-center justify-between gap-2 text-xs" style={{ color: "var(--muted)" }}>
          <span role="status">{statusLine}</span>
          {fetching && <span role="status">Getting the latest clips...</span>}
        </div>
        {error && (
          <p role="alert" className="error-text">
            {browseErrorMessage(error, name)}
          </p>
        )}
        <label className="input flex items-center gap-2 cursor-text">
          <input
            ref={filterRef}
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={handleFilterKey}
            aria-label={`Filter clips from ${name}`}
            placeholder="Filter this list..."
            role="combobox"
            aria-expanded={clips.length > 0}
            aria-controls={LIST_ID}
            aria-activedescendant={selectedId !== null ? remoteRowId(selectedId) : undefined}
            aria-autocomplete="list"
            className="flex-1 min-w-0 bg-transparent text-sm outline-none"
            style={{ color: "var(--text)" }}
          />
        </label>
        {notice && (
          <p
            role={notice.tone === "danger" ? "alert" : "status"}
            className={notice.tone === "danger" ? "error-text" : "text-xs"}
            style={notice.tone === "muted" ? { color: "var(--muted)" } : undefined}
          >
            {notice.text}
          </p>
        )}
      </div>

      {!snapshot ? (
        <div className="empty-state">
          <p className="empty-state-detail">
            {fetching
              ? `Asking ${name} for its clipboard...`
              : error
                ? "Nothing to show."
                : online
                  ? "Nothing to show yet."
                  : `${name} is offline and nothing was fetched from it while this app was open.`}
          </p>
        </div>
      ) : clips.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-detail">
            {snapshot.clips.length === 0 ? `${name} has no clips to share.` : "No clips match the filter."}
          </p>
        </div>
      ) : (
        <div ref={listRef} id={LIST_ID} role="listbox" aria-label={`Clips from ${name}`} className="flex-1 overflow-y-auto">
          {clips.map((clip) => (
            <div
              key={clip.id}
              id={remoteRowId(clip.id)}
              data-clip-id={clip.id}
              role="option"
              aria-selected={clip.id === selectedId}
              data-selected={clip.id === selectedId}
              className="list-row flex flex-col"
              title={clip.content_truncated ? undefined : "Click to copy"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSelectedId(clip.id);
                copy(clip);
              }}
            >
              <span className="truncate text-[13px]" style={{ fontFamily: "monospace", color: "var(--text)" }}>
                {oneLinePreview(clip.content)}
              </span>
              <span className="flex items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
                <span>{relativeFrom(clip.created_at, now)}</span>
                {clip.source_label && <span>{clip.source_label}</span>}
                {clip.pinned && <span>Pinned</span>}
                {clip.content_truncated && <span>Too long to copy from another device</span>}
              </span>
            </div>
          ))}
          {snapshot.truncated && (
            <p className="px-4 py-2 text-xs" style={{ color: "var(--muted)" }}>
              Older clips were left out to keep the list small.
            </p>
          )}
        </div>
      )}
    </SlideInPane>
  );
}
