"use client";

import { useParams } from "next/navigation";
import Indexes from "../../../components/indexes/Indexes";

/** Which indexes to drop, rebuild or create. */
export default function IndexesPage() {
  const { id } = useParams<{ id: string }>();
  return <Indexes key={id} dbId={id} />;
}
