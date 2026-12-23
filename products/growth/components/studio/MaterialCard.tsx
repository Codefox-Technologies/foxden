import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { List, ListItem } from "@/packages/brand/react/List";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { Segmented } from "@/packages/brand/react/Filter";
import { SectionHead } from "@/packages/brand/react/Frame";
import { SearchInput } from "@/packages/brand/react/inputs";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { MaterialItem, Unavailable } from "@/lib/studio/material/client";
import { MATERIAL_COPY, SOURCE_WORDS } from "@/lib/studio/words";
import { SourceMark } from "./Desk";
import "./studio.css";

// Growth's own mentions are never listed here (they are picked from Studio's ideas), but a list item may
// name them.
const APP_NAME = { recall: null, cape: null, library: "Documents", growth: "listening" } as const;
const KIND_LABEL = { call: "Calls", meeting: "Meetings", page: "Pages" } as const;
const SEARCH_FROM = 8;
const KIND_ONE = { call: "Call", meeting: "Meeting", page: "Page", mention: "Mention" } as const;

/**
 * Only what the viewer may open. A source the studio may not read, or that did not answer, is named once
 * at the foot, never why a record is missing.
 */
export function MaterialCard({
  items,
  unavailable,
  kinds,
  kind,
  q,
  picked,
  canUse,
}: {
  items: MaterialItem[];
  unavailable: Unavailable[];
  kinds: Array<"call" | "meeting" | "page">;
  kind: "all" | "call" | "meeting" | "page";
  q: string;
  picked: string[];
  canUse: boolean;
}) {
  const link = (over: { kind?: string; add?: string }) => {
    const p = new URLSearchParams();
    const k = over.kind ?? kind;
    if (k !== "all") p.set("kind", k);
    if (q) p.set("q", q);
    for (const id of [...picked, ...(over.add && !picked.includes(over.add) ? [over.add] : [])].slice(0, 5)) p.append("material", id);
    const s = p.toString();
    return s ? `/studio?${s}` : "/studio";
  };
  const named = unavailable.filter((u) => u.why !== "not_connected");
  return (
    <section className="growth-material" aria-labelledby="growth-material-title">
      <SectionHead id="growth-material-title" title="Material" aside="The last two weeks of what you can open, newest first." />
      {kinds.length > 1 || items.length > SEARCH_FROM || q ? (
        <div className="growth-material-tools">
          {kinds.length > 1 ? (
            <Segmented
              label="Show"
              size="sm"
              current="true"
              value={kind}
              options={[{ value: "all", label: "All", href: link({ kind: "all" }) }, ...kinds.map((k) => ({ value: k, label: KIND_LABEL[k], href: link({ kind: k }) }))]}
            />
          ) : null}
          {items.length > SEARCH_FROM || q ? (
            <form method="get" action="/studio" role="search">
              {kind !== "all" ? <input type="hidden" name="kind" value={kind} /> : null}
              {picked.map((id) => (
                <input key={id} type="hidden" name="material" value={id} />
              ))}
              <SearchInput name="q" defaultValue={q} aria-label="Find material by its title" placeholder="Find by title" />
            </form>
          ) : null}
        </div>
      ) : null}
      {items.length ? (
        <List className="growth-material-list" aria-label="Material">
          {items.slice(0, 20).map((m) => {
            const isPicked = picked.includes(m.id);
            const detail = m.detail && m.kind !== "page" ? m.detail : null;
            return (
              <ListItem
                key={m.id}
                asChild
                current={isPicked}
                lead={m.app === "growth" ? <SourceMark kind={m.kind} /> : <SuiteHead app={m.app} size={24} />}
                title={m.title}
                sub={
                  <>
                    {KIND_ONE[m.kind]}
                    {APP_NAME[m.app] ? ` in ${APP_NAME[m.app]}` : null}
                    {m.at ? (
                      <>
                        , <LocalTime at={m.at} format="date" />
                      </>
                    ) : null}
                    {detail ? `, ${detail}` : ""}
                  </>
                }
                trail={
                  canUse ? (
                    isPicked ? (
                      <Chip size="sm" tone="accent">
                        In the draft
                      </Chip>
                    ) : picked.length < 5 ? (
                      <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href={link({ add: m.id })} aria-label={`Use ${m.title}`}>
                        Use
                      </NextLink>
                    ) : null
                  ) : undefined
                }
              >
                {m.app === "growth" ? <NextLink href={m.url} /> : <a href={m.url} target="_blank" rel="noopener noreferrer" />}
              </ListItem>
            );
          })}
        </List>
      ) : (
        <p className="growth-muted">{q ? "Nothing with that in its title." : "Nothing in the last two weeks that you can open."}</p>
      )}
      {named.length ? (
        <div className="growth-material-notes">
          {named.map((u) => (
            <p key={u.source}>{`${SOURCE_WORDS[u.source].app} ${MATERIAL_COPY.unavailable[u.why]}`}</p>
          ))}
        </div>
      ) : null}
    </section>
  );
}
