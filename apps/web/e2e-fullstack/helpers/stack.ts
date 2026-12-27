import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test as base, expect, type APIRequestContext } from "@playwright/test";
import {
  API_URL,
  APP_DB_URL,
  STRIPE_CUSTOMER_ID,
  STRIPE_WEBHOOK_SECRET,
  TARGET_DB_URL,
} from "../env.mjs";

type Sql = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, any>[]>;
  unsafe(query: string): Promise<Record<string, any>[]> & { execute(): Promise<Record<string, any>[]> };
  end(): Promise<void>;
};

// The web app has no Postgres driver of its own, so borrow the collector's
const postgres = createRequire(resolve(__dirname, "../../../collector/package.json"))("postgres") as (
  url: string,
  options?: Record<string, unknown>,
) => Sql;

type PlanTier = "free" | "pro" | "team";

export class Stack {
  constructor(
    private request: APIRequestContext,
    readonly appDb: Sql,
    readonly targetDb: Sql,
  ) {}

  /** Removes every monitored database and puts the organization on the given plan. */
  async reset(planTier: PlanTier) {
    for (const { id } of await this.listDatabases()) {
      const res = await this.request.delete(`${API_URL}/api/databases/${id}`);
      expect(res.ok()).toBe(true);
    }
    await this.setPlan(planTier);
  }

  async setPlan(planTier: PlanTier) {
    await this.appDb`UPDATE organizations SET plan_tier = ${planTier}, stripe_subscription_id = NULL`;
  }

  async plan(): Promise<PlanTier> {
    const [org] = await this.appDb`SELECT plan_tier FROM organizations`;
    return org.plan_tier;
  }

  async listDatabases(): Promise<{ id: string; name: string }[]> {
    const res = await this.request.get(`${API_URL}/api/databases`);
    expect(res.ok()).toBe(true);
    return (await res.json()).databases;
  }

  async addDatabase(name: string): Promise<string> {
    const res = await this.request.post(`${API_URL}/api/databases`, {
      data: { name, connectionString: TARGET_DB_URL, environment: "development" },
    });
    expect(res.status()).toBe(201);
    return (await res.json()).database.id;
  }

  /** Posts a Stripe event signed the way Stripe signs it. `tamper` changes the body after signing. */
  sendStripeEvent(type: string, priceId: string, tamper?: (body: string) => string) {
    const body = JSON.stringify({
      id: "evt_e2e",
      object: "event",
      type,
      data: {
        object: {
          id: "sub_e2e",
          object: "subscription",
          customer: STRIPE_CUSTOMER_ID,
          items: { data: [{ price: { id: priceId } }] },
        },
      },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", STRIPE_WEBHOOK_SECRET)
      .update(`${timestamp}.${body}`)
      .digest("hex");

    return this.request.post(`${API_URL}/api/billing/webhook`, {
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${timestamp},v1=${signature}`,
      },
      // A Buffer is sent as is, so the signed bytes stay intact
      data: Buffer.from(tamper ? tamper(body) : body),
    });
  }
}

export const test = base.extend<{ stack: Stack }>({
  stack: async ({ request }, use) => {
    const appDb = postgres(APP_DB_URL, { max: 1 });
    const targetDb = postgres(TARGET_DB_URL, { max: 1 });
    await use(new Stack(request, appDb, targetDb));
    await Promise.all([appDb.end(), targetDb.end()]);
  },
});

export { expect, postgres };
