import { shortSql, sqlParts } from "../../lib/queries";
import styles from "./Queries.module.css";

/** One line of SQL with quiet keywords, and what tells it apart from similar ones. */
export default function Statement({ sql, note }: { sql: string; note?: string }) {
  return (
    <span className={styles.statement}>
      <span>
        {sqlParts(shortSql(sql).slice(0, 300)).map((part, i) => (part.keyword ? <i key={i}>{part.text}</i> : part.text))}
      </span>
      {note && <small> {note}</small>}
    </span>
  );
}
