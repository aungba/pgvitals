const WIDTH = 100;
const HEIGHT = 24;

/** The recent course of one number. Decoration next to the number, so it has no axes and no label. */
export default function Sparkline({ values, color, className }: { values: (number | null)[]; color: string; className?: string }) {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  const min = Math.min(...known);
  const span = Math.max(...known) - min;
  const y = (v: number) => (span === 0 ? HEIGHT / 2 : HEIGHT - 2 - ((v - min) / span) * (HEIGHT - 4));

  // A missing value lifts the pen, so a gap stays a gap
  const line = values
    .map((v, i) => (v === null ? "" : `${i && values[i - 1] !== null ? "L" : "M"}${(i / (values.length - 1)) * WIDTH} ${y(v)}`))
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
