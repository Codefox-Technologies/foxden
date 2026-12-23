import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { JourneyEmailWriter } from "@/components/journeys/JourneyEmailWriter";
import { SpamCard } from "@/components/delivery/SpamCard";
import { Accordion } from "@/packages/brand/react/Navigation";
import { BAND_WORDS } from "@/lib/delivery/spam/rules";
import { checkSpam } from "@/lib/delivery/spam/check";
import { aiReady } from "@/lib/ai/client";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { designContext, personValues } from "@/lib/design/context";
import { imagePath, listImages } from "@/lib/design/images";
import { MAIL_OFF, mailConfigured } from "@/lib/email/transport";
import { emailSteps, findStep } from "@/lib/journeys/definition";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { listSenders } from "@/lib/mail/senders";
import { draftJourneyEmailAction, draftJourneyStudioAction, saveJourneyEmailAction, sendJourneyTestAction } from "../../../actions";
import { discardDraftAction, makeImageAction, pickAction, suggestSubjectsAction } from "../../../../studio/actions";
import { journeyEmailFacts } from "@/lib/studio/journey-place";
import { adminSighting } from "@/lib/studio/material/screen-presence";
import { getStudioSettings, materialOn, sourceStates } from "@/lib/studio/settings";
import { eq } from "drizzle-orm";
import { users } from "@/lib/db/schema";
import { CampaignLanguages } from "@/components/languages/CampaignLanguages";
import { olderThanEmail, translationVersion } from "@/lib/campaigns/translations";
import { LANGUAGES_COPY } from "@/lib/languages/words";
import { stepTranslationsOf } from "@/lib/journeys/step-translations";
import { languageLabel } from "@/lib/languages/codes";
import { languagesNow } from "@/lib/languages/now";
import { TranslationWriter } from "../../../../campaigns/[id]/write/TranslationWriter";
import { readyJourneyTranslationAction, removeJourneyTranslationAction, saveJourneyTranslationAction, sendJourneyTranslationTestAction, startJourneyTranslationAction } from "../../../translation-actions";

const TAB_OF = { calls: "call", meetings: "meeting", pages: "page" } as const;

export const metadata: Metadata = { title: "Journey email" };
export const dynamic = "force-dynamic";

/**
 * Saving writes the journey's draft (made from the live version on a started journey's first change), never the
 * live version.
 */
