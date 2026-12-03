import { useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { RESULT_ITEM, ITEM_EXIT } from "../animations";
import { ClipCard } from "./ClipCard";
import { EmptyState } from "./EmptyState";
import type { Clip } from "../types/clip";
import { useScrollIntoView } from "../panel/useScrollIntoView";

// Only the first rows stagger in; later rows start at once so a long history
// never makes the user wait for the entrance to finish.
const STAGGER_CAP = 8;

interface ClipListProps {
  clips: Clip[];
  onCopy: (id: number) => void;
  onDelete: (id: number) => void;
  loading: boolean;
  emptyTitle?: string;
  emptyDetail?: string;
  bulkMode?: boolean;
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number) => void;
  onRightClick?: (clip: Clip, e: React.MouseEvent) => void;
  scrollToId?: number | null;
  /** The keyboard selection, by clip id. */
  selectedId?: number | null;
  /** Id of the list element, for the search field's aria-controls. */
  listId?: string;
  /** Double click on a row. */
  onOpen?: (id: number) => void;
}

function SkeletonRow() {
  return (
    <div className="list-row flex items-center gap-2" aria-hidden>
      <div
        className="flex-1 h-4 rounded animate-pulse"
        style={{ backgroundColor: "var(--surface-hover)" }}
      />
      <div
        className="w-10 h-3 rounded animate-pulse"
        style={{ backgroundColor: "var(--surface-hover)" }}
      />
    </div>
  );
}

export function ClipList({
  clips,
  onCopy,
  onDelete,
  loading,
  emptyTitle,
  emptyDetail,
  bulkMode,
  selectedIds,
  onToggleSelect,
  onRightClick,
  scrollToId,
  selectedId = null,
  listId,
  onOpen,
}: ClipListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  useScrollIntoView(containerRef, selectedId);

  // Bring a specific clip into view, used when the receive popup's View button
  // points at a clip that may be below the fold.
  useEffect(() => {
    if (scrollToId == null || loading) return;
    const index = clips.findIndex((c) => c.id === scrollToId);
    if (index < 0) return;
    containerRef.current?.children[index]?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [scrollToId, clips, loading]);

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto" role="status" aria-label="Loading clips">
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </div>
    );
  }

  if (clips.length === 0) {
    return <EmptyState title={emptyTitle ?? "No clips yet"} detail={emptyDetail} />;
  }

  return (
    // relative: popLayout pops removed rows out of flow against this container.
    <div
      ref={containerRef}
      id={listId}
      role="listbox"
      aria-label="Clips"
      className="flex-1 overflow-y-auto relative"
    >
      <AnimatePresence mode="popLayout">
        {clips.map((clip, index) => (
          <motion.div
            key={clip.id}
            {...RESULT_ITEM(index < STAGGER_CAP ? index : 0)}
            exit={ITEM_EXIT}
          >
            <ClipCard
              clip={clip}
              selected={clip.id === scrollToId || clip.id === selectedId}
              onCopy={onCopy}
              onDelete={onDelete}
              bulkMode={bulkMode}
              isSelected={selectedIds?.has(clip.id) ?? false}
              onToggleSelect={onToggleSelect}
              onOpen={onOpen}
              onRightClick={onRightClick ? (e) => onRightClick(clip, e) : undefined}
            />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
