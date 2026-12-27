import type { Metadata } from "next";
import PublicPage from "../components/public/PublicPage";
import Quickstart from "../components/public/Quickstart";

export const metadata: Metadata = { title: "Quickstart · PG Vitals", description: "Watch a PostgreSQL database in four steps." };

export default function QuickstartPage() {
  return (
    <PublicPage narrow title="Watch your first database" intro="Four steps. You install nothing on the server.">
      <Quickstart />
    </PublicPage>
  );
}
