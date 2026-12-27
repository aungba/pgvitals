"use client";

import { useParams } from "next/navigation";
import Plans from "../../../components/plans/Plans";

/** How PostgreSQL runs the queries of a database. */
export default function PlansPage() {
  const { id } = useParams<{ id: string }>();
  return <Plans key={id} dbId={id} />;
}
