import type { ActionState } from "@codefox/shared/http/action.ts";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import type { DestinationKind, DestinationState } from "@/lib/db/schema/destinations";
import { CATALOGUE, EVENT_TYPES, takes, wordsOf, type EventType } from "@/lib/outgoing-events/catalogue";
import type { DestinationEventsView } from "@/lib/outgoing-events/view";
import { EVENT_GROUPS, EVENTS_COPY, GROUP_WORDS, PERSON_WORDS } from "@/lib/outgoing-events/words";
import { EditEvents } from "./EditEvents";
import { EventButton } from "./EventButtons";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** Edit events is for a person who can manage (never an agent), bound to what the form drew. */
export function DestinationEvents({
  destination,
  view,
  manage,
  fingerprint,
  actions,
}: {
  destination: { name: string; kind: DestinationKind; state: DestinationState; addressHint: string };
  view: DestinationEventsView;
  manage: boolean;
  fingerprint: string;
  actions: { save: Run; addressesOff: Run; stop: Partial<Record<EventType, Run>>; sample: Partial<Record<EventType, Run>> };
}) {
  const person = view.carriesEmail ? PERSON_WORDS.idAndEmail.label : PERSON_WORDS.id.label;
  const host = destination.addressHint.split(",")[0]!.trim();
  const groups = EVENT_GROUPS.map((g) => ({
    legend: GROUP_WORDS[g],
    options: EVENT_TYPES.filter((t) => CATALOGUE[t].group === g).map((t) => ({ value: t, label: wordsOf(t).label, description: wordsOf(t).about, disabled: !takes(destination.kind, t), names: CATALOGUE[t].person === "yes" })),
  }));
  return (
    <>
      <SettingsSection
        id="events"
        title={EVENTS_COPY.title}
        description={EVENTS_COPY.blurb}
      >
        <div className="growth-stack">
          {destination.state === "off" ? <Alert tone="info">{EVENTS_COPY.off}</Alert> : null}
          {destination.state === "failing" && (view.waiting > 0 || view.droppedSinceOn > 0) ? (
            <Alert tone="warning">
              {view.waiting > 0 ? EVENTS_COPY.waiting(view.waiting) : null}
              {view.waiting > 0 && view.oldestWaiting ? (
                <>
                  {` ${EVENTS_COPY.oldest} `}
                  <LocalTime at={view.oldestWaiting.toISOString()} format="relative" />.
                </>
              ) : null}
              {view.waiting > 0 && view.droppedSinceOn > 0 ? " " : null}
              {view.droppedSinceOn > 0 ? EVENTS_COPY.dropped(view.droppedSinceOn) : null}
            </Alert>
          ) : null}
          {view.events.length === 0 ? (
            <p className="growth-muted">{manage ? EVENTS_COPY.noneManager : EVENTS_COPY.none}</p>
          ) : (
            <SettingItems label={EVENTS_COPY.title}>
              {view.events.map((e) => (
                <SettingItem
                  key={e.type}
                  title={e.label}
                  sub={`${GROUP_WORDS[CATALOGUE[e.type].group]}. ${wordsOf(e.type).about}`}
                  actions={
                    <span className="growth-actions">
                      {actions.sample[e.type] ? <EventButton action={actions.sample[e.type]!} label={`${EVENTS_COPY.sample}: ${e.label}`} shown={EVENTS_COPY.sample} pending="Sending…" icon="plane" /> : null}
                      {actions.stop[e.type] ? <EventButton action={actions.stop[e.type]!} label={EVENTS_COPY.stopFor(e.label)} shown={EVENTS_COPY.stop} pending="Stopping…" icon="x" /> : null}
                    </span>
                  }
                />
              ))}
            </SettingItems>
          )}
          <Facts
            items={[
              {
                label: PERSON_WORDS.legend,
                value: (
                  <>
                    {person}
                    {view.carriesEmailAt ? (
                      <span className="growth-muted">
                        {", "}
                        {view.carriesEmailByName ? PERSON_WORDS.chosenBy(view.carriesEmailByName) : PERSON_WORDS.since}
                        <LocalTime at={view.carriesEmailAt.toISOString()} format="date" />
                      </span>
                    ) : null}
                  </>
                ),
              },
              { label: EVENTS_COPY.todayLabel, value: EVENTS_COPY.today(view.today, view.cap) },
              ...(view.skippedToday > 0 ? [{ label: EVENTS_COPY.pastLimit, value: EVENTS_COPY.skippedToday(view.skippedToday) }] : []),
            ]}
          />
          {view.carriesEmail ? (
            <div className="growth-actions">
              <EventButton action={actions.addressesOff} label={EVENTS_COPY.addressesOff} shown={EVENTS_COPY.addressesOff} pending="Saving…" icon="eye-off" />
            </div>
          ) : null}
          {manage ? (
            <MoreAbout title={EVENTS_COPY.edit} open={view.events.length === 0}>
              <div className="growth-stack">
                <p className="growth-muted growth-measure">{EVENTS_COPY.editBlurb}</p>
                <EditEvents action={actions.save} groups={groups} chosen={view.events.map((e) => e.type)} carriesEmail={view.carriesEmail} cap={view.cap} fingerprint={fingerprint} host={host} />
              </div>
            </MoreAbout>
          ) : null}
        </div>
      </SettingsSection>
    </>
  );
}
