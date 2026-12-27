import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import localFont from "next/font/local";
import "./styles/tokens.css";
import "./globals.css";
import AppShell from "./components/AppShell";
import AuthTokenProvider from "./components/AuthTokenProvider";
import QueryProvider from "./components/QueryProvider";
import { SIDEBAR_SCRIPT } from "./lib/sidebarScript";
import { THEME_SCRIPT } from "./lib/themeScript";

const figtree = localFont({
  src: "./fonts/Figtree.woff2",
  weight: "300 900",
  variable: "--font-figtree",
});
const plexMono = localFont({
  src: [
    { path: "./fonts/IBMPlexMono-Regular.woff2", weight: "400" },
    { path: "./fonts/IBMPlexMono-Medium.woff2", weight: "500" },
  ],
  variable: "--font-plex-mono",
});

export const metadata: Metadata = {
  title: "PG Vitals — PostgreSQL Monitoring & Diagnostics",
  description:
    "Real-time PostgreSQL connection monitoring, session analysis, index & vacuum advisors, and root-cause diagnostics.",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-icon.svg",
    shortcut: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClerkProvider>
      <html lang="en" className={`${figtree.variable} ${plexMono.variable}`} suppressHydrationWarning>
        <head>
          <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT + SIDEBAR_SCRIPT }} />
        </head>
        <body>
          <AuthTokenProvider>
            <QueryProvider>
              <AppShell>{children}</AppShell>
            </QueryProvider>
          </AuthTokenProvider>
        </body>
      </html>
    </ClerkProvider>
  );
}
