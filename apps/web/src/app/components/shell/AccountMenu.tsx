"use client";

import Link from "next/link";
import { useClerk, useUser } from "@clerk/nextjs";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getBillingStatus, type BillingStatus } from "../../lib/api";
import { setTheme, useTheme, type Theme } from "../../lib/theme";
import { useApiToken } from "../../lib/useApiToken";
import Menu, { menuDivider, menuItem } from "../ui/Menu";
import SegmentedControl from "../ui/SegmentedControl";
import styles from "./Header.module.css";

const THEME_OPTIONS: { key: Theme; label: string }[] = [
  { key: "light", label: "Light" },
  { key: "dark", label: "Dark" },
  { key: "system", label: "System" },
];

function planText({ isTrialActive, trialDaysRemaining, planTier, currentDbCount, maxDatabases }: BillingStatus) {
  const plan = isTrialActive ? "Pro trial" : `${planTier[0].toUpperCase()}${planTier.slice(1)} plan`;
  const left = isTrialActive && trialDaysRemaining !== null ? `, ${trialDaysRemaining} days left` : "";
  const databases = maxDatabases === null ? `${currentDbCount} databases` : `${currentDbCount} of ${maxDatabases} databases`;
  return { plan: plan + left, databases };
}

export default function AccountMenu() {
  const theme = useTheme();
  const { user } = useUser();
  const clerk = useClerk();
  const queryClient = useQueryClient();
  const { isReady } = useApiToken();
  const { data: billing } = useQuery({
    queryKey: ["billing-status"],
    queryFn: () => getBillingStatus(),
    enabled: isReady,
    staleTime: 60_000,
  });

  const email = user?.primaryEmailAddress?.emailAddress;
  const initials = [user?.firstName, user?.lastName].map((n) => n?.[0] ?? "").join("") || email?.[0];
  const status = billing && planText(billing);

  return (
    <Menu
      label="Account and settings"
      panelClassName={styles.accountPanel}
      triggerClassName={styles.accountButton}
      trigger={
        <>
          <span className={styles.avatar}>
            {initials ? (
              initials.toUpperCase()
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <circle cx="8" cy="5" r="3" />
                <path d="M2 14c0-3.3 2.7-5 6-5s6 1.7 6 5z" />
              </svg>
            )}
          </span>
          <span className={styles.accountName}>{user?.fullName ?? "Account"}</span>
          <svg width="10" height="12" viewBox="0 0 10 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M2 4.5 5 1.5l3 3M2 7.5l3 3 3-3" />
          </svg>
        </>
      }
    >
      {user && (
        <p className={styles.menuNote}>
          <strong>{user.fullName ?? email}</strong>
          {user.fullName && email}
        </p>
      )}
      <Link href="/settings/billing" className={menuItem}>
        Billing
      </Link>
      {status && (
        <p className={styles.menuNote}>
          {status.plan}
          <br />
          {status.databases}
        </p>
      )}
      <Link href="/settings/team" className={menuItem}>
        Team
      </Link>
      <hr className={menuDivider} />
      <div className={styles.theme}>
        <span>Theme</span>
        <SegmentedControl label="Theme" options={THEME_OPTIONS} value={theme} onChange={setTheme} />
      </div>
      <hr className={menuDivider} />
      <Link href="/docs" className={menuItem}>
        Docs
      </Link>
      <Link href="/landing" className={menuItem}>
        Website
      </Link>
      {user && (
        <>
          <hr className={menuDivider} />
          <button type="button" className={menuItem} onClick={() => clerk.openUserProfile()}>
            Manage account
          </button>
          <button
            type="button"
            className={menuItem}
            onClick={() => {
              queryClient.clear(); // the next person must not see this one's databases
              clerk.signOut({ redirectUrl: "/" });
            }}
          >
            Sign out
          </button>
        </>
      )}
    </Menu>
  );
}
