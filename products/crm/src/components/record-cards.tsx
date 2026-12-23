import type { ReactNode } from "react";
import Link from "next/link";
import { enumParam } from "@codefox/shared/list/params";
import { Avatar } from "@brand/react/Avatar";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";

const LIST_VIEWS = ["table", "cards"] as const;
type ListView = (typeof LIST_VIEWS)[number];

/** Anything unknown is the table. */
export function listView(raw: unknown): ListView {
  return enumParam(raw, LIST_VIEWS, "table" as const);
}

export interface RecordCardItem {
  id: string;
  href: string;
  title: string;
  image?: string | null;
  mark?: ReactNode;
  subtitle?: ReactNode;
  badges?: ReactNode;
  /** Falsy values are dropped, not shown as a dash. */
  facts?: Array<{ label: string; value: ReactNode; key?: string }>;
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
            className="fx-card fx-card-link group flex h-full flex-col gap-3 p-4"
          >
            <div className="flex min-w-0 items-start gap-3">
              {item.mark ?? <Avatar name={item.title} image={item.image} size="md" />}
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-foreground group-hover:text-accent-700">
                  {item.title}
                </p>
                {/* Drawn even when empty, so every card's head is the same height. */}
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

type ListMode = ListView | "compact" | "board" | "calendar" | "timeline";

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
  label?: string;
}) {
  const href = (next: ListMode) => {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "view") continue;
      // An empty value is NOT an absent one: on Leads, `status` absent means "default to the New bucket" and
      // `status=` means "All statuses". `FilterForm` keeps the same distinction.
      if (typeof value === "string") qs.set(key, value);
      else if (Array.isArray(value)) for (const v of value) qs.append(key, v);
    }
    if (next !== "table") qs.set("view", next);
    const query = qs.toString();
    return query ? `${path}?${query}` : path;
  };
  return (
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
