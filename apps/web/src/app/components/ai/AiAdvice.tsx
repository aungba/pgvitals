"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getAiProvider, getQueryAdvice, type AdviceRequest, type QueryAdvice } from "../../lib/api";
import { formatSql } from "../../lib/queries";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { ErrorNote, Loading } from "../ui/states";
import styles from "./AiAdvice.module.css";

const NAMES = { gemini: "Google Gemini", openai: "OpenAI" };
const TONE = { critical: "critical", warning: "warning", info: "neutral" } as const;
const LABEL = { critical: "Critical", warning: "Warning", info: "Info" };

/**
 * Advice for one query. Nothing is sent before the user presses the button, and the
 * answer stays until they ask again. Keep it mounted while it is closed.
 */
export default function AiAdvice({ dbId, query, open, onClose, onTest }: {
  dbId: string;
  query: Omit<AdviceRequest, "rulesOnly">;
  open: boolean;
  onClose: () => void;
  /** Tests an index with HypoPG. */
  onTest?: (ddl: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  const provider = useQuery({ queryKey: ["ai-provider", dbId], queryFn: async () => (await getAiProvider(dbId)).provider, enabled: open, staleTime: 5 * 60_000 });
  const advice = useMutation({ mutationFn: (rulesOnly: boolean) => getQueryAdvice(dbId, { ...query, rulesOnly }) });
  const name = provider.data && NAMES[provider.data];

  let body: ReactNode;
  if (advice.isPending) {
    body = <Loading label={advice.variables ? "Checking the query" : `Waiting for ${name}`} lines={5} />;
  } else if (advice.data) {
    body = <Answer advice={advice.data} original={query.queryText} onTest={onTest && ((ddl) => { onClose(); onTest(ddl); })} />;
  } else if (provider.error) {
    body = <ErrorNote onRetry={() => provider.refetch()}>Couldn&apos;t check whether an AI is set up. {provider.error.message}</ErrorNote>;
  } else if (provider.isPending) {
    body = <Loading label="Checking whether an AI is set up" />;
  } else {
    body = (
      <>
        <p>
          {name
            ? `This sends the SQL below${query.planJson ? ", its plan" : ""} and its average time to ${name}. It leaves your server. The built-in rules don't send anything.`
            : "No AI is set up on this server. The built-in rules look for common problems, and send nothing."}
        </p>
        <CodeBlock code={formatSql(query.queryText)} />
      </>
    );
  }

  const again = !!advice.data || !!advice.error;
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="advice-title" onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()}>
      <div className={styles.window}>
        <header>
          <h2 id="advice-title">Advice for this query</h2>
          <Button onClick={onClose}>Close</Button>
        </header>
        <div className={`${layout.details} ${styles.body}`}>
          {advice.error && <ErrorNote>No advice. {advice.error.message}</ErrorNote>}
          {body}
        </div>
        {provider.isSuccess && !advice.isPending && (
          <footer>
            {name && <Button variant={advice.data ? "secondary" : "primary"} onClick={() => advice.mutate(false)}>{advice.error ? "Try again" : again ? `Ask ${name} again` : `Ask ${name}`}</Button>}
            <Button variant={name || advice.data ? "secondary" : "primary"} onClick={() => advice.mutate(true)}>{!name && again ? "Check again" : "Use the built-in rules"}</Button>
          </footer>
        )}
      </div>
    </dialog>
  );
}

function Answer({ advice, original, onTest }: { advice: QueryAdvice; original: string; onTest?: (ddl: string) => void }) {
  const { summary, bottlenecks, rewrittenSql, recommendedIndexes, provider } = advice;
  return (
    <>
      <p className={styles.summary}>{summary}</p>
      <p>{provider === "rules" ? "From the built-in rules, which only look at the SQL and its plan." : `Written by ${NAMES[provider]}. It can be wrong, so test it first.`}</p>

      {bottlenecks.length > 0 && (
        <section>
          <h3>What slows it down</h3>
          <ul className={styles.list}>
            {bottlenecks.map((b, i) => (
              <li key={i}>
                <strong>{b.title}</strong> <Tag tone={TONE[b.severity]}>{LABEL[b.severity]}</Tag>
                <p>{b.explanation}</p>
                {b.suggestion && <p className={styles.todo}>{b.suggestion}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {recommendedIndexes.length > 0 && (
        <section>
          <h3>{recommendedIndexes.length === 1 ? "An index that may help" : "Indexes that may help"}</h3>
          <ul className={styles.list}>
            {recommendedIndexes.map((index, i) => (
              <li key={i}>
                <CodeBlock code={index.indexDdl} />
                <p>{index.reason}</p>
                {onTest && <Button onClick={() => onTest(index.indexDdl)}>Test this index</Button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {rewrittenSql && (
        <section>
          <h3>Another way to write it</h3>
          <CodeBlock code={rewrittenSql} />
          <p>Check that it returns the same rows.</p>
          <details>
            <summary>The query as it is now</summary>
            <CodeBlock code={formatSql(original)} />
          </details>
        </section>
      )}
    </>
  );
}
