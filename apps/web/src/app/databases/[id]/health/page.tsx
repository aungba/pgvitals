"use client";

import { useParams } from "next/navigation";
import Health from "../../../components/health/Health";

/** Vacuum, storage and replication of a database. */
export default function HealthPage() {
  const { id } = useParams<{ id: string }>();
  return <Health key={id} dbId={id} />;
}
