/* ===================================================================
   Navigation — the menu of a database. Groups with several pages show
   them in a second row, until the redesign merges those pages.
   =================================================================== */

export interface NavPage {
  label: string;
  /** What follows /databases/[id] in the address. */
  segment: string;
}

export interface NavGroup {
  label: string;
  pages: NavPage[];
}

export const NAV_GROUPS: NavGroup[] = [
  { label: "Now", pages: [{ label: "Now", segment: "" }] },
  {
    label: "Queries",
    pages: [
      { label: "Queries", segment: "/queries" },
      { label: "Plans", segment: "/plans" },
    ],
  },
  {
    label: "Tune",
    pages: [
      { label: "Hints", segment: "/hints" },
      { label: "Indexes", segment: "/indexes" },
      { label: "Config", segment: "/config" },
    ],
  },
  {
    label: "Health",
    pages: [
      { label: "Health", segment: "/health" },
      { label: "Pooler", segment: "/pooler" },
    ],
  },
  {
    label: "Events",
    pages: [
      { label: "Alerts", segment: "/alerts" },
      { label: "Logs", segment: "/logs" },
      { label: "Schema", segment: "/schema" },
    ],
  },
];

export interface NavLocation {
  dbId: string;
  group: NavGroup;
  page: NavPage;
}

/** Where an address is in the menu, or null outside a database. */
export function locate(pathname: string): NavLocation | null {
  const [, dbId, name] = pathname.match(/^\/databases\/([^/]+)(?:\/([^/]+))?/) ?? [];
  if (!dbId || dbId === "new") return null;
  for (const group of NAV_GROUPS) {
    const page = group.pages.find((p) => p.segment === (name ? `/${name}` : ""));
    if (page) return { dbId, group, page };
  }
  return null;
}

export const pageHref = (dbId: string, page: NavPage) => `/databases/${dbId}${page.segment}`;
