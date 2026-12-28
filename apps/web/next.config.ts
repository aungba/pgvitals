import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The full-stack E2E build disables login, so it is kept out of .next
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // It covers parts of the page
  devIndicators: false,
  transpilePackages: ["@pgvitals/db"],
};

export default nextConfig;
