import type { ReactNode } from "react";
import { LinkButton } from "./ui/Button";
import { Panel, Screen } from "./ui/Panel";
import layout from "./ui/layout.module.css";

/** For an address that leads nowhere, with a way out. */
export default function NotFound({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Screen title={title}>
      <Panel title={title}>
        <p className={layout.note}>{children}</p>
        <LinkButton variant="primary" href="/">All databases</LinkButton>
      </Panel>
    </Screen>
  );
}
