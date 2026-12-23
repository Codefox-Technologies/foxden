"use client";

import { useTranslations } from "next-intl";
import { useReloadOnStaleBuild } from "@/components/stale-build";
import { TriangleAlert } from "lucide-react";
import { EmptyState } from "@brand/react/feedback";
import { buttonClass } from "@brand/react/controls";
import { Button } from "@/components/ui";
import { PageHeading } from "./_heading";

/**
 * Renders nothing of the error: what reaches here can carry ids and database messages. A failure in the
 * frame itself falls through to `../error.tsx`.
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
            {/*
             * A plain anchor: an error boundary clears only on a pathname change, so a client navigation from Home to
             * Home would leave this screen up.
             */}
            <a href="/portal" className={buttonClass({ variant: "secondary" })}>
              {t("backHome")}
            </a>
          </div>
        }
      />
    </div>
  );
}
