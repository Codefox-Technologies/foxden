import type { ReactNode } from "react";
import Link from "next/link";
import { enumParam } from "@codefox/shared/list/params";
import { Avatar } from "@brand/react/Avatar";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";

/**
 * A list, read rather than scanned.
 *
 * A table is the right tool for a hundred rows and the wrong one for showing
 * three of them to a buyer — or for reading anything at all on a phone, where
 * eleven columns become a sideways scroll. Opportunities has offered board or
 * table since it was built; nothing else offered a choice.
 *
 * The cards carry the same facts as the row they replace, arranged by weight
 * instead of by column: who, where they work, what state they are in, and the
 * one or two dates somebody actually asks about. Anything the table shows that
 * a card cannot hold is not hidden — it is a reason to switch back, and the
 * switch is one click.
 *
 * Which view you are in lives in the URL, so it survives a filter, a sort, a
 * page change, a refresh and a link pasted to somebody else. That also keeps
 * every list page a server component: there is no view state to hydrate.
 */

const LIST_VIEWS = ["table", "cards"] as const;
type ListView = (typeof LIST_VIEWS)[number];

/** The view a page should render. Anything unknown is the table. */
export function listView(raw: unknown): ListView {
  return enumParam(raw, LIST_VIEWS, "table" as const);
}

export interface RecordCardItem {
  id: string;
  href: string;
  /** What the card is called. Also what the monogram is drawn from. */
  title: string;
  image?: string | null;
  /** Drawn in place of the round avatar (a company's square logo tile). */
  mark?: ReactNode;
  /** Under the title — an email, a domain, a person's role. */
  subtitle?: ReactNode;
  /** Status and source chips, in the order they should read. */
  badges?: ReactNode;
  /** Label/value pairs along the bottom. Falsy values are dropped, not shown as "—". */
  facts?: Array<{ label: string; value: ReactNode; /** The column it is, so a board can pick it (Corwin). */ key?: string }>;
  /** The figure a card is worth showing large, when it has one. */
  amount?: ReactNode;
}

export function RecordCards({ items, empty }: { items: RecordCardItem[]; empty?: ReactNode }) {
  if (items.length === 0) return <>{empty ?? null}</>;
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => (
        <li key={item.id}>
          <Link
            href={item.href}
            // `fx-card` is the suite's surface (line + card shadow, so it sits
            // on the ground rather than being drawn on it); `fx-card-link` is
            // the openable card: the edge firms, it lifts a step under the
            // pointer and gives on the press.
            className="fx-card fx-card-link group flex h-full flex-col gap-3 p-4"
          >
            <div className="flex min-w-0 items-start gap-3">
              {item.mark ?? <Avatar name={item.title} image={item.image} size="md" />}
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-foreground group-hover:text-accent-700">
                  {item.title}
                </p>
                {/* Drawn even when empty, so every card's head is the same
                    height and the cards in a grid read as one set. */}
                <p className="truncate text-xs text-muted-foreground">{item.subtitle || "\u00a0"}</p>
              </div>
              {item.amount ? (
                <span className="shrink-0 text-sm font-semibold tabular-nums">{item.amount}</span>
              ) : null}
            </div>

            {item.badges ? <div className="flex flex-wrap items-center gap-1.5">{item.badges}</div> : null}

            {item.facts && item.facts.length > 0 ? (
              <dl className="mt-auto grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/60 pt-3 text-xs">
                {item.facts.map((f) => (
                  <div key={f.label} className="min-w-0">
                    <dt className="text-muted-foreground/70">{f.label}</dt>
                    <dd className="truncate text-foreground/80">{f.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** A list mode: the table and cards every list has, Leads' compact table, the board (Corwin) and the calendar. */
type ListMode = ListView | "compact" | "board" | "calendar";

/**
 * List modes as links. Leads also opts into a compact table; Leads, Contacts
 * and Companies into a board.
 *
 * It takes the page's own search params and rewrites one key, so every filter,
 * sort and page number on the URL survives the switch — the same rule the
 * pager follows, and for the same reason: a view switch that quietly cleared
 * your filters would be worse than no switch at all.
 */
export function ViewSwitch({
  path,
  params,
  view,
  labels,
  label,
  modes = LIST_VIEWS,
  showOnMobile = false,
}: {
  path: string;
  params: Record<string, string | string[] | undefined>;
  view: ListMode;
  labels?: Partial<Record<ListMode, string>>;
  modes?: readonly ListMode[];
  showOnMobile?: boolean;
  /** The group's accessible name. Defaults to "View". */
  label?: string;
}) {
  const href = (next: ListMode) => {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "view") continue;
      // An empty value is NOT an absent one, and dropping it moved the reader
      // somewhere they had not asked to go: on Leads, `status` absent means
      // "default to the New bucket" and `status=` means "All statuses", so
      // switching to cards from All silently put you back in New. It is the
      // same successful-controls distinction `FilterForm` preserves on submit,
      // and it has to hold here too or the two disagree.
      if (typeof value === "string") qs.set(key, value);
      else if (Array.isArray(value)) for (const v of value) qs.append(key, v);
    }
    // The table is the default, so it is the URL with nothing on it.
    if (next !== "table") qs.set("view", next);
    const query = qs.toString();
    return query ? `${path}?${query}` : path;
  };
  return (
    // Lists with distinct mobile views can opt into showing the switch there.
    <div className={showOnMobile ? undefined : "max-sm:hidden"}>
      <SegmentedLinks
        label={label ?? "View"}
        value={view}
        href={href}
        options={modes.map((mode) => ({
          value: mode,
          label: <span className="capitalize">{labels?.[mode] ?? mode}</span>,
        }))}
      />
    </div>
  );
}
