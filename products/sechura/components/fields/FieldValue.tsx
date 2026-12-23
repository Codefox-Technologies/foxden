import type { AiCellState, FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import type { ReactNode } from "react";
import { CircleAlert, ExternalLink, History, Mail, Phone, Sparkles } from "lucide-react";
import { shortReason } from "@/lib/ui/ai-column";
import type { Person as PersonRow, TeamRef } from "@/lib/ui/directory";
import { formatDate, formatDuration } from "@codefox/shared/format/index.ts";
import { AgentTag, Face, Who } from "@/components/people/Who";
import { ColourChip, ColourDot, ColourFill } from "./ColourDot";
import { Progress } from "@/packages/brand/react/Notice";
import { formatTimeOfDay } from "@/lib/core/fields/time-of-day";
import { countryName, flagOf } from "@/lib/core/fields/countries";
import { COLOUR_NAMES, type ChipColour } from "@/lib/core/fields/colours";
import { LocalMoment, LocalTime } from "./LocalTime";
import { formatMoney, formatNumber } from "./format";
import { CELL_CHIPS, isLinkCell, type LinkCell } from "@/lib/ui/link-chips";

type Props = {
  field: FieldDef; value: unknown; defs: ObjectTypeDef; people: readonly PersonRow[]; teams: readonly TeamRef[];
  /** A linked record's chip opens its card here; without it, it is a link to its page. */
  onOpen?: (id: Id) => void;
  /** Chips drawn before "+N" (link fields). */
  chips?: number;
  ai?: AiCellState;
  /** Drawn as a table cell; without it, the card's form. */
  cell?: boolean;
  /** With `cell`: each face carries a remove mark (`data-remove`), which the table answers. */
  removable?: boolean;
};

/**
 * A record the viewer can't read never reaches the browser (lib/ui/link-cells.ts), so there is nothing here to
 * hide.
 */
export function LinkChips({ cell, onOpen, max = CELL_CHIPS }: { cell: LinkCell; onOpen?: (id: Id) => void; max?: number }) {
  const shown = cell.items.slice(0, max);
  const more = cell.total - shown.length;
  return (
    <span className="sx-link-chips">
      {shown.map((c) => (
        <a key={c.id} className="sx-link-chip" href={`/records/${c.id}`} tabIndex={-1} title={`${c.boardName ? c.boardName + " · " : ""}${c.displayId} ${c.title}`}
          onClick={(e) => { e.stopPropagation(); if (onOpen) { e.preventDefault(); onOpen(c.id); } }}>
          {c.colour && <ColourDot colour={c.colour} />}<span>{c.title}</span>
        </a>
      ))}
      {more > 0 && <span className="sx-link-more" aria-label={`and ${more} more`} title={`${more} more`}>+{more}</span>}
    </span>
  );
}

const utcDate = (d: string) => formatDate(`${d}T00:00:00Z`, { timeZone: "UTC" });

const THIS_YEAR = String(new Date().getFullYear());
/** "28 Oct" this year, with the year otherwise. */
export function shortDay(d: string): string {
  const full = utcDate(d);
  return full.endsWith(` ${THIS_YEAR}`) ? full.slice(0, -5) : full;
}

/** The names are the group's accessible name, so nothing is only a picture. */
function Faces({ ids, people, removable }: { ids: readonly unknown[]; people: readonly PersonRow[]; removable?: boolean }) {
  const list = ids.map((id) => { const p = people.find((x) => x.id === id); return { id: String(id), name: p?.name ?? "Someone", agent: p?.kind === "agent" }; });
  const face = (p: (typeof list)[number]) => (
    <span key={p.id} className="sx-face" data-agent={p.agent || undefined}>
      <Face name={p.name} agent={p.agent} size="sm" />
      {removable && <span className="sx-face-x" data-remove={p.id} aria-hidden="true" title={`Remove ${p.name}`} />}
    </span>
  );
  if (list.length === 1) {
    const p = list[0]!;
    return <span className="sx-people" data-one="">{face(p)}<span className="sx-person-name">{p.name}</span>{p.agent && <AgentTag compact />}</span>;
  }
  const shown = list.slice(0, list.length > 3 ? 2 : 3);
  const names = list.map((p) => (p.agent ? `${p.name} (agent)` : p.name)).join(", ");
  return (
    <span className="sx-people" role="img" aria-label={names} title={names}>
      {shown.map(face)}
      {list.length > shown.length && <span className="fx-avatar fx-avatar-sm sx-face-more" aria-hidden="true">+{list.length - shown.length}</span>}
    </span>
  );
}

/** The text itself edits. */
type ContactProps = { kind: "email" | "phone" | "url"; value: string };
export function contactText({ kind, value }: ContactProps) {
  return kind === "url" ? value.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "") : value;
}

