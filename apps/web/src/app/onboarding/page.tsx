import { redirect } from "next/navigation";

/** The setup wizard was here. */
export default function OnboardingPage() {
  redirect("/databases/new");
}
