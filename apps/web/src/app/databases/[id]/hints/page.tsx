"use client";

import { useParams } from "next/navigation";
import Hints from "../../../components/hints/Hints";

/** What the checks of a database noticed. */
export default function HintsPage() {
  const { id } = useParams<{ id: string }>();
  return <Hints key={id} dbId={id} />;
}
