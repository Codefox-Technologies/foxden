import { getTranslations } from "next-intl/server";
import { FileQuestion } from "lucide-react";
import { EmptyState } from "@brand/react/feedback";
import { LinkButton } from "@/components/ui";
import { PageHeading } from "./_heading";

/**
 * It says the same for a missing record and someone else's, and names nothing that was asked for: "not
 * yours" would confirm it exists.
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
