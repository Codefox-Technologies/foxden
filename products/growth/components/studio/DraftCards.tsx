import type { ReactNode } from "react";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { MailBrand } from "@/components/moments/MonthCard";
import { channelName, NetworkMark, NetworkMarks } from "@/components/moments/NetworkMarks";
import type { DraftRow } from "@/lib/studio/drafts";
import { DRAFT_STATE_COPY, KIND_LABEL, madeWords } from "@/lib/studio/words";
import "./studio.css";

const KIND_ICON: Record<DraftRow["kind"], IconName> = { email: "mail", post: "megaphone", page: "layout", blog_post: "file-text" };

/**
 * Words that are the name, or that the name begins, say nothing more; words that begin with the name say
 * only what follows it.
 */
function beyondName(words: string, name: string): string {
  const w = words.replace(/\s+/g, " ").trim();
  const n = name.trim();
  if (!w || n.toLowerCase().startsWith(w.toLowerCase())) return "";
  if (!w.toLowerCase().startsWith(n.toLowerCase())) return w;
  const after = w.slice(n.length);
  if (!/^[.:!?]/.test(after)) return w;
  const rest = after.replace(/^[\s.:!?]+/, "");
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** A name cut from its brief reads as the whole sentence it was cut from. */
function wholeName(d: DraftRow, words: string): string {
  const n = d.name.trim();
  return typeof words === "string" && words.length > n.length && words.toLowerCase().startsWith(n.toLowerCase()) && /^[^\s.:!?,;]|^ [a-z]/.test(words.slice(n.length)) ? words : n;
}

/** A sentence ends in its own stop, so a subject and the preview after it read as two. */
const stopped = (s: string) => (/[.!?:]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

function firstWords(d: DraftRow): string | ReactNode {
  if (d.kind === "post") return beyondName(d.post?.text || d.brief, d.name);
  if (d.kind === "page") {
    const hero = d.page?.document.blocks.find((b) => b.type === "hero") as { heading?: string } | undefined;
    return beyondName(hero?.heading || d.brief, d.name);
  }
  if (d.kind === "blog_post") {
    const head = d.blogPost?.document.head;
    return beyondName([head?.headline, head?.standfirst].filter(Boolean).join(". ") || d.brief, d.name);
  }
  const s = d.subjects[0];
  if (!s) return beyondName(d.brief, d.name);
  return s.subject.trim().toLowerCase() === d.name.trim().toLowerCase() ? (
    s.preview
  ) : (
    <>
      <b className="growth-draft-subject">{stopped(s.subject)}</b> {s.preview}
    </>
  );
}

function kindWords(d: DraftRow): string {
  const nets = d.kind === "post" ? (d.post?.networks ?? []).map((n) => channelName(n)) : [];
  if (!nets.length) return KIND_LABEL[d.kind];
  return `Post for ${nets.length > 1 ? `${nets.slice(0, -1).join(", ")} and ${nets.at(-1)}` : nets[0]}`;
}

export function DraftCards({ drafts, label, places = {} }: { drafts: DraftRow[]; label: string; brand?: MailBrand; /** By id ("For a new post"). */ places?: Record<string, string> }) {
  return (
    <List className="growth-drafts" aria-label={label}>
      {drafts.map((d) => {
        const first = firstWords(d);
        // A name cut from its brief takes the whole sentence, and then the line under it has nothing more to
        // say.
        const name = typeof first === "string" ? wholeName(d, first) : d.name;
        const words = name !== d.name ? "" : first;
        // "For a new post" says nothing the kind does not; "For Bay of the week, Thu 24 Dec" does.
        const place = places[d.id] && d.target.place !== "campaign" && !/^For a new /.test(places[d.id]) ? places[d.id] : null;
        return (
          <ListItem
            key={d.id}
            asChild
            wrap
            data-state={d.state}
            lead={
              <span className="growth-draft-lead" data-kind={d.kind} aria-hidden="true">
                {d.kind === "post" && d.post && d.post.networks.length > 1 ? (
                  <NetworkMarks channels={d.post.networks.slice(0, 3)} size="sm" ringed />
                ) : d.kind === "post" && d.post?.networks[0] ? (
                  <NetworkMark channel={d.post.networks[0]} size="md" />
                ) : (
                  <Icon name={KIND_ICON[d.kind]} size={16} />
                )}
              </span>
            }
            title={name}
            sub={
              <>
                {words ? <span className="growth-draft-words">{words}</span> : null}
                {/* Who made it and when first, so a phone's cut takes the end of the kind, never the time. */}
                <span className="growth-draft-by">
                  {madeWords(d)} <LocalTime at={d.createdAt} format="relative" />. {kindWords(d)}
                  {place ? `, ${place.charAt(0).toLowerCase()}${place.slice(1)}` : ""}.
                </span>
              </>
            }
            trail={
              d.state !== "ready" ? (
                <Chip size="sm" tone={DRAFT_STATE_COPY[d.state].tone}>
                  {DRAFT_STATE_COPY[d.state].label}
                </Chip>
              ) : undefined
            }
          >
            <NextLink href={`/studio/drafts/${d.id}`} />
          </ListItem>
        );
      })}
    </List>
  );
}
