"use client";

import React from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import Header from "./shell/Header";
import SectionNav from "./shell/SectionNav";
import ScrollToTop from "./ScrollToTop";
import InvitationBanner from "./InvitationBanner";

const clerkEnabled = !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

interface AppShellProps {
  children: React.ReactNode;
}

export default function AppShell({ children }: AppShellProps) {
  const pathname = usePathname();
  const { isLoaded, isSignedIn } = useAuth();

  // Public/marketing or standalone routes that have their own header
  const isStandaloneRoute =
    pathname === "/landing" ||
    pathname?.startsWith("/quickstart") ||
    pathname?.startsWith("/faq") ||
    pathname?.startsWith("/pricing") ||
    pathname?.startsWith("/docs") ||
    pathname?.startsWith("/privacy") ||
    pathname?.startsWith("/terms") ||
    pathname?.startsWith("/security") ||
    pathname?.startsWith("/sign-in") ||
    pathname?.startsWith("/sign-up") ||
    // The same condition as in page.tsx, which shows the landing page then
    (pathname === "/" && clerkEnabled && isLoaded && !isSignedIn);

  if (isStandaloneRoute) {
    return <>{children}</>;
  }

  return (
    <>
      <Header />
      <SectionNav />
      <main className="main-content">
        <InvitationBanner />
        {children}
        <ScrollToTop />
      </main>
    </>
  );
}
