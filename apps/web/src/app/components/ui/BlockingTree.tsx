import styles from "./BlockingTree.module.css";

export interface BlockedSession {
  pid: number;
  service: string;
  /** How long it has been in this state: "6m 12s". */
  time: string;
  /** What the first one is doing: "idle in transaction". */
  state?: string;
  blocks?: BlockedSession[];
}

const MAX_SHOWN = 6;

const countAll = (sessions: BlockedSession[]): number => sessions.reduce((sum, s) => sum + 1 + countAll(s.blocks ?? []), 0);

function Sessions({ sessions }: { sessions: BlockedSession[] }) {
  const shown = sessions.length > MAX_SHOWN ? sessions.slice(0, MAX_SHOWN - 1) : sessions;
  const hidden = countAll(sessions.slice(shown.length));
  return (
    <ul>
      {shown.map((s) => (
        <li key={s.pid}>
          <div>
            <code>{s.pid}</code>
            <span title={s.service}>{s.service}</span>
            <time>waits {s.time}</time>
          </div>
          {!!s.blocks?.length && <Sessions sessions={s.blocks} />}
        </li>
      ))}
      {hidden > 0 && (
        <li>
          <div>
            <span>and {hidden} more</span>
          </div>
        </li>
      )}
    </ul>
  );
}

/** One session and everything that waits for it, directly or through another session. */
export default function BlockingTree({ root }: { root: BlockedSession }) {
  return (
    <div className={styles.tree}>
      <div className={styles.root}>
        <code>{root.pid}</code>
        <span title={root.service}>{root.service}</span>
        <time>
          {root.state} {root.time}
        </time>
      </div>
      {!!root.blocks?.length && <Sessions sessions={root.blocks} />}
    </div>
  );
}
