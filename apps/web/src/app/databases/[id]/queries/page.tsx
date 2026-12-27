"use client";

import { useParams } from "next/navigation";
import Queries from "../../../components/queries/Queries";

/** The queries of a database and what changed in them. */
export default function QueriesPage() {
  const { id } = useParams<{ id: string }>();
  // A new key, so nothing of the last database stays on screen
  return <Queries key={id} dbId={id} />;
}
