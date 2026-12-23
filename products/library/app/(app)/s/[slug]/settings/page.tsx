import { fennecDecides } from "@/lib/integrations/fennec/accounts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isLastHumanManager, SPACE_MEMBERSHIP_COPY, SPACE_RIGHT_COPY, STATUS_COPY } from "@codefox/shared/access";
import { formatRelativeTime } from "@codefox/shared/format";
import { ExactTitle } from "@/components/LocalTime";
import { MirrorForm, RotateWebhookSecret } from "@/components/mirror/MirrorForm";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { Crumbs } from "@/components/shell/Crumbs";
import { PageBand } from "@/components/shell/PageBand";
import { WHO_CAN_OPEN } from "@/components/spaces/access-words";
import { AccessRequests } from "@/components/spaces/AccessRequests";
import { ArchivedBanner, StopShareButton } from "@/components/spaces/SpaceClosing";
import { SpaceLookForm, SpaceTypeForm } from "@/components/spaces/SpaceLookForms";
import { SpaceRecordForm } from "@/components/spaces/SpaceRecordForm";
import { AddMemberForm, AI_WRITES_WORDS, MemberRightForm, SpaceNameForm, VisibilityForm } from "@/components/spaces/SpaceSettingsForms";
import { SpaceSwitch } from "@/components/spaces/SpaceSwitch";
import { StateChip } from "@/components/StateChip";
import { WriteInstructions } from "@/components/pages/WriteInstructions";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { companiesWithoutSpace } from "@/lib/integrations/fennec/client-spaces";
import { fennecCompanyName } from "@/lib/integrations/fennec/company-name";
import { mirrorView, otherReaders, readersChoiceWords } from "@/lib/mirror/config";
import { instructionsPages } from "@/lib/pages/instructions";
import { instructionsStarter } from "@/lib/pages/instructions-start";
import { roomsMayShow } from "@/lib/rooms/rooms";
import { spaceHybrid } from "@/lib/search/hybrid-settings";
import { outsideSharingAllowed } from "@/lib/shares/write";
import { getSpace } from "@/lib/spaces/access";
import { accessRequestRows, pendingAccessRequests } from "@/lib/spaces/access-request";
import { openShares } from "@/lib/spaces/lifecycle";
import { markOf } from "@/lib/spaces/look";
import { agentsIn, listSpaceTypes } from "@/lib/spaces/types";
import { listMembers } from "@/lib/spaces/write";
import { askReads } from "@/lib/suite/settings";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { CopyField } from "@/packages/brand/react/copy";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { hueFor, personHueMap } from "@/packages/brand/react/person-hues";
import { mirrorGuard } from "./mirror-guard";

export const metadata: Metadata = { title: "People and settings" };

/**
 * Everyone who reads the space sees who is in it and who can open it; only its managers get the rest, and
 * each action checks again.
 */
