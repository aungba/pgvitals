import { ApiError } from "../../lib/api";
import { LinkButton } from "./Button";
import { Panel } from "./Panel";
import layout from "./layout.module.css";

/** The organization's plan doesn't have this page. */
export const isLocked = (error: unknown) => error instanceof ApiError && error.status === 403;
/** For queries: that answer stays the same, so asking again is no use. */
export const retryUnlessLocked = (count: number, error: Error) => count < 2 && !isLocked(error);

/** Shown instead of a page that needs a paid plan. */
export default function PlanNeeded({ page, what }: { page: string; what: string }) {
  return (
    <Panel title={`${page} needs the Pro or Team plan`}>
      <div className={layout.details}>
        <p>{what}</p>
        <div className={layout.actions}><LinkButton href="/settings/billing" variant="primary">See the plans</LinkButton></div>
      </div>
    </Panel>
  );
}
