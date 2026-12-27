"use client";

import { useEffect, useState } from "react";

/** Copies a text, and says for two seconds how that went. */
export function useCopy() {
  const [result, setResult] = useState<"Copied" | "Copy failed" | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 2000);
    return () => clearTimeout(timer);
  }, [result]);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("Copied");
    } catch {
      setResult("Copy failed");
    }
  };
  return { result, copy };
}