export function ContactLink({ kind, value, tabIndex }: ContactProps & { tabIndex?: number }) {
  const href = kind === "email" ? `mailto:${value}` : kind === "phone" ? `tel:${value.replace(/[^\d+]/g, "")}` : /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const Icon = kind === "email" ? Mail : kind === "phone" ? Phone : ExternalLink;
  const label = kind === "email" ? `Email ${value}` : kind === "phone" ? `Call ${value}` : `Open ${value}`;
  return (
    <a className="sx-contact-go" href={href} tabIndex={tabIndex} aria-label={label} title={label} onClick={(e) => e.stopPropagation()}
      {...(kind === "url" ? { target: "_blank", rel: "noreferrer noopener" } : {})}><Icon size={14} strokeWidth={2} aria-hidden /></a>
  );
}

function Contact(props: ContactProps) {
  return (
    <span className="sx-contact">
      <span className="sx-contact-text">{contactText(props)}</span>
      <ContactLink {...props} tabIndex={-1} />
    </span>
  );
}

/** Stars out of `max`, each one a press target (`data-star`, answered by the table). */
function Stars({ value, max }: { value: number; max: number }) {
  return (
    <span className="sx-stars" role="img" aria-label={`${value} of ${max}`}>
      {Array.from({ length: max }, (_, i) => <span key={i} className="sx-star" data-star={i + 1} data-on={i < value || undefined} aria-hidden="true">★</span>)}
    </span>
  );
}

/** Undefined: drawn as on the card. */
function cellShown(field: FieldDef, value: unknown, defs: ObjectTypeDef, people: readonly PersonRow[], removable: boolean | undefined): ReactNode | undefined {
  const blank = value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
  switch (field.type) {
    case "checkbox": return <span className="sx-tick" role="img" aria-label={value ? "Ticked" : "Not ticked"} data-on={value ? "" : undefined} />;
    case "rating": return <Stars value={typeof value === "number" ? value : 0} max={field.options.max ?? 5} />;
    case "select": {
      if (blank) return undefined;
      const c = field.options.choices?.find((x) => x.id === value);
      return c ? <ColourFill colour={c.colour} label={c.label} /> : undefined;
    }
    case "status": {
      if (blank) return undefined;
      const s = defs.stages.get(field.id)?.find((x) => x.key === value);
      return s ? <ColourFill colour={s.colour} label={s.label} /> : undefined;
    }
    case "person": return blank ? undefined : <Faces ids={[value]} people={people} removable={removable} />;
    case "people": return blank ? undefined : <Faces ids={value as unknown[]} people={people} removable={removable} />;
    case "date": return blank ? undefined : <span className="sx-day">{shortDay(value as string)}</span>;
    case "date_range": { if (blank) return undefined; const r = value as { start: string; end: string }; return <span className="sx-span-pill">{shortDay(r.start)} – {shortDay(r.end)}</span>; }
    case "email": case "phone": case "url": return blank ? undefined : <Contact kind={field.type} value={String(value)} />;
    default: return undefined;
  }
}

