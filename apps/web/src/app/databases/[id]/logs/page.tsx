"use client";

import { useParams } from "next/navigation";
import ServerEvents from "../../../components/events/ServerEvents";

/** Deadlocks, rollbacks and other things PostgreSQL counts. */
export default function LogsPage() {
  const { id } = useParams<{ id: string }>();
  return <ServerEvents key={id} dbId={id} />;
}
