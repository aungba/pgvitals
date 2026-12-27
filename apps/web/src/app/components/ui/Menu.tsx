"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./Menu.module.css";

/** A button that opens a panel of links and controls. Closes on Escape, on a link, or when focus or a click goes elsewhere. */
export default function Menu({
  label,
  trigger,
  triggerClassName,
  panelClassName = "",
  onOpen,
  children,
}: {
  /** Read by screen readers. */
  label: string;
  trigger: ReactNode;
  triggerClassName?: string;
  /** To open somewhere else than below, at the left. */
  panelClassName?: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  return (
    <div
      ref={root}
      className={styles.root}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !root.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className={triggerClassName}
        aria-label={label}
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {trigger}
      </button>
      {open && (
        <div
          className={`${styles.panel} ${panelClassName}`}
          onClick={(e) => {
            if ((e.target as Element).closest("a")) setOpen(false);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** Class for the links and buttons inside a menu. */
export const menuItem = styles.item;
export const menuDivider = styles.divider;
