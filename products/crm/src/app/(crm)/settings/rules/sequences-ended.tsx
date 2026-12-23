import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { ActionForm } from "@/components/action-form";
import { Button, LinkButton, Table, Td, Th, formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { peopleEnded, sequencesNotice } from "@/modules/sequences/ended";
import { SettingsSection } from "../components";
import { readSequencesNoticeAction } from "../actions";

const LISTED = 200;

/**
 * Shown to managers until one of them presses Got it (`modules/sequences/ended.ts`). The line on each
 * person's record stays after that.
 */
export async function SequencesEnded() {
  const notice = await sequencesNotice(db);
  if (!notice) return null;
  const [t, locale, people] = await Promise.all([getTranslations("sequencesEnded"), getLocale(), peopleEnded(db, LISTED)]);
  let kept: { words: string; link: string; href: string | null } | null = null;
  if (notice.handed) {
    const ts = await getTranslations("swift");
    const origin = originFor("growth", process.env);
    kept = { words: ts("sequencesKept", { count: notice.handed }), link: ts("openOutreach"), href: origin ? `${origin}/outreach` : null };
  }
  return (
    <SettingsSection
      id="sequences-ended"
      title={t("title")}
      description={t("what", { date: formatDate(notice.endedAt, locale) })}
      actions={
        <ActionForm action={readSequencesNoticeAction} saved={false}>
          <Button size="sm" variant="secondary">{t("gotIt")}</Button>
        </ActionForm>
      }
      flush
    >
      {kept ? (
        <p className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
          <span className="min-w-0 flex-1 basis-72">{kept.words}</span>
          {kept.href ? <LinkButton href={kept.href} size="sm">{kept.link}</LinkButton> : null}
        </p>
      ) : null}
      {notice.ended ? (
        <>
          <p className="px-5 py-4 text-sm">{t("ended", { count: notice.ended })} {t("write")}</p>
          <Table className="fx-table-stack">
            <thead>
              <tr>
                <Th>{t("person")}</Th>
                <Th>{t("sequence")}</Th>
                <Th className="w-32">{t("sent")}</Th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, i) => (
                <tr key={`${p.contactId}:${i}`}>
                  <Td className="fx-cell-primary">
                    <Link href={`/contacts/${p.contactId}`} className="row-link font-medium hover:text-accent-700">{p.name}</Link>
                  </Td>
                  <Td>{p.sequence}</Td>
                  <Td>{t("sentCount", { count: p.sent })}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {notice.ended > people.length ? <p className="px-5 py-3 text-xs text-muted-foreground">{t("more", { count: notice.ended - people.length })}</p> : null}
        </>
      ) : null}
    </SettingsSection>
  );
}
