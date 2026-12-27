import styles from "./Switch.module.css";

/** Turns one thing on or off. */
export default function Switch({
  label,
  checked,
  onChange,
  disabled,
}: {
  /** Read by screen readers. */
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className={styles.switch}
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
