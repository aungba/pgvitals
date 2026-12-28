"use client";

import React, { useOptimistic, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import Header from "./shell/Header";
import ScrollToTop from "./ScrollToTop";
import InvitationBanner from "./InvitationBanner";

const clerkEnabled = !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

interface AppShellProps {
  children: React.ReactNode;
}

export default function AppShell({ children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { isLoaded, isSignedIn } = useAuth();
  // The menu shows the page that was clicked at once, also while that page still loads
  const [shownPath, setShownPath] = useOptimistic(pathname);
  const [opening, startOpening] = useTransition();
  const open = (href: string) =>
    startOpening(() => {
      setShownPath(href);
      router.push(href);
    });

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
    <div className="app-shell">
      <Header pathname={shownPath} onOpen={open} />
      <main className="main-content" aria-busy={opening || undefined}>
        <InvitationBanner />
        {children}
        <ScrollToTop />
      </main>
    </div>
  );
}
