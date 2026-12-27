import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../src/app/styles/tokens.css"), "utf8");
const colorsIn = (selector: string) => {
  const block = css.slice(css.indexOf(`${selector} {`)).split("\n}")[0];
  return Object.fromEntries([...block.matchAll(/--c-([\w-]+): (#[0-9A-F]{6});/g)].map((m) => [m[1], m[2]]));
};
const light = colorsIn(":root");
const dark = { ...light, ...colorsIn('[data-theme="dark"]') };

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

const TEXT = [
  ...["page", "panel", "hover", "track", "selected"].map((bg) => ["text", bg]),
  ...["page", "panel", "hover", "track"].map((bg) => ["muted", bg]),
  ...["page", "panel", "hover", "selected"].map((bg) => ["link", bg]),
  ...["blue", "yellow", "coral", "mint"].flatMap((tile) => [["text", `tile-${tile}`], ["muted", `tile-${tile}`]]),
  ["warning-text", "tile-coral"],
  ["ink-text", "ink"],
  ...["wide-text", "wide-muted", "wide-hot"].map((text) => [text, "wide"]),
  ["button-text", "button"],
  ["text", "warning-bg"],
  ["warning-text", "warning-bg"],
  ["warning-text", "panel"],
  ["critical-text", "panel"],
  ["critical-on", "critical"],
];
// Outlines and chart colors need 3:1
const SHAPES = [
  ["focus", "panel"],
  ["bar", "panel"],
  ["bar-hot", "panel"],
  ["series-1", "panel"],
  ["series-2", "panel"],
  ["warning", "panel"],
];

describe.each([
  ["light", light],
  ["dark", dark],
])("colors of the %s theme", (_, colors) => {
  it.each(TEXT)("%s is readable on %s", (text, background) => {
    expect(contrast(colors[text], colors[background])).toBeGreaterThanOrEqual(4.5);
  });
  it.each(SHAPES)("%s is visible on %s", (shape, background) => {
    expect(contrast(colors[shape], colors[background])).toBeGreaterThanOrEqual(3);
  });
});
