import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/db/client";
import { roomPath } from "@/lib/outsiders/session";
import { itemView, liveItems } from "@/lib/rooms/deliver";
import { changesSince, frontPage, REST_HEADING } from "@/lib/rooms/front-page";
import { frontData } from "@/lib/rooms/front-data";
import { FrontGreeting, FrontItem, FrontListHead, FrontNote, FrontSectionHead, FrontSender } from "@/components/rooms/front/Front";
import { ownerOf, sourceSpaceIds } from "@/lib/rooms/rooms";
import { JoinStep, OpenJoinStep } from "@/components/rooms/JoinStep";
import { LockedItem, RoomItemBody } from "@/components/rooms/RoomItemView";
import { gateView } from "@/lib/rooms/gate/engine";
import { gateOptionsFor } from "@/lib/rooms/visitor";
import { RETURN_COOKIE, returningLink } from "@/lib/rooms/returning";
import { ShutPrompt } from "@/components/rooms/gate/visitor/ShutPrompt";
import { fillNote } from "@/lib/rooms/reader";
import { myQuestions } from "@/lib/rooms/visits/questions";
import { HOME_KEY } from "@/lib/rooms/visits/track";
import { RoomTracker } from "@/components/rooms/RoomTracker";
import { AskForm } from "@/components/rooms/AskForm";
import visits from "@/components/rooms/visits.module.css";
import { readerMarks } from "@/lib/rooms/visits/marks";
import { docSectionsOf } from "@/lib/rooms/visits/parts";
import { VisitorMessage, VisitorShell } from "@/components/rooms/VisitorShell";
import styles from "@/components/rooms/visitor.module.css";
import { VerifyStep } from "@/components/shares/OutsideSteps";
import { EmptyState } from "@/packages/brand/react/feedback";
import { joinCheckCodeAction, joinOpenAction, joinRequestCodeAction, roomCheckCodeAction, roomFrameAction, roomReportFrameAction, roomRequestCodeAction } from "./actions";
import { loadChrome, loadVisit, loadDoor } from "./load";
import { blobStore } from "@/lib/files/store";
import { frameGuardPolicy } from "@/lib/artifacts/csp";
import { artifactOrigins, email as mailConfig } from "@/lib/config/env";
import { customHome, customRoomPlan } from "@/lib/rooms/custom";
import { CustomRoom } from "@/components/rooms/custom/CustomRoom";

/**
 * A room's front page (`/r/<t>/`, design §11): its greeting and its sender's card; a custom front
 * page where the room has one (its home item, an interactive page or a doc, with the reader's fields filled in);
 * and the standard list (lib/rooms/front-page.ts): its items in the room's order and its owner's sections, each
 * with a line about it, what kind of thing it is, whether it is new or updated since this reader was last here,
 * when it opens if it is shut, and their own mark on what they have read. `?asked=1` is accepted: the
 * question form (components/rooms/AskForm.tsx) lands here when it was sent without script. Fetching it
 * records nothing: reading time comes from the page's own beats, after a real input.
 *
 * **A custom room is its page**. Where the home item is an
 * interactive page served open, none of the above is drawn round it: the page fills the window from the first
 * pixel and places the room's items and question box itself (components/rooms/custom/CustomRoom.tsx), over one thin
 * strip of Library's own. A home that is shut, or a doc, keeps the pages described above.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const v = await loadVisit((await params).token);
  return { title: v.step === "open" ? v.room.name : v.step === "join" ? `Join ${v.room.name}` : "A room" };
}

/** A section's address on the page, for the long room's links down to it. */
const sectionId = (n: number) => `room-section-${n + 1}`;

/** A room this long closes its rows up, and offers its sections as links. */
const LONG_ROOM = 12;

