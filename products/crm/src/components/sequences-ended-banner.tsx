import { getTranslations } from "next-intl/server";
import { Banner } from "@brand/react/Notice";
import { LinkButton } from "@/components/ui";
import type { SequencesNotice } from "@/modules/sequences/ended";

export async function SequencesEndedBanner({ notice }: { notice: SequencesNotice }) {
  const t = await getTranslations("sequencesEnded");
  let kept: string | null = null;
  if (notice.handed) kept = (await getTranslations("swift"))("sequencesKept", { count: notice.handed });
  return (
    <Banner
      tone="warning"
      role="note"
      className="mb-4"
      title={t("title")}
      action={<LinkButton href="/settings/rules#sequences-ended" size="sm" variant="secondary">{t("see")}</LinkButton>}
    >
      {notice.ended ? t("ended", { count: notice.ended }) : null}
      {notice.ended && kept ? " " : null}
      {kept}
    </Banner>
  );
}