export default async function SpaceSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const db = getDb();
  const { slug } = await params;
  const space = await getSpace(db, viewer, { slug });
  if (!space) notFound();
  if (space.slug !== slug) redirect(`/s/${space.slug}/settings`);
  const mirrored = space.kind === "mirrored";
  const personal = space.kind === "personal";
  // `right` is what they may do now (nothing is changed in an archived space); a personal space's owner manages it too.
  const mayManage = space.right === "manage";
  const manages = mayManage && !personal;
  const library = user.role === "admin";
  const guard = await mirrorGuard(viewer, space, manages);

  const members = (await listMembers(db, viewer, space.id)) ?? [];
  const requests = manages ? await pendingAccessRequests(db, viewer, { spaceId: space.id }) : [];
  const ownersEdit = space.type?.link?.app === "fennec" && space.linkedRecordId !== null && space.visibility === "org" && fennecDecides();
  const hues = personHueMap(members.map((m) => ({ id: m.id })));
  const outside = await outsideSharingAllowed(db, space.id);
  const inRooms = await roomsMayShow(db, user.organisationId, space.id);
  const aiReads = ((await askReads(db, space.id)) ?? true) || ((await spaceHybrid(db, space.id)) ?? true);
  // 0049: its kind decides whether AI saves for all of its spaces, and this space's own switch counts only where it says suggest.
  const aiChoice = !mirrored && (space.type ? agentsIn(space) : "suggest") === "suggest";
  const instructions = mayManage ? ((await instructionsPages(db, viewer, [space])).get(space.id) ?? null) : null;
  const startsInstructions = mayManage && !mirrored && instructions?.from !== "space" && (await instructionsStarter(db, viewer, space.id)) !== null;
  const closes = !personal && space.heldRight === "manage";
  const stillShared = space.archivedAt && closes ? await openShares(db, viewer, space.id) : [];

  const types = library && manages ? await listSpaceTypes(db, user.organisationId) : [];
  const link = types.length ? (space.type?.link ?? null) : null;
  const fennecCompany = link?.app === "fennec" && link.recordType === "company";
  const record = link && space.linkedRecordId ? { id: space.linkedRecordId, name: fennecCompany ? await fennecCompanyName(db, user.organisationId, space.linkedRecordId) : null } : null;
  const known = link && fennecCompany ? (await companiesWithoutSpace(db, user.organisationId)).map((c) => ({ id: c.companyId, name: c.name })) : [];

  const mirror = mirrored ? await mirrorView(db, viewer, space) : null;
  const setsMirror = mirrored && manages && library;
  const others = setsMirror ? await otherReaders(db, viewer, space.id) : 0;

  const look = space.look.logo ? "logo" : space.look.emoji ? "emoji" : space.look.icon ? "icon" : "type";
  return (
    <div className="lib-page lib-settings lib-space-settings">
      <Crumbs items={[{ label: space.name, href: `/s/${space.slug}` }, { label: "People and settings" }]} />
      <PageBand>
        <PageHeader
          title="People and settings"
          description={
            personal
              ? space.ownerId === user.id
                ? "Yours alone: nobody else can be added to it, and it stays private."
                : "An agent's private space, managed by the agent and the person who answers for it."
              : space.archivedAt
                ? `${space.name} is archived. Restore it to change anything here.`
                : manages
                  ? `Who is in ${space.name}, and how it works.`
                  : `Who is in ${space.name}. The people managing it change this.`
          }
        />
      </PageBand>
      {space.archivedAt && <ArchivedBanner spaceId={space.id} name={space.name} slug={space.slug} canRestore={closes} where="settings" />}
      <div className="lib-space-settings-parts">
        {requests.length > 0 && (
          <SettingsCard id="space-requests" title="Asking to edit" flush>
            <AccessRequests requests={accessRequestRows(requests)} />
          </SettingsCard>
        )}

        <SettingsCard id="space-members" title="People" flush>
          <ul className="lib-people">
            {members.map((m) => (
              <li key={m.id} className="lib-person-row">
                <span className="lib-person-who">
                  <Person name={m.name} detail={m.email} hue={hues.get(m.id)} />
                  {m.id === user.id && <Chip tone="quiet">You</Chip>}
                  {m.agent && <Chip tone="quiet">Agent</Chip>}
                  {m.status !== "active" && <StateChip state="attention">{STATUS_COPY[m.status].chip}</StateChip>}
                  {isLastHumanManager(members, m.id) && <StateChip state="info">{SPACE_MEMBERSHIP_COPY.lastHumanManagerRow}</StateChip>}
                </span>
                {manages ? (
                  <MemberRightForm spaceId={space.id} spaceName={space.name} visibility={space.visibility} userId={m.id} name={m.name} right={m.right} locked={isLastHumanManager(members, m.id)} follows={m.via !== null && fennecDecides()} ownersEdit={ownersEdit} />
                ) : (
                  <span className="lib-row-meta">
                    {SPACE_RIGHT_COPY[m.right].label}
                    {m.via && fennecDecides() && ", as they own this client or a deal in Customers"}
                  </span>
                )}
              </li>
            ))}
            {manages && <li className="lib-person-row">{guard(<AddMemberForm spaceId={space.id} />)}</li>}
          </ul>
        </SettingsCard>

        {!personal && (
          <SettingsCard id="space-visibility" title="Who else can open it">
            {manages ? guard(<VisibilityForm spaceId={space.id} visibility={space.visibility} />) : <p>{WHO_CAN_OPEN[space.visibility]}</p>}
          </SettingsCard>
        )}

        {mayManage && !mirrored && (
          <SettingsCard id="space-sharing" title="Outside the company" flush>
            <ul className="lib-switch-rows">
              <li>
                <SpaceSwitch
                  setting="outside"
                  spaceId={space.id}
                  on={outside}
                  label="Its editors may share a page outside"
                  description="By email or by a link, one version of a page at a time. Switching it off stops nothing already shared."
                  failed="Could not change sharing outside."
                />
              </li>
              {!personal && (
                <li>
                  <SpaceSwitch
                    setting="rooms"
                    spaceId={space.id}
                    on={inRooms}
                    label="Rooms in other spaces may show its pages"
                    description="For pages many rooms share. Each room shows the version its owner picks, never a copy."
                    failed="Could not change which rooms show its pages."
                  />
                </li>
              )}
            </ul>
          </SettingsCard>
        )}

        {mayManage && (
          <SettingsCard id="space-ai" title="AI" flush>
            <ul className="lib-switch-rows">
              <li>
                <SpaceSwitch
                  setting="aiReads"
                  spaceId={space.id}
                  on={aiReads}
                  label="Ask and search by meaning may read it"
                  description="Only for someone who can open its pages. Off, its pages are never sent to the AI, and are found by their words alone."
                  failed="Could not change whether AI reads this space."
                />
              </li>
              {aiChoice && (
                <li>
                  <SpaceSwitch setting="ai" spaceId={space.id} on={space.aiWritesDirectly} label="AI edits save at once" description={AI_WRITES_WORDS} failed="Could not change how AI edits save." />
                </li>
              )}
              {(instructions || startsInstructions) && (
                <li>
                  <SettingsRow
                    label="What AI reads before it writes here"
                    hint={
                      instructions ? (
                        <>
                          <Link className="fx-link" href={`/p/${instructions.page_id}`}>{instructions.title}</Link>
                          {instructions.from === "type" && `, shared by every ${space.type?.singular ?? "space"}.`}
                        </>
                      ) : (
                        "A page saying how this space is kept: what goes where, and what to leave alone."
                      )
                    }
                  >
                    {startsInstructions && <WriteInstructions spaceId={space.id} label={instructions ? "Write its own" : "Write it"} />}
                  </SettingsRow>
                </li>
              )}
            </ul>
          </SettingsCard>
        )}

        {mayManage && (
          <SettingsCard id="space-look" title="Name and look">
            <div className="lib-stack lib-setting-body">
              {manages && <SpaceNameForm spaceId={space.id} name={space.name} hint={record ? "It takes the company's name again if that changes in Fennec." : "Renaming breaks no link."} />}
              <SpaceLookForm
                spaceId={space.id}
                name={space.name}
                slug={space.slug}
                current={{ look, icon: space.look.icon ?? "shelf", emoji: space.look.emoji ?? "" }}
                typeMark={markOf({ ...space, look: { ...space.look, icon: null, emoji: null, logo: null } })}
                logoMark={space.look.logo ? { kind: "logo", sha256: space.look.logo, source: "upload" } : null}
                typeName={space.type?.plural ?? "a personal space"}
                hue={space.look.hue}
                defaultHue={hueFor(space.linkedRecordId ?? space.id)}
              />
            </div>
          </SettingsCard>
        )}

        {(types.length > 1 || link) && (
          <SettingsCard id="space-type" title="Kind of space" flush>
            <ul className="lib-switch-rows">
              {types.length > 1 && (
                <li>
                  <SpaceTypeForm spaceId={space.id} current={space.type?.key ?? ""} types={types} />
                </li>
              )}
              {link && (
                <li>
                  <SpaceRecordForm spaceId={space.id} spaceName={space.name} what={`${link.app === "fennec" ? "Fennec" : link.app} ${link.recordType}`} current={record} known={known} />
                </li>
              )}
            </ul>
          </SettingsCard>
        )}

        {mirrored && (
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
        )}

        {/* Archived, its shares stay open until someone stops them: the one change an archived space takes. */}
        {stillShared.length > 0 && (
          <SettingsCard id="space-still-shared" title="Still shared outside" flush>
            <ul className="lib-people">
              {stillShared.map((s) => (
                <li key={s.id} className="lib-person-row">
                  <span className="lib-person-who">
                    <Link className="fx-link" href={`/p/${s.pageId}`}>{s.page}</Link>
                    <span className="fx-hint">{s.reaches}</span>
                  </span>
                  <StopShareButton pageId={s.pageId} shareId={s.id} page={s.page} reaches={s.reaches} />
                </li>
              ))}
            </ul>
          </SettingsCard>
        )}
      </div>
    </div>
  );
}
