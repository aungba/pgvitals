import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FAQ_TOPICS, QUESTIONS } from "../src/app/components/public/faqData";
import { EXAMPLE_LIMIT, examplePoints, exampleRoot, exampleUsed, exampleWaiting } from "../src/app/lib/exampleIncident";

describe("the example on the landing page", () => {
  it("never shows more connections than the limit, and ends near it", () => {
    for (const p of examplePoints) {
      expect(p.idle + p.active + p.open).toBeLessThanOrEqual(EXAMPLE_LIMIT);
      expect(Math.min(p.idle, p.active, p.open)).toBeGreaterThanOrEqual(0);
    }
    expect(exampleUsed).toBeGreaterThanOrEqual(80);
  });

  it("has every waiting session among the active ones", () => {
    expect(exampleWaiting).toBe(23);
    expect(examplePoints[examplePoints.length - 1].active).toBeGreaterThan(exampleWaiting);
    expect(new Set(exampleRoot.blocks!.map((b) => b.pid)).size).toBe(exampleRoot.blocks!.length);
  });
});

describe("questions", () => {
  it("each has a topic, and no question is there twice", () => {
    for (const { key } of FAQ_TOPICS) expect(QUESTIONS.some((q) => q.topic === key)).toBe(true);
    expect(new Set(QUESTIONS.map((q) => q.q)).size).toBe(QUESTIONS.length);
  });

  it("the ones on the landing page exist", () => {
    const landing = readFileSync(new URL("../src/app/components/public/Landing.tsx", import.meta.url), "utf8");
    const asked = [...landing.match(/const ASKED = \[(.*?)\];/)![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(asked).toHaveLength(4);
    for (const q of asked) expect(QUESTIONS.map((x) => x.q)).toContain(q);
  });
});
