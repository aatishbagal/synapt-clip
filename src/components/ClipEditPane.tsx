import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Clip } from "../types/clip";
import { relativeTime } from "../utils/time";
import {
  characterCount,
  characterCountLabel,
  isClipEditError,
  isDirty,
  leaveDecision,
  type LeaveDecision,
  loadErrorMessage,
  saveErrorMessage,
  unchangedMessage,
} from "../panel/editState";
import { SlideInPane } from "./SlideInPane";
import { InlineConfirm } from "./InlineConfirm";
import { EmptyState } from "./EmptyState";

/** Mirrors `edit::SaveEditResult`. */
interface SaveEditResult {
  created: boolean;
  clip: Clip | null;
  copied: boolean;
}

/** Wait this long before showing a loading line, so a quick load shows nothing. */
const LOADING_DELAY_MS = 300;

/** Whether to name Cmd (macOS) or Ctrl (elsewhere) in the save-and-copy hint. */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

type Phase =
  | { kind: "loading"; visible: boolean }
  | { kind: "ready"; original: string }
  | { kind: "missing"; message: string };

type Notice = { tone: "muted" | "danger"; text: string } | null;

interface ClipEditPaneProps {
  /** The clip as the list has it, for the age and source line. */
  clip: Clip;
  onClose: () => void;
  /** A new clip was saved. `copyRequested` is whether the user asked to copy it too. */
  onSaved: (saved: Clip, copied: boolean, copyRequested: boolean) => void;
}

/** Where the clip came from, in the same words as the clip list. */
function sourceLabel(clip: Clip): string | null {
  if (clip.source_app === "synapt") return `From ${clip.sender_name ?? "another device"}`;
  return clip.source_app;
}

/**
 * View a clip's full text and save an edit as a new clip. The original is
 * never changed. The text area is not controlled by React, so a clip near the
 * 1 MB limit does not re-render on every key press.
 */