/** `value` is the API form (status = stage key). */
export function FieldValue({ field, value, defs, people, teams, onOpen, chips, ai, cell, removable }: Props) {
  const empty = <span className="wl-muted" aria-label="Empty">—</span>;
  if (cell && !ai) {
    const shown = cellShown(field, value, defs, people, removable);
    if (shown !== undefined) return shown;
  }
  if (field.type === "vote") {
    const votes = Array.isArray(value) ? value : [];
    const mine = votes.includes(people.find((p) => p.me)?.id);
    return <span className="fx-num">{mine && "✓ "}{votes.length} {votes.length === 1 ? "vote" : "votes"}{mine && <span className="fx-sr-only"> including yours</span>}</span>;
  }
  if (field.type === "checkbox") return <span aria-label={value ? "Ticked" : "Not ticked"}>{value ? "✓" : ""}</span>;
  if (field.type === "link" || field.type === "dependency") return isLinkCell(value) && value.total > 0 ? <LinkChips cell={value} onOpen={onOpen} max={chips} /> : empty;
  if (ai?.state === "pending") return <span className="sx-ai-pending" role="status"><Sparkles size={14} strokeWidth={1.75} aria-hidden />Computing…</span>;
  if (ai?.state === "error") return <span className="sx-ai-error" title={ai.message}><CircleAlert size={14} strokeWidth={1.75} aria-hidden />{shortReason(ai.code)}<span className="fx-sr-only">: {ai.message}</span></span>;
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return empty;
  if (field.type === "ai") {
    // An AI value renders as plain text: an extracted web address or email is never a link.
    const shown = aiShown(field, value, people, empty);
    if (ai?.state === "stale") return (
      <span className="sx-ai-stale" title="Made with an older set-up. Run the column again from its menu.">
        {shown}<History size={12} strokeWidth={1.75} aria-hidden /><span className="fx-sr-only"> (made with an older set-up)</span>
      </span>
    );
    return shown;
  }
  if (field.type === "formula" || field.type === "lookup" || field.type === "rollup") {
    // A value with a source the viewer can't read arrives null.
    if (field.options.agg === "progress") return <Progress value={Number(value)} label={field.name} showValue />;
    switch (field.options.resultType) {
      case "number": return <span className="fx-num">{formatNumber(field, Number(value))}</span>;
      case "currency": return <span className="fx-num">{formatMoney(value as number, field.options.currency ?? "GBP")}</span>;
      case "date": return <>{utcDate(value as string)}</>;
      case "datetime": return <LocalMoment at={value as string} />;
      case "checkbox": return <span aria-label={value ? "Ticked" : "Not ticked"}>{value ? "✓" : ""}</span>;
      default: return <>{String(value)}</>;
    }
  }
  const who = (id: unknown) => { const p = people.find((x) => x.id === id); return <Who key={String(id)} name={p?.name ?? "Someone"} agent={p?.kind === "agent"} size="xs" compact />; };
  const choice = (id: unknown) => field.options.choices?.find((c) => c.id === id);
  switch (field.type) {
    case "status": {
      const s = defs.stages.get(field.id)?.find((x) => x.key === value);
      return s ? <ColourChip colour={s.colour} label={s.label} /> : empty;
    }
    case "select": { const c = choice(value); return c ? <ColourChip colour={c.colour} label={c.label} /> : empty; }
    case "multi_select": case "tags":
      return <span className="wl-chips">{(value as string[]).map((id) => { const c = choice(id); return c ? <ColourChip key={id} colour={c.colour} label={c.label} /> : null; })}</span>;
    case "time": return <time dateTime={String(value)}>{formatTimeOfDay(String(value), field.options.clock)}</time>;
    case "world_clock": return <LocalTime zone={String(value)} clock={field.options.clock} />;
    case "country": return <>{flagOf(String(value))} {countryName(String(value))}</>;
    case "colour": return <ColourChip colour={String(value)} label={COLOUR_NAMES[value as ChipColour]} />;
    case "changed_by": case "person": return who(value);
    case "people": return <span className="wl-chips">{(value as string[]).map((id) => who(id))}</span>;
    case "team": return <>{teams.find((t) => t.id === value)?.name ?? "A team"}</>;
    case "date": return <>{utcDate(value as string)}</>;
    case "datetime": return <LocalMoment at={value as string} />;
    case "date_range": { const r = value as { start: string; end: string }; return <>{utcDate(r.start)} – {utcDate(r.end)}</>; }
    case "currency": return <span className="fx-num">{formatMoney(value as number, field.options.currency ?? "GBP")}</span>;
    case "percent": return <span className="fx-num">{`${value as number}%`}</span>;
    case "number": return <span className="fx-num">{formatNumber(field, Number(value), 6)}</span>;
    case "duration": return <>{formatDuration((value as number) * 60, { minutes: true })}</>;
    case "rating": return <span aria-label={`${value as number} of ${field.options.max ?? 5}`}>{"★".repeat(value as number)}</span>;
    case "url": return <a href={value as string} target="_blank" rel="noreferrer noopener">{value as string}</a>;
    case "email": return <a href={`mailto:${value as string}`}>{value as string}</a>;
    case "location": { const l = value as { address?: string | null; lat: number; lng: number }; return <>{l.address ?? `${l.lat}, ${l.lng}`}</>; }
    case "file": return <>{`${(value as string[]).length} file${(value as string[]).length === 1 ? "" : "s"}`}</>;
    case "signature": return <>Signed</>;
    default: return <>{String(value)}</>;
  }
}

function aiShown(field: FieldDef, value: unknown, people: readonly PersonRow[], empty: ReactNode) {
  switch (field.options.resultType) {
    case "label": { const c = field.options.choices?.find((x) => x.id === value); return c ? <ColourChip colour={c.colour} label={c.label} /> : empty; }
    case "person": { const p = people.find((x) => x.id === value); return <Who name={p?.name ?? "Someone"} agent={p?.kind === "agent"} size="xs" compact />; }
    case "number": return <span className="fx-num">{(value as number).toLocaleString("en-GB", { maximumFractionDigits: 6 })}</span>;
    case "date": return <>{utcDate(value as string)}</>;
    default: return <span className="sx-ai-text">{String(value)}</span>;
  }
}
