import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { users } from "@/lib/db/schema";
import { leftOutWords } from "@/lib/emails/post-draft";
import { aiReady } from "@/lib/ai/client";
import { getVoice } from "@/lib/studio/voice";
import { getDb } from "@/lib/db/client";
import { designContext, personValues } from "@/lib/design/context";
import { libraryImage, listImages } from "@/lib/design/images";
import { MAIL_OFF, mailConfigured } from "@/lib/email/transport";
import { listSenders } from "@/lib/mail/senders";
import { draftEmailAction } from "../../../templates/actions";
import { makeImageAction, suggestSubjectsAction, testSubjectsAction } from "../../../studio/actions";
import { saveCampaignDesignAction, saveCampaignVersionAction, sendCampaignTestAction } from "../../actions";
import { getVersions, otherKeys, readTest } from "@/lib/campaigns/versions";
import { stable } from "@/lib/campaigns/fingerprint";
import { draftFor } from "./draft";
import { sentBackOf } from "../../SentBack";
import { CampaignWriter } from "./CampaignWriter";
import { TranslationWriter } from "./TranslationWriter";
import { campaignTranslationsOf, olderThanEmail, translationVersion } from "@/lib/campaigns/translations";
import { LANGUAGES_COPY } from "@/lib/languages/words";
import { languageLabel } from "@/lib/languages/codes";
import { readyCampaignTranslationAction, saveCampaignTranslationAction, sendCampaignTranslationTestAction } from "../../translation-actions";
import { getStudioSettings } from "@/lib/studio/settings";

export const metadata: Metadata = { title: "Write the email" };
export const dynamic = "force-dynamic";

export default async function WritePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ version?: string; left?: string; language?: string }> }) {
  const { id } = await params;
  const { user, campaign } = await draftFor(id);
  const askedLanguage = (await searchParams)?.language;
  const translation = askedLanguage ? (await campaignTranslationsOf(getDb(), id)).find((t) => t.language === askedLanguage) : undefined;
  const test = readTest(campaign.subjectTest);
  const keys = test?.what === "body" ? (["a", ...otherKeys(test)] as Array<"a" | "b" | "c">) : null;
  const asked = (await searchParams)?.version;
  const leftOut = leftOutWords(((await searchParams)?.left ?? "").split(",").filter(Boolean));
  const version = keys && (asked === "b" || asked === "c") && keys.includes(asked) ? asked : "a";
  const docs = keys ? await getVersions(getDb(), id) : {};
  const shown = version === "a" ? campaign.document : (docs[version] ?? campaign.document);
  const db = getDb();
  const design = await designContext(db);
  const look = { ...design, values: personValues(user, design.company.name) };
  const [images, senders, ready, fast, pictures, voice] = await Promise.all([listImages(db), listSenders(db), aiReady("best"), aiReady("fast"), aiReady("image"), getVoice(db)]);
  if (translation) {
    const [writer] = translation.updatedBy ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, translation.updatedBy)).limit(1) : [];
    return (
      <TranslationWriter
        id={id}
        language={languageLabel(translation.language).replace(/ \(.*\)$/, "")}
        ready={translation.state === "ready"}
        older={olderThanEmail(translation, campaign) ? LANGUAGES_COPY.olderThanEmail(languageLabel(translation.language).replace(/ \(.*\)$/, "")) : null}
        version={translationVersion(translation)}
        writtenBy={writer ? { name: writer.name || writer.email, tool: translation.updatedByTool } : translation.updatedByTool ? { name: "an agent", tool: true } : null}
        markReady={readyCampaignTranslationAction.bind(null, id, translation.language)}
        initial={translation.document}
        details={{ name: campaign.name, subject: translation.subject }}
        look={look}
        images={images.map(libraryImage)}
        senders={senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, name: s.name, email: s.email, isDefault: s.isDefault }))}
        mailOn={await mailConfigured()}
        mailOffWords={MAIL_OFF}
        aiReady={false}
        voice={voice !== null}
        aiFast={false}
        suggestSubjects={suggestSubjectsAction}
        save={saveCampaignTranslationAction.bind(null, id, translation.language)}
        sendTest={sendCampaignTranslationTestAction.bind(null, id, translation.language)}
        draft={draftEmailAction}
      />
    );
  }
  return (
    <CampaignWriter
      id={id}
      sentBack={sentBackOf(campaign, user.id)}
      leftOut={leftOut}
      initial={shown}
      version={version}
      {...(keys ? { versions: keys } : {})}
      copyOfA={version !== "a" && stable(shown) === stable(campaign.document)}
      details={{ name: campaign.name, subject: campaign.subject }}
      look={look}
      images={images.map(libraryImage)}
      senders={senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, name: s.name, email: s.email, isDefault: s.isDefault }))}
      mailOn={await mailConfigured()}
      mailOffWords={MAIL_OFF}
      aiReady={ready}
      voice={voice !== null}
      aiFast={fast}
      suggestSubjects={suggestSubjectsAction}
      makeImage={pictures ? makeImageAction : undefined}
      sayAiPictures={pictures ? (await getStudioSettings(db)).sayAiPictures : false}
      testSubjects={testSubjectsAction.bind(null, id)}
      save={version === "a" ? saveCampaignDesignAction.bind(null, id) : saveCampaignVersionAction.bind(null, id, version)}
      sendTest={sendCampaignTestAction.bind(null, id)}
      draft={draftEmailAction}
    />
  );
}
