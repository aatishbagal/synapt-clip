import { useEffect, type RefObject } from "react";

/**
 * Keep the selected clip's row in view inside `container`. Scrolls only as far
 * as needed and without smooth scrolling, so holding an arrow key never makes
 * the list lag behind or jump.
 */
export function useScrollIntoView(container: RefObject<HTMLElement>, selectedId: number | null) {
  useEffect(() => {
    if (selectedId === null) return;
    const row = container.current?.querySelector<HTMLElement>(`[data-clip-id="${selectedId}"]`);
    row?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [container, selectedId]);
}
