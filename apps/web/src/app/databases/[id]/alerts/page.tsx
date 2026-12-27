"use client";

import { useParams } from "next/navigation";
import Alerts from "../../../components/alerts/Alerts";

/** What fired, and what to be alerted about. */
export default function AlertsPage() {
  const { id } = useParams<{ id: string }>();
  return <Alerts key={id} dbId={id} />;
}
