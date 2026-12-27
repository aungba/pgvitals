"use client";

import { useSyncExternalStore } from "react";
import { CHANGED, STORAGE_KEY } from "./themeScript";

/* ===================================================================
   Theme — "system" follows the computer. The choice is stored here, and
   the script in themeScript.ts puts it on the page.
   =================================================================== */

export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY) as Theme;
    return THEMES.includes(stored) ? stored : "system";
  } catch {
    return "system"; // storage is blocked
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // storage is blocked, so the computer's setting stays
  }
  window.dispatchEvent(new Event(CHANGED));
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, readTheme, () => "system");
}
