"use client";

import { useParams } from "next/navigation";
import Now from "../../components/now/Now";

/** The first page of a database. */
export default function DatabasePage() {
  const { id } = useParams<{ id: string }>();
  // A new key, so nothing of the last database stays on screen
  return <Now key={id} dbId={id} />;
}
