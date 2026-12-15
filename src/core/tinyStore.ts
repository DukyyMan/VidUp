/** Minimal zustand-style store (used by the context menu and other small chrome). */
import { useSyncExternalStore } from 'react';

export function create<T extends object>(initializer: (set: (partial: Partial<T>) => void, get: () => T) => T) {
  let state: T;
  const listeners = new Set<() => void>();
  const set = (partial: Partial<T>) => {
    state = { ...state, ...partial };
    listeners.forEach(l => l());
  };
  const get = () => state;
  state = initializer(set, get);
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  };
  return {
    getState: get,
    setState: set,
    subscribe,
    useStore(): T {
      return useSyncExternalStore(subscribe, get);
    },
  };
}
