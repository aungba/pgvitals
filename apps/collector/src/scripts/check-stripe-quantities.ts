/**
 * Lists Stripe subscriptions whose quantity is above 1. Plans are flat-priced,
 * so any such subscription is being overcharged.
 *
 *   pnpm --filter @pgvitals/collector billing:check            # read-only
 *   pnpm --filter @pgvitals/collector billing:check --reset    # set quantity to 1
 *
 * --reset does not refund or credit past charges.
 */
import Stripe from "stripe";
import { db, organizations } from "@pgvitals/db";
import { isNotNull } from "drizzle-orm";
import { config } from "../config.js";

async function main(): Promise<number> {
  const reset = process.argv.includes("--reset");

  if (!config.stripeSecretKey) {
    console.error("STRIPE_SECRET_KEY is not set");
    return 1;
  }
  const stripe = new Stripe(config.stripeSecretKey);

  const orgs = await db
    .select({
      id: organizations.id,
      planTier: organizations.planTier,
      subscriptionId: organizations.stripeSubscriptionId,
    })
    .from(organizations)
    .where(isNotNull(organizations.stripeSubscriptionId));

  let affected = 0;
  let failed = 0;

  for (const org of orgs) {
    const subscriptionId = org.subscriptionId!;
    try {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      for (const item of subscription.items.data) {
        if ((item.quantity ?? 1) <= 1) continue;
        affected++;
        console.log(
          `org=${org.id} plan=${org.planTier} subscription=${subscriptionId} status=${subscription.status} quantity=${item.quantity}`
        );
        if (reset) {
          await stripe.subscriptionItems.update(item.id, {
            quantity: 1,
            proration_behavior: "none",
          });
          console.log("  -> quantity set to 1");
        }
      }
    } catch (err) {
      failed++;
      console.error(
        `org=${org.id} subscription=${subscriptionId} failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  console.log(
    `Checked ${orgs.length} subscription(s): ${affected} with quantity above 1, ${failed} failed.` +
      (affected > 0 && !reset ? " Nothing was changed; use --reset to set them to 1." : "")
  );
  return failed > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
