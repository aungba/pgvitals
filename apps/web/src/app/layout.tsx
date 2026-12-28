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

const geist = localFont({ src: "./fonts/Geist.woff2", weight: "100 900", variable: "--font-geist" });
const geistMono = localFont({ src: "./fonts/GeistMono.woff2", weight: "100 900", variable: "--font-geist-mono" });

// The icons are icon.svg and apple-icon.png in this folder
export const metadata: Metadata = {
  title: "PG Vitals · PostgreSQL monitoring and alerts",
  description: "Watches your PostgreSQL databases, tells you when something goes wrong, and shows the session, query or setting behind it.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClerkProvider>
      <html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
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
