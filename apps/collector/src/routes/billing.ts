import type { FastifyInstance } from "fastify";
import Stripe from "stripe";
import { db, organizations, monitoredDatabases } from "@pgvitals/db";
import { eq } from "drizzle-orm";
import { config } from "../config.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";

/* ===================================================================
   Billing Routes — Stripe checkout, portal, webhooks
   =================================================================== */

function getStripe(): Stripe | null {
  if (!config.stripeSecretKey) return null;
  return new Stripe(config.stripeSecretKey);
}

export default async function billingRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/billing/status — Current subscription status.
   */
  app.get(
    "/api/billing/status",
    { preHandler: [authMiddleware, requireRole('owner')] },
    async (request, reply) => {
      try {
        const { orgId, planTier, effectivePlanTier, isTrialActive, trialDaysRemaining, trialEndsAt } = request.auth;

        const [org] = await db
          .select({
            planTier: organizations.planTier,
            stripeCustomerId: organizations.stripeCustomerId,
            stripeSubscriptionId: organizations.stripeSubscriptionId,
            trialStartedAt: organizations.trialStartedAt,
            trialEndsAt: organizations.trialEndsAt,
            hasUsedTrial: organizations.hasUsedTrial,
          })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .limit(1);

        const existingDbs = await db
          .select({ id: monitoredDatabases.id })
          .from(monitoredDatabases)
          .where(eq(monitoredDatabases.orgId, orgId));

        const maxDatabases = isTrialActive
          ? 2
          : org?.planTier === "pro"
            ? 5
            : org?.planTier === "team"
              ? 15
              : 1;

        return reply.send({
          planTier: org?.planTier ?? "free",
          effectivePlanTier,
          isTrialActive,
          trialDaysRemaining,
          trialEndsAt: trialEndsAt ?? (org?.trialEndsAt ? org.trialEndsAt.toISOString() : null),
          hasStripeCustomer: !!org?.stripeCustomerId,
          hasSubscription: !!org?.stripeSubscriptionId,
          currentDbCount: existingDbs.length,
          maxDatabases,
        });
      } catch (err) {
        request.log.error({ err }, "Failed to get billing status");
        return reply.status(500).send({ error: "Failed to get billing status" });
      }
    }
  );

  /**
   * POST /api/billing/checkout — Create a Stripe Checkout session.
   * Orgs that already have a subscription get a Customer Portal URL instead.
   */
  app.post<{ Body: { priceId: string; successUrl: string; cancelUrl: string } }>(
    "/api/billing/checkout",
    { preHandler: [authMiddleware, requireRole('owner')] },
    async (request, reply) => {
      const stripe = getStripe();
      if (!stripe) {
        return reply.status(503).send({ error: "Stripe is not configured" });
      }

      try {
        const { orgId } = request.auth;
        const { priceId, successUrl, cancelUrl } = request.body;

        if (!priceId || !successUrl || !cancelUrl) {
          return reply.status(400).send({ error: "priceId, successUrl, and cancelUrl are required" });
        }

        // Get or create Stripe customer
        const [org] = await db
          .select()
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .limit(1);

        if (!org) {
          return reply.status(404).send({ error: "Organization not found" });
        }

        let customerId = org.stripeCustomerId;

        // Already subscribed: change plans in the portal. A new Checkout session
        // would create a second subscription and leave the first one billing.
        if (customerId && org.stripeSubscriptionId) {
          const portal = await stripe.billingPortal.sessions.create({
            customer: customerId,
            return_url: cancelUrl,
          });
          return reply.send({ url: portal.url });
        }

        if (!customerId) {
          const customer = await stripe.customers.create({
            name: org.name,
            metadata: { orgId: org.id },
          });
          customerId = customer.id;

          await db
            .update(organizations)
            .set({ stripeCustomerId: customerId })
            .where(eq(organizations.id, orgId));
        }

        // Tier package pricing: Base Pro includes up to 5 databases, Team includes up to 15
        const session = await stripe.checkout.sessions.create({
          customer: customerId,
          mode: "subscription",
          line_items: [{ price: priceId, quantity: 1 }],
          success_url: successUrl,
          cancel_url: cancelUrl,
          metadata: { orgId: org.id },
        });

        return reply.send({ url: session.url });
      } catch (err) {
        request.log.error({ err }, "Failed to create checkout session");
        return reply.status(500).send({ error: "Failed to create checkout session" });
      }
    }
  );

  /**
   * POST /api/billing/portal — Create a Stripe Customer Portal session.
   */
  app.post<{ Body: { returnUrl: string } }>(
    "/api/billing/portal",
    { preHandler: [authMiddleware, requireRole('owner')] },
    async (request, reply) => {
      const stripe = getStripe();
      if (!stripe) {
        return reply.status(503).send({ error: "Stripe is not configured" });
      }

      try {
        const { orgId } = request.auth;
        const { returnUrl } = request.body;

        const [org] = await db
          .select({ stripeCustomerId: organizations.stripeCustomerId })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .limit(1);

        if (!org?.stripeCustomerId) {
          return reply.status(400).send({ error: "No billing account found. Subscribe to a plan first." });
        }

        const session = await stripe.billingPortal.sessions.create({
          customer: org.stripeCustomerId,
          return_url: returnUrl || "/",
        });

        return reply.send({ url: session.url });
      } catch (err) {
        request.log.error({ err }, "Failed to create portal session");
        return reply.status(500).send({ error: "Failed to create portal session" });
      }
    }
  );

  // Own scope: the signature covers the exact bytes Stripe sent, so this route
  // keeps the body as an unparsed buffer.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_request, body, done) => done(null, body)
    );

    /**
     * POST /api/billing/webhook — Stripe webhook handler.
     * NOT authenticated via Clerk — verified via Stripe signature.
     */
    scope.post(
      "/api/billing/webhook",
      async (request, reply) => {
        const stripe = getStripe();
        if (!stripe || !config.stripeWebhookSecret) {
          return reply.status(503).send({ error: "Stripe webhooks not configured" });
        }

        try {
          const sig = request.headers["stripe-signature"];
          if (typeof sig !== "string") {
            return reply.status(400).send({ error: "Missing Stripe signature" });
          }

          let event: Stripe.Event;
          try {
            event = stripe.webhooks.constructEvent(request.body as Buffer, sig, config.stripeWebhookSecret);
          } catch (err) {
            request.log.warn({ err }, "Stripe webhook signature verification failed");
            return reply.status(400).send({ error: "Invalid signature" });
          }

          request.log.info({ type: event.type }, "Stripe webhook received");

          switch (event.type) {
            case "checkout.session.completed": {
              const session = event.data.object as Stripe.Checkout.Session;
              const orgId = session.metadata?.orgId;
              const subscriptionId = session.subscription as string;

              if (orgId && subscriptionId) {
                // Determine plan tier from the price
                const subscription = await stripe.subscriptions.retrieve(subscriptionId);
                const priceId = subscription.items.data[0]?.price?.id;
                const planTier = priceId === config.stripeTeamPriceId ? "team" : "pro";

                await db
                  .update(organizations)
                  .set({
                    stripeSubscriptionId: subscriptionId,
                    planTier,
                  })
                  .where(eq(organizations.id, orgId));

                request.log.info({ orgId, planTier, subscriptionId }, "Subscription activated");
              }
              break;
            }

            case "customer.subscription.updated": {
              const subscription = event.data.object as Stripe.Subscription;
              const customerId = subscription.customer as string;
              const priceId = subscription.items.data[0]?.price?.id;
              const planTier = priceId === config.stripeTeamPriceId ? "team" : "pro";

              const [org] = await db
                .select({ id: organizations.id })
                .from(organizations)
                .where(eq(organizations.stripeCustomerId, customerId))
                .limit(1);

              if (org) {
                await db
                  .update(organizations)
                  .set({ planTier })
                  .where(eq(organizations.id, org.id));

                request.log.info({ orgId: org.id, planTier }, "Subscription updated");
              }
              break;
            }

            case "customer.subscription.deleted": {
              const subscription = event.data.object as Stripe.Subscription;
              const customerId = subscription.customer as string;

              const [org] = await db
                .select({ id: organizations.id })
                .from(organizations)
                .where(eq(organizations.stripeCustomerId, customerId))
                .limit(1);

              if (org) {
                await db
                  .update(organizations)
                  .set({
                    planTier: "free",
                    stripeSubscriptionId: null,
                  })
                  .where(eq(organizations.id, org.id));

                request.log.info({ orgId: org.id }, "Subscription cancelled, downgraded to free");
              }
              break;
            }

            default:
              request.log.debug({ type: event.type }, "Unhandled Stripe event");
          }

          return reply.send({ received: true });
        } catch (err) {
          request.log.error({ err }, "Stripe webhook handler failed");
          return reply.status(500).send({ error: "Webhook handler failed" });
        }
      }
    );
  });
}