export default async function JourneyEmailPage({ params, searchParams }: { params: Promise<{ id: string; stepId: string }>; searchParams?: Promise<{ language?: string }> }) {
  const user = await requirePageUser();
  const { id, stepId } = await params;
  const askedLanguage = (await searchParams)?.language;
  const db = getDb();
  const j = await journeyWithVersions(db, id);
  if (!j) notFound();
  if (j.journey.state === "archived") redirect(`/journeys/${id}`);
  const version = workingVersion(j)!;
  const step = findStep(version.definition, stepId);
  if (!step || step.kind !== "email") notFound();
  const n = emailSteps(version.definition).findIndex((e) => e.id === stepId) + 1;
  const design = await designContext(db);
  const look = { ...design, values: personValues(user, design.company.name) };
  const [translations, languages] = await Promise.all([stepTranslationsOf(db, version.id, stepId), languagesNow(db)]);
  const translation = askedLanguage ? translations.find((t) => t.language === askedLanguage) : undefined;
  if (translation) {
    const [images, senders, writer] = await Promise.all([
      listImages(db),
      listSenders(db),
      translation.updatedBy ? db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, translation.updatedBy)).limit(1).then((r) => r[0]) : Promise.resolve(undefined),
    ]);
    return (
      <TranslationWriter
        id={id}
        language={languageLabel(translation.language).replace(/ \(.*\)$/, "")}
        of="this journey email"
        whenReady="once a person marks it ready here and the journey is published"
        back={{ href: `/journeys/${id}/emails/${stepId}`, label: "Back to the email" }}
        ready={translation.state === "ready"}
        older={olderThanEmail(translation, step) ? LANGUAGES_COPY.olderThanEmail(languageLabel(translation.language).replace(/ \(.*\)$/, "")) : null}
        version={translationVersion(translation)}
        writtenBy={writer ? { name: writer.name || writer.email, tool: translation.updatedByTool } : translation.updatedByTool ? { name: "an agent", tool: true } : null}
        markReady={readyJourneyTranslationAction.bind(null, id, stepId, translation.language)}
        initial={translation.document}
        details={{ name: step.label, subject: translation.subject }}
        look={look}
        images={images.map((i) => ({ id: i.id, src: imagePath(i.name), name: i.originalName, width: i.width, height: i.height }))}
        senders={senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, name: s.name, email: s.email, isDefault: s.isDefault }))}
        mailOn={await mailConfigured()}
        mailOffWords={MAIL_OFF}
        aiReady={false}
        aiFast={false}
        suggestSubjects={suggestSubjectsAction}
        save={saveJourneyTranslationAction.bind(null, id, stepId, translation.language)}
        sendTest={sendJourneyTranslationTestAction.bind(null, id, stepId, translation.language)}
        draft={draftJourneyEmailAction}
      />
    );
  }
  const others = languages.on.filter((l) => l !== languages.default);
  const languagesCard = others.length ? (
    <CampaignLanguages
      id={id}
      writeAt={`/journeys/${id}/emails/${stepId}`}
      primary={false}
      subtitle="Each person gets their own language's email where a ready translation rides, and this one otherwise. Ready translations go live when the journey is published; open one to read it: only a person marks it ready, there."
      rows={others.map((code) => {
        const t = translations.find((r) => r.language === code);
        return { code, label: languageLabel(code), state: t ? t.state : "none", byTool: t?.updatedByTool ?? false, older: !!t && olderThanEmail(t, step) };
      })}
      line={null}
      studio={false}
      start={startJourneyTranslationAction.bind(null, id, stepId)}
      remove={removeJourneyTranslationAction.bind(null, id, stepId)}
    />
  ) : null;
  const [images, senders, ready, fast, pictures, spam] = await Promise.all([
    listImages(db),
    listSenders(db),
    aiReady("best"),
    aiReady("fast"),
    aiReady("image"),
    checkSpam(db, { document: step.document, subject: step.subject, senderId: step.sender_id ?? version.definition.sender_id ?? null, reader: user }),
  ]);
  const facts = ready ? await journeyEmailFacts(db, id, stepId) : null;
  const reachable = ready && materialOn() ? sourceStates(await getStudioSettings(db)).filter((s) => s.connected && s.on) : [];
  const inbox = adminSighting()?.inbox;
  return (
    <JourneyEmailWriter
      id={id}
      stepId={stepId}
      place={`${n} of ${emailSteps(version.definition).length}`}
      note={!j.journey.startedAt ? null : j.draft ? "In the change being drafted" : "Saves as a change to publish"}
      aside={
        <Accordion
          flush
          type="multiple"
          defaultValue={spam && spam.band !== "fine" ? ["spam"] : []}
          items={[
            {
              value: "spam",
              title: "Spam check",
              meta: spam ? `${spam.score.toFixed(1)}, ${BAND_WORDS[spam.band].label.toLowerCase()}` : undefined,
              content: <SpamCard result={spam} fixAt={{ sender: { href: "/settings/sending", label: "The sender, on Settings, Sending" }, sending: { href: "/settings/sending", label: "Settings, Sending" } }} />,
            },
            ...(languagesCard
              ? [
                  {
                    value: "languages",
                    title: "Languages",
                    meta: (() => {
                      const ready = translations.filter((t) => t.state === "ready" && t.language !== languages.default).length;
                      return ready ? `${ready} of ${others.length} ready` : `${others.length === 1 ? languageLabel(others[0]).replace(/ \(.*\)$/, "") : `${others.length} languages`}, no translation ready`;
                    })(),
                    content: languagesCard,
                  },
                ]
              : []),
          ]}
        />
      }
      revision={version.revision}
      saveEmail={saveJourneyEmailAction}
      initial={step.document}
      details={{ name: step.label, subject: step.subject }}
      look={look}
      images={images.map((i) => ({ id: i.id, src: imagePath(i.name), name: i.originalName, width: i.width, height: i.height }))}
      senders={senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, name: s.name, email: s.email, isDefault: s.isDefault }))}
      mailOn={await mailConfigured()}
      mailOffWords={MAIL_OFF}
      aiReady={ready}
      sendTest={sendJourneyTestAction.bind(null, id, stepId)}
      draft={draftJourneyEmailAction}
      aiFast={fast}
      suggestSubjects={suggestSubjectsAction}
      makeImage={pictures ? makeImageAction : undefined}
      sayAiPictures={pictures ? (await getStudioSettings(db)).sayAiPictures : false}
      studio={
        facts && !("error" in facts)
          ? { place: facts.line, write: draftJourneyStudioAction.bind(null, id, stepId), discard: discardDraftAction, tabs: [...reachable.map((s) => TAB_OF[s.source]), "quote"], pick: pickAction, ...(inbox ? { inbox } : {}) }
          : undefined
      }
    />
  );
}
