"use client";

import { useParams } from "next/navigation";
import type { ReactNode } from "react";
import NotFound from "../../components/NotFound";
import { useDatabaseMissing } from "../../lib/useDatabaseMissing";

/** The pages of one database, if it exists. */
export default function DatabaseLayout({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  if (!useDatabaseMissing(id)) return children;
  return <NotFound title="This database isn't here">It was removed from PG Vitals, or it belongs to another organization.</NotFound>;
}
