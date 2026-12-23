import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@brand/react/controls";
import { isFindableId } from "@codefox/shared/contracts/fennec-find.ts";
import { RecordNotFound } from "@/components/route-states";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { sourceRecordsRepo } from "@/modules/source-records/repository";
import { findRecordFromArcticMeeting, findRecordFromPampasResponse } from "@/modules/source-records/service";

export const dynamic = "force-dynamic";

const SOURCES = {
  "pampas/responses": { find: findRecordFromPampasResponse, hint: "leadHint", back: { href: "/leads", word: "leads" } },
  "arctic/meetings": { find: findRecordFromArcticMeeting, hint: "meetingHint", back: { href: "/", word: "overview" } },
} as const;

/** A thing sent the moment before is filed within a few seconds. */
const LOOK_FOR_MS = 6_000;
const LOOK_EVERY_MS = 500;

/**
 * Where another app's "Open in Customers" link lands. It may be pressed the moment the thing was made, so
 * this looks for a few seconds; the page it goes to decides what this person may see.
 */
export default async function FromApp({ params }: { params: Promise<{ app: string; kind: string; id: string }> }) {
  const { app, kind, id } = await params;
  const key = `${app}/${kind}`;
  if (!Object.hasOwn(SOURCES, key) || !isFindableId(id)) notFound();
  const source = SOURCES[key as keyof typeof SOURCES];
  await requireUser();
  const until = Date.now() + LOOK_FOR_MS;
  let found = await source.find(sourceRecordsRepo(db), id);
  while (!found && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
    found = await source.find(sourceRecordsRepo(db), id);
  }
  if (found) redirect(found.path);
  const t = await getTranslations("sourceFind");
  return (
    <RecordNotFound
      title={t("title")}
      hint={t(source.hint)}
      action={
        // A plain anchor: a client navigation to the page already open may be answered from the router's cache.
        <a href={`/from/${key}/${id}`} className={buttonClass({ variant: "primary" })}>
          {t("tryAgain")}
        </a>
      }
      links={[{ href: source.back.href, label: t(source.back.word) }]}
    />
  );
}
