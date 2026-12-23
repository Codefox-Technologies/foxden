import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { textParam } from "@codefox/shared/list/params.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { libraryImage, listImages } from "@/lib/design/images";
import { guideFilesOf } from "@/lib/guides/files";
import { currentFile, getGuide, guideState, topicBoxOf } from "@/lib/guides/guides";
import { guideChangeFingerprint, openGuideChange, PART_WORDS, partText, SEND_BACK_MAX, type PublicGuidePart } from "@/lib/guides/held-changes";
import { requestCounts } from "@/lib/guides/requests";
import { guideAskFingerprint } from "@/lib/guides/switched-off";
import { fileWords } from "@/lib/guides/words";
import { pageSite } from "@/lib/pages/context";
import type { PageContext } from "@/lib/pages/render";
import { GuideBuilder } from "@/components/guides/GuideBuilder";
import { GuidePlaces } from "@/components/guides/GuidePlaces";
import { GuideRequests } from "@/components/guides/GuideRequests";
import { PageBody } from "@/components/shell/PageHead";
import { GuideHead } from "@/components/guides/GuideHead";
import { GuideSwitchedOff, HeldGuideChange } from "@/components/guides/GuideWaiting";
import { asker } from "@/lib/outward/asker";
import { answerGuideAskAction, archiveGuideAction, releaseGuideChangeAction, restoreGuideAction, saveGuideAction, sendBackGuideChangeAction, turnOnGuideAction } from "../actions";

export const metadata: Metadata = { title: "Guide" };
export const dynamic = "force-dynamic";

export default async function GuidePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const guide = await getGuide(db, id);
  if (!guide) notFound();
  const query = await searchParams;
  const requestCount = (await requestCounts(db, [guide.id])).get(guide.id) ?? 0;
  const head = (current: "guide" | "requests") => (
    <GuideHead id={guide.id} name={guide.name} state={guideState(guide)} switchedOffAt={guide.switchedOffAt?.toISOString() ?? null} current={current} requests={requestCount} archive={archiveGuideAction.bind(null, guide.id)} restore={restoreGuideAction.bind(null, guide.id)} />
  );
  if (textParam(query.show) === "requests") {
    return (
      <>
        {head("requests")}
        <PageBody>
          <GuideRequests guide={guide} total={requestCount} query={query} />
          <GuidePlaces guide={guide} />
        </PageBody>
      </>
    );
  }
  const [file, files, held, site, images, liveForms] = await Promise.all([
    currentFile(db, guide),
    guideFilesOf(db, guide.id),
    openGuideChange(db, guide.id),
    pageSite(db),
    listImages(db),
    db.select({ id: forms.id, name: forms.name }).from(forms).where(and(eq(forms.kind, "growth"), isNull(forms.archivedAt), isNull(forms.switchedOffAt))),
  ]);
  const boxes = (await Promise.all(liveForms.map(async (f) => ({ name: f.name, box: await topicBoxOf(db, f.id) })))).flatMap(({ name, box }) => (box ? [{ ...box, name }] : []));
  const decide = user.kind !== "agent";
  const off = guide.switchedOffAt !== null && guide.archivedAt === null;

  let heldView = null;
  if (held) {
    const formIds = [guide.formId, (held.change as { formId?: unknown }).formId].filter((x): x is string => typeof x === "string");
    const formNames = formIds.length ? await db.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, formIds)) : [];
    const lookups = { forms: new Map(formNames.map((f) => [f.id, f.name])), files: new Map(files.map((f) => [f.id, f])) };
    heldView = {
      askedBy: await asker(db, held.askedBy),
      askedAt: held.askedAt.toISOString(),
      note: held.askNote,
      parts: (held.fields as PublicGuidePart[]).map((part) => ({ label: PART_WORDS[part] ?? part, now: partText(part, guide[part], lookups), asked: partText(part, (held.change as Record<string, unknown>)[part], lookups) })),
    };
  }

  const page: PageContext = { name: guide.title, company: site.company, companyAccent: site.companyAccent, baseUrl: site.baseUrl, address: `${site.baseUrl}/`, pageId: "", forms: {}, pampasOrigin: null };
  return (
    <>
      {head("guide")}
      <div className="growth-body">
        {off ? (
          <GuideSwitchedOff
            ask={guide.askedAt ? { askedBy: await asker(db, guide.askedBy), askedAt: guide.askedAt.toISOString(), note: guide.askNote } : null}
            decide={decide}
            hasFile={file !== null}
            turnOn={turnOnGuideAction.bind(null, guide.id, guideAskFingerprint(guide))}
            sendBack={guide.askedAt ? answerGuideAskAction.bind(null, guide.id, guideAskFingerprint(guide)) : null}
            reasonMax={SEND_BACK_MAX}
          />
        ) : null}
        {held && heldView ? (
          <HeldGuideChange change={heldView} decide={decide} release={releaseGuideChangeAction.bind(null, guide.id, held.id, guideChangeFingerprint(held, guide))} sendBack={sendBackGuideChangeAction.bind(null, guide.id, held.id)} reasonMax={SEND_BACK_MAX} />
        ) : null}
        <GuideBuilder
          guide={{ id: guide.id, publicKey: guide.publicKey, archived: guide.archivedAt !== null, switchedOff: guide.switchedOffAt !== null }}
          initial={{
            name: guide.name,
            title: guide.title,
            description: guide.description,
            cover: guide.cover,
            fields: guide.fields,
            buttonLabel: guide.buttonLabel,
            afterMessage: guide.afterMessage,
            emailLine: guide.emailLine,
            formId: guide.formId ?? "",
            newsletterAsk: guide.newsletterAsk,
            delivery: guide.delivery,
          }}
          file={file ? { id: file.id, name: file.name, type: file.type, size: fileWords(file.type, file.bytes), number: file.number } : null}
          forms={boxes}
          images={images.map(libraryImage)}
          page={page}
          save={saveGuideAction.bind(null, guide.id)}
          // One primary action: turning a waiting guide on, or releasing a held change, leads while this viewer decides
          // it.
          lead={!decide || !(off || held)}
        />
      </div>
    </>
  );
}
