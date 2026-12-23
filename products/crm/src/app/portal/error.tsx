"use client";

import { useTranslations } from "next-intl";
import { useReloadOnStaleBuild } from "@/components/stale-build";
import { PortalAuthShell } from "./_shell";

/**
 * Deliberately renders none of `error`: the messages that reach here are Postgres errors, ids and
 * sometimes an email address. It cannot name the client either: an error boundary has no database.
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
        {/*
         * A plain anchor: the boundary clears only on a pathname change, and the screen that failed is usually
         * /portal itself.
         */}
        <a href="/portal" className="font-medium text-muted-foreground hover:text-foreground">
          {t("backToPortal")}
        </a>
      </div>
    </PortalAuthShell>
  );
}
