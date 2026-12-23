import type { Metadata } from "next";
import { Chip } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { adminConnected } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { settingsPage } from "@/lib/settings/pages";
import { sentCampaigns } from "@/lib/studio/past";
import { getStudioSettings, sourceStates } from "@/lib/studio/settings";
import { getVoice } from "@/lib/studio/voice";
import { AI_PICTURES_COPY, QUOTES_COPY, STUDIO_COPY } from "@/lib/studio/words";
import { aiMode, aiReady } from "@/lib/ai/client";
import { aiStateWords, PracticeAiNote } from "@/components/ai/PracticeAiNote";
import { proposeVoiceFromSiteAction, savePicturesLineAction, saveQuotesRuleAction, saveStudioSettingsAction, saveVoiceAction, undoVoiceAction } from "./actions";
import { DraftsFromFeeds } from "./DraftsFromFeeds";
import { Languages } from "./Languages";
import { PicturesLineForm, QuotesRuleForm, SourcesForm, VoiceForm } from "./StudioForms";
import { VoiceCard, voiceSummary } from "@/components/studio/VoiceCard";
import { ReleaseTemplateForm } from "@/components/studio/ReleaseTemplateForm";
import { releaseSettingsView } from "@/lib/studio/corsac/releases";
import { RELEASE_COPY, RELEASE_REFUSE } from "@/lib/studio/corsac/words";
import { HEAD } from "@/lib/brand/head";
import { saveReleaseSettingsAction } from "@/app/(app)/studio/releases/actions";

export const metadata: Metadata = { title: "Writing" };
export const dynamic = "force-dynamic";

export default async function StudioSettingsPage() {
  const user = await requirePageUser();
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const [voice, settings, past, pictures, best] = await Promise.all([getVoice(db), getStudioSettings(db), manager ? sentCampaigns(db) : Promise.resolve([]), aiReady("image"), aiReady("best")]);
  const page = settingsPage("studio");
  const connected = adminConnected();
  const sources = sourceStates(settings);
  // Drawn only while Corsac is connected: then a customer can agree to be quoted by signing a release there.
  const release = await releaseSettingsView(db);
  return (
    <SettingsFrame user={user} current="studio">
      {aiMode() !== "gateway" ? (
        <SettingsSection id="ai" title="AI" description="How the studio's drafts, pictures and readings are made on this server.">
          {aiMode() === "practice" ? <PracticeAiNote /> : <p className="growth-measure">{aiStateWords()}</p>}
        </SettingsSection>
      ) : null}
      <SettingsSection
        id="voice"
        title="Brand voice"
        description={`${page.blurb} ${STUDIO_COPY.voiceLine}`}
        actions={voice ? <span className="growth-muted">Version {voice.version}, saved <LocalTime at={voice.createdAt} format="relative" /></span> : <Chip size="sm" tone="neutral">Not set</Chip>}
      >
        <div className="growth-stack">
          {voice && !manager ? (
            <VoiceCard
              voice={voiceSummary(voice)}
              headingLevel={3}
              foot={false}
            />
          ) : null}
          {manager ? (
            <VoiceForm
              voice={{ version: voice?.version ?? null, tone: voice?.tone ?? "", useWords: voice?.useWords ?? [], avoidWords: voice?.avoidWords ?? [], signOff: voice?.signOff ?? "", examples: voice?.examples ?? [], hashtags: voice?.hashtags ?? [] }}
              pastCampaigns={past.map((c) => ({ id: c.id, name: c.name, text: c.text }))}
              save={saveVoiceAction}
              undo={undoVoiceAction}
              // Reading a website asks the best tier: with it off, nothing of it is drawn.
              {...(best ? { fromSite: proposeVoiceFromSiteAction } : {})}
            />
          ) : voice ? null : (
            <p className="growth-muted">{`${STUDIO_COPY.noVoice} A person who can manage ${HEAD.name} sets it here.`}</p>
          )}
        </div>
      </SettingsSection>
      {connected && sources.length ? (
        <SettingsSection id="material" title="What the studio may read" description={STUDIO_COPY.readLine}>
          {manager && sources.some((s) => s.connected) ? (
            <div className="growth-stack">
              <SourcesForm sources={sources.filter((s) => s.connected)} save={saveStudioSettingsAction} />
              {sources.some((s) => !s.connected) ? <Facts columns={1} items={sources.filter((s) => !s.connected).map((s) => ({ label: s.label, value: "Not connected" }))} /> : null}
            </div>
          ) : (
            <Facts columns={1} items={sources.map((s) => ({ label: s.label, value: !s.connected ? "Not connected" : s.on ? "On" : "Off" }))} />
          )}
        </SettingsSection>
      ) : null}
      {pictures ? (
        // Drawn only while pictures can be made: with AI off nothing on the page speaks of it.
        <SettingsSection id="ai-pictures" title={AI_PICTURES_COPY.title} description={AI_PICTURES_COPY.line}>
          {manager ? (
            <PicturesLineForm on={settings.sayAiPictures} label={AI_PICTURES_COPY.label} save={savePicturesLineAction} />
          ) : (
            <Facts columns={1} items={[{ label: AI_PICTURES_COPY.label, value: settings.sayAiPictures ? "On" : "Off" }]} />
          )}
        </SettingsSection>
      ) : null}
      <Languages user={user} />
      <DraftsFromFeeds user={user} />
      <SettingsSection id="quotes" title={QUOTES_COPY.title} description={QUOTES_COPY.line}>
        {manager ? (
          <QuotesRuleForm on={settings.quotesNeedRelease} label={QUOTES_COPY.label} save={saveQuotesRuleAction} />
        ) : (
          <Facts columns={1} items={[{ label: QUOTES_COPY.label, value: settings.quotesNeedRelease ? "On" : "Off" }]} />
        )}
      </SettingsSection>
      {release ? (
        <SettingsSection id="releases" title={RELEASE_COPY.settings} description={RELEASE_COPY.settingsHint}>
          <div className="growth-stack">
            {release.practice ? <p className="growth-muted">{release.practice}</p> : null}
            {release.check ? <p className="growth-muted">{release.check.ok ? `Ready: ${release.check.title}.` : release.check.problem}</p> : null}
            {release.templates === null ? (
              <p className="growth-muted">{RELEASE_REFUSE.corsacDown}</p>
            ) : manager && release.templates.length ? (
              <ReleaseTemplateForm templates={release.templates} chosen={release.settings} save={saveReleaseSettingsAction} />
            ) : manager ? (
              <p className="growth-muted">{RELEASE_REFUSE.noTemplate}</p>
            ) : !release.check ? (
              <p className="growth-muted">{`${RELEASE_REFUSE.notChosen} A person who can manage ${HEAD.name} chooses it.`}</p>
            ) : null}
          </div>
        </SettingsSection>
      ) : null}
    </SettingsFrame>
  );
}
