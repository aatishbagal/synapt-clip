import { useRef, useEffect, useState, useCallback } from "react";
import { Search, X, Loader2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { SearchResult } from "../types/search";
import { caretAtEnd } from "../panel/panelKeys";

/** What the panel needs to know to decide what a key in the field means. */
export interface SearchKeyInfo {
  /** The text in the field, as typed. */
  query: string;
  /** Whether the caret is at the end with nothing selected. */
  caretAtEnd: boolean;
}

interface SearchBarProps {
  onResults: (results: SearchResult[], query: string) => void;
  onClear: () => void;
  onEscape: () => void;
  /** Called when a search fails, so the panel can explain it. */
  onError?: (err: unknown) => void;
  /**
   * Asked first about every key. Returns true when the panel handled it, so
   * the field does nothing more with it.
   */
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>, info: SearchKeyInfo) => boolean;
  /** The field, so the panel can give focus back to it. */
  inputRef?: React.RefObject<HTMLInputElement>;
  /** Id of the selected row, announced while focus stays in the field. */
  activeDescendant?: string;
  /** Id of the list the field drives. */
  controls?: string;
  /** Changing this number clears the field, for the panel's own resets. */
  clearRequest?: number;
}

const DEBOUNCE_MS = 150;

export function SearchBar({
  onResults,
  onClear,
  onEscape,
  onError,
  onKey,
  inputRef: externalRef,
  activeDescendant,
  controls,
  clearRequest = 0,
}: SearchBarProps) {
  const ownRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef ?? ownRef;
  // Bumped on every search and every clear. A result is used only if no newer
  // search or clear happened while it was on its way.
  const requestRef = useRef(0);
  const timeoutRef = useRef<number | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, [inputRef]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const runSearch = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      const request = ++requestRef.current;
      if (trimmed === "") {
        onClear();
        setLoading(false);
        return;
      }
      setLoading(true);
      invoke<SearchResult[]>("search_clips", { query: trimmed })
        .then((results) => {
          if (request === requestRef.current) onResults(results, trimmed);
        })
        .catch((err: unknown) => {
          if (request === requestRef.current) onError?.(err);
        })
        .finally(() => {
          if (request === requestRef.current) setLoading(false);
        });
    },
    [onClear, onResults, onError],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const next = e.target.value;
      setQuery(next);
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = window.setTimeout(() => {
        runSearch(next);
      }, DEBOUNCE_MS);
    },
    [runSearch],
  );

  const handleClear = useCallback(() => {
    setQuery("");
    requestRef.current += 1;
    setLoading(false);
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
    }
    onClear();
    inputRef.current?.focus();
  }, [onClear, inputRef]);

  useEffect(() => {
    if (clearRequest > 0) handleClear();
    // Only a new request clears; handleClear changing identity does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearRequest]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      const el = e.currentTarget;
      if (onKey?.(e, { query, caretAtEnd: caretAtEnd(el.value, el.selectionStart, el.selectionEnd) })) {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (query) {
          handleClear();
        } else {
          onEscape();
        }
      }
    },
    [query, handleClear, onEscape, onKey],
  );

  // Header and search share one --bg surface; the field itself is the
  // DESIGN.md input (--surface, 1px border, 8px radius, accent border on focus).
  return (
    <div className="px-3 pb-2 shrink-0" style={{ backgroundColor: "var(--bg)" }}>
      <label className="input flex items-center gap-2 cursor-text">
        <Search size={16} style={{ color: "var(--muted)" }} className="shrink-0" aria-hidden />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          aria-label="Search clips"
          role="combobox"
          aria-expanded={controls !== undefined}
          aria-controls={controls}
          aria-activedescendant={activeDescendant}
          aria-autocomplete="list"
          placeholder="Search clips..."
          className="flex-1 min-w-0 bg-transparent text-sm outline-none"
          style={{ color: "var(--text)" }}
        />
        {loading && (
          <Loader2
            size={14}
            role="status"
            aria-label="Searching"
            className="animate-spin shrink-0"
            style={{ color: "var(--muted)" }}
          />
        )}
        {query && !loading && (
          <button
            type="button"
            onClick={handleClear}
            title="Clear search"
            aria-label="Clear search"
            className="icon-button"
          >
            <X size={14} />
          </button>
        )}
      </label>
    </div>
  );
}
