import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Chip } from "@/packages/brand/react/controls";
import Link from "next/link";
import { Lock, Search } from "lucide-react";
import { ByCodefox, SechuraLockup } from "@/components/brand/Logo";
import { ColourChip } from "@/components/fields/ColourDot";
import type { PublicCell, PublicPage, PublicResult, PublicRow } from "@/lib/public/read";
import type { PublicBrand } from "@/lib/portal/auth/page";
import { FirmAccent, FirmMark } from "./FirmBrand";
import { PublicRefresh } from "./PublicRefresh";

/**
 * Nothing here goes beyond what the server projected (lib/public/read.ts). `base` is `/p/<token>` or
 * `/p/<token>/embed`. `brand` is passed only for an open view: a password prompt doesn't say whose link it is.
 */

function Cell({ c }: { c: PublicCell }) {
  switch (c.kind) {
    case "blank": return <span className="fx-sr-only">Empty</span>;
    case "check": return <><span aria-hidden>{c.on ? "✓" : ""}</span><span className="fx-sr-only">{c.on ? "Ticked" : "Not ticked"}</span></>;
    case "chips": return <span className="wl-chips">{c.chips.map((x, i) => <ColourChip key={i} colour={x.colour} label={x.label} />)}</span>;
    case "text": return <>{c.text}</>;
  }
}

const href = (base: string, p: Record<string, string | number | null | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
};

/** The cell a record opens from: a blank one still needs something to click. */
function Opener({ c }: { c: PublicCell }) {
  return c.kind === "blank" ? <>Untitled</> : <Cell c={c} />;
}

function Card({ page, row, base }: { page: PublicPage; row: PublicRow; base: string }) {
  const title = row.cells[page.columns.findIndex((c) => c.key === "title")];
  return (
    <section className="sx-pl-card" aria-label="Record" id="record" tabIndex={-1}>
      <header className="sx-pl-card-head">
        <h2>{title?.kind === "text" ? title.text : "Record"}</h2>
        <Link prefetch={false} className="fx-btn fx-btn-ghost fx-btn-sm" href={href(base, { q: page.search.q, c: page.cursor })} scroll={false}>Close</Link>
      </header>
      <dl className="sx-pl-kv">
        {page.columns.map((c, i) => (
          <div key={c.key}><dt>{c.name}</dt><dd><Cell c={row.cells[i]!} /></dd></div>
        ))}
      </dl>
    </section>
  );
}

function Table({ page, base }: { page: PublicPage; base: string }) {
  if (!page.rows.length) return page.search.q
    ? <EmptyState filtered title="Nothing matches" hint={`Nothing here matches “${page.search.q}”.`} action={<Link prefetch={false} className="fx-btn fx-btn-sm" href={href(base, {})}>Clear the search</Link>} />
    : <EmptyState title="Nothing to show yet" />;
  const titleAt = page.columns.findIndex((c) => c.key === "title");
  const body: React.ReactNode[] = [];
  page.rows.forEach((r, i) => {
    const g = page.groupLabels[i];
    if (g !== undefined && g !== null && g !== page.groupLabels[i - 1])
      body.push(<tr key={`g${i}`} className="sx-pl-group"><th colSpan={page.columns.length} scope="colgroup">{g}</th></tr>);
    body.push(
      <tr key={i}>
        {r.cells.map((c, j) => (
          <td key={j} className={page.columns[j]!.numeric ? "sx-pl-num" : undefined}>
            {r.ref !== null && j === (titleAt >= 0 ? titleAt : 0)
              ? <Link prefetch={false} id={`row-${r.ref}`} href={href(base, { q: page.search.q, c: page.cursor, r: r.ref })} scroll={false}><Opener c={c} /></Link>
              : <Cell c={c} />}
          </td>
        ))}
      </tr>,
    );
  });
  return (
    <div className="sx-pl-scroll" id="rows" tabIndex={0} role="region" aria-label={page.viewName}>
      <table className="sx-pl-table">
        <thead><tr>{page.columns.map((c) => <th key={c.key} scope="col" className={c.numeric ? "sx-pl-num" : undefined}>{c.name}</th>)}</tr></thead>
        <tbody>{body}</tbody>
      </table>
    </div>
  );
}

