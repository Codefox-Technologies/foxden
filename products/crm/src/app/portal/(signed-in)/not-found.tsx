import { getTranslations } from "next-intl/server";
import { FileQuestion } from "lucide-react";
import { EmptyState } from "@brand/react/feedback";
import { LinkButton } from "@/components/ui";
import { PageHeading } from "./_heading";

/**
 * Not found, for a signed-in partner: a referral that is not theirs, or an
 * address that is not a portal screen. Drawn inside the frame, so the places
 * stay at hand. It says the same for a missing record and someone else's, and
 * names nothing that was asked for (PRD P-2): "not yours" would confirm it exists.
 * The title sits where a screen's heading does (Corwin).
 */
export default async function PortalSignedInNotFound() {
  const t = await getTranslations("portal");
  return (
    <div className="space-y-6">
      <PageHeading title={t("notFoundTitle")} subtitle={t("notFoundBody")} />
      <EmptyState
        icon={FileQuestion}
        action={
          <LinkButton href="/portal" variant="secondary">
            {t("backHome")}
          </LinkButton>
        }
      />
    </div>
  );
}
