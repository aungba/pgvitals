import type { TimeMark } from "../components/ui/TimeBar";
import type { Alert } from "./api";
import { describeProblems } from "./problems";

/** One mark for alerts of a kind that fired close together, so 47 stuck sessions don't make 47. */
export function toMarks(alerts: Alert[], window: { from: number; to: number }): TimeMark[] {
  const step = Math.max(60_000, (window.to - window.from) / 60);
  const groups = new Map<string, Alert[]>();
  for (const a of alerts) {
    const key = `${a.alertType} ${Math.floor(Date.parse(a.firedAt) / step)}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  return [...groups.values()].map((group) => {
    const [view] = describeProblems(
      group.map((a) => ({
        id: a.id, type: a.alertType, severity: a.severity, title: null,
        description: a.rootCauseHint, details: a.details ?? {}, since: a.firedAt,
      }))
    );
    return { at: Math.min(...group.map((a) => Date.parse(a.firedAt))), label: view.title, severity: view.severity };
  });
}
