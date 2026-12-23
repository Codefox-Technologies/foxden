import NextLink from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { TimesIn } from "@/components/shell/TimesIn";
import { ActivityLog } from "@/packages/brand/react/ActivityLog";
import {
  DestinationControls,
  NewSecret,
  RemoveDestination,
} from "@/components/destinations/DestinationControls";
import { StateMark } from "@/components/moments/StateMark";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { ServiceName } from "@/components/settings/ServiceName";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { requirePageUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { getDestination, manageRefusal } from "@/lib/destinations/destinations";
import { SIGNATURE_HOWTO } from "@/lib/destinations/messages";
import {
  DESTINATION_COPY,
  KIND_WORDS,
  POST_STATE_WORDS,
  STATE_WORDS,
} from "@/lib/destinations/words";
import {
  removeDestinationAction,
  replaceSecretAction,
  testDestinationAction,
  turnOffDestinationAction,
  turnOnDestinationAction,
} from "../actions";
import { DestinationEvents } from "@/components/outgoing-events/DestinationEvents";
import { eventsFingerprint } from "@/lib/outgoing-events/choose";
import { destinationEventsView } from "@/lib/outgoing-events/view";
import {
  saveDestinationEventsAction,
  sendEventSampleAction,
  setCarriesEmailAction,
  stopDestinationEventsAction,
} from "../actions";

export const metadata: Metadata = { title: "Destination" };
export const dynamic = "force-dynamic";

const RECENT = 20;

const SOURCE_WORDS: Readonly<Record<string, string>> = {
  alert: "Alert rule",
  journey: "Journey",
  event: "Event",
};

/** Send a test and Turn off are anyone's; the rest is for a person who can manage Growth. */
export default async function DestinationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requirePageUser();
  const { id } = await params;
  const d = await getDestination(getDb(), id);
  if (!d) notFound();
  const manage = manageRefusal(user) === null;
  const state = STATE_WORDS[d.state];
  const events = (await destinationEventsView(getDb(), d.id))!;
  const others = d.usedBy.filter(
    (u) => !u.href.endsWith(`/settings/connections/${d.id}#events`),
  );
  return (
    <SettingsFrame
      user={user}
      current="connections"
      title={d.name}
      actions={
        <DestinationControls
          state={d.state}
          manage={manage}
          test={testDestinationAction.bind(null, d.id)}
          turnOff={turnOffDestinationAction.bind(null, d.id)}
          turnOn={turnOnDestinationAction.bind(null, d.id)}
        />
      }
    >
      <SettingsSection titleHidden title={d.name}>
        <div className="growth-stack">
          <Facts
            columns={2}
            items={[
              { label: "State", value: <StateMark state={state.mark} label={state.label} /> },
              {
                label: "Kind",
                value: (
                  <ServiceName service={d.kind} fallback="webhook">
                    {KIND_WORDS[d.kind]}
                  </ServiceName>
                ),
              },
              { label: "Address", value: d.addressHint },
              {
                label: "Added",
                value: (
                  <>
                    {d.createdByName ? `${d.createdByName}, ` : ""}
                    <LocalTime at={d.createdAt.toISOString()} format="date" />
                  </>
                ),
              },
              {
                label: "Last posted",
                value: d.lastPostedAt ? (
                  <LocalTime
                    at={d.lastPostedAt.toISOString()}
                    format="relative"
                  />
                ) : (
                  "Nothing posted yet"
                ),
              },
              ...(d.state === "failing" && d.failingSince
                ? [
                    {
                      label: "Failing since",
                      value: (
                        <LocalTime
                          at={d.failingSince.toISOString()}
                          format="relative"
                        />
                      ),
                    },
                  ]
                : []),
              ...(d.lastError
                ? [{ label: "Last error", value: d.lastError }]
                : []),
              ...(d.kind === "webhook" && d.secretHint
                ? [{ label: "Signing secret", value: `Ends ${d.secretHint}` }]
                : []),
            ]}
          />
        </div>
      </SettingsSection>

      <DestinationEvents
        destination={d}
        view={events}
        manage={manage}
        fingerprint={eventsFingerprint(
          d.kind,
          events.carriesEmail,
          events.events.map((e) => e.type),
          events.cap,
        )}
        actions={{
          save: saveDestinationEventsAction.bind(null, d.id),
          addressesOff: setCarriesEmailAction.bind(null, d.id, false),
          stop: Object.fromEntries(
            events.events.map((e) => [
              e.type,
              stopDestinationEventsAction.bind(null, d.id, e.type),
            ]),
          ),
          sample: Object.fromEntries(
            events.events.map((e) => [
              e.type,
              sendEventSampleAction.bind(null, d.id, e.type),
            ]),
          ),
        }}
      />

      {others.length || !events.events.length ? (
        <SettingsSection
          title="What posts here"
          description={DESTINATION_COPY.usedByHint}
        >
          {others.length === 0 ? (
            <EmptyState
              bare
              headingLevel={3}
              title={DESTINATION_COPY.usedByNoneTitle}
              hint={DESTINATION_COPY.usedByNone}
            />
          ) : (
            <List label="What posts here">
              {others.map((u) => (
                <ListItem key={u.href} title={u.label} asChild>
                  <NextLink href={u.href} />
                </ListItem>
              ))}
            </List>
          )}
        </SettingsSection>
      ) : null}

      <SettingsSection
        title="Recent posts"
        description={`The last ${RECENT}, newest first, with what the receiver answered.`}
      >
        <MoreAbout title="What is kept of a post">
          <p>{`What a post said is never kept once it has gone; the copy in the channel or the receiver stays there, beyond ${HEAD.name}'s Forget and its keeping time. A post not sent yet loses a forgotten person's name and words, and words past their keeping time.`}</p>
        </MoreAbout>
        <ActivityLog
          embedded
          stack="line"
          caption="Recent posts"
          switchKey="swift.destination.posts.view"
          layout="fixed"
          zone={false}
          showWho={false}
          headings={{ what: "What", when: "When" }}
          columns={[{ label: "The answer" }, { label: "State", width: 110 }]}
          entries={d.posts.slice(0, RECENT).map((p) => {
            const said = `${p.reason ?? (p.status ? `Took it (${p.status})` : "")}${p.attempts > 1 ? `, after ${p.attempts} tries` : ""}`;
            return {
              id: p.id,
              at: p.createdAt,
              who: { name: HEAD.name, kind: "machine" as const },
              what: p.source === "test" || p.source === "event" ? p.summary : `${SOURCE_WORDS[p.source] ?? p.source}: ${p.summary}`,
              cells: [said || null, POST_STATE_WORDS[p.state] ?? p.state],
            };
          })}
          empty={{ title: "Nothing posted yet", hint: "Send a test above." }}
        />
        <TimesIn />
      </SettingsSection>

      {d.kind === "webhook" ? (
        <SettingsSection
          title="Checking the signature"
          description="Each post is signed as the suite signs its events, so a receiver can tell it came from here."
        >
          <MoreAbout title="How a post is signed, and checking it in Node">
            <div className="growth-stack">
              <p>{`x-codefox-signature is sha256= and the HMAC of the timestamp, a dot and the body, with the secret ${HEAD.name} showed you once; x-codefox-timestamp is in seconds, and x-codefox-event-id is the same on every try, so a repeat can be dropped. Refuse anything older than five minutes.`}</p>
              <CodeBlock
                code={SIGNATURE_HOWTO}
                language="JavaScript"
                label="Checking a post in Node"
              />
            </div>
          </MoreAbout>
        </SettingsSection>
      ) : null}

      {/* A new secret stops the old one, and Remove ends it: neither can be taken back. */}
      {manage ? (
        <div className="growth-actions growth-destination-foot">
          {d.kind === "webhook" ? (
            <NewSecret name={d.name} run={replaceSecretAction.bind(null, d.id)} />
          ) : null}
          <RemoveDestination
            name={d.name}
            run={removeDestinationAction.bind(null, d.id)}
          />
        </div>
      ) : null}
    </SettingsFrame>
  );
}
