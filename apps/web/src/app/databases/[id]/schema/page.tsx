"use client";

import { useParams } from "next/navigation";
import SchemaChanges from "../../../components/schema/SchemaChanges";

/** What changed in the tables and indexes of a database. */
export default function SchemaPage() {
  const { id } = useParams<{ id: string }>();
  return <SchemaChanges key={id} dbId={id} />;
}
