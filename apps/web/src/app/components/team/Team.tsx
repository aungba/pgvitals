"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getOrganization, getTeamMembers, inviteTeamMember, removeMember, updateMemberRole, updateOrganization, type Organization, type Role, type TeamMember } from "../../lib/api";
import { formatDate, plural } from "../../lib/format";
import { canChangeRole, canRemove, invitationText, roleLabel, ROLES } from "../../lib/team";
import { useApiToken } from "../../lib/useApiToken";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel, Row, Screen } from "../ui/Panel";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import { ErrorNote, Loading } from "../ui/states";
import form from "../ui/form.module.css";
import layout from "../ui/layout.module.css";
import styles from "./Team.module.css";

/** The organization, who is in it, and who is invited. */
export default function Team() {
  const { isReady } = useApiToken();
  const org = useQuery({ queryKey: ["org"], queryFn: getOrganization, enabled: isReady });
  const members = useQuery({ queryKey: ["members"], queryFn: getTeamMembers, enabled: isReady });
  const error = org.error ?? members.error;

  if (!org.data || !members.data) {
    return (
      <Screen title="Team">
        <Panel title="Team" flush>
          {error ? <ErrorNote onRetry={() => { org.refetch(); members.refetch(); }}>Couldn&apos;t load your team. {error.message}</ErrorNote> : <Loading label="Loading your team" lines={5} />}
        </Panel>
      </Screen>
    );
  }
  return (
    <Screen title="Team">
      {error && <ErrorNote onRetry={() => { org.refetch(); members.refetch(); }}>Couldn&apos;t refresh. {error.message}</ErrorNote>}
      {org.data.role !== "member" && (
        <Row>
          <Name key={org.data.name} org={org.data} />
          <Invite org={org.data} />
        </Row>
      )}
      <People org={org.data} members={members.data} />
    </Screen>
  );
}

function Name({ org }: { org: Organization }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(org.name);
  const save = useMutation({
    mutationFn: () => updateOrganization(name.trim()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["org"] }),
  });
  return (
    <Panel title="Organization">
      <form className={form.form} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className={form.line}>
          <label className={form.field}>
            Name
            <input className={form.input} maxLength={255} required value={name} onChange={(e) => { setName(e.target.value); save.reset(); }} />
          </label>
          <Button type="submit" variant="primary" disabled={save.isPending || !name.trim() || name.trim() === org.name}>{save.isPending ? "Saving…" : "Save"}</Button>
        </div>
        <p>People see it when you invite them.</p>
        {save.error && <ErrorNote>Not saved. {save.error.message}</ErrorNote>}
      </form>
    </Panel>
  );
}

