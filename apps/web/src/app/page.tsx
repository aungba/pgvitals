"use client";

import { useAuth } from "@clerk/nextjs";
import Fleet from "./components/Fleet";
import LandingPage from "./components/LandingPage";

const clerkEnabled = !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

/** All databases, or the landing page for visitors who aren't signed in. */
export default function HomePage() {
  const { isSignedIn, isLoaded } = useAuth();
  if (clerkEnabled && isLoaded && !isSignedIn) return <LandingPage />;
  return <Fleet />;
}
