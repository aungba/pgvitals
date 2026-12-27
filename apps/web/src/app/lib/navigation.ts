/* ===================================================================
   Navigation — the menu of a database. The pages of a group
   show while one of them is open, until the redesign merges them.
   =================================================================== */

export interface NavPage {
  label: string;
  /** What follows /databases/[id] in the address. */
  segment: string;
}

export interface NavGroup {
  label: string;
  /** Path of the icon, drawn as lines in a 24 by 24 box. */
  icon: string;
  pages: NavPage[];
}

export const NAV_GROUPS: NavGroup[] = [
  { label: "Now", icon: "M3 12h4l3-8 4 16 3-8h4", pages: [{ label: "Now", segment: "" }] },
  {
    label: "Incidents",
    icon: "M12 4 2.5 20h19zM12 10v5M12 17.5v.5",
    pages: [
      { label: "Incidents", segment: "/incidents" },
      { label: "Hints", segment: "/hints" },
    ],
  },
  {
    label: "Queries",
    icon: "M4 6h16M4 12h10M4 18h13",
    pages: [
      { label: "Queries", segment: "/queries" },
      { label: "Plans", segment: "/plans" },
    ],
  },
  {
    label: "Tune",
    icon: "M4 7h9m4 0h3M4 17h3m4 0h9M15 4v6M9 14v6",
    pages: [
      { label: "Indexes", segment: "/indexes" },
      { label: "Config", segment: "/config" },
    ],
  },
  {
    label: "Health",
    icon: "M12 20S4 15 4 9a4 4 0 0 1 8-2 4 4 0 0 1 8 2c0 6-8 11-8 11z",
    pages: [
      { label: "Health", segment: "/health" },
      { label: "Pooler", segment: "/pooler" },
    ],
  },
  {
    label: "Events",
    icon: "M12 4v8l5 3M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z",
    pages: [
      { label: "Alerts", segment: "/alerts" },
      { label: "Server events", segment: "/logs" },
      { label: "Schema", segment: "/schema" },
    ],
  },
];

/** The menu outside a database. */
export const MAIN_PAGES = [
  { label: "Databases", href: "/", icon: "M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0zM4 6c0 4 16 4 16 0M4 12c0 4 16 4 16 0" },
  { label: "Team", href: "/settings/team", icon: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-9 14-9 14 0M16 4a4 4 0 0 1 0 7M19 15c2 1 3 3 3 6" },
  { label: "Billing", href: "/settings/billing", icon: "M3 6h18v12H3zM3 10h18M7 15h3" },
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
