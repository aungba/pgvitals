import type { Metadata } from "next";
import Docs from "../components/public/Docs";
import PublicPage from "../components/public/PublicPage";

export const metadata: Metadata = { title: "Docs · PG Vitals", description: "How to set up PG Vitals, read its pages and solve the problems it finds." };

export default function DocsPage() {
  return (
    <PublicPage title="Docs" intro="How to set it up, read its pages and solve what it finds.">
      <Docs />
    </PublicPage>
  );
}
