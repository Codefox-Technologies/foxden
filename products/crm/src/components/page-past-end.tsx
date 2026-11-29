import { getTranslations } from "next-intl/server";
import { EmptyState } from "@brand/react/feedback";
import { LinkButton } from "@/components/ui";

/**
 * A paged list asked for a page past its last one.
 *
 * `pageParam` clamps to [1, MAX_PAGE] and cannot know the last page — the total
 * is fetched alongside the rows — so a stale bookmark used to land on the
 * list's "nothing here yet" onboarding state, under a header counting 120 and a
 * pager reading "0 of 312". The list still has rows; this says so and links
 * back to the first page of the same view.
 *
 * `href` is the list with its filters kept and its page dropped.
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