export function ClipEditPane({ clip, onClose, onSaved }: ClipEditPaneProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading", visible: false });
  const [dirty, setDirty] = useState(false);
  const [count, setCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const paneRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  const countFrame = useRef<number | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (countFrame.current !== null) cancelAnimationFrame(countFrame.current);
    };
  }, []);

  // Full text from the database, never the list's copy. An answer for a clip
  // that is no longer the one shown is dropped.
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      if (current) setPhase((p) => (p.kind === "loading" ? { kind: "loading", visible: true } : p));
    }, LOADING_DELAY_MS);
    invoke<string>("get_clip_content", { id: clip.id })
      .then((text) => {
        if (!current) return;
        setPhase({ kind: "ready", original: text });
        setCount(characterCount(text));
        setDirty(false);
      })
      .catch((err: unknown) => {
        if (!current) return;
        if (!isClipEditError(err)) console.error("Could not open the clip:", err);
        setPhase({ kind: "missing", message: loadErrorMessage(err) });
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [clip.id]);

  const original = phase.kind === "ready" ? phase.original : null;

  // Focus moves into the editor once the text is there, caret at the start.
  useEffect(() => {
    if (original === null) return;
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(0, 0);
    el.scrollTop = 0;
  }, [original]);

  const handleInput = useCallback(
    (e: React.FormEvent<HTMLTextAreaElement>) => {
      const value = e.currentTarget.value;
      setDirty(isDirty(original, value));
      setNotice(null);
      // At most one count per frame, so holding a key in a large clip stays smooth.
      if (countFrame.current === null) {
        countFrame.current = requestAnimationFrame(() => {
          countFrame.current = null;
          setCount(characterCount(editorRef.current?.value ?? ""));
        });
      }
    },
    [original],
  );

  const requestLeave = useCallback((): LeaveDecision => {
    const decision = leaveDecision({ dirty, saving: savingRef.current });
    if (decision === "leave") onClose();
    else if (decision === "confirm") setConfirmLeave(true);
    return decision;
  }, [dirty, onClose]);

  const save = useCallback(
    (copy: boolean) => {
      const el = editorRef.current;
      if (!el || original === null || savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      setNotice(null);
      invoke<SaveEditResult>("save_edited_clip", {
        originalId: clip.id,
        content: el.value,
        copyToClipboard: copy,
      })
        .then((result) => {
          if (!mounted.current) return;
          if (result.created && result.clip) {
            onSaved(result.clip, result.copied, copy);
          } else {
            setNotice({ tone: "muted", text: unchangedMessage(copy, result.copied) });
          }
        })
        .catch((err: unknown) => {
          if (!isClipEditError(err)) console.error("Could not save the clip:", err);
          if (mounted.current) setNotice({ tone: "danger", text: saveErrorMessage(err) });
        })
        .finally(() => {
          savingRef.current = false;
          if (mounted.current) setSaving(false);
        });
    },
    [clip.id, original, onSaved],
  );

  // A press anywhere outside the pane counts as leaving, except on the
  // popups and notices that sit over or under it.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || paneRef.current?.contains(target)) return;
      if (target.closest("[data-keep-pane]")) return;
      // When the click asks first, keep focus on the question instead of
      // letting the click move it to whatever was pressed.
      if (requestLeave() !== "leave") e.preventDefault();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [requestLeave]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // The discard confirmation answers its own keys first.
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      requestLeave();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && original !== null) {
      // Cmd+Enter on macOS, Ctrl+Enter elsewhere; either works everywhere.
      e.preventDefault();
      e.stopPropagation();
      save(true);
    }
  };

  const source = sourceLabel(clip);
  const monospace = clip.category === "Code";
  const modifier = IS_MAC ? "Cmd" : "Ctrl";

  return (
    <SlideInPane ref={paneRef} label="Edit clip" title="View and edit" onBack={() => void requestLeave()} onKeyDown={handleKeyDown}>
      {phase.kind === "missing" ? (
        <EmptyState
          title={phase.message}
          action={
            <button type="button" className="btn btn-secondary" onClick={onClose} autoFocus>
              Back
            </button>
          }
        />
      ) : phase.kind === "loading" ? (
        <div className="flex-1 px-4 py-3 text-xs" role="status" style={{ color: "var(--muted)" }}>
          {phase.visible ? "Loading the clip..." : null}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col gap-2 px-3 pb-3">
          <div className="flex items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
            <span>Copied {relativeTime(clip.created_at)}</span>
            {source && <span>{source}</span>}
            {clip.category && <span>{clip.category}</span>}
          </div>
          <textarea
            ref={editorRef}
            defaultValue={phase.original}
            onInput={handleInput}
            aria-label="Clip text"
            spellCheck={!monospace}
            className="input editor flex-1 min-h-0 resize-none text-[13px]"
            style={{ fontFamily: monospace ? "monospace" : "inherit", lineHeight: "20px" }}
          />
          {confirmLeave ? (
            <InlineConfirm
              message="Discard your changes?"
              confirmLabel="Discard"
              onConfirm={onClose}
              onCancel={() => {
                setConfirmLeave(false);
                editorRef.current?.focus();
              }}
            />
          ) : (
            <>
              {notice && (
                <p
                  role={notice.tone === "danger" ? "alert" : "status"}
                  className={notice.tone === "danger" ? "error-text" : "text-xs"}
                  style={notice.tone === "muted" ? { color: "var(--muted)" } : undefined}
                >
                  {notice.text}
                </p>
              )}
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col min-w-0 text-xs" style={{ color: "var(--muted)" }}>
                  <span>{characterCountLabel(count)}</span>
                  <span>The original clip is kept. Saving adds a new clip at the top.</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={saving}
                    onClick={() => save(false)}
                  >
                    Save as new clip
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={saving}
                    title={`Save and copy (${modifier}+Enter)`}
                    onClick={() => save(true)}
                  >
                    Save and copy
                  </button>
                </div>
              </div>
            </>
          )}
          {/* Tells screen readers when there are unsaved changes. */}
          <span className="sr-only" aria-live="polite">
            {dirty ? "Unsaved changes" : ""}
          </span>
        </div>
      )}
    </SlideInPane>
  );
}
