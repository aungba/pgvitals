import { expect, test } from "./helpers/stack";

const HOUR_MS = 60 * 60 * 1000;

test.describe("Historical data", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("the 6h connection chart covers more than the latest 500 snapshots", async ({ page, stack }) => {
    const id = await stack.addDatabase("history-db");
    // 5 hours at the default 10-second polling = 1,800 snapshots
    await stack.appDb`
      INSERT INTO snapshots (monitored_db_id, timestamp, connection_count, active_count, idle_count, idle_in_txn_count, max_connections)
      SELECT ${id}, now() - i * interval '10 seconds', 20, 5, 15, 0, 37 FROM generate_series(1, 1800) i`;
    // Watched for longer than the range, or the chart would start at the first check
    await stack.appDb`
      INSERT INTO snapshots (monitored_db_id, timestamp, connection_count, active_count, idle_count, idle_in_txn_count, max_connections)
      VALUES (${id}, now() - interval '7 hours', 20, 5, 15, 0, 37)`;

    await page.goto(`/databases/${id}`);
    const [response] = await Promise.all([
      page.waitForResponse((r) => {
        const from = r.url().includes("/snapshots?") && new URL(r.url()).searchParams.get("from");
        return !!from && Math.abs(Date.now() - Date.parse(from) - 6 * HOUR_MS) < 60_000;
      }),
      page.getByRole("button", { name: "6h", exact: true }).click(),
    ]);
    const { snapshots } = (await response.json()) as {
      snapshots: { timestamp: string; connectionCount: number }[];
    };

    const times = snapshots.map((s) => Date.parse(s.timestamp));
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan(4.9 * HOUR_MS);
    // One point per minute, averaged
    expect(times.length).toBeLessThanOrEqual(302);
    expect(times.every((t) => t % 60_000 === 0)).toBe(true);
    expect(snapshots.at(-1)?.connectionCount).toBe(20);
  });

  test("table growth is recorded and shown on the Health page", async ({ page, stack }) => {
    const id = await stack.addDatabase("growth-db");
    const recorded = async () =>
      Number(
        (
          await stack.appDb`
            SELECT count(*) FROM table_size_history
            WHERE monitored_db_id = ${id} AND table_name = 'e2e_orders' AND captured_at > now() - interval '1 hour'`
        )[0].count,
      );
    await expect.poll(recorded, { timeout: 20_000 }).toBe(1);

    // Swap in a smaller size from two days ago, so the next cycle has growth to measure
    await stack.appDb`DELETE FROM table_size_history WHERE monitored_db_id = ${id}`;
    await stack.appDb`
      INSERT INTO table_size_history (monitored_db_id, captured_at, table_name, schema_name, table_size_bytes, index_size_bytes, total_size_bytes)
      VALUES (${id}, now() - interval '2 days', 'e2e_orders', 'public', 1000, 0, 1000)`;
    await expect.poll(recorded, { timeout: 20_000 }).toBe(1);

    await page.goto(`/databases/${id}/health`);
    await page.getByRole("button", { name: "Storage" }).click();
    await expect(page.getByRole("row", { name: /e2e_orders.*\+.* KB\/day/ })).toBeVisible();
  });
});
