import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { accentStyle, type RoomLook } from "@/lib/rooms/look";
import { roomPath } from "@/lib/outsiders/session";
import { FrontBrand, FrontCredit } from "./front/Front";
import { ChevronIcon } from "@/components/icons";
import { DoorGround } from "./DoorGround";
import styles from "./visitor.module.css";
import custom from "./custom/custom.module.css";

/**
 * A room's frame as its visitors see it (design §11.7, §11.9): the room's logo and name, its accent
 * (gated for contrast), what the room records, and whom to write to. Phone first: one column, the
 * screen's width less a 16px gutter, the bar's logo and name on the column's own left edge. With printing off,
 * the print view shows a line saying so. A manager's preview says so under the bar, on every page.
 *
 * The logo is the room's own source's (`/r/<t>/logo`, its bytes kept in Library), or, for a room that follows the
 * company's brand where Library holds no logo of its own, the address Foxden Admin's workspace profile gave
 * (`look.logoUrl`, lib/rooms/look-sources/company.ts): never any other address, and asked with no referrer, as
 * every request from a room's page is.
 *
 * **In a custom room** the frame steps back. `custom="room"` is the room's own
 * page: nothing of Library's is drawn above or round it (the page's component draws the one strip under it), only a
 * manager's preview band. `custom="item"` is an item opened from it: one slim band in the room's colour, in place
 * of the bar and its logo, carrying the way back to the room, the item's title (the page's heading), its place among
 * the room's items and its Download; a file then stands edge to edge under it (`flush`), with no title block and no
 * card of Library's round it; and the same thin strip in place of the foot.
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
  /** On an item of a custom room: its title, which the band carries as the page's heading (the item draws no title block of its own). */
  itemTitle?: string | null;
  /** On an item of a custom room: what the band offers at its end (the item's Download). */
  action?: ReactNode;
  /** On an item of a custom room: the item stands edge to edge under the band (a PDF, a picture, an interactive page), and lays out the rest itself. */
  flush?: boolean;
  /** The room is a custom room: this is its own page ("room"), or an item opened from it ("item"). */
  custom?: "room" | "item" | null;
  /** On an item of a custom room: where it stands among the room's items ("2 of 6"). */
  place?: string | null;
  /** The room's front page: its name is the page's own heading, so the bar says the company alone. */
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

/** What a step on the way in wears: the look of the room behind it (app/(outside)/r/[token]/load.ts `loadDoor`). */
export interface Door {
  /** The link's own path (`/r/<t>`): where this browser keeps the ground a custom room's page reported. */
  at: string;
  accent: Record<string, string>;
  /** The name the logo stands for, where the look has one. */
  name: string | null;
  organisation: string;
  logo: { src: string; external: boolean } | null;
}

/**
 * A visitor's message page (an arrival, a closed room, a link that is not active): one card, and the credit under
 * it. Bare, it wears the page's own ink and says nothing about any room (a 404 names none). A step on the way into
 * a room passes its `door`: the room's own bar (its logo and the company's name) and its accent, so the way in looks
 * like the room behind it; for a custom room this browser has opened before, also the ground its page stands on
 * (./DoorGround.tsx). Appearance only: the words and the step are the caller's.
 */
export function VisitorMessage({ title, hint, accent, eyebrow, door, children }: { title: string; hint: string; accent?: Record<string, string>; /** Who it is from, over the title, on an arrival. */ eyebrow?: string; door?: Door; children?: ReactNode }) {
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
