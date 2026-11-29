import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { gateAnswers } from "@/lib/db/schema";
import { roomPath } from "@/lib/outsiders/session";
import { itemBySlug, liveItems } from "@/lib/rooms/deliver";
import { gateView, itemDecision } from "@/lib/rooms/gate/engine";
import { gateOptionsFor } from "@/lib/rooms/visitor";
import { gateHref, withinLink } from "@/lib/rooms/gate/paths";
import { itemStep } from "@/lib/rooms/gate/visitor-words";
import { CurrentStep } from "@/components/rooms/gate/visitor/CurrentStep";
import { RoomTracker } from "@/components/rooms/RoomTracker";
import { VisitorMessage, VisitorShell } from "@/components/rooms/VisitorShell";
import { GateProgress, stepWords } from "@/components/rooms/gate/GateProgress";
import styles from "@/components/rooms/visitor.module.css";
import g from "@/components/rooms/gate/gate.module.css";
import { VerifyStep } from "@/components/shares/OutsideSteps";
import { roomCheckCodeAction, roomRequestCodeAction } from "../actions";
import { loadChrome, loadVisit, loadDoor } from "../load";

/**
 * A room's gate as its visitor takes it (`/r/<t>/gate`, design §11.4, §11.9): the step they
 * are on, with what it asks, then every step and where they stand. Phone first. Before it answers, any gap
 * in a source's confirmations is closed by asking the source, within the budget; a source that did not
 * answer in time says so ("could not confirm, try again"). Fetching it records nothing.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }>; searchParams: Promise<{ then?: string }> };

export const metadata: Metadata = { title: "Before the rest of the room" };

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return "";
  }
};

export default async function RoomGatePage({ params, searchParams }: Params) {
  const { token } = await params;
  const then = withinLink(token, (await searchParams).then);
  const v = await loadVisit(token);
  if (v.step === "gone" || v.step === "join") notFound();
  if (v.step === "closed") return <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This room has closed" hint={`Ask the person at ${v.organisation} who sent it to you if you still need what was in it.`} />;
  if (v.step === "verify")
    return v.mail ? (
      <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="Check it is you" hint="This room asks for a code sent to your email each time you visit.">
        <VerifyStep bound={v.masked} request={roomRequestCodeAction.bind(null, token)} check={roomCheckCodeAction.bind(null, token, gateHref(token, then))} />
      </VisitorMessage>
    ) : (
      <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This cannot be opened right now" hint="It asks for a code by email, which cannot be sent at the moment. Ask the person who sent it." />
    );

  const db = getDb();
  const { look, contact } = await loadChrome(v);
  const gate = await gateView(db, v.room, v.invitee.id, gateOptionsFor(v));
  const home = `${roomPath(token)}/`;
  // Where they came from: an item they now may open is where they land (0044); one still shut, asked from its
  // sheet (`?sheet=1`), is where they go back to, for their next step in the sheet.
  const target = then ? new URL(then, "http://room.invalid") : null;
  const back = target ? `${target.pathname}${target.hash}` : null;
  const slug = target ? /\/doc\/([^/]+)$/.exec(target.pathname)?.[1] : undefined;
  const item = slug ? await itemBySlug(db, v.room, safeDecode(slug)) : target?.pathname === home ? ((await liveItems(db, v.room)).find((i) => i.isHome) ?? null) : null;
  if (back && item && (!item.gated || itemDecision(gate, item).open)) redirect(back);
  if (back && target?.searchParams.get("sheet") === "1" && (gate.open || item)) redirect(gate.open ? back : then!);
  const onward = back ?? home;
  const current = gate.current;
  const [last] =
    current?.step.kind === "answer-questions"
      ? await db.select({ answers: gateAnswers.answers }).from(gateAnswers).where(and(eq(gateAnswers.stepId, current.step.id), eq(gateAnswers.inviteeId, v.invitee.id))).orderBy(desc(gateAnswers.answeredAt)).limit(1)
      : [];
  const given = Object.fromEntries((last?.answers ?? []).map((a) => [a.id, a.value]));
  const at = current ? gate.steps.indexOf(current) : -1;
  const intro = current && typeof (current.config as { intro?: unknown } | null)?.intro === "string" ? ((current.config as { intro: string }).intro) : null;

  return (
    <VisitorShell token={token} organisation={v.organisation} roomName={v.room.name} look={look} contact={contact} preview={v.preview}>
      {/* A page that waits on someone asks again by itself, so it mounts no tracker: its fetches record nothing. */}
      {!v.preview && current?.state.state !== "waiting" && <RoomTracker token={token} item={null} />}
      <Link className={styles.back} href={home}>Back to the room</Link>
      {gate.open ? (
        <section className={g.gate} aria-labelledby="gate-title">
          <h1 id="gate-title" className={styles.title}>You are in</h1>
          <p className={styles.lede}>Everything in this room is open to you now.</p>
          <Link className={styles.primary} href={onward}>{then ? "Continue" : "Open the room"}</Link>
        </section>
      ) : !gate.steps.length ? (
        <section className={g.gate} aria-labelledby="gate-title">
          <h1 id="gate-title" className={styles.title}>Not open yet</h1>
          <p className={styles.lede}>The rest of this room is not open yet. It opens here, at this same link, once it is.{contact ? ` Questions about it: ${contact}.` : ""}</p>
        </section>
      ) : current ? (
        <section className={g.gate} aria-labelledby="gate-title">
          <p className={styles.eyebrow}>
            Step {at + 1} of {gate.steps.length} · {stepWords(current.state, true)}
          </p>
          <h1 id="gate-title" className={styles.title}>{current.title}</h1>
          {intro && <p className={styles.lede}>{intro}</p>}
          <CurrentStep token={token} then={then} step={current} contact={contact} mail={mailConfig() !== null} inviteeName={v.invitee.name} inviteeEmail={v.invitee.email} given={given} who={{ room: v.room, invitee: v.invitee, visit: v.visit, preview: v.preview }} opens={!!item && itemStep(gate, item)?.step.id === current.step.id} />
        </section>
      ) : null}
      {gate.steps.length > 1 || (gate.steps.length === 1 && gate.open) ? <GateProgress steps={gate.steps} current={current?.step.id ?? null} /> : null}
    </VisitorShell>
  );
}
