import styles from "./BlockingTree.module.css";

export interface BlockedSession {
  pid: number;
  service: string;
  /** How long it has been open or waiting: "6m 12s". */
  time: string;
  blocks?: BlockedSession[];
}

function Sessions({ sessions }: { sessions: BlockedSession[] }) {
  return (
    <ul>
      {sessions.map((s) => (
        <li key={s.pid}>
          <div>
            <code>{s.pid}</code>
            <span>{s.service}</span>
            <time>waits {s.time}</time>
          </div>
          {!!s.blocks?.length && <Sessions sessions={s.blocks} />}
        </li>
      ))}
    </ul>
  );
}

/** One session and everything that waits for it, directly or through another session. */
export default function BlockingTree({ root }: { root: BlockedSession }) {
  return (
    <div className={styles.tree}>
      <div className={styles.root}>
        <code>{root.pid}</code>
        <span>{root.service}</span>
        <time>open {root.time}</time>
      </div>
      {!!root.blocks?.length && <Sessions sessions={root.blocks} />}
    </div>
  );
}
