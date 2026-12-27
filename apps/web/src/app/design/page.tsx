import { notFound } from "next/navigation";
import { Suspense } from "react";
import Preview from "./Preview";

// Decided when the page is asked for, not when the app is built
export const dynamic = "force-dynamic";

/** Every shared component in all its states. For development and browser tests only. */
export default function DesignPage() {
  if (process.env.NODE_ENV === "production" && process.env.PLAYWRIGHT_TEST !== "true") notFound();
  return (
    <Suspense>
      <Preview />
    </Suspense>
  );
}
