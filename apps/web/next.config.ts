import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The full-stack E2E build disables login, so it is kept out of .next
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@pgvitals/db"],
};

export default nextConfig;
