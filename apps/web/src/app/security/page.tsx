import type { Metadata } from "next";
import PublicPage from "../components/public/PublicPage";
import Security from "../components/public/Security";

export const metadata: Metadata = { title: "Security · PG Vitals", description: "What PG Vitals can see in your database, and how it keeps it." };

export default function SecurityPage() {
  return (
    <PublicPage narrow title="Security" intro="What PG Vitals can see in your database, and how it keeps it.">
      <Security />
    </PublicPage>
  );
}
