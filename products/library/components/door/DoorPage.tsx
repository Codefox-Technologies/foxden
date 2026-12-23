import type { CSSProperties, ReactNode } from "react";
import { FrontBrand, FrontCredit, FrontItem } from "@/components/rooms/front/Front";
import type { Door } from "@/components/rooms/VisitorShell";
import styles from "@/components/rooms/visitor.module.css";
import { DOOR_PATH } from "@/lib/door/people";
import type { DoorApp, Held } from "@/lib/door/apps";
import type { DoorRoom } from "@/lib/door/rooms";
import { DOOR_DAYS } from "@/lib/door/session";
import { closingDayWords } from "@/lib/rooms/closing";
import type { FrontItemKind } from "@/lib/rooms/front-data";
import { EmptyState } from "@/packages/brand/react/feedback";

const WORDS: Record<DoorApp, { missing: string }> = {
  corsac: { missing: "Documents to sign, and the ones you signed, did not load." },
  pampas: { missing: "Forms for you to fill in did not load." },
  communications: { missing: "Your questions to us did not load." },
  recall: { missing: "Meeting notes did not load." },
  sechura: { missing: "Your projects did not load." },
};
const ACTS = { sign: "To sign", approve: "To approve", answer: "To answer", fill: "To fill in" } as const;

interface Row {
  key: string;
  href: string;
  title: string;
  about: string | null;
  tag: string | null;
  kind: FrontItemKind | null;
}

function Part({ id, title, rows, children }: { id: string; title: string; rows: Row[]; children?: ReactNode }) {
  if (!rows.length && !children) return null;
  return (
    <section className={styles.list} aria-labelledby={id}>
      <h2 id={id} className={styles.listHead}>{title}</h2>
      {rows.length > 0 && <ul className={styles.items}>
        {rows.map((row) => (
          <li key={row.key}>
            {/* Not a Link: a prefetch would open a visit nobody made. */}
            <a className={styles.item} href={row.href}>
              <FrontItem item={{ id: row.key, title: row.title, slug: "", kindWord: null, kind: row.kind, about: row.about, change: row.tag, locked: false, shutWords: null, todo: false, later: false, notReady: false }} />
            </a>
          </li>
        ))}
      </ul>}
      {children}
    </section>
  );
}

/** A signed-in client's page: a part with nothing in it is not drawn, and one whose app did not answer is said. */
export function DoorPage({ door, name, email, rooms, held, zone, leave }: { door: Door; name: string; email: string; rooms: DoorRoom[]; held: { app: DoorApp; held: Held }[]; zone: string; leave: () => Promise<void> }) {
  const silent = held.filter((h) => h.held.state === "silent").map((h) => h.app);
  const from = held.flatMap((h) => (h.held.state === "held" ? [{ app: h.app, ...h.held }] : []));
  const to = (path: string) => `${DOOR_PATH}/${path}`;
  const waiting = from.flatMap(({ app, waiting }) => waiting.map((w): Row => ({ key: `${app}:${w.id}`, href: to(`go/${app}/waiting/${encodeURIComponent(w.id)}`), title: w.title, about: w.detail, tag: ACTS[w.act], kind: null })));
  const rowsOf = (of: DoorApp, about?: (detail: string | null) => string | null): Row[] => from.filter((h) => h.app === of).flatMap(({ app, shared }) => shared.map((b) => ({ key: `${app}:${b.id}`, href: to(`go/${app}/shared/${encodeURIComponent(b.id)}`), title: b.title, about: about ? about(b.detail) : b.detail, tag: null, kind: null })));
  const projects: Row[] = [
    ...rowsOf("sechura"),
  ];
  const questions = rowsOf("communications");
  const asks = from.find((h) => h.asks)?.app;
  const shared = [
    ...rooms.map((room): Row => ({ key: room.id, href: to(`open/${room.id}`), title: room.name, about: room.closes ? `Open until ${closingDayWords(room.closes, zone)}` : null, tag: room.lastSeenAt ? null : "New", kind: null })),
    ...rowsOf("recall", (day) => (day ? `Meeting notes, ${day}` : "Meeting notes")),
    ...from.flatMap(({ app, shared }) => (app === "corsac" ? shared.map((d): Row => ({ key: `${app}:${d.id}`, href: to(`signed/${encodeURIComponent(d.id)}`), title: d.title, about: d.detail ? `Signed copy. ${d.detail}` : "Signed copy", tag: null, kind: "pdf" })) : [])),
  ];
  return (
    <div className={styles.page} style={door.accent as CSSProperties}>
      <header className={styles.bar}>
        <div className={styles.barInner}>
          <span className={styles.brand}>
            <FrontBrand look={{ name: door.name }} organisation={door.organisation} roomName={null} logoSrc={door.logo} />
          </span>
          <form action={leave}>
            <button type="submit" className="fx-btn fx-btn-ghost fx-btn-sm">Sign out</button>
          </form>
        </div>
      </header>
      <main id="main" className={styles.main}>
        <h1 className={styles.title}>Hello {name.trim().split(/\s+/)[0]}</h1>
        {silent.length > 0 && (
          <p role="status" className={styles.lede}>{silent.map((app) => WORDS[app].missing).join(" ")} Reload the page in a minute.</p>
        )}
        <Part id="door-waiting" title="Waiting for you" rows={waiting} />
        <Part id="door-projects" title="Your projects" rows={projects} />
        <Part id="door-shared" title="Shared with you" rows={shared} />
        <Part id="door-questions" title="Ask us" rows={questions}>
          {asks && <p><a className="fx-btn fx-btn-touch" href={to(`go/${asks}/new/new`)}>Ask a question</a></p>}
        </Part>
        {!waiting.length && !projects.length && !shared.length && !questions.length && !silent.length && (
          <EmptyState moment="empty" title="Nothing here yet" hint={`What ${door.organisation} shares with you will be on this page. If you expected something, ask the person you work with there.`} />
        )}
      </main>
      <footer className={styles.foot}>
        <span className={styles.footLinks}>
          <span>Signed in as {email}. This browser is remembered for {DOOR_DAYS} days, by one cookie.</span>
        </span>
        <span className={styles.footCredit}>
          <FrontCredit />
        </span>
      </footer>
    </div>
  );
}
