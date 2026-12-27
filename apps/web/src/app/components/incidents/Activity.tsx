"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addIncidentNote, deleteIncidentNote, type IncidentNote, type IncidentResponse } from "../../lib/api";
import { describeActivity } from "../../lib/incidents";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import form from "../ui/form.module.css";
import { ErrorNote } from "../ui/states";
import styles from "./Incidents.module.css";

/** What happened, who got a message, and what the team wrote. The newest first. */
export default function Activity({ dbId, data, time }: { dbId: string; data: IncidentResponse; time: (at: string) => string }) {
  const { incident, notes } = data;
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["incident", dbId, incident.id] });
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: (body: string) => addIncidentNote(dbId, incident.id, body),
    onSuccess: () => {
      setText("");
      return refresh();
    },
  });

  const rows = [
    ...incident.activity.map((a, i) => ({ key: `${a.at} ${a.kind} ${i}`, at: a.at, text: describeActivity(a), note: null })),
    ...notes.map((note) => ({ key: note.id, at: note.createdAt, text: "", note })),
  ].reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return (
    <Panel title="Activity and notes" flush>
      <form
        className={styles.write}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add.mutate(text.trim());
        }}
      >
        <textarea className={form.input} rows={1} maxLength={4000} aria-label="Note for your team" placeholder="Add a note for your team" value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" disabled={!text.trim() || add.isPending}>Add</Button>
      </form>
      {add.error && <ErrorNote>Your note wasn&apos;t saved. {add.error.message}</ErrorNote>}
      <ul className={styles.log} aria-label="Activity">
        {rows.map(({ key, at, text: what, note }) => (
          <li key={key}>
            <time dateTime={at}>{time(at)}</time>
            {note ? <Note dbId={dbId} incidentId={incident.id} note={note} onDeleted={refresh} /> : <span>{what}</span>}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Note({ dbId, incidentId, note, onDeleted }: { dbId: string; incidentId: string; note: IncidentNote; onDeleted: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const remove = useMutation({ mutationFn: () => deleteIncidentNote(dbId, incidentId, note.id), onSuccess: onDeleted });
  return (
    <div className={styles.noteText}>
      <strong>{note.author}</strong>
      {note.canDelete && !asking && <button type="button" onClick={() => setAsking(true)}>Delete</button>}
      <p>{note.body}</p>
      {asking && (
        <div className={styles.actions} role="group" aria-label="Delete this note?">
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>Delete this note</Button>
          <Button onClick={() => setAsking(false)}>Keep it</Button>
        </div>
      )}
      {remove.error && <ErrorNote>It wasn&apos;t deleted. {remove.error.message}</ErrorNote>}
    </div>
  );
}
