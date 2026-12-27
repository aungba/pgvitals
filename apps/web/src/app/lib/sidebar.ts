"use client";

import { useSyncExternalStore } from "react";
import { SIDEBAR_KEY, SMALL } from "./sidebarScript";

/* Whether the sidebar is minimized: data-sidebar on <html>, and stored for the next visit. */

const listeners = new Set<() => void>();
const isSmall = () => document.documentElement.getAttribute("data-sidebar") === SMALL;

export function setSidebarSmall(small: boolean) {
  if (small) document.documentElement.setAttribute("data-sidebar", SMALL);
  else document.documentElement.removeAttribute("data-sidebar");
  try {
    if (small) localStorage.setItem(SIDEBAR_KEY, SMALL);
    else localStorage.removeItem(SIDEBAR_KEY);
  } catch {
    // storage is blocked, so it lasts until the next page load
  }
  listeners.forEach((l) => l());
}

export const useSidebarSmall = () =>
  useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    isSmall,
    () => false,
  );
