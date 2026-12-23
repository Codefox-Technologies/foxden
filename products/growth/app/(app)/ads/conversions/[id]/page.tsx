import type { Metadata } from "next";
import type { ReactNode } from "react";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { textParam } from "@codefox/shared/list/params.ts";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Funnel } from "@/packages/brand/react/Charts";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { DecideDialog, PressButton } from "@/components/paid/AudienceActions";
import { ConversionEditor } from "@/components/paid/ConversionEditor";
import { conversionChoices } from "@/components/paid/conversion-data";
import { AD_CHANNEL } from "@/components/paid/marks";
import { conversionMark, sendMark } from "@/components/paid/states";
import { PageHead } from "@/components/shell/PageHead";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { conversionFunnel, eventKindWords, listConversionEvents } from "@/lib/paid/conversion-events";
import { getConversion, pastEvents, type ConversionView } from "@/lib/paid/conversions";
import { CONVERSIONS, LIMITS } from "@/lib/paid/platforms/limits";
import { SEND_BACK_MAX } from "@/lib/paid/release";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { CONVERSION_ASKS_FOR } from "@/lib/paid/words";
import { makeLinkedInRuleAction, pauseConversionAction, releaseConversionAction, resumeConversionAction, sendAgainAction, sendBackConversionAction, sendPastConversionsAction, startConversionAction, updateConversionAction } from "../actions";
import "@/components/paid/paid.css";

export const metadata: Metadata = { title: "Conversion" };
export const dynamic = "force-dynamic";

const and = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * A conversion (DESIGN 3.4): what counts, where it is told, how people are matched, and the actions its state offers. A
 * draft starts (a person who can manage the app, after a dialog that says exactly what is sent from when) or asks to; a
 * waiting one is released or sent back; a live one pauses, offers its new rules when it changed, and sends its past
 * events; a paused one resumes or asks to. Below, this month's funnel and its events, each send's state in words.
 */
