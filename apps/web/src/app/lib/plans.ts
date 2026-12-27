import { formatNumber } from "./format";

/* ===================================================================
   Plans — reads the JSON of EXPLAIN: its steps, what each one costs
   itself, and what differs between two plans
   =================================================================== */

interface RawNode {
  "Node Type": string;
  Plans?: RawNode[];
  [key: string]: unknown;
}

export interface PlanStep {
  /** Its place in the tree: "0", "0.1". */
  key: string;
  depth: number;
  /** With the kind of join: "Hash Left Join". */
  name: string;
  nodeType: string;
  table: string | null;
  /** The name of the table in the query, when it has another one. */
  alias: string | null;
  index: string | null;
  /** Estimated, with everything below it. */
  cost: number;
  /** Without the steps below it. */
  ownCost: number;
  /** Part of the whole plan, 0 to 1. Measured time for EXPLAIN ANALYZE, otherwise the estimated cost. */
  share: number;
  rows: number;
  width: number | null;
  /** Filters, index conditions, sort keys and so on. */
  conditions: [string, string][];
  /** Only after EXPLAIN ANALYZE. All loops together. */
  actual: { ms: number; ownMs: number; rows: number; loops: number } | null;
  children: PlanStep[];
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const str = (value: unknown) => (typeof value === "string" && value ? value : null);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const CONDITIONS = [
  "Index Cond", "Recheck Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter", "TID Cond", "One-Time Filter",
  "Sort Key", "Presorted Key", "Group Key", "Cache Key", "Sort Method", "Rows Removed by Filter", "Rows Removed by Join Filter", "Heap Fetches", "Subplan Name", "CTE Name", "Function Name",
];

function findRoot(json: unknown): RawNode | null {
  const first = Array.isArray(json) ? json[0] : json;
  if (!isObject(first)) return null;
  // As psql, a driver or a tool returns it
  if ("QUERY PLAN" in first) return findRoot(first["QUERY PLAN"]);
  if (isObject(first.Plan)) return findRoot(first.Plan);
  return typeof first["Node Type"] === "string" ? (first as RawNode) : null;
}

function nameOf(node: RawNode): string {
  const type = node["Node Type"];
  const join = str(node["Join Type"]);
  if (!join || join === "Inner") return type;
  return type === "Nested Loop" ? `Nested Loop ${join} Join` : type.replace(/ Join$/, ` ${join} Join`);
}

/** Null when this isn't a plan. */
export function parsePlan(json: unknown): PlanStep | null {
  const root = findRoot(json);
  if (!root) return null;

  const read = (node: RawNode, key: string, depth: number): PlanStep => {
    const children = (Array.isArray(node.Plans) ? node.Plans : []).map((child, i) => read(child, `${key}.${i}`, depth + 1));
    const cost = num(node["Total Cost"]);
    const loops = Math.max(1, num(node["Actual Loops"]));
    const ms = num(node["Actual Total Time"]) * loops;
    const table = str(node["Relation Name"]);
    const alias = str(node.Alias);
    return {
      key,
      depth,
      name: nameOf(node),
      nodeType: node["Node Type"],
      table,
      alias: alias === table ? null : alias,
      index: str(node["Index Name"]),
      cost,
      ownCost: Math.max(0, cost - children.reduce((sum, c) => sum + c.cost, 0)),
      share: 0,
      rows: num(node["Plan Rows"]),
      width: typeof node["Plan Width"] === "number" ? node["Plan Width"] : null,
      conditions: CONDITIONS.flatMap((name): [string, string][] => {
        const value = node[name];
        return value === undefined || value === null ? [] : [[name, Array.isArray(value) ? value.join(", ") : String(value)]];
      }),
      actual:
        node["Actual Total Time"] === undefined
          ? null
          : { ms, ownMs: Math.max(0, ms - children.reduce((sum, c) => sum + (c.actual?.ms ?? 0), 0)), rows: num(node["Actual Rows"]) * loops, loops },
      children,
    };
  };

  const plan = read(root, "0", 0);
  const steps = flatten(plan);
  const own = (s: PlanStep) => (plan.actual ? (s.actual?.ownMs ?? 0) : s.ownCost);
  const total = steps.reduce((sum, s) => sum + own(s), 0);
  for (const s of steps) s.share = total > 0 ? own(s) / total : 0;
  return plan;
}

/** The step, then what is below it, from top to bottom. */
export const flatten = (step: PlanStep): PlanStep[] => [step, ...step.children.flatMap(flatten)];

/** Which table or index a step reads. */
export const subjectOf = ({ table, alias, index }: PlanStep) =>
  [table && (alias ? `${table} as ${alias}` : table), index && (table ? `with ${index}` : index)].filter(Boolean).join(" ");

export const percent = (share: number) => (share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`);

/* ---- Two plans ---- */

export interface PlanChange {
  what: string;
  before: string;
  after: string;
}

/** Rows and costs are estimates that always move a little. */
const differs = (a: number, b: number) => Math.max(a, b) > 1.5 * Math.min(a, b) && Math.abs(a - b) > 1;

const isScan = (s: PlanStep) => s.table !== null;
/** What an index is read with inside a bitmap scan. */
const indexesBelow = (s: PlanStep): string[] =>
  s.index ? [s.index] : s.nodeType === "Bitmap Heap Scan" ? flatten(s).flatMap((c) => (c.index ? [c.index] : [])) : [];
const describeScan = (s: PlanStep) => [s.nodeType, ...indexesBelow(s)].join(", ");

/** What a table is read with, how many rows and at what cost, then other steps that came or went. */
export function comparePlans(before: PlanStep, after: PlanStep): PlanChange[] {
  const changes: PlanChange[] = [];
  const [old, now] = [flatten(before), flatten(after)];

  // A table can be read more than once: in order of appearance
  const byTable = (steps: PlanStep[]) => {
    const found = new Map<string, PlanStep>();
    for (const s of steps.filter(isScan)) {
      const name = s.alias ? `${s.table} as ${s.alias}` : s.table!;
      let key = name;
      for (let i = 2; found.has(key); i++) key = `${name} (${i})`;
      found.set(key, s);
    }
    return found;
  };
  const [oldScans, newScans] = [byTable(old), byTable(now)];
  for (const name of new Set([...oldScans.keys(), ...newScans.keys()])) {
    const [a, b] = [oldScans.get(name), newScans.get(name)];
    if (!a || !b) {
      changes.push({ what: name, before: a ? describeScan(a) : "Not read", after: b ? describeScan(b) : "Not read" });
      continue;
    }
    if (describeScan(a) !== describeScan(b)) changes.push({ what: `How ${name} is read`, before: describeScan(a), after: describeScan(b) });
    if (differs(a.rows, b.rows)) changes.push({ what: `Rows from ${name}`, before: formatNumber(a.rows), after: formatNumber(b.rows) });
    if (differs(a.cost, b.cost)) changes.push({ what: `Cost of reading ${name}`, before: formatNumber(a.cost), after: formatNumber(b.cost) });
  }

  const count = (steps: PlanStep[]) => {
    const counts = new Map<string, number>();
    for (const s of steps) if (!isScan(s) && s.nodeType !== "Bitmap Index Scan") counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
    return counts;
  };
  const [oldSteps, newSteps] = [count(old), count(now)];
  const times = (n: number) => (n === 0 ? "No" : n === 1 ? "Yes" : `${n} times`);
  for (const name of new Set([...oldSteps.keys(), ...newSteps.keys()])) {
    const [a, b] = [oldSteps.get(name) ?? 0, newSteps.get(name) ?? 0];
    if (a !== b) changes.push({ what: name, before: times(a), after: times(b) });
  }
  return changes;
}

/* ---- Values for $1 ---- */

/** Those of a statement, in order. Not the ones inside quotes. */
export function parametersOf(sql: string): string[] {
  const found = sql.replace(/'(?:[^']|'')*'/g, "").match(/\$\d+/g) ?? [];
  return [...new Set(found)].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/** A typed value as SQL. PostgreSQL turns '42' into the type it needs, so everything is quoted that isn't SQL already. */
export function toSqlValue(input: string): string {
  const value = input.trim();
  return /^(null|e?'[\s\S]*'(::\S+)?|array\s*\[[\s\S]*\]|\w+\([\s\S]*\))$/i.test(value) ? value : `'${value.replace(/'/g, "''")}'`;
}

/** Empty ones are left out: they get an example value. */
export const toParameters = (values: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value.trim() ? [[name, toSqlValue(value)]] : [])));
