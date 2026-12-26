import { API_URL } from "./env.mjs";
import { expect, test } from "./helpers/stack";

test("the Slack endpoint is closed when no signing secret is set", async ({ request }) => {
  const payload = { actions: [{ action_id: "terminate_pid", value: JSON.stringify({ dbId: "x", pid: 1 }) }] };
  const res = await request.post(`${API_URL}/api/webhooks/slack/interactions`, {
    form: { payload: JSON.stringify(payload) },
  });
  expect(res.status()).toBe(503);
});
