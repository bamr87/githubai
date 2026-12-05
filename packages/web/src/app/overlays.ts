// The overlays any key or button can open: the ⌘K palette, the key sheet and "Improve this page". Each is a tiny
// store outside React, so the global key handler, the header button, the sidebar's buttons and the palette all open
// the same one.
import { useSyncExternalStore } from "react";

export interface Toggle {
  get(): boolean;
  set(open: boolean): void;
  toggle(): void;
  subscribe(fn: () => void): () => void;
}

export function toggleStore(initial = false): Toggle {
  let open = initial;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (next === open) return;
    open = next;
    for (const fn of listeners) fn();
  };
  return {
    get: () => open,
    set,
    toggle: () => set(!open),
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}

export const palette = toggleStore();
export const keySheet = toggleStore();
export const feedback = toggleStore();

export function useToggle(store: Toggle): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(store.subscribe, store.get, store.get);
  return [open, store.set];
}
