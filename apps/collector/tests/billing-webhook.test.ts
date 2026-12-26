import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import Stripe from "stripe";

const { state, updates, portalCreate, checkoutCreate } = vi.hoisted(() => ({
  state: { org: {} as Record<string, unknown> },
  updates: [] as Record<string, unknown>[],
  portalCreate: vi.fn(),
  checkoutCreate: vi.fn(),
}));

vi.mock("@pgvitals/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [state.org] }) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        return { where: async () => undefined };
      },
    }),
  },
  organizations: {},
  monitoredDatabases: {},
  users: {},
}));

vi.mock("../src/middleware/auth.js", () => ({
  authMiddleware: async (request: { auth: unknown }) => {
    request.auth = { orgId: "org1", role: "owner" };
  },
  requireRole: () => async () => undefined,
}));

// Real Stripe signature code, fake network calls
vi.mock("stripe", async (importOriginal) => {
  const { default: Real } = await importOriginal<{ default: typeof Stripe }>();
  return {
    default: class {
      webhooks = new Real("sk_test_x").webhooks;
      billingPortal = { sessions: { create: portalCreate } };
      checkout = { sessions: { create: checkoutCreate } };
    },
  };
});

import { config } from "../src/config.js";
import billingRoutes from "../src/routes/billing.js";

const secret = "whsec_test";
const stripe = new Stripe("sk_test_x");

// Spacing that JSON.parse + JSON.stringify would not preserve
const body = `{
  "id": "evt_1",   "object": "event",
  "type": "customer.subscription.updated",
  "data": { "object": { "customer": "cus_1", "items": { "data": [ { "price": { "id": "price_team" } } ] } } }
}`;

describe("billing routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    config.stripeSecretKey = "sk_test_x";
    config.stripeWebhookSecret = secret;
    config.stripeTeamPriceId = "price_team";
    state.org = { id: "org1", name: "Acme", stripeCustomerId: "cus_1", stripeSubscriptionId: null };
    updates.length = 0;
    portalCreate.mockReset().mockResolvedValue({ url: "https://portal" });
    checkoutCreate.mockReset().mockResolvedValue({ url: "https://checkout" });
    app = Fastify();
    await app.register(billingRoutes);
  });

  afterEach(async () => {
    config.stripeSecretKey = "";
    config.stripeWebhookSecret = "";
    config.stripeTeamPriceId = "";
    await app.close();
  });

  const webhook = (payload: string, signature?: string) =>
    app.inject({
      method: "POST",
      url: "/api/billing/webhook",
      headers: {
        "content-type": "application/json",
        ...(signature ? { "stripe-signature": signature } : {}),
      },
      payload,
    });
  const signature = () => stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  const checkout = () =>
    app.inject({
      method: "POST",
      url: "/api/billing/checkout",
      payload: { priceId: "price_team", successUrl: "https://ok", cancelUrl: "https://back" },
    });

  it("verifies the raw body and updates the plan", async () => {
    const res = await webhook(body, signature());
    expect(res.statusCode).toBe(200);
    expect(updates).toEqual([{ planTier: "team" }]);
  });

  it("rejects a tampered body and a missing signature", async () => {
    const tampered = await webhook(body.replace("cus_1", "cus_2"), signature());
    const unsigned = await webhook(body);
    expect([tampered.statusCode, unsigned.statusCode]).toEqual([400, 400]);
    expect(updates).toEqual([]);
  });

  it("starts Checkout at quantity 1 for an org without a subscription", async () => {
    const res = await checkout();
    expect(res.json()).toEqual({ url: "https://checkout" });
    expect(checkoutCreate.mock.calls[0][0].line_items).toEqual([{ price: "price_team", quantity: 1 }]);
  });

  it("sends an already subscribed org to the portal instead of Checkout", async () => {
    state.org.stripeSubscriptionId = "sub_1";
    const res = await checkout();
    expect(res.json()).toEqual({ url: "https://portal" });
    expect(checkoutCreate).not.toHaveBeenCalled();
  });
});
