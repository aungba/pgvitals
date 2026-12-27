"use client";

import { useParams } from "next/navigation";
import Config from "../../../components/config/Config";

/** The settings of a database server. */
export default function ConfigPage() {
  const { id } = useParams<{ id: string }>();
  return <Config key={id} dbId={id} />;
}