function Kanban({ page, base }: { page: PublicPage; base: string }) {
  return (
    <div className="sx-pl-lanes">
      {page.lanes.map((l, i) => (
        <section key={i} className="sx-pl-lane" aria-label={l.label}>
          <h2 className="sx-pl-lane-head"><ColourChip colour={l.colour} label={l.label} /><span className="fx-num">{l.count.toLocaleString("en-GB")}</span></h2>
          {l.rows.map((r, j) => (
            <article key={j} className="sx-pl-tile">
              {r.ref !== null ? <Link prefetch={false} id={`row-${r.ref}`} href={href(base, { r: r.ref })} scroll={false}><Opener c={r.cells[0]!} /></Link> : <Cell c={r.cells[0]!} />}
              {r.cells.slice(1).map((c, k) => c.kind === "blank" ? null : <div key={k} className="sx-pl-tile-row"><Cell c={c} /></div>)}
            </article>
          ))}
          {l.count > l.rows.length && <p className="sx-pl-more">{(l.count - l.rows.length).toLocaleString("en-GB")} more</p>}
        </section>
      ))}
    </div>
  );
}

export function PublicView({ result, base, token, notice, brand = null }: { result: PublicResult; base: string; token: string; notice?: string | null; brand?: PublicBrand | null }) {
  const embed = base.endsWith("/embed");
  if (result.status !== "ok") {
    const [title, body] = result.status === "password"
      ? ["This view is protected", "Enter the password you were given with the link."]
      : result.status === "rate_limited"
        ? ["Too many requests", "Please wait a minute and try again."]
        : ["This link isn't available", "It may have expired or been turned off. Ask whoever sent it for a new one."];
    return (
      <main className="fx-screen sx-pl-screen">
        <section className="fx-card fx-screen-card">
          {!embed && <div className="fx-screen-brand"><SechuraLockup height={24} /><ByCodefox /></div>}
          <h1 className="fx-screen-title">{result.status === "password" && <Lock size={20} strokeWidth={1.75} aria-hidden />} {title}</h1>
          <p className="fx-screen-body">{body}</p>
          {result.status === "password" && (
            <form method="post" action={`/p/${token}/unlock`} className="sx-pl-unlock">
              {notice && <Alert tone="danger" live="assertive">{notice}</Alert>}
              {embed && <input type="hidden" name="embed" value="1" />}
              <label className="wl-form-q">Password<input className="fx-input" type="password" name="password" required autoComplete="off" maxLength={200} autoFocus /></label>
              <button className="fx-btn fx-btn-primary" type="submit">Open</button>
            </form>
          )}
        </section>
      </main>
    );
  }
  const page = result;
  return (
    <main className={`sx-pl${embed ? " sx-pl-embed" : ""}`}>
      {brand && <FirmAccent brand={brand} />}
      <PublicRefresh seconds={60} cursor={page.cursor} record={page.card?.ref ?? null} />
      <header className="sx-pl-head">
        <div className="sx-pl-titles">
          {brand && !embed && <div className="sx-pl-firm"><FirmMark brand={brand} height={28} /></div>}
          <p className="sx-pl-eyebrow">{page.boardName}</p>
          <h1 className="sx-pl-title">{page.viewName}</h1>
        </div>
        <span className="wl-spacer" />
        <div className="sx-pl-tools">
          {page.search.allowed && page.kind === "table" && (
            <form method="get" action={base} className="sx-pl-search sx-glass" role="search">
              <Search size={16} strokeWidth={1.75} aria-hidden />
              <input className="fx-input fx-input-sm" type="search" name="q" defaultValue={page.search.q} placeholder="Search this view" aria-label="Search this view" maxLength={200} />
            </form>
          )}
          {page.allowCsv && !embed && <a className="fx-btn fx-btn-sm" download href={href(`${base}/csv`, { q: page.search.q })}>Download CSV</a>}
          <Chip tone="quiet">Read only</Chip>
        </div>
      </header>
      {page.card && <Card page={page} row={page.card} base={base} />}
      {page.kind === "kanban" ? <Kanban page={page} base={base} /> : <Table page={page} base={base} />}
      {page.nextCursor && (
        <p className="sx-pl-pager"><Link prefetch={false} className="fx-btn fx-btn-sm" href={href(base, { q: page.search.q, c: page.nextCursor })}>Next page</Link></p>
      )}
      <footer className="sx-pl-foot">
        {/* The byline seats on the lockup it attributes, so the sentence need not name the product again. */}
        <span className="sx-pl-foot-brand">{!brand && <SechuraLockup height={16} />}<ByCodefox height={12} /></span>
        <span>A read-only view; it updates every minute.</span>
      </footer>
    </main>
  );
}
