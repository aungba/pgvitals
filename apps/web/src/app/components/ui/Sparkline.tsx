const WIDTH = 100;
const HEIGHT = 24;

/** The recent course of one number. Decoration next to the number, so it has no axes and no label. */
export default function Sparkline({
  values: all,
  color,
  className,
  fromZero = false,
  joinGaps = false,
}: {
  values: (number | null)[];
  color: string;
  className?: string;
  /** Keeps small changes small, instead of filling the height with them. */
  fromZero?: boolean;
  /** For values that are missing because nothing happened, not because nobody looked. */
  joinGaps?: boolean;
}) {
  // Before the first value there was nothing to measure
  const values = all.slice(Math.max(0, all.findIndex((v) => v !== null)));
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  const min = fromZero ? Math.min(0, ...known) : Math.min(...known);
  const span = Math.max(...known) - min;
  const y = (v: number) => (span === 0 ? HEIGHT / 2 : HEIGHT - 2 - ((v - min) / span) * (HEIGHT - 4));

  // A missing value lifts the pen, so a gap stays a gap
  const line = values
    .map((v, i) => (v === null ? "" : `${i && (joinGaps || values[i - 1] !== null) ? "L" : "M"}${(i / (values.length - 1)) * WIDTH} ${y(v)}`))
    .join("");

  return (
    <svg className={className} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
