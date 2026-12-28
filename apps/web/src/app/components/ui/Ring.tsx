import styles from "./Ring.module.css";

const TICKS = 72;

/** How much of a limit is used, and by what. The rest of the ring stays empty. */
export default function Ring({
  used,
  limit,
  label,
  parts,
  small = false,
}: {
  used: number;
  limit: number;
  /** Follows the number: "of 200 connections". */
  label: string;
  parts: { label: string; value: number; color: string }[];
  /** Lower, when the panel beside it has little to say. */
  small?: boolean;
}) {
  const colorAt = (tick: number) => {
    let sum = 0;
    for (const part of parts) {
      sum += part.value;
      if (((tick + 0.5) / TICKS) * limit < sum) return part.color;
    }
    return "var(--c-ring-rest)";
  };
  const name = `${used} ${label}: ${parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`;

  return (
    <div className={styles.ring} data-small={small || undefined} data-tight={(limit > 0 && used / limit >= 0.8) || undefined}>
      <svg viewBox="0 0 200 200" role="img" aria-label={name}>
        {Array.from({ length: TICKS }, (_, i) => (
          <path
            key={i}
            d="M100 6V25"
            transform={`rotate(${((i + 0.5) / TICKS) * 360} 100 100)`}
            stroke={colorAt(i)}
            strokeWidth="5"
            strokeLinecap="round"
          />
        ))}
      </svg>
      <p aria-hidden="true">
        <strong>{used.toLocaleString()}</strong>
        {label}
      </p>
    </div>
  );
}
