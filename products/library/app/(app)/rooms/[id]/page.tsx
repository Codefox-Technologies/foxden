import type { Metadata } from "next";
import { AI_OFF } from "@/lib/ai/mode";
import { AI_NOT_READY, aiReady } from "@/lib/ai/status";
import { frameGuardPolicy } from "@/lib/artifacts/csp";
import { ASK_WORDS, askUnavailable } from "@/lib/ask/limits";
import { artifactOrigins, email as mailConfig, env, slack } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { listFollowups } from "@/lib/brain/followup/outcome";
import { whyOff } from "@/lib/brain/settings";
import { roomDeal } from "@/lib/integrations/fennec/rooms";
import { blobStore } from "@/lib/files/store";
import { customRoomPlan } from "@/lib/rooms/custom";
import { arrivingFront } from "@/lib/rooms/front-data";
import { frontDraft } from "@/lib/rooms/front-design";
import { accentStyle, deriveAccent, lookOf, LOOK_SOURCE_WORDS } from "@/lib/rooms/look";
import { pickerSpaces } from "@/lib/rooms/picker";
import { referenceSources } from "@/lib/rooms/references/add";
import { deletionSummary, organisationName, ownerOf, presetOf } from "@/lib/rooms/rooms";
import { roomClosed } from "@/lib/rooms/visitor";
import { itemRows } from "@/lib/rooms/screens";
import { roomContent } from "@/lib/rooms/whole";
import { DeleteRoom } from "@/components/rooms/DeleteRoom";
import { ActivityPanel } from "@/components/rooms/editor/ActivityPanel";
import { KeepsUp, RoomMore } from "@/components/rooms/editor/parts";
import { RoomEditor } from "@/components/rooms/editor/RoomEditor";
import { RoomWork, type SideTabItem } from "@/components/rooms/editor/RoomWork";
import { SharePanel } from "@/components/rooms/editor/SharePanel";
import e from "@/components/rooms/editor/editor.module.css";
import { GatePanel } from "@/components/rooms/gate/GatePanel";
import { LookForm } from "@/components/rooms/LookForm";
import { PlannedPeople } from "@/components/rooms/PreparedRoom";
import { RoomAlertsForm } from "@/components/rooms/RoomAlertsForm";
import { RoomSettingsForm } from "@/components/rooms/RoomSettingsForm";
import { Accordion } from "@/packages/brand/react/Navigation";
import { TabPanel } from "@/packages/brand/react/Tabs";
import { barState, roomActivityOf, roomGate, roomQuestions, roomReady, sideTab } from "./data";
import { preparedData } from "./prepared";
import { loadRoom } from "./room";
import { shareData } from "./share";

export const metadata: Metadata = { title: "Room" };
export const dynamic = "force-dynamic";

/**
 * A room, built where it is seen (owner). The page is the
 * visitor's front page itself, drawn from what someone who has just arrived is served, with the editing on it
 * (components/rooms/editor/RoomEditor.tsx), and beside it one panel for what is not the room's content: Share (who
 * can open it, and the people who have it), Activity (what waits on its owner, who opened it) and Settings.
 * `?panel=share|activity|settings` opens that part; `?new=1` is a room just made. Someone who may only see the room
 * gets the same page with nothing to press, and no Settings.
 */
