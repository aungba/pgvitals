import { afterEach, describe, expect, it, vi } from "vitest";
import { AiError, aiProvider, analyzeQueryWithRules, optimizeQueryWithAi, parseAnswer } from "../src/collector/ai-query-optimizer.js";

const titles = (queryText: string, planJson?: unknown) => analyzeQueryWithRules({ queryText, planJson }).bottlenecks.map((b) => b.title);

describe("built-in rules", () => {
  it("find what keeps an index from being used", () => {
    expect(titles("SELECT id FROM orders WHERE DATE(created_at) = $1")).toEqual(["DATE() around created_at"]);
    expect(titles("SELECT id FROM orders WHERE date_trunc($1, created_at) = $2")).toEqual(["DATE_TRUNC() around created_at"]);
    // Only a condition matters, not what is selected
    expect(titles("SELECT date_trunc($1, created_at) FROM orders WHERE id = $2")).toEqual([]);
    expect(titles("SELECT id FROM users WHERE name ILIKE '%bob%'")).toEqual(["LIKE with % at the start"]);
    expect(titles("SELECT * FROM users WHERE id = $1")).toEqual(["SELECT *"]);
  });

  it("warn about NOT IN, but don't rewrite it: the result could change", () => {
    const result = analyzeQueryWithRules({ queryText: "SELECT id FROM users WHERE id NOT IN (SELECT user_id FROM orders WHERE total > 100)" });
    expect(result.bottlenecks[0].title).toBe("NOT IN with a subquery");
    expect(result.rewrittenSql).toBeNull();
  });

  it("read the plan as EXPLAIN gives it", () => {
    const scan = { "Node Type": "Seq Scan", "Relation Name": "audit_logs", "Total Cost": 3200, Filter: "(kind = 'x')" };
    const sql = "SELECT id FROM audit_logs WHERE kind = $1";
    expect(titles(sql, [{ Plan: { "Node Type": "Sort", Plans: [scan] } }])).toEqual(["Reads all of audit_logs"]);
    expect(titles(sql, [scan])).toEqual(["Reads all of audit_logs"]);
    expect(titles(sql, "nonsense")).toEqual([]);
  });

  it("suggest an index without promising a number", () => {
    const [index] = analyzeQueryWithRules({ queryText: "SELECT id FROM transactions WHERE account_id = $1" }).recommendedIndexes;
    expect(index.indexDdl).toContain("(account_id)");
    expect(index.reason).not.toMatch(/\d+%|\dx/);
  });
});

describe("AI provider", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const answerWith = (body: unknown, status = 200) => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "key");
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const query = { queryText: "SELECT 1" };

  it("is only asked with a key, and only one of them", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(aiProvider()).toBeNull();
    expect((await optimizeQueryWithAi(query)).provider).toBe("rules");

    const fetch = answerWith({});
    vi.stubEnv("GEMINI_API_KEY", "key");
    await expect(optimizeQueryWithAi(query)).rejects.toThrow("Google Gemini gave an answer that can't be read");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("gives a usable answer", async () => {
    answerWith({ choices: [{ message: { content: '{"summary":"Fine","bottlenecks":[{"title":"A","severity":"odd"},7],"rewrittenSql":null}' } }] });
    expect(await optimizeQueryWithAi(query)).toEqual({
      summary: "Fine", provider: "openai", rewrittenSql: null, recommendedIndexes: [],
      bottlenecks: [{ title: "A", severity: "info", explanation: "", suggestion: "" }],
    });
  });

  it("says what went wrong instead of quietly using the rules", async () => {
    answerWith({ error: "SELECT secret" }, 404);
    const error = await optimizeQueryWithAi(query).catch((e) => e);
    expect(error).toBeInstanceOf(AiError);
    expect(error.message).toBe("OpenAI answered with error 404");
  });

  it("refuses broken answers", () => {
    for (const raw of [undefined, "", "Sorry", "[]", '{"bottlenecks":[]}']) expect(parseAnswer(raw)).toBeNull();
    expect(parseAnswer('```json\n{"summary":"x"}\n```')?.summary).toBe("x");
  });
});
