"use client";

import { useTranslations } from "next-intl";
import { useReloadOnStaleBuild } from "@/components/stale-build";
import { TriangleAlert } from "lucide-react";
import { EmptyState } from "@brand/react/feedback";
import { buttonClass } from "@brand/react/controls";
import { Button } from "@/components/ui";
import { PageHeading } from "./_heading";

/**
 * A screen that failed, for a signed-in partner, inside the frame so the places
 * stay at hand. Like the outer boundary (`../error.tsx`) it renders nothing of
 * the error: what reaches here can carry ids and database messages. Next logs
 * the digest server-side. A failure in the frame itself falls through to the
 * outer boundary.
 *
 * Its title sits where a screen's heading does, so it replaces the screen in
 * place rather than a box at the top of the frame (Corwin).
 */
export default function PortalSignedInError({ error, reset }: { error: Error; reset: () => void }) {
  useReloadOnStaleBuild(error);
  const t = useTranslations("portal");
  return (
    <div className="space-y-6">
      <PageHeading title={t("errorTitle")} subtitle={t("errorBody")} />
      <EmptyState
        icon={TriangleAlert}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button type="button" variant="primary" onClick={reset}>
              {t("tryAgain")}
            </Button>
            {/* A plain anchor: an error boundary clears only on a pathname change, so a
                client navigation home from Home would leave this screen up. */}
            <a href="/portal" className={buttonClass({ variant: "secondary" })}>
              {t("backHome")}
            </a>
          </div>
        }
      />
    </div>
  );
}