function Invite({ org }: { org: Organization }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Exclude<Role, "owner">>("member");
  const invite = useMutation({
    mutationFn: async () => {
      const address = email.trim().toLowerCase();
      await inviteTeamMember(address, role);
      return address;
    },
    onSuccess: async () => {
      setEmail("");
      await queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });
  return (
    <Panel title="Invite someone" width={420} grow={2}>
      <form className={form.form} onSubmit={(e) => { e.preventDefault(); invite.mutate(); }}>
        <div className={form.line}>
          <label className={form.field}>
            Email address
            <input className={form.input} type="email" required placeholder="colleague@company.com" value={email} onChange={(e) => { setEmail(e.target.value); if (invite.error) invite.reset(); }} />
          </label>
          <label className={`${form.field} ${form.short}`}>
            Role
            <select className={form.input} value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              {ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </label>
          <Button type="submit" variant="primary" disabled={invite.isPending || !email.trim()}>{invite.isPending ? "Inviting…" : "Invite"}</Button>
        </div>
        <p>{ROLES.map((r) => `A${r.key === "admin" ? "n" : ""} ${r.key} ${r.text}.`).join(" ")}</p>
        {invite.error && <ErrorNote>Not invited. {invite.error.message}</ErrorNote>}
        {invite.data && (
          <div role="status" className={form.form}>
            <p className={form.works}><strong>{invite.data} is invited.</strong> PG Vitals doesn&apos;t send an email, so send them this:</p>
            <CodeBlock code={invitationText(org.name, invite.data, window.location.origin)} copyLabel="Copy message" />
          </div>
        )}
      </form>
    </Panel>
  );
}

function People({ org, members }: { org: Organization & { role: Role }; members: TeamMember[] }) {
  const [shown, setShown] = useState<string | null>(null);
  const invited = members.filter((m) => m.invited);
  const message = invited.find((m) => m.id === shown && m.email);
  return (
    <>
      <Panel
        title="People"
        flush
        aside={`${plural(members.length - invited.length, "person", "people")}${invited.length ? `, ${plural(invited.length, "open invitation")}` : ""}${org.role === "member" ? ". Owners and admins can invite" : ""}`}
      >
        <div className={styles.people}>
          <Table label="People" minWidth={560}>
            <thead>
              <tr><th scope="col">Address</th><th scope="col">Role</th><th scope="col">Since</th><th scope="col" data-num>Change</th></tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <Person key={m.id} person={m} you={org.role} shown={shown === m.id} onShow={() => setShown(shown === m.id ? null : m.id)} />
              ))}
            </tbody>
          </Table>
        </div>
      </Panel>
      {message && (
        <Panel title={`Invitation for ${message.email}`} aside={<Button onClick={() => setShown(null)}>Close</Button>}>
          <div className={layout.details}>
            <p>PG Vitals doesn&apos;t send an email. Send them this:</p>
            <CodeBlock code={invitationText(org.name, message.email!, window.location.origin)} copyLabel="Copy message" />
          </div>
        </Panel>
      )}
    </>
  );
}

function Person({ person, you, shown, onShow }: { person: TeamMember; you: Role; shown: boolean; onShow: () => void }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const reload = () => queryClient.invalidateQueries({ queryKey: ["members"] });
  const change = useMutation({ mutationFn: (role: "admin" | "member") => updateMemberRole(person.id, role), onSuccess: reload });
  const remove = useMutation({ mutationFn: () => removeMember(person.id), onSuccess: reload });
  const name = person.email ?? "this person";
  const error = change.error ?? remove.error;

  return (
    <>
      <tr>
        <th scope="row" className={styles.address}>{person.email ?? "Address not available"}{person.you && " (you)"}</th>
        <td>
          {canChangeRole(you, person) ? (
            <select
              className={`${form.input} ${styles.role}`} aria-label={`Role of ${name}`} value={change.isPending ? change.variables : person.role} disabled={change.isPending}
              onChange={(e) => change.mutate(e.target.value as "admin" | "member")}
            >
              {ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          ) : roleLabel(person.role)}
        </td>
        <td>{person.invited ? <Tag tone="warning">Invited {formatDate(person.createdAt)}</Tag> : formatDate(person.createdAt)}</td>
        <td data-num>
          {canRemove(you, person) && (asking ? (
            <span className={styles.sure}>
              {person.invited ? "Cancel the invitation?" : "They lose access at once."}
              <Button variant="primary" disabled={remove.isPending} onClick={() => remove.mutate()}>{person.invited ? "Cancel it" : "Remove"}</Button>
              <Button disabled={remove.isPending} onClick={() => setAsking(false)}>Keep</Button>
            </span>
          ) : (
            <span className={styles.sure}>
              {person.invited && <Button aria-expanded={shown} aria-label={`Message for ${name}`} onClick={onShow}>Message</Button>}
              <Button aria-label={`${person.invited ? "Cancel the invitation of" : "Remove"} ${name}`} onClick={() => setAsking(true)}>{person.invited ? "Cancel invitation" : "Remove"}</Button>
            </span>
          ))}
        </td>
      </tr>
      {error && <tr><td colSpan={4}><ErrorNote>Not changed. {error.message}</ErrorNote></td></tr>}
    </>
  );
}
