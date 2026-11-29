import type { Metadata } from "next";
import Link from "next/link";
import { formatBytes, formatRelativeTime } from "@codefox/shared/format";
import { SpaceBrain } from "@/components/brain/SpaceBrain";
import { SpaceQuotaForm } from "@/components/files/SpaceQuotaForm";
import { ExactTitle } from "@/components/LocalTime";
import { MirrorForm, RotateWebhookSecret } from "@/components/mirror/MirrorForm";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SpaceTypeForm } from "@/components/spaces/SpaceLookForms";
import { SpaceRecordForm } from "@/components/spaces/SpaceRecordForm";
import { MANAGERS_ONLY, SAVES_AT_ONCE, SpaceSettingsFrame } from "@/components/spaces/SpaceSettingsFrame";
import { AI_WRITES_WORDS } from "@/components/spaces/SpaceSettingsForms";
import { SpaceSwitch } from "@/components/spaces/SpaceSwitch";
import { SpaceTemplatesForm } from "@/components/templates/SpaceTemplatesForm";
import { aiReady } from "@/lib/ai/status";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { spaceQuota } from "@/lib/files/quota";
import { companiesWithoutSpace } from "@/lib/integrations/fennec/client-spaces";
import { fennecCompanyName } from "@/lib/integrations/fennec/company-name";
import { mirrorView, otherReaders, readersChoiceWords } from "@/lib/mirror/config";
import { HYBRID_SPACE_OFF_WORDS, spaceHybrid } from "@/lib/search/hybrid-settings";
import { agentsIn, listSpaceTypes } from "@/lib/spaces/types";
import { askReads, ASK_READS_OFF_WORDS } from "@/lib/suite/settings";
import { Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { settingsSpace } from "../load";

export const metadata: Metadata = { title: "How it works" };

/** How full a space's quota is, in a few words beside its meter. */
const fullWords = (used: number, quota: number) => {
  const percent = quota > 0 ? Math.round((used / quota) * 100) : 100;
  return used > 0 && percent < 1 ? "Under 1% full" : `${Math.min(percent, 100)}% full`;
};

/**
 * How a space behaves: what kind it is, what AI may do in it ("AI edits save at once", §8.3) or, for a mirrored space
 * (§5.7), what it follows in git and how far it has got, whether Ask and search by meaning read it, what the brain does
 * in it, its templates and its files' quota. A switch or a choice saves as it is changed, and only what is typed has a
 * Save; its managers change them, and the parts that are the organisation's (its kind, the record it stands for, its
 * quota, its mirror) are a manager of Library's. The record is always named, never shown by Fennec's reference.
 */
export default async function SpaceBehaviourPage({ params }: { params: Promise<{ slug: string }> }) {
  const { user, viewer, space, manages, mirrored } = await settingsSpace(params, "behaviour");
  const quota = await spaceQuota(getDb(), space.id);
  const askReadsOn = (await askReads(getDb(), space.id)) ?? true;
  const hybridOnHere = (await spaceHybrid(getDb(), space.id)) ?? true;
  const defaultMb = env().LIBRARY_SPACE_QUOTA_MB;
  const mayManage = space.right === "manage";
  const types = user.role === "admin" && space.kind !== "personal" && mayManage ? await listSpaceTypes(getDb(), user.organisationId) : [];
  const mirror = mirrored ? await mirrorView(getDb(), viewer, space) : null;
  const setsMirror = mirrored && manages && user.role === "admin";
  const others = setsMirror ? await otherReaders(getDb(), viewer, space.id) : 0;
  // The record it stands for (release 2): a manager links a space made before its record, so nothing makes a second.
  const link = types.length ? (space.type?.link ?? null) : null;
  const fennecCompany = link?.app === "fennec" && link.recordType === "company";
  const record = link && space.linkedRecordId ? { id: space.linkedRecordId, name: fennecCompany ? await fennecCompanyName(getDb(), user.organisationId, space.linkedRecordId) : null } : null;
  const known = link && fennecCompany ? (await companiesWithoutSpace(getDb(), user.organisationId)).map((c) => ({ id: c.companyId, name: c.name })) : [];
  const ai = space.type ? agentsIn(space) : "suggest";
  // While AI is off on the server, or Admin holds no AI key, Ask and search by meaning do nothing here yet: their switches say they are kept.
  const aiWaits = (await aiReady("best")) ? "" : " AI is not ready on this server, so this is kept for when it is.";
  // A manager of Library who does not manage this space sets its upload limit, and nothing else here: the header says so.
  const intro = `What kind of space ${space.name} is, and what AI, Ask and search do in it.`;
  const setsQuota = user.role === "admin" && space.kind !== "mirrored" && !space.archivedAt;
  const description = manages ? `${intro} ${SAVES_AT_ONCE}` : setsQuota ? `${intro} Only the people managing it change this, apart from its upload limit, which you set as a manager.` : `${intro} ${MANAGERS_ONLY}`;
  // Who moves it to another kind, said to whoever cannot: a manager of Library who does not manage the space is told what is missing.
  const moveWords = user.role === "admin" ? "Someone who manages this space and can manage Vulpes moves it to another kind." : "Only someone who can manage Vulpes moves a space to another kind.";
  return (
    <SpaceSettingsFrame space={space} tab="behaviour" userId={user.id} description={description}>
      {space.kind !== "personal" && (
        <SettingsCard id="space-type" title="Kind of space" subtitle={types.length || space.archivedAt ? undefined : moveWords} flush={types.length > 0}>
          {types.length ? (
            <ul className="lib-switch-rows">
              <li>
                <SpaceTypeForm spaceId={space.id} current={space.type?.key ?? ""} types={types} />
              </li>
              {link && (
                <li>
                  <SpaceRecordForm spaceId={space.id} spaceName={space.name} what={`${link.app === "fennec" ? "Fennec" : link.app} ${link.recordType}`} current={record} known={known} />
                </li>
              )}
            </ul>
          ) : (
            <p>
              <strong>{space.type?.singular ?? "Space"}.</strong>
            </p>
          )}
        </SettingsCard>
      )}

      {mirrored ? (
        <SettingsCard id="space-mirror" title="From git" subtitle={`Its pages are edited in git, never here: each push to the branch shows up within a minute.${space.archivedAt ? " While the space is archived it follows nothing." : ""}`}>
          <div className="lib-stack lib-setting-body">
            {mirror ? (
              <>
                <p>
                  Follows <strong>{mirror.label}</strong> ({mirror.branch}):{" "}
                  {mirror.lastCommit && mirror.lastRunAt ? (
                    <>at <code>{mirror.lastCommit.slice(0, 10)}</code>, checked <ExactTitle at={mirror.lastRunAt}>{formatRelativeTime(mirror.lastRunAt)}</ExactTitle>.</>
                  ) : (
                    "nothing copied yet."
                  )}
                </p>
                <ul className="lib-list">{mirror.paths.map((p) => <li key={p}><code>{p}</code></li>)}</ul>
                {mirror.lastError && <Alert tone="warning" live="off" title="The last attempt failed">{mirror.lastError}</Alert>}
                {mirror.readersChosen && <p className="fx-hint">{mirror.readersChosen.by} chose to let everyone who reads this space read it here, {formatRelativeTime(mirror.readersChosen.at)}.</p>}
              </>
            ) : (
              <p>{setsMirror ? "It follows nothing in git yet: say what below." : "It follows nothing in git yet. Someone who can manage Vulpes and manages this space sets that up here."}</p>
            )}
            {mirror?.webhook && (
              <>
                <h3 className="lib-group-label">Webhook</h3>
                <p className="fx-hint">In GitHub, the repository&apos;s Settings, Webhooks, Add webhook: this payload URL, content type application/json, this secret, and just the push event. Without one, Vulpes checks the branch every 30 seconds.</p>
                <CopyField value={mirror.webhook.url} label="Payload URL" action="Copy URL" />
                <CopyField value={mirror.webhook.secret} label="Secret" action="Copy secret" />
                {setsMirror && <RotateWebhookSecret spaceId={space.id} />}
              </>
            )}
            {setsMirror && (
              <MirrorForm
                spaceId={space.id}
                current={mirror && { repository: mirror.repository, branch: mirror.branch, paths: mirror.paths }}
                hasCredential={mirror?.hasCredential ?? false}
                readersWords={others > 0 ? readersChoiceWords(others, mirror?.repository) : null}
              />
            )}
          </div>
        </SettingsCard>
      ) : (
        <SettingsCard id="space-ai" title="AI edits" subtitle="What happens when an AI changes a page here.">
          {space.archivedAt ? (
            <p>AI changes nothing here while the space is archived.</p>
          ) : space.type && ai !== "suggest" ? (
            // 0049: its type decides for every one of its spaces, and the switch below counts only where it says suggest.
            <SettingsRow
              label={ai === "write" ? "AI edits save at once" : "AI only reads"}
              hint={
                <>
                  {ai === "write" ? "Each is a version marked as written by AI, and everything one session wrote can be undone in one action." : "It never changes or suggests anything here."}{" "}
                  {user.role === "admin" ? (
                    <>
                      Decided for all {space.type.plural}, in <Link className="fx-link" href={`/settings/space-types/${space.type.key}`}>Settings, Space types</Link>.
                    </>
                  ) : (
                    `Someone who can manage Vulpes decides it for all ${space.type.plural}.`
                  )}
                </>
              }
            >
              <Chip tone="quiet">Set by its kind</Chip>
            </SettingsRow>
          ) : manages ? (
            <SpaceSwitch setting="ai" spaceId={space.id} on={space.aiWritesDirectly} label="AI edits save at once" description={AI_WRITES_WORDS} failed="Could not change how AI edits save." />
          ) : (
            <p>{space.aiWritesDirectly ? "AI edits save straight to this space." : "AI edits to this space wait as suggestions someone accepts."}</p>
          )}
        </SettingsCard>
      )}
      <SettingsCard id="space-ask" title="Ask and search" subtitle="Whether the AI may read this space's pages to answer questions and to find them." flush>
        <ul className="lib-switch-rows">
          <li id="space-search">
            {mayManage ? (
              <SpaceSwitch
                setting="ask"
                spaceId={space.id}
                on={askReadsOn}
                label="Ask may answer from this space"
                description={`Only for someone who can open its pages. Off, its pages are never sent to the AI, and Ask says it did not read this space.${aiWaits}`}
                failed="Could not change whether Ask reads this space."
              />
            ) : (
              <SettingsRow label="Ask" hint={space.archivedAt ? "Ask does not read an archived space." : askReadsOn ? `Ask may answer from this space's pages, for someone who can open them.${aiWaits}` : ASK_READS_OFF_WORDS} />
            )}
          </li>
          <li>
            {mayManage ? (
              <SpaceSwitch
                setting="search"
                spaceId={space.id}
                on={hybridOnHere}
                label="Search may find its pages by meaning"
                description={`Where search by meaning is on, its pages are sent to the AI once so a search finds them in other words. Off, they are found by their words alone, and what was prepared is removed.${aiWaits}`}
                failed="Could not change whether search finds this space by meaning."
              />
            ) : (
              <SettingsRow label="Search" hint={space.archivedAt ? "Search does not find an archived space's pages." : hybridOnHere ? `Where search by meaning is on, search may find this space's pages by meaning as well as by words.${aiWaits}` : HYBRID_SPACE_OFF_WORDS} />
            )}
          </li>
        </ul>
      </SettingsCard>
      {!mirrored && <SpaceBrain spaceId={space.id} organisationId={user.organisationId} manage={mayManage} />}
      <SpaceTemplatesForm spaceId={space.id} organisationId={user.organisationId} manage={manages} />
      <SettingsCard id="space-files" title="Files" subtitle="Each file counts once here, however often it is uploaded, and whatever other spaces hold the same file.">
        <div className="lib-stack lib-setting-body">
          {quota.quota === null ? (
            <p>Its files take {formatBytes(quota.used)}. There is no limit on what it may hold.</p>
          ) : (
            <Meter label={`${formatBytes(quota.used)} of ${formatBytes(quota.quota)} used`} value={quota.used} max={Math.max(quota.quota, 1)} tone="accent" aria-valuetext={fullWords(quota.used, quota.quota)} />
          )}
          {quota.quota !== null && !quota.own && <p className="fx-hint">That is this server&apos;s usual limit for a space.</p>}
          {setsQuota && (
            <SpaceQuotaForm spaceId={space.id} ownMb={quota.ownMb} defaultWords={defaultMb > 0 ? formatBytes(defaultMb * 1024 * 1024) : "no limit"} />
          )}
        </div>
      </SettingsCard>
    </SpaceSettingsFrame>
  );
}
