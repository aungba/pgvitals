"use client";

import { useEffect, useState } from "react";
import { Button } from "./Button";
import styles from "./CodeBlock.module.css";

/** SQL or settings to run, with a copy button. */
export default function CodeBlock({ code, copyLabel = "Copy SQL" }: { code: string; copyLabel?: string }) {
  const [result, setResult] = useState<"Copied" | "Copy failed" | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 2000);
    return () => clearTimeout(timer);
  }, [result]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setResult("Copied");
    } catch {
      setResult("Copy failed");
    }
  };

  return (
    <div className={styles.block}>
      <pre>{code}</pre>
      <Button variant="primary" onClick={copy}>
        <span aria-live="polite">{result ?? copyLabel}</span>
      </Button>
    </div>
  );
}