export default async function RoomHome({ params, searchParams }: Params) {
  const { token } = await params;
  const query = (await searchParams) ?? {};
  const asked = query.asked;
  // Sent back by the gate for their next step on the home's own item: its sheet opens by itself (0044).
  const sheet = query.sheet === "1";
  const v = await loadVisit(token);
  switch (v.step) {
    case "gone":
      notFound();
    case "closed":
      return <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This room has closed" hint={`Ask the person at ${v.organisation} who sent it to you if you still need what was in it.`} />;
    case "join":
      if (v.open) {
        // Someone this browser already came in as is led to their own link; anyone else says who they are.
        const theirs = await returningLink(getDb(), v.room, (await cookies()).get(RETURN_COOKIE)?.value);
        if (theirs) redirect(`${roomPath(theirs)}/`);
        return (
          <VisitorMessage eyebrow={`From ${v.organisation}`} title={v.room.name} hint="Say who you are to open it." door={await loadDoor(token, v.room, v.organisation)}>
            <OpenJoinStep join={joinOpenAction.bind(null, token)} organisation={v.organisation} />
          </VisitorMessage>
        );
      }
      return v.mail ? (
        <VisitorMessage eyebrow={`From ${v.organisation}`} title={v.room.name} hint="This room is for people at the company it was made for. Confirm your work email and it opens." door={await loadDoor(token, v.room, v.organisation)}>
          <JoinStep request={joinRequestCodeAction.bind(null, token)} check={joinCheckCodeAction.bind(null, token)} />
        </VisitorMessage>
      ) : (
        <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This cannot be opened right now" hint="It checks your address with a code by email, which cannot be sent at the moment. Ask the person who sent it." />
      );
    case "verify":
      return v.mail ? (
        <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="Check it is you" hint="This room asks for a code sent to your email each time you visit.">
          <VerifyStep bound={v.masked} request={roomRequestCodeAction.bind(null, token)} check={roomCheckCodeAction.bind(null, token, `${roomPath(token)}/`)} />
        </VisitorMessage>
      ) : (
        <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This cannot be opened right now" hint="It asks for a code by email, which cannot be sent at the moment. Ask the person who sent it." />
      );
    case "open":
      break;
  }
  const db = getDb();
  const { look, contact, fields } = await loadChrome(v);
  const sources = await sourceSpaceIds(db, v.room);
  const items = await liveItems(db, v.room);
  // The gate, asked once for every gated item here (any gap closed at the source first).
  const gate = items.some((i) => i.gated) ? await gateView(db, v.room, v.invitee.id, gateOptionsFor(v)) : null;
  const views = await Promise.all(items.map((item) => itemView(db, v.room, v.reader, item, sources, gate ?? undefined)));
  const home = views.find((x) => x.item.isHome);
  // New and updated since their last visit, from their own visits (a preview as a visitor has none).
  const changes = await changesSince(db, v.invitee.id, items.map((i) => i.id));
  const sections = frontData(frontPage(views, { fields, changes }), gate);
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  const fresh = sections.flatMap((s) => s.items).filter((e) => e.change).length;
  const headed = sections.some((s) => s.section);
  const long = total >= LONG_ROOM;
  const company = fields.company;
  const base = roomPath(token);
  const marks = await readerMarks(db, v.invitee.id, views);
  const owner = await ownerOf(db, v.room);
  const note = v.room.welcomeNote ? fillNote(v.room.welcomeNote, fields) : null;
  const mine = v.preview ? [] : await myQuestions(db, v.room, v.invitee.id, home?.item.id ?? HOME_KEY);
  const shutHome = !!home && home.item.gated && (home.state === "locked" || (home.state === "open" && home.cut === "locked"));
  const wideHome = home?.state === "open" && home.page.kind === "artifact";
  const who = { room: v.room, invitee: v.invitee, visit: v.visit, preview: v.preview };
  const custom = customHome(home);
  if (custom) {
    const plan = await customRoomPlan(db, blobStore(), v.room.organisationId, { pageId: custom.page.id, versionId: custom.version.id }, sections);
    const first = owner?.name.split(/\s+/)[0] ?? null;
    return (
      <VisitorShell token={token} organisation={v.organisation} roomName={v.room.name} look={look} contact={contact} print={custom.item.print} preview={v.preview} custom="room">
        {!v.preview && <RoomTracker token={token} item={custom.item.id} />}
        <CustomRoom
          token={token}
          home={{ id: custom.item.id, title: custom.item.title }}
          guard={frameGuardPolicy(artifactOrigins())}
          mint={roomFrameAction.bind(null, token, custom.item.id)}
          report={roomReportFrameAction.bind(null, token)}
          reader={{ ...fields }}
          room={{ name: v.room.name, sender: owner ? { name: owner.name, organisation: v.organisation } : null, note, items: plan.items, ask: { on: !v.preview, to: first, note: v.preview ? "Off in a preview: a visitor writes their question here, and nothing here is sent." : null } }}
          sections={sections}
          hrefs={Object.fromEntries(sections.flatMap((s) => s.items.map((i) => [i.slug, `${base}/doc/${i.slug}${i.todo ? "?sheet=1" : ""}`])))}
          marks={Object.fromEntries(marks)}
          needs={plan.needs}
          ask={{ asked: typeof asked === "string" ? asked : null, contact, to: owner?.name ?? null, mail: mailConfig() !== null, questions: mine }}
          organisation={v.organisation}
          preview={!!v.preview}
          print={custom.item.print}
        />
      </VisitorShell>
    );
  }
  return (
    <VisitorShell token={token} organisation={v.organisation} roomName={v.room.name} look={look} contact={contact} print={home?.item.print ?? true} wide={home?.state === "open" && home.page.kind === "artifact"} preview={v.preview} front>
      {!v.preview && <RoomTracker token={token} item={home?.item.id ?? null} sections={home?.state === "open" && home.page.kind === "doc" ? docSectionsOf(home.version.markdown ?? "") : undefined} />}
      {/* A room previewed as a visitor (0046) has nobody's name: it names the company, or says nothing. */}
      <FrontGreeting preparedFor={fields.first_name || fields.name || company ? `${fields.first_name || fields.name || company}${(fields.first_name || fields.name) && company ? ` at ${company}` : ""}` : null} title={v.room.name} />
      {owner && <FrontSender name={owner.name} organisation={v.organisation} note={note && <FrontNote>{note}</FrontNote>} />}
      {home && (
        <section className={styles.home} aria-label={home.item.title}>
          {home.state === "open" ? (
            <>
              {shutHome && <ShutPrompt token={token} at={`${base}/`} gate={gate} item={home.item} who={who} contact={contact} sheet={sheet} />}
              <div className={wideHome ? styles.breakout : undefined}>
                <RoomItemBody token={token} view={home} fields={fields} frame={{ mint: roomFrameAction.bind(null, token, home.item.id), report: roomReportFrameAction.bind(null, token) }} />
              </div>
            </>
          ) : home.state === "locked" ? (
            <>
              <LockedItem title={home.item.title} summary={home.item.summary} contact={contact} later={!gate?.steps.length} />
              <ShutPrompt token={token} at={`${base}/`} gate={gate} item={home.item} who={who} contact={contact} sheet={sheet} />
            </>
          ) : null}
        </section>
      )}
      {total ? (
        <section className={styles.list} aria-labelledby="room-items">
          <FrontListHead home={!!home} total={total} fresh={fresh} />
          {headed && long && (
            <nav aria-label="Sections">
              <ul className={styles.jump}>
                {sections.map((s, n) => (
                  <li key={sectionId(n)}>
                    <a className={styles.jumpLink} href={`#${sectionId(n)}`}>{s.heading ?? (n === 0 ? "At the top" : REST_HEADING)}</a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <div className={styles.sections}>
            {sections.map((s, n) => (
              <div key={sectionId(n)} id={sectionId(n)} className={styles.sectionBlock} role={s.heading ? "group" : undefined} aria-labelledby={s.heading ? `${sectionId(n)}-head` : undefined}>
                {s.heading && <FrontSectionHead id={`${sectionId(n)}-head`} heading={s.heading} count={s.items.length} />}
                <ul className={`${styles.items} ${long ? styles.itemsDense : ""}`}>
                  {s.items.map((item) => (
                    <li key={item.id}>
                      <Link className={styles.item} href={`${base}/doc/${item.slug}${item.todo ? "?sheet=1" : ""}`}>
                        <FrontItem item={item} mark={marks.get(item.id) && <span className={visits.mark}>{marks.get(item.id)}</span>} />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      ) : (
        !home && <EmptyState moment="empty" title="Nothing here yet" hint={`The people at ${v.organisation} who made this room have not put anything in it yet.`} />
      )}
      <AskForm token={token} item={home?.item.id ?? null} asked={typeof asked === "string" ? asked : null} contact={contact} to={owner?.name ?? null} mail={mailConfig() !== null} questions={mine} home preview={!!v.preview} />
    </VisitorShell>
  );
}
