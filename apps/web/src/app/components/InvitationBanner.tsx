"use client";

import React, { useEffect, useState } from "react";
import { getInvitations, respondToInvitation } from "../lib/api";
import type { Invitation } from "../lib/api";

/* ===================================================================
   InvitationBanner — Asks before moving someone into another organization
   =================================================================== */

export default function InvitationBanner() {
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The page works without this, so a failure is not worth showing
    getInvitations().then(setInvitations).catch(() => {});
  }, []);

  const respond = async (id: string, action: "accept" | "decline") => {
    setBusy(true);
    setError(null);
    try {
      await respondToInvitation(id, action);
      if (action === "accept") {
        // Everything on screen belongs to the previous organization
        window.location.assign("/");
        return;
      }
      setInvitations((current) => current.filter((i) => i.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    }
    setBusy(false);
  };

  return (
    <>
      {invitations.map((invitation) => (
        <div
          key={invitation.id}
          role="region"
          aria-label={`Invitation from ${invitation.organizationName}`}
          className="glass-card-static"
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "var(--space-md)",
            padding: "var(--space-md) var(--space-lg)",
            marginBottom: "var(--space-lg)",
          }}
        >
          <div style={{ flex: 1, minWidth: 240 }}>
            <strong>{invitation.organizationName}</strong> invited you as{" "}
            {invitation.role === "admin" ? "an admin" : "a member"}.
            {error && (
              <div role="alert" style={{ color: "var(--signal-critical)", fontSize: "0.85rem", marginTop: 4 }}>
                {error}
              </div>
            )}
          </div>
          <button className="btn-secondary" disabled={busy} onClick={() => respond(invitation.id, "decline")}>
            Decline
          </button>
          <button className="btn-primary" disabled={busy} onClick={() => respond(invitation.id, "accept")}>
            Accept
          </button>
        </div>
      ))}
    </>
  );
}
