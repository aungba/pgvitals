import type { Metadata } from "next";
import Faq from "../components/public/Faq";
import PublicPage from "../components/public/PublicPage";

export const metadata: Metadata = { title: "Questions · PG Vitals", description: "Load, security, setup and alerts of PG Vitals." };

export default function FaqPage() {
  return (
    <PublicPage narrow title="Questions" intro="About load, security, setup and alerts.">
      <Faq />
    </PublicPage>
  );
}
