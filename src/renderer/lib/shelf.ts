/** Whether a horizontal shelf has content hidden on either side, so its scroll arrows are needed. */
export interface ShelfEdges { left: boolean; right: boolean }

export function shelfEdges(t: { scrollLeft: number; clientWidth: number; scrollWidth: number }): ShelfEdges {
  return { left: t.scrollLeft > 4, right: t.scrollLeft + t.clientWidth < t.scrollWidth - 4 };
}

/** The previous value when nothing changed: returned from a state updater, React then skips the render entirely. */
export function sameEdges(prev: ShelfEdges, next: ShelfEdges): ShelfEdges {
  return prev.left === next.left && prev.right === next.right ? prev : next;
}
