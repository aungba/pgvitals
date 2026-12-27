"use client";

import { useParams } from "next/navigation";
import Pooler from "../../../components/pooler/Pooler";

/** PgBouncer's connection pools. */
export default function PoolerPage() {
  const { id } = useParams<{ id: string }>();
  return <Pooler key={id} dbId={id} />;
}
