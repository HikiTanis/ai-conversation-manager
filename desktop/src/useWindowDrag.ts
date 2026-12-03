import { useRef, type PointerEvent } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function useWindowDrag(onTap?: () => void) {
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button,input,select,a,textarea,[role=button]")) return;
      origin.current = { id: e.pointerId, x: e.screenX, y: e.screenY };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const start = origin.current;
      if (!start || start.id !== e.pointerId || Math.hypot(start.x - e.screenX, start.y - e.screenY) < 5) return;
      origin.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
      if (isTauri()) void getCurrentWindow().startDragging().catch(() => {});
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      if (origin.current?.id !== e.pointerId) return;
      origin.current = null;
      onTap?.();
    },
    onPointerCancel() { origin.current = null; },
    onLostPointerCapture() { origin.current = null; },
  };
}
