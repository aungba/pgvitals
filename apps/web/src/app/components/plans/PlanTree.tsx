"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { formatMs, formatNumber } from "../../lib/format";
import { flatten, percent, subjectOf, type PlanStep } from "../../lib/plans";
import { Button } from "../ui/Button";
import { Numbers } from "../ui/DetailsPanel";
import layout from "../ui/layout.module.css";
import styles from "./Plans.module.css";

/** How much larger the app is shown. Positions on the screen include it, scrolling and widths don't. */
const scaleOf = (el: HTMLElement) => el.getBoundingClientRect().width / el.offsetWidth || 1;
const clamp = (zoom: number) => Math.min(1.5, Math.max(0.3, zoom));

/** The steps of a plan as boxes. Each uses the rows of the ones below it. */
export default function PlanTree({ plan }: { plan: PlanStep }) {
  const area = useRef<HTMLDivElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);

  const steps = flatten(plan);
  const parents = steps.filter((s) => s.children.length > 0);
  const step = steps.find((s) => s.key === selected);

  const fit = () => {
    if (!area.current || !tree.current) return;
    const natural = tree.current.getBoundingClientRect().width / scaleOf(area.current) / zoom;
    setZoom(clamp(Math.min(1, area.current.clientWidth / natural)));
  };
  // A wide tree starts small enough to see all of it, but large enough to read
  useEffect(() => {
    if (!area.current || !tree.current) return;
    const { clientWidth, scrollWidth } = area.current;
    if (scrollWidth > clientWidth) setZoom(Math.max(0.65, clientWidth / scrollWidth));
    area.current.scrollLeft = (area.current.scrollWidth - clientWidth) / 2;
    // Only when another plan is shown
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan]);

  // Touch screens scroll by themselves
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const scale = scaleOf(e.currentTarget);
    e.currentTarget.scrollLeft = drag.current.left - (e.clientX - drag.current.x) / scale;
    e.currentTarget.scrollTop = drag.current.top - (e.clientY - drag.current.y) / scale;
  };

  const toggle = (key: string) => {
    const next = new Set(closed);
    if (!next.delete(key)) next.add(key);
    setClosed(next);
  };

  return (
    <div className={layout.details}>
      <div className={styles.tools}>
        <Button aria-label="Zoom out" onClick={() => setZoom(clamp(zoom - 0.15))}>−</Button>
        <Button aria-label="Zoom in" onClick={() => setZoom(clamp(zoom + 0.15))}>+</Button>
        <Button onClick={fit}>Fit</Button>
        <Button onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</Button>
        {parents.length > 1 && (
          <Button onClick={() => setClosed(closed.size ? new Set() : new Set(parents.map((s) => s.key)))}>{closed.size ? "Open all" : "Close all"}</Button>
        )}
        <span>{plan.actual ? "The bar is a step's own part of the measured time." : "The bar is a step's own part of the estimated cost."} Pick a step for its details.</span>
      </div>

      <div ref={area} className={styles.area} role="region" aria-label="Plan tree" tabIndex={0} onPointerDown={start} onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
        <div ref={tree} className={styles.tree} style={{ zoom }}>
          <ul><Branch step={plan} closed={closed} selected={selected} onToggle={toggle} onSelect={(key) => setSelected(key === selected ? null : key)} /></ul>
        </div>
      </div>

      {step && (
        <section className={styles.step} aria-label="Step">
          <h3>{step.name} {subjectOf(step)}</h3>
          <Numbers
            items={[
              ["Own part", percent(step.share), step.share >= 0.5],
              ["Own cost", formatNumber(step.ownCost)],
              ["With steps below", formatNumber(step.cost)],
              ["Rows expected", formatNumber(step.rows)],
              ["Rows found", step.actual && formatNumber(step.actual.rows)],
              ["Own time", step.actual && formatMs(step.actual.ownMs)],
              ["Runs", step.actual && step.actual.loops.toLocaleString()],
              ["Bytes per row", step.width === null ? null : String(step.width)],
            ]}
          />
          <Conditions step={step} />
        </section>
      )}
    </div>
  );
}

function Branch({ step, closed, selected, onToggle, onSelect }: {
  step: PlanStep;
  closed: ReadonlySet<string>;
  selected: string | null;
  onToggle: (key: string) => void;
  onSelect: (key: string) => void;
}) {
  const open = !closed.has(step.key);
  const subject = subjectOf(step);
  const rows = step.actual ? step.actual.rows : step.rows;
  return (
    <li>
      <div className={styles.node} data-hot={step.share >= 0.5 || undefined} data-open={step.key === selected || undefined}>
        <button type="button" aria-expanded={step.key === selected} onClick={() => onSelect(step.key)}>
          <strong>{step.name}</strong>
          {subject && <code>{subject}</code>}
          <span className={styles.bar} aria-hidden="true"><i style={{ width: `${step.share * 100}%` }} /></span>
          <span>
            <b>{percent(step.share)}</b>
            <span>{step.actual ? formatMs(step.actual.ownMs) : `cost ${formatNumber(step.ownCost)}`}</span>
            <span>{formatNumber(rows)} {rows === 1 ? "row" : "rows"}</span>
          </span>
        </button>
        {step.children.length > 0 && (
          <button type="button" className={styles.fold} aria-expanded={open} aria-label={`Steps below ${step.name}`} onClick={() => onToggle(step.key)}>
            {open ? "−" : `+${flatten(step).length - 1}`}
          </button>
        )}
      </div>
      {open && step.children.length > 0 && (
        <ul>{step.children.map((c) => <Branch key={c.key} step={c} closed={closed} selected={selected} onToggle={onToggle} onSelect={onSelect} />)}</ul>
      )}
    </li>
  );
}

export function Conditions({ step }: { step: PlanStep }) {
  if (step.conditions.length === 0) return null;
  return (
    <dl className={styles.conditions}>
      {step.conditions.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}
    </dl>
  );
}
