import { and, asc, eq, isNull } from "drizzle-orm";
import { Select } from "@brand/react/controls";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { renameLead, renameRecords } from "@/modules/leads/noun";
import { stageLabel } from "@/modules/leads/stage-labels";
import { defaultPipeline, listPipelinesWithStages } from "@/modules/pipelines/service";
import { getSettings } from "@/modules/settings/registry";
import { SaveRow, SettingsForms, SettingsSection } from "../components";
import { setCalendarLeadStatusAction, setCalendarLeadStatusGuardsAction, setDefaultPipelineAction, setDeliveryOwnerAction, setDiscoveryMeetingTitleAction } from "../option-actions";

const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";
const inputCls = "fx-input";

export async function SellingOptions() {
  const [settings, pipelines, workingPipeline] = await Promise.all([getSettings(db), listPipelinesWithStages(db), defaultPipeline(db)]);
  // People only: these settings name who is told, and the agent has no phone.
  const people = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(and(isNull(users.disabledAt), eq(users.kind, "person")))
    .orderBy(asc(users.name));
  // The configured address, even when it is nobody active now, so the select shows what is stored.
  const deliveryOwnerKnown = people.some((p) => p.email.toLowerCase() === settings.deliveryOwner);
  const cal = features.mailSync();
  const arc = features.arcticWebhook();
  const sow = features.corsac() || features.corsacPaper();
  // This workspace's word for a lead, then each {stage} in its own name, which is never renamed.
  const withStages = (text: string) =>
    renameLead(text, settings.leadNoun).replace(/\{(\w+)\}/g, (_token, slug: string) => stageLabel(settings.leadStageLabels, slug));

  return (
    <>
        <SettingsSection
          id="pipeline"
          title="Sales pipeline"
          description="The pipeline this workspace works out of."
          help={renameLead(
            `Every new lead is filed under its brand, and its names for won and lost are the ones screens use.${features.module("partners") ? " Partners see its stage names on the portal." : ""} Converting a lead still offers every pipeline, and Reports covers them all.`,
            settings.leadNoun,
          )}
        >
          <ActionForm action={setDefaultPipelineAction} className="space-y-4">
            <Field label="Default pipeline">
              <Select key={settings.defaultPipeline} name="defaultPipeline" defaultValue={settings.defaultPipeline}>
                <option value="">Choose automatically</option>
                {pipelines.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.brandName} · {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <SaveRow
              note={
                <p>
                  {workingPipeline
                    ? settings.defaultPipeline
                      ? `Fennec works out of ${workingPipeline.name}.`
                      : `Nothing is set, so Fennec is using ${workingPipeline.name}, the first pipeline it finds.`
                    : "This workspace has no pipeline yet. Run npm run db:bootstrap on its server to set one up."}
                </p>
              }
            />
          </ActionForm>
        </SettingsSection>
        <SettingsSection
          id="kickoff"
          title="Delivery kickoff"
          description={renameRecords("Who gets the kickoff task when an opportunity is won.", settings)}
          help={renameRecords(`When an opportunity is won${sow ? ", confirmed from its signed closing agreement or moved by hand," : ","} Fennec raises one kickoff task for delivery, due the next working day, with ${sow ? "the signature date" : "the date it was won"} and the agreed start date in its title. This is who gets it.`, settings)}
        >
          <ActionForm action={setDeliveryOwnerAction} className="space-y-4">
            <Field label="Delivery owner">
              <Select
                // Remounted when the stored value changes: React resets a form after its action, and a select would snap
                // back to its first value.
                key={settings.deliveryOwner}
                name="deliveryOwner"
                defaultValue={settings.deliveryOwner}
              >
                <option value="">Unassigned: the shared queue</option>
                {settings.deliveryOwner && !deliveryOwnerKnown ? (
                  <option value={settings.deliveryOwner}>{settings.deliveryOwner} (not an active user)</option>
                ) : null}
                {people.map((p) => (
                  <option key={p.email} value={p.email.toLowerCase()}>
                    {p.name} ({p.email})
                  </option>
                ))}
              </Select>
            </Field>
            <SaveRow
              note={
                <p>
                  {settings.deliveryOwner && deliveryOwnerKnown
                    ? `Kickoff tasks go to ${settings.deliveryOwner}.`
                    : "Kickoff tasks are unassigned: they sit in the shared queue, on everybody's home page, until somebody takes one."}
                </p>
              }
            />
          </ActionForm>
        </SettingsSection>
        {cal || arc ? (
          <SettingsSection
            id="calendar-stages"
            title={renameLead("Let the calendar move a lead's stage", settings.leadNoun)}
            description={renameLead(
              `${cal ? "A meeting on a rep's calendar" : "A recorded meeting"} moves its lead forward by itself.`,
              settings.leadNoun,
            )}
            help={withStages(
              `${cal ? `A meeting on a connected rep's calendar, matched to a contact by email address, moves that contact's open lead to {discovery_booked}${arc ? "; Arctic recording it moves the lead to {discovery_completed}" : ""}` : "Arctic recording a meeting with a contact, matched by email address, moves that contact's open lead to {discovery_completed}"}. Forward only, never out of {converted} or {disqualified}, and a rep moving a lead back by hand wins. Every automatic move is on the lead's timeline and in the activity log.`,
            )}
          >
            <SettingsForms>
              <ActionForm action={setCalendarLeadStatusAction} className="space-y-4">
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    name="calendarLeadStatus"
                    defaultChecked={settings.calendarLeadStatus}
                    className={checkCls}
                  />
                  <span>
                    <span className="font-semibold">
                      {renameLead(cal ? "Move leads from the calendar" : "Move leads from meetings", settings.leadNoun)}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      Off, {cal && arc ? "both loops behave exactly as they do" : "the meeting loop behaves exactly as it does"} today, timelines and nothing else. Conversion from
                      meetings will fall the week this goes on, because the denominator stops missing meetings nobody
                      clicked; that is the feature working. Switching it on stamps the date below for you, and switching
                      it off clears it.
                    </span>
                  </span>
                </label>
                <SaveRow />
              </ActionForm>
              <ActionForm action={setDiscoveryMeetingTitleAction} className="space-y-4">
                <Field label="Meeting title contains">
                  <input
                    name="discoveryMeetingTitle"
                    defaultValue={settings.discoveryMeetingTitle}
                    maxLength={80}
                    placeholder="Initial Call"
                    className={inputCls}
                  />
                </Field>
                <SaveRow
                  note={
                    <p>
                      Blank counts every {cal ? "meeting" : "recorded meeting"} with a matched contact. A
                      phrase counts only the meetings whose title contains it, capitals and the spaces around it do not
                      matter, so “Initial Call” counts “Initial Call - AI Conversation”, and a scoping or commercials meeting
                      with the same person {cal ? "moves nothing and raises no rebook task" : "moves nothing"}.
                      {cal ? " Rename an invite to include the phrase, and the next sync picks the meeting up and gives its timeline entry the new title. Clearing or changing the phrase later lets the next sync book the invites it skipped since Apply from, each with its meeting in the Meetings box; past ones nobody recorded then show No-show suggested." : ""}
                      {`${settings.calendarLeadStatus ? " Now" : " Once the switch above is on,"} ${settings.discoveryMeetingTitle ? `only meetings whose title contains “${settings.discoveryMeetingTitle}” count` : "every matched meeting counts"}.`}
                    </p>
                  }
                />
              </ActionForm>
              <ActionForm action={setCalendarLeadStatusGuardsAction} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
                  <Field label="Apply from">
                    <input
                      name="from"
                      defaultValue={settings.calendarLeadStatusFrom}
                      placeholder="2026-09-18"
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Cap per run">
                    <input name="cap" defaultValue={String(settings.calendarLeadStatusCap)} className={inputCls} />
                  </Field>
                </div>
                <SaveRow
                  note={
                    <p>
                      {cal
                        ? renameLead("The calendar sync reads fourteen days into the past, so without a floor the first run after switching this on would rewrite two weeks of lead history in one pass, the one thing here that turning it off again does not undo. ", settings.leadNoun)
                        : null}
                      Nothing starting before <span className="font-medium">Apply from</span>
                      {renameLead(" ever moves a lead, and a run that wants to move more than ", settings.leadNoun)}
                      <span className="font-medium">Cap per run</span>
                      {renameLead(" leads stops and says so in the log instead of continuing.", settings.leadNoun)}
                      {settings.calendarLeadStatus && !settings.calendarLeadStatusFrom
                        ? " No date is set, so nothing is being moved at all."
                        : ""}
                    </p>
                  }
                />
              </ActionForm>
            </SettingsForms>
          </SettingsSection>
        ) : null}
    </>
  );
}
