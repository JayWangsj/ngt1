"use client";
import { useSyncExternalStore } from "react";

let unavailable = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function setDatabaseUnavailable(value: boolean) {
  if (value === unavailable) return;
  unavailable = value;
  listeners.forEach((listener) => listener());
}
export function useDatabaseUnavailable() {
  return useSyncExternalStore(
    subscribe,
    () => unavailable,
    () => false,
  );
}
