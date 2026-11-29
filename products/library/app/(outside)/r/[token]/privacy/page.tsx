import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDate } from "@codefox/shared/format";
import { getDb } from "@/lib/db/client";
import { roomPath } from "@/lib/outsiders/session";
import { liveItems } from "@/lib/rooms/deliver";
import { RETURN_DAYS } from "@/lib/rooms/returning";
import { accessOf } from "@/lib/rooms/rooms";
import { VisitorMessage, VisitorShell } from "@/components/rooms/VisitorShell";
import styles from "@/components/rooms/visitor.module.css";
import { loadChrome, loadVisit, loadDoor } from "../load";

/**
 * What a room records (`/r/<t>/privacy`, design §16.7; the old data room's route), written from this
 * room's own settings: how long its visit records are kept, whether it checks the visitor's address,
 * when it closes, and whom to write to. Never a sentence about one organisation's own process. It says how this
 * visitor came in (invited by name, by the room's open link, or with their work address) and names the cookies that
 * way in sets, no more (readiness L25).
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };

export const metadata: Metadata = { title: "What this room records" };

export default async function RoomPrivacy({ params }: Params) {
  const { token } = await params;
  const v = await loadVisit(token);
  if (v.step === "gone" || v.step === "join") notFound();
  if (v.step === "closed") return <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This room has closed" hint={`Ask the person at ${v.organisation} who sent it to you if you still need what was in it.`} />;
  if (v.step === "verify") return <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="Check it is you" hint="Open the room's home to receive a code. This page shows once you have." />;
  const { look, contact } = await loadChrome(v);
  const { room } = v;
  // A document shown by reference is asked for at each visit, with the visitor's address.
  const references = (await liveItems(getDb(), room)).some((i) => !i.pageId);
  // How they came in: someone who joined by the room's open link typed a name and an address nobody checked; one who
  // joined a room for a company proved their work address with a code; anyone else was invited by name.
  const joined = v.invitee.selfInvited ? (v.invitee.unverified ? "open" : "company") : "named";
  const checked = room.verifyEveryVisit || joined === "company" || accessOf(room) === "domain";
  const cookies = [
    ...(checked ? ["one for your own link, to remember that you have checked your address"] : []),
    ...(joined === "open" ? [`one for the room's link, kept for ${RETURN_DAYS} days, so that opening that link again in this browser leads you back to your own`] : []),
  ];
  const kept = room.retentionDays ? `for ${room.retentionDays} day${room.retentionDays === 1 ? "" : "s"} after each visit` : room.expiresAt ? `until the room closes, on ${formatDate(room.expiresAt)}` : "for as long as the room is open";
  return (
    <VisitorShell token={token} organisation={v.organisation} roomName={room.name} look={look} contact={contact}>
      <Link className={styles.back} href={`${roomPath(token)}/`}>Back to the room</Link>
      <article className={`${styles.article} ${styles.prose}`} aria-labelledby="privacy-title">
        <h1 id="privacy-title" className={styles.title}>What this room records</h1>
        <p>
          {joined === "named"
            ? `This room was made by ${v.organisation} for the people it invited, and your link was made for you.`
            : joined === "open"
              ? `${v.organisation} made this room. You came in by its link, with the name and address you gave, and were given a link of your own.`
              : `${v.organisation} made this room for the people at one company. You came in with your work address, checked by a code, and were given a link of your own.`}{" "}
          So that they can follow up on what matters to you, the room keeps a small record of how it is read.
        </p>
        <h2>What it records</h2>
        <ul>
          <li>Which items you open, and when.</li>
          <li>How long you read each item, and each page or section of it, counted only while it is on screen and you are active.</li>
          <li>Which files you download, and the questions you send.</li>
          <li>Your browser family, such as &ldquo;Safari on a phone&rdquo;.</li>
          {room.verifyEveryVisit && <li>The address you verify with each visit.</li>}
          {references && <li>When you open a document {v.organisation} keeps in another of its tools, that it was asked for, with your address, and whether it could be shown to you.</li>}
        </ul>
        <h2>What it does not record</h2>
        <ul>
          <li>Your IP address.</li>
          <li>Anything you type, other than a question you choose to send.</li>
          <li>Anything outside this room. {cookies.length ? `It sets ${cookies.length === 1 ? "one cookie" : "two cookies"}: ${cookies.join("; and ")}.` : "It sets no cookie."} There are no third-party trackers.</li>
        </ul>
        <h2>Who sees it, and for how long</h2>
        <p>The people at {v.organisation} who look after this room. It is kept {kept}.</p>
        <h2>Your choice</h2>
        <p>{contact ? <>If you would rather not be recorded, or want what the room has recorded about you deleted, write to <a href={`mailto:${contact}`}>{contact}</a>.</> : "If you would rather not be recorded, or want what the room has recorded about you deleted, tell the person who invited you."}</p>
      </article>
    </VisitorShell>
  );
}
