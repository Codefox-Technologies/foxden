import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { accentStyle, type RoomLook } from "@/lib/rooms/look";
import { roomPath } from "@/lib/outsiders/session";
import { PREVIEW_MINUTES } from "@/lib/rooms/links";
import { FrontBrand, FrontCredit } from "./front/Front";
import { ChevronIcon } from "@/components/icons";
import { DoorGround } from "./DoorGround";
import styles from "./visitor.module.css";
import custom from "./custom/custom.module.css";

/**
 * The logo is the room's own (`/r/<t>/logo`), or the address Foxden Admin's workspace profile gave
 * (`look.logoUrl`): never any other address, and asked with no referrer. A manager's preview says so on
 * every page.
 * `custom="room"` draws nothing of Library's above or round the page but a preview band. `custom="item"`
 * is an item opened from it: one slim band with the way back in place of the bar, and a file edge to edge
 * under it (`flush`).
 */
export function VisitorShell({
  token,
  organisation,
  roomName,
  look,
  print = true,
  wide = false,
  contact,
  preview = null,
  front = false,
  custom: customRoom = null,
  place = null,
  itemTitle = null,
  action = null,
  flush = false,
  children,
}: {
  itemTitle?: string | null;
  action?: ReactNode;
  flush?: boolean;
  custom?: "room" | "item" | null;
  place?: string | null;
  front?: boolean;
  token: string;
  organisation: string;
  roomName: string;
  look: RoomLook;
  print?: boolean;
  wide?: boolean;
  contact: string | null;
  /** A manager's preview (0044, lib/rooms/links.ts): whom it shows the room as, or `as` null for a visitor who has just arrived (0046); null on a visitor's own link. */
  preview?: { as: string | null } | null;
  children: ReactNode;
}) {
  const base = roomPath(token);
  const previewBand = preview && (
    <aside aria-label="Preview">
      <p className={styles.preview}>
        <strong>Preview:</strong> {preview.as ? `what ${preview.as} sees. ` : ""}Nothing here is recorded, and nothing is sent.
      </p>
    </aside>
  );
  if (customRoom === "room")
    return (
      <div className={`${styles.page} ${print ? "" : styles.noPrint}`} style={accentStyle(look.accent)}>
        {previewBand}
        {children}
      </div>
    );
  if (customRoom === "item")
    return (
      <div className={`${styles.page} ${wide ? styles.pageWide : ""} ${print ? "" : styles.noPrint}`} style={accentStyle(look.accent)} data-custom-item="">
        <header className={custom.band}>
          <Link className={custom.bandBack} href={`${base}/`}>
            <ChevronIcon size={16} />
            <span className={custom.bandName}>{roomName}</span>
            <span className="fx-sr-only">: back to the room</span>
          </Link>
          {itemTitle && <h1 className={custom.bandTitle}>{itemTitle}</h1>}
          <span className={custom.bandEnd}>
            {place && <span className={custom.bandPlace}>{place}</span>}
            {action}
          </span>
        </header>
        {previewBand}
        <main id="main" className={flush ? `${custom.itemMain} ${print ? "" : custom.hidden}` : `${styles.main} ${wide ? styles.wide : ""}`}>
          {children}
        </main>
        <footer className={custom.strip}>
          <span className={custom.stripLinks}>
            <span>A room from {organisation}</span>
            <Link href={`${base}/privacy`}>What this room records</Link>
            {contact && <a href={`mailto:${contact}`}>{contact}</a>}
          </span>
          <span>
            <FrontCredit />
          </span>
        </footer>
      </div>
    );
  return (
    <div className={`${styles.page} ${wide ? styles.pageWide : ""} ${print ? "" : styles.noPrint}`} style={accentStyle(look.accent)}>
      <header className={styles.bar}>
        <div className={styles.barInner}>
          <Link className={styles.brand} href={`${base}/`}>
            <FrontBrand look={look} organisation={organisation} roomName={front ? null : roomName} logoSrc={look.logo ? { src: `${base}/logo?v=${look.logo.sha256.slice(0, 12)}`, external: false } : look.logoUrl ? { src: look.logoUrl, external: true } : null} />
          </Link>
        </div>
      </header>
      {preview && (
        <aside aria-label="Preview">
          <p className={styles.preview}>
            <strong>Preview:</strong> {preview.as ? `what ${preview.as} sees. ` : ""}Nothing here is recorded, and nothing is sent.
          </p>
        </aside>
      )}
      <main id="main" className={`${styles.main} ${wide ? styles.wide : ""}`}>
        {children}
      </main>
      <footer className={styles.foot}>
        <span className={styles.footLinks}>
          <span>A room from {organisation}</span>
          <Link href={`${base}/privacy`}>What this room records</Link>
          {contact && <a href={`mailto:${contact}`}>{contact}</a>}
        </span>
        <span className={styles.footCredit}>
          <FrontCredit />
        </span>
      </footer>
    </div>
  );
}

export interface Door {
  at: string;
  accent: Record<string, string>;
  name: string | null;
  organisation: string;
  logo: { src: string; external: boolean } | null;
}

/**
 * Bare, it says nothing about any room: a 404 names none. A step on the way in passes its `door`, the
 * room's bar and accent, for appearance only.
 */
/** A preview link whose time is over (lib/rooms/visitor.ts, `ended`): what to do, nothing of the room. */
export function PreviewEnded() {
  return <VisitorMessage title="This preview has ended" hint={`A preview lasts ${PREVIEW_MINUTES} minutes and records nothing. Open a new one from the room in Library.`} />;
}

export function VisitorMessage({ title, hint, accent, eyebrow, door, children }: { title: string; hint: string; accent?: Record<string, string>; eyebrow?: string; door?: Door; children?: ReactNode }) {
  return (
    <div className={`${styles.page} ${styles.pageDoor}`} style={(door?.accent ?? accent) as CSSProperties | undefined} data-room-door={door ? "" : undefined}>
      {door && <DoorGround at={door.at} />}
      {door && (
        <header className={styles.bar}>
          <div className={styles.barInner}>
            <span className={styles.brand}>
              <FrontBrand look={{ name: door.name }} organisation={door.organisation} roomName={null} logoSrc={door.logo} />
            </span>
          </div>
        </header>
      )}
      <main id="main" className={styles.main}>
        <section className={styles.card} aria-labelledby="room-message">
          {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
          <h1 id="room-message" className={styles.doorTitle}>{title}</h1>
          <p className={styles.lede}>{hint}</p>
          {children}
        </section>
      </main>
      <footer className={styles.credit}>
        <FrontCredit />
      </footer>
    </div>
  );
}
