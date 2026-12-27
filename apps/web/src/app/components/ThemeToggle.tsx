"use client";

import { THEMES, setTheme, useTheme } from "../lib/theme";

const LABELS = {
  light: { icon: "☀️", label: "Light mode (click for dark)" },
  dark: { icon: "🌙", label: "Dark mode (click for system)" },
  system: { icon: "◐", label: "System theme (click for light)" },
};

/** Switches the theme on the public pages. The app has it in the account menu. */
export default function ThemeToggle() {
  const theme = useTheme();
  const { icon, label } = LABELS[theme];

  return (
    <button
      className="theme-toggle"
      onClick={() => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length])}
      aria-label={label}
      title={label}
    >
      <span style={{ fontSize: "0.85rem", lineHeight: 1 }}>{icon}</span>
    </button>
  );
}