export default async function RoomPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const query = await searchParams;
  const { room, space, viewer, manage, user } = await loadRoom(id);
  const db = getDb();
  const [front, rows, content, ready, gate, questions, activity, look, organisation, owner, share, prepared] = await Promise.all([
    arrivingFront(db, room),
    itemRows(db, room),
    roomContent(db, viewer, room),
    roomReady(id),
    roomGate(id),
    roomQuestions(id),
    roomActivityOf(id),
    lookOf(db, room),
    organisationName(db, room.organisationId),
    ownerOf(db, room),
    shareData(room, viewer),
    preparedData(room, user.name),
  ]);
  const [sources, spaces] = manage ? await Promise.all([referenceSources(db, room.organisationId), pickerSpaces(db, viewer, room)]) : [[], []];
  const state = prepared ? "draft" : barState(ready.state);
  const waiting = gate.waiting.filter((w) => manage || w.mine);
  // Answers the brain drafted (B5) start each reply box; a person sends them.
  const drafts = new Map((await listFollowups(db, viewer, { roomId: room.id, limit: 100 })).filter((d) => d.question).map((d) => [d.question!.id, { id: d.id, text: d.draft, points: d.points }]));
  // Admin's gateway would serve a `best` call now (drafts and the AI front page both ask on it); connected alone is not enough.
  const aiServes = await aiReady("best");
  const canDraft = aiServes && !(await whyOff(db, room.organisationId, "followup", room.spaceId));
  const steps = gate.steps.map((s) => ({ id: s.id, kind: s.kind, title: s.title }));
  const asks = state === "draft" ? 0 : waiting.length + (manage ? questions.length : 0);
  const tabs: SideTabItem[] = [{ value: "share", label: "Share" }, { value: "activity", label: "Activity", ...(asks ? { count: asks } : {}) }, ...(manage ? [{ value: "settings" as const, label: "Settings" }] : [])];
  const shown = look.accent ?? deriveAccent(null);
  const deal = manage && room.fennecDealId ? await roomDeal(db, room) : null;
  const aiUnavailable = manage ? await askUnavailable(db, room.organisationId) : null;

  const draftFront = manage ? await frontDraft(db, viewer, room) : null;
  // A custom room: what its page places of the room, and what the room will draw for itself (lib/rooms/custom.ts).
  const plan = front.home?.served ? await customRoomPlan(db, blobStore(), room.organisationId, front.home.served, front.sections) : null;
  const placed = plan ? { ...plan.needs, name: plan.used.name, sender: plan.used.sender, note: plan.used.note, missing: plan.missing } : null;

  const canvas = (
    <RoomEditor
      roomId={room.id}
      roomName={room.name}
      manage={manage}
      accent={accentStyle(look.accent)}
      brandColour={look.accent !== null}
      spaceName={space.name}
      logo={look.logo ? { src: `/rooms/${room.id}/logo?v=${look.logo.sha256.slice(0, 12)}`, external: false } : look.logoUrl ? { src: look.logoUrl, external: true } : null}
      lookName={look.name ?? null}
      organisation={organisation}
      // A room an agent holds is sent by whoever publishes it (they become its owner): its manager sees their own name on the card.
      owner={prepared && manage ? user.name : (owner?.name ?? null)}
      note={room.welcomeNote}
      front={front}
      rows={rows}
      content={content}
      steps={steps}
      sources={sources}
      spaces={spaces}
      fresh={query.new === "1"}
      design={query.design === "1"}
      frameGuard={frameGuardPolicy(artifactOrigins())}
      frontDraft={draftFront}
      leftOut={placed}
      aiOff={aiUnavailable === "ai-off" ? AI_OFF : aiUnavailable ? ASK_WORDS.switchedOff : manage && !aiServes ? AI_NOT_READY : null}
    />
  );
  return (
    <RoomWork canvas={canvas} tabs={tabs} initial={sideTab(typeof query.panel === "string" ? query.panel : null)}>
      <TabPanel value="share" className={e.tabPanel}>
        {prepared ? (
          <div className={e.panel}>
            <PlannedPeople roomId={room.id} roomName={room.name} manage={manage} people={prepared.people} />
          </div>
        ) : (
          <SharePanel data={share} state={state} manage={manage} waitsFor={ready.checks.find((c) => c.key === "access")?.blocked ?? null} gate={{ steps: gate.steps, progress: Object.fromEntries(gate.progress.map((p) => [p.id, { open: p.open, states: p.states }])), records: gate.records, viewerId: gate.viewerId, manage: gate.manage }} />
        )}
        {(rows.some((r) => r.item.gated) || gate.steps.length > 0) && (
          <div className={e.panel}>
            <GatePanel roomId={room.id} manage={manage} screen={gate} waitingShown items={rows.map((r) => ({ title: r.item.title, gated: r.item.gated, opensAfterStepId: r.item.opensAfterStepId }))} />
          </div>
        )}
      </TabPanel>
      <TabPanel value="activity" className={e.tabPanel}>
        <ActivityPanel roomId={room.id} manage={manage} state={state} activity={activity} waiting={state === "draft" ? [] : waiting} questions={state === "draft" ? [] : questions} drafts={drafts} canDraft={canDraft} mail={mailConfig() !== null} />
      </TabPanel>
      {manage && (
        <TabPanel value="settings" className={e.tabPanel}>
          <div className={e.panel}>
            {/* Three plain headings: what goes in the room, how its page looks, how it runs. Deleting stands apart, last. */}
            <section className={e.panelSection} aria-labelledby="room-set-add">
              <h3 id="room-set-add" className={e.panelHead}>
                What is in it
              </h3>
              <RoomMore part="add" signed={sources.some((s) => s.ready)} />
              <KeepsUp roomId={room.id} roomName={room.name} manage={manage} keepsUp={content.keepsUp} behind={rows.filter((r) => r.latest !== null && r.shown !== null && r.shown !== r.latest).length} />
            </section>
            <section className={e.panelSection} aria-labelledby="room-set-page">
              <h3 id="room-set-page" className={e.panelHead}>
                How it looks
              </h3>
              <RoomMore part="kind" custom={!!front.home} />
              <Accordion
                items={[
                {
                  value: "look",
                  title: "Look",
                  content: (
                    <LookForm
                      roomId={room.id}
                      manage={manage}
                      source={room.lookSource}
                      // The deal's company is a choice only for a room linked to a Fennec deal (readiness L75).
                      sources={Object.entries(LOOK_SOURCE_WORDS).filter(([value]) => value !== "fennec" || !!room.fennecDealId || room.lookSource === "fennec").map(([value, label]) => ({ value, label }))}
                      accent={room.accent ?? ""}
                      unset={look.unset}
                      roles={{ accent: shown.accent, ink: shown.ink, fill: shown.fill, from: look.accent?.source ?? null }}
                      logo={look.logo ? `/rooms/${room.id}/logo?v=${look.logo.sha256.slice(0, 12)}` : look.logoUrl}
                      hasOwnLogo={!!room.logoType}
                      logoKb={env().LIBRARY_BRAND_LOGO_KB}
                      fennec={room.fennecDealId ? { company: deal?.companyName ?? null, deal: deal?.dealTitle ?? null, readAt: deal?.readAt.toISOString() ?? null } : null}
                    />
                  ),
                },
                ]}
              />
            </section>
            <section className={e.panelSection} aria-labelledby="room-set-runs">
              <h3 id="room-set-runs" className={e.panelHead}>
                How it runs
              </h3>
              <Accordion
                items={[
                {
                  value: "room",
                  title: "Closing day and contact",
                  content: (
                    <RoomSettingsForm
                      roomId={room.id}
                      manage={manage}
                      mail={mailConfig() !== null}
                      closed={roomClosed(room, new Date())}
                      values={{
                        name: room.name,
                        preparedFor: room.preparedFor ?? "",
                        contactEmail: room.contactEmail ?? "",
                        expiresOn: room.expiresAt ? room.expiresAt.toISOString().slice(0, 10) : "",
                        verifyEveryVisit: room.verifyEveryVisit,
                        allowedDomains: room.allowedDomains.join("\n"),
                        blockedDomains: room.blockedDomains.join("\n"),
                        retentionDays: room.retentionDays ? String(room.retentionDays) : "",
                      }}
                    />
                  ),
                },
                {
                  value: "alerts",
                  title: "Alerts",
                  content: <RoomAlertsForm roomId={room.id} manage={manage} slack={slack() !== null || !!room.slackChannel} mail={mailConfig() !== null} values={{ kinds: room.alertKinds, slackChannel: room.slackChannel ?? "" }} />,
                },
                {
                  value: "delete",
                  title: "Delete room",
                  content: (
                    <div className={e.panelSection}>
                      <p className={e.panelNote}>Every link to it stops opening. What it recorded stays, and you can undo it straight after.</p>
                      <div>
                        <DeleteRoom roomId={room.id} roomName={room.name} {...(await deletionSummary(db, viewer, room.id))} />
                      </div>
                    </div>
                  ),
                },
                ]}
              />
            </section>
            <p className={e.panelNote}>
              Room type: {(await presetOf(db, room.organisationId, room.preset)).name}. Its pages come from <a className="fx-link" href={`/s/${space.slug}`}>{space.name}</a>.
            </p>
          </div>
        </TabPanel>
      )}
    </RoomWork>
  );
}
