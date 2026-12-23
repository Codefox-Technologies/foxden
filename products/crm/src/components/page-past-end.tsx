import { getTranslations } from "next-intl/server";
import { EmptyState } from "@brand/react/feedback";
import { LinkButton } from "@/components/ui";

/**
 * A page past the last one: `pageParam` cannot know the last page, so a stale bookmark would show "nothing
 * here yet" under a header counting 120. `href` is the list with its filters kept and its page dropped.
 */
export async function PagePastEnd({ href }: { href: string }) {
  const t = await getTranslations("common");
  return (
    <EmptyState
      filtered
      title={t("pagePastEnd")}
      action={<LinkButton href={href}>{t("backToFirstPage")}</LinkButton>}
    />
  );
}
