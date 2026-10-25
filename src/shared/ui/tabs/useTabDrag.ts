import { useState, useCallback, type DragEvent } from "react";

/** HTML5 drag-and-drop reordering for a tab strip. Returns props to spread on each tab. */
export function useTabDrag(onMove: (fromId: string, toId: string) => void) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const reset = useCallback(() => {
    setDragId(null);
    setOverId(null);
  }, []);

  const dragProps = useCallback(
    (id: string) => ({
      draggable: true,
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", id);
        setDragId(id);
      },
      onDragOver: (e: DragEvent) => {
        if (!dragId) return;
        e.preventDefault();
        if (overId !== id) setOverId(id);
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        if (dragId && dragId !== id) onMove(dragId, id);
        reset();
      },
      onDragEnd: reset,
    }),
    [dragId, overId, onMove, reset]
  );

  return { dragId, overId, dragProps };
}
