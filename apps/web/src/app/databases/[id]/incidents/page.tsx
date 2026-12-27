"use client";

import { useParams } from "next/navigation";
import Incidents from "../../../components/incidents/Incidents";

/** What went wrong in a database, and why. */
export default function IncidentsPage() {
  const { id } = useParams<{ id: string }>();
  return <Incidents key={id} dbId={id} />;
}
