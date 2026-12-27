"use client";

import { EVENT_TEXTS, eventName, eventTitle, isEventType, type ServerEvent } from "../../lib/events";
import { queriesAround } from "../../lib/queryPeriod";
import { LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import DetailsPanel from "../ui/DetailsPanel";
import layout from "../ui/layout.module.css";

/** One event: why it happens, and how to prevent it. */
export default function EventDetails({ dbId, event, when, onClose }: { dbId: string; event: ServerEvent; when: string; onClose: () => void }) {
  const text = isEventType(event.type) ? EVENT_TEXTS[event.type] : null;

  return (
    <DetailsPanel title={eventName(event.type)} onClose={onClose}>
      <h3 className={layout.headline}>{eventTitle(event)}</h3>
      <p>{when}{event.from === event.to ? ", in the 5 minutes before" : `, noticed in ${event.checks} checks`}</p>
      {!text && <p>{event.message}</p>}
      {text && <p>{text.why}</p>}
      {event.sampleQuery && (
        <section>
          <h3>One of the statements</h3>
          <CodeBlock code={event.sampleQuery} />
          {event.userName && <p>Run by {event.userName}</p>}
        </section>
      )}
      {text && (
        <section>
          <h3>What to do</h3>
          <ul className={layout.tips}>{text.todo.map((t) => <li key={t}>{t}</li>)}</ul>
        </section>
      )}
      {text?.code && (
        <section>
          <CodeBlock code={text.code.text} copyLabel="Copy" />
          <p>{text.code.note}</p>
        </section>
      )}
      <div className={layout.actions}>
        <LinkButton href={`/databases/${dbId}?at=${encodeURIComponent(event.to)}`}>Open this moment</LinkButton>
        <LinkButton href={queriesAround(dbId, event.to)}>Queries at this time</LinkButton>
        {text?.links?.map((l) => <LinkButton key={l.path} href={`/databases/${dbId}${l.path}`}>{l.label}</LinkButton>)}
      </div>
    </DetailsPanel>
  );
}
