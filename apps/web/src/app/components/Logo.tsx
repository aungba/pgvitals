/** The mark of PG Vitals. The icons in app/ are drawn the same. */
export default function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="9" fill="var(--c-button)" />
      <path
        d="M5 15h4l3-7 4 13 3-6h4"
        fill="none"
        stroke="var(--c-button-text)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
