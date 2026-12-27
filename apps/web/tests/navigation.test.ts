import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_GROUPS, locate, pageHref } from "../src/app/lib/navigation";

const pages = NAV_GROUPS.flatMap((group) => group.pages.map((page) => ({ group, page })));

describe("navigation", () => {
  it("has every database page that exists, once", () => {
    const folder = resolve(__dirname, "../src/app/databases/[id]");
    const onDisk = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `/${e.name}`);
    expect(pages.map(({ page }) => page.segment).sort()).toEqual(["", ...onDisk].sort());
  });

  it.each(pages)("finds $page.label in $group.label from its address", ({ group, page }) => {
    const found = locate(pageHref("abc", page));
    expect(found).toEqual({ dbId: "abc", group, page });
    expect(locate(`${pageHref("abc", page)}/`)?.page).toBe(page);
  });

  it.each(["/", "/databases/new", "/settings/team", "/databases/abc/unknown", "/docs"])("has no place for %s", (path) => {
    expect(locate(path)).toBeNull();
  });
});
