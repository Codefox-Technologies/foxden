"use client";

import { useTranslations } from "next-intl";
import { useReloadOnStaleBuild } from "@/components/stale-build";
import { PortalAuthShell } from "./_shell";

/**
 * The portal's error boundary (PRD P-9).
 *
 * It takes the `error` prop and deliberately renders none of it. Next passes a
 * digest and, in development, a message — and the messages that reach here are
 * Postgres errors, ids and occasionally an email address. On an external
 * surface an error page is a read primitive: "no such deal" and "not your deal"
 * are the same sentence here for the same reason they are the same sentence at
 * sign-in.
 *
 * The digest is logged server-side by Next itself, which is where anyone
 * debugging this should be looking.
 *
 * It is also the one portal screen that cannot name the client. Next
 * instantiates an error boundary itself, so no layout above it can hand it a
 * value read from the database, and a client component has no database. It
 * names the room instead and points the partner at the contact they already
 * have — which is who they would ring anyway, and is true on every instance.
 */
export default function PortalError({ error, reset }: { error: Error; reset: () => void }) {
  useReloadOnStaleBuild(error);
  const t = useTranslations("portal");
  return (
    <PortalAuthShell title={t("errorTitle")} subtitle={t("errorBody")}>
      <div className="mt-6 flex items-center gap-4 text-sm">
        <button type="button" onClick={reset} className="font-medium text-accent-700">
          {t("tryAgain")}
        </button>
        {/* A plain anchor: the boundary clears only on a pathname change, and
            the screen that failed is usually /portal itself. */}
        <a href="/portal" className="font-medium text-muted-foreground hover:text-foreground">
          {t("backToPortal")}
        </a>
      </div>
    </PortalAuthShell>
  );
}
