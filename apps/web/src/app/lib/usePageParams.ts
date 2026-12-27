"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { withParams } from "./pagePeriod";

/** The parts of the page address, and a way to change some of them. */
export function usePageParams() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return {
    params,
    change: (changes: Record<string, string | null>) =>
      router.replace(`${pathname}?${withParams(params, changes)}`, { scroll: false }),
  };
}
