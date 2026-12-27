"use client";

import { Button } from "./Button";
import styles from "./CodeBlock.module.css";
import { useCopy } from "./useCopy";

/** SQL or settings to run, with a copy button. */
export default function CodeBlock({ code, copyLabel = "Copy SQL" }: { code: string; copyLabel?: string }) {
  const { result, copy } = useCopy();
  return (
    <div className={styles.block}>
      <pre>{code}</pre>
      <Button variant="primary" onClick={() => copy(code)}>
        <span aria-live="polite">{result ?? copyLabel}</span>
      </Button>
    </div>
  );
}