export default async function ConversionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const cursor = textParam((await searchParams).after) ?? null;
  const db = getDb();
  const v = await getConversion(db, id);
  if (!v) notFound();
  const now = new Date();
  const [choices, page, funnel, past] = await Promise.all([conversionChoices(db), listConversionEvents(db, v, user, { cursor, limit: 20 }), conversionFunnel(db, v.id, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))), pastEvents(db, v, now)]);
  const manage = canManage(user) && user.kind !== "agent";
  const mark = conversionMark(v.state, manage);
  const dests = v.destinations.filter((d) => !d.removed);
  const fp = v.fingerprint ?? "";
  const to = and(dests.map((d) => `${LIMITS[d.platform].label} (${d.targetName})`));
  const sends = `From now on, ${v.sourceWords.charAt(0).toLowerCase()}${v.sourceWords.slice(1)} are sent to ${to}${v.value.rule === "none" ? "" : `, ${v.value.words.charAt(0).toLowerCase()}${v.value.words.slice(1)}`}, for people who clicked their ads or may be sent by address. Nothing that happened before now is sent.`;
  const decisions = headActions(v);
  // An event's sends, each with Send again where it failed.
  const sendsOf = (e: (typeof page.events)[number]) => (
    <ul className="growth-ads-sends" aria-label="Sends">
      {e.sends.map((s) => (
        <li key={s.accountId}>
          <span className="growth-ads-account-choice">
            <NetworkMark channel={AD_CHANNEL[s.platform]} size="sm" />
            <StateMark state={sendMark(s.state)} label={said.short(s.words)} />
          </span>
          {(s.state === "failed" || s.state === "refused") && manage ? <PressButton label="Send again" action={sendAgainAction.bind(null, v.id, e.id, s.accountId)} /> : null}
        </li>
      ))}
    </ul>
  );
  // A send's words that repeat down the table ("Not sent: no Google click id. Google Ads takes these events only with its
  // own click id.") say their why once above it; each row keeps the short part before the first full stop.
  const said = (() => {
    const seen = new Map<string, number>();
    for (const e of page.events) for (const x of e.sends) seen.set(x.words, (seen.get(x.words) ?? 0) + 1);
    const split = (w: string) => {
      const at = w.indexOf(". ");
      return at < 0 ? null : { short: w.slice(0, at), why: w.slice(at + 2) };
    };
    const repeated = [...seen].filter(([w, c]) => c > 1 && split(w)).map(([w]) => w);
    return {
      notes: [...new Set(repeated.map((w) => split(w)!.why))],
      short: (w: string) => (repeated.includes(w) ? split(w)!.short : w),
    };
  })();

  return (
    <>
      <PageHead
        title={v.name}
        composition="record"
        state={<StateMark state={mark.state} label={mark.label} />}
        actions={decisions.node}
      />
      <div className="growth-body">
        {v.ask ? (
          <ReleaseCard
            asks={CONVERSION_ASKS_FOR[v.ask.for]}
            by={{ name: v.ask.by }}
            at={v.ask.at}
            note={v.ask.note}
            release={
              manage
                ? {
                    says: RELEASE_SAYS.conversion(v.ask.for, v.sourceWords, dests.map((d) => `${d.name} on ${LIMITS[d.platform].label}`), v.ask.count ?? 0),
                    release: { shape: "bare", act: releaseConversionAction.bind(null, v.id, fp) },
                    sendBack: { shape: "form", act: sendBackConversionAction.bind(null, v.id), fields: {} },
                    reasonMax: SEND_BACK_MAX,
                    stays: "Nothing is sent.",
                  }
                : null
            }
          />
        ) : null}
        {v.sentBack && !v.ask ? (
          <Alert tone="warning" title={`Sent back by ${v.sentBack.by ?? "a person"}`}>
            &ldquo;{v.sentBack.reason}&rdquo;
          </Alert>
        ) : null}
        {v.differsFromReleased && v.releasedAt && !v.ask ? (
          <Alert tone="info" title="It changed since it was released">
            It still sends what {v.releasedBy ?? "a person"} released on <LocalTime at={v.releasedAt} format="date" />. Release the new rules to send it as it is now.
          </Alert>
        ) : null}
        <ConversionEditor
          initial={{ name: v.name, source: v.source === "lead" ? "deal_won" : v.source, forms: v.forms.map((f) => f.id), valueRule: v.value.rule, fixedValue: v.value.minor !== null ? String(v.value.minor / 100) : "", currency: v.value.currency ?? "", destinations: dests.map((d) => ({ accountId: d.accountId, targetId: d.target.id, targetName: d.targetName, eventName: d.target.eventName })) }}
          forms={choices.forms}
          accounts={choices.accounts}
          save={updateConversionAction.bind(null, v.id)}
          makeRule={makeLinkedInRuleAction}
          savePrimary={!decisions.primary}
        />
        {v.releasedAt ? (
          <section className="growth-stack growth-ads-sections" aria-labelledby="conversion-events">
            <SectionHead id="conversion-events" title="Events" aside={<>What happened this month, and what became of each send. Sending since {v.startedFrom ? <LocalTime at={v.startedFrom} format="date" /> : "it started"}.</>} />
              <Funnel
                compact
                startLabel="all that happened"
                tableView="hidden"
                emptyMessage="Nothing yet this month."
                label="This month: happened, from an ad, allowed, sent"
                steps={[
                  { label: "Happened", value: funnel.happened },
                  { label: "From an ad", value: funnel.fromAd },
                  { label: "Allowed", value: funnel.allowed },
                  { label: "Sent", value: funnel.sent },
                ]}
              />
              {said.notes.length ? <p className="growth-muted growth-ads-ask-more">{said.notes.join(" ")}</p> : null}
              <Table caption="Events" className="growth-lines" embedded stack="line" layout="fixed">
                <THead>
                  <Tr>
                    <Th>Who and what</Th>
                    <Th width={160}>When</Th>
                    <Th width={360}>At each platform</Th>
                  </Tr>
                </THead>
                <TBody>
                  {page.events.length === 0 ? (
                    <TableEmpty columns={3} title="Nothing yet" hint="Each time it happens from now on, it is listed here with what each platform was told." />
                  ) : (
                    page.events.map((e) => (
                      <Tr key={e.id}>
                        <Td>
                          <IdentCell
                            title={
                              e.contact ? (
                                <Link asChild>
                                  <NextLink href={`/contacts/${e.contact.id}`}>{e.contact.name}</NextLink>
                                </Link>
                              ) : (
                                "Not in your contacts"
                              )
                            }
                            sub={[e.title, e.value, e.kind !== "happened" ? eventKindWords(e.kind) : null].filter(Boolean).join(", ")}
                          />
                        </Td>
                        <Td>
                          <LocalTime at={e.happenedAt} format="relative" />
                        </Td>
                        <Td className="growth-phone-hide">{sendsOf(e)}</Td>
                      </Tr>
                    ))
                  )}
                </TBody>
              </Table>
              {page.next ? (
                <Link asChild>
                  <NextLink href={`/ads/conversions/${v.id}?after=${encodeURIComponent(page.next)}`}>Older events</NextLink>
                </Link>
              ) : null}
          </section>
        ) : null}
      </div>
    </>
  );

  /** The head's decisions for this state, and whether one of them is the page's primary action. */
  function headActions(c: ConversionView): { node: ReactNode; primary: boolean } {
    if (c.ask) return { node: null, primary: manage };
    const startable = dests.length > 0;
    if (c.state === "draft") {
      if (!startable) return { node: null, primary: false };
      return manage
        ? { primary: true, node: <DecideDialog primary label="Start sending" title={`Start sending ${c.name}`} sentence={`${sends} A platform keeps what it was told.`} submit="Start sending" action={startConversionAction.bind(null, c.id)} fields={{ fingerprint: fp }} /> }
        : { primary: true, node: <DecideDialog primary label="Ask to start" title="Ask to start it" sentence={`A person who can manage ${HEAD.place} looks at it and starts it, or sends it back with a reason.`} submit="Ask to start" action={startConversionAction.bind(null, c.id)} fields={{ fingerprint: fp }} note={{ label: "Note", hint: "Optional: why now.", required: false, name: "note" }} /> };
    }
    const pastWindows = [...new Set(dests.map((d) => CONVERSIONS[d.platform].windowWords))].join(", ");
    const pastButton =
      past.count > 0 ? (
        manage ? (
          <DecideDialog label="Send past events" title="Send past events" sentence={`Send the ${past.count === 1 ? "1 event" : `${past.count} events`} from before you started that each platform still takes: ${pastWindows}.`} submit="Send them" action={sendPastConversionsAction.bind(null, c.id)} fields={{ count: String(past.count), digest: past.digest }} />
        ) : (
          <DecideDialog label="Ask to send past events" title="Ask to send past events" sentence={`A person who can manage ${HEAD.place} sends them, or sends your ask back. ${past.count === 1 ? "1 event" : `${past.count} events`} would go.`} submit="Ask" action={sendPastConversionsAction.bind(null, c.id)} note={{ label: "Note", hint: "Optional: why.", required: false, name: "note" }} />
        )
      ) : null;
    if (c.state === "live") {
      const pause = <PressButton label="Pause" action={pauseConversionAction.bind(null, c.id)} />;
      if (!c.differsFromReleased) return { primary: false, node: <>{pastButton}{pause}</> };
      return {
        primary: true,
        node: (
          <>
            {pastButton}
            {pause}
            {manage ? (
              <DecideDialog primary label="Release the new rules" title="Release the new rules" sentence={`${sends} A platform keeps what it was told.`} submit="Release them" action={startConversionAction.bind(null, c.id)} fields={{ fingerprint: fp }} />
            ) : (
              <DecideDialog primary label="Ask to release them" title="Ask to release the new rules" sentence={`A person who can manage ${HEAD.place} releases them, or sends your ask back.`} submit="Ask" action={startConversionAction.bind(null, c.id)} fields={{ fingerprint: fp }} note={{ label: "Note", hint: "Optional: why.", required: false, name: "note" }} />
            )}
          </>
        ),
      };
    }
    if (c.state === "paused") {
      return {
        primary: true,
        node: manage ? (
          <DecideDialog primary label="Resume" title={`Resume ${c.name}`} sentence="What is due is sent now, and each new event from then on." submit="Resume" action={resumeConversionAction.bind(null, c.id)} />
        ) : (
          <DecideDialog primary label="Ask to resume" title="Ask to resume it" sentence={`A person who can manage ${HEAD.place} resumes it, or sends your ask back.`} submit="Ask" action={resumeConversionAction.bind(null, c.id)} note={{ label: "Note", hint: "Optional: why now.", required: false, name: "note" }} />
        ),
      };
    }
    return { node: null, primary: false };
  }
}
