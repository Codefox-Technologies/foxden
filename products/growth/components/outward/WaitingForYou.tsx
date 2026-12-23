import { Avatar } from "@/packages/brand/react/Avatar";
import { hasServiceMark, ServiceMark, type ServiceMarkId } from "@/packages/brand/react/ServiceMark";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { NetworkMarks, type Channel } from "@/components/moments/NetworkMarks";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";
import { AskerMark } from "@/components/review/ReleaseCard";
import { PhotoThumb } from "@/components/review/Thumbs";
import { WaitingQueue } from "@/components/review/WaitingQueue";
import { When } from "@/components/review/When";
import type { WaitingLook } from "@/lib/home/brief";
import type { OutwardKind, WaitingItem } from "@/lib/outward/types";
import { HAND_ANCHOR, HAND_TITLE, OTHERS_ANCHOR, waitingWords } from "@/lib/outward/words";
import { lineBeyondName } from "@/components/social/line-beyond-name";
import "@/components/review/review.css";

/** Then deciding one is the page's main action. */
export const decides = (items: readonly WaitingItem[]) => items.some((item) => item.decide);

const asked = (asks: string) => `Asks to ${asks.charAt(0).toLowerCase()}${asks.slice(1)}`;

const named = (rule: string) => `${rule.charAt(0).toUpperCase()}${rule.slice(1)}`;

export const KIND_WORDS: Readonly<Record<OutwardKind, string>> = {
  campaign: "Email",
  post: "Post",
  form: "Form",
  journey: "Journey",
  page: "Page",
  short_link: "Short link",
  blog_post: "Blog post",
  guide: "Guide",
  site: "Site",
  reply: "Answer",
  ad_audience: "Ad audience",
  ad_conversion: "Ad conversion",
  site_tracking: "Site tracking",
  archive_entry: "Archive",
  results_share: "Shared results",
  results_report: "Results mail",
  score_rules: "Score rules",
  sequence: "Outreach",
  outreach_reply: "Outreach reply",
  person_erase: "Erase",
};

/** The ask's key in the review drawer's address and in the release moment's store: `campaign:cmp_1`. */
export const askKey = (item: Pick<WaitingItem, "kind" | "id">) => `${item.kind}:${item.id}`;

/**
 * Only the rows this viewer decides. The rest, and the lines due by hand (which nobody releases), are
 * counted apart.
 */
export const yoursToCount = (items: readonly WaitingItem[]): string[] => items.filter((item) => item.decide && !item.byHand).map(askKey);

/** Counted on their own: nobody releases them. */
export const handToCount = (items: readonly WaitingItem[]): number => items.filter((item) => item.byHand).length;

/** How many rows a group shows before "All N". */
export const HOME_ROWS = 4;

/** The asks, never a line due by hand (no release). */
export const drawerQueue = <T extends Pick<WaitingItem, "byHand" | "onPage">>(items: readonly T[]): T[] => items.filter((item) => !item.byHand && !item.onPage);

/**
 * The set a list shows, so the drawer it opens counts and moves through that set ("1 of 2"), not every
 * kind waiting.
 */
export interface ReviewScope {
  kinds: readonly string[];
  /** Only the asks this viewer decides (true), or only those another person decides (false). */
  decide?: boolean;
}

export const reviewHref = (item: Pick<WaitingItem, "kind" | "id">, scope?: ReviewScope) => {
  const base = `/review/${item.kind}/${encodeURIComponent(item.id)}`;
  if (!scope) return base;
  // Every kind the list shows, however many. A list of every kind (Home's, `everyKind`) names none.
  const kinds = [...new Set(scope.kinds)].sort();
  const query = [kinds.length > 0 ? `in=${kinds.join(",")}` : "", scope.decide === undefined ? "" : `decide=${scope.decide ? 1 : 0}`].filter(Boolean).join("&");
  return query ? `${base}?${query}` : base;
};

/** Null for the whole queue. */
export const reviewScopeOf = (query: { in?: string | string[]; decide?: string | string[] }): ReviewScope | null => {
  const kinds = typeof query.in === "string" && query.in ? query.in.split(",") : [];
  const decide = query.decide === "1" ? true : query.decide === "0" ? false : undefined;
  if (!kinds.length && decide === undefined) return null;
  return { kinds, ...(decide === undefined ? {} : { decide }) };
};

/** A scope with no kinds holds every kind. */
export const inScope = <T extends Pick<WaitingItem, "kind" | "decide">>(items: readonly T[], scope: ReviewScope | null): T[] =>
  scope ? items.filter((item) => (!scope.kinds.length || scope.kinds.includes(item.kind)) && (scope.decide === undefined || item.decide === scope.decide)) : [...items];

/**
 * "87 people" from "87 people will receive it: everyone on Newsletter"; null where the words say
 * something else.
 */
const reach = (where: string) => /^([\d,]+ (?:person|people)) will receive it/.exec(where)?.[1] ?? null;

/**
 * Oldest ask first within each kind. Rows this viewer decides, rows another person decides and lines due
 * by hand are separate groups. A page that draws this card steps its own main action back while
 * `decides(items)`. `heldBy` names the rule that holds a row nobody asked for.
 */
export function WaitingForYou({ items, looks, showEmpty = false, keyHint = false, limit, everyKind = false }: { items: readonly WaitingItem[]; looks?: ReadonlyMap<string, WaitingLook>; showEmpty?: boolean; keyHint?: boolean; limit?: number; /** The list holds every kind waiting (Home's): its drawer's address names no kinds, only whose they are. */ everyKind?: boolean }) {
  if (items.length === 0 && !showEmpty) return null;
  const asks = items.filter((item) => !item.byHand);
  const hand = items.filter((item) => item.byHand);
  const yours = asks.filter((item) => item.decide);
  const others = asks.filter((item) => !item.decide);
  const groups: Array<{ items: WaitingItem[]; decide: boolean; id: string; hand?: boolean }> = [];
  if (yours.length && others.length) groups.push({ items: yours, decide: true, id: "waiting" }, { items: others, decide: false, id: OTHERS_ANCHOR });
  else if (asks.length || !hand.length) groups.push({ items: asks, decide: yours.length > 0 || asks.length === 0, id: "waiting" });
  if (hand.length) groups.push({ items: hand, decide: true, id: asks.length ? HAND_ANCHOR : "waiting", hand: true });
  return (
    <>
      {groups.map((g, i) => (
        <WaitingGroup key={g.id} items={g.items} decide={g.decide} hand={g.hand} looks={looks} keyHint={keyHint && i === 0} id={g.id} limit={limit} everyKind={everyKind} />
      ))}
    </>
  );
}

/** Null for another network, which has no logo of its own. */
const networkNamed = (where: string): NetworkId | null =>
  (Object.entries(NETWORKS) as Array<[NetworkId, { label: string }]>).find(([id, n]) => id !== "other" && n.label === where)?.[0] ?? null;

/** Null where the library has no mark for the network a person named. */
const serviceNamed = (where: string): ServiceMarkId | null => {
  // The whole name ("Google Business"), else its first word ("WhatsApp Channel").
  const keys = [where, where.split(/\s+/)[0] ?? ""].map((w) => w.toLowerCase().replace(/[^a-z0-9]+/g, ""));
  return keys.find((key) => key && hasServiceMark(key)) as ServiceMarkId | undefined ?? null;
};

function AskerFace({ item, size }: { item: WaitingItem; size: "xs" | "lg" }) {
  const by = item.askedBy;
  const held = Boolean(item.heldBy || item.byHand);
  if (size === "xs") return by && !by.agent && !held ? <Avatar name={by.name} person={by.id} size="xs" /> : <AskerMark agent held={held} />;
  if (held) return <Avatar name={item.heldBy ?? item.title} size="lg" mark={<Icon name="clock" size={18} />} />;
  return <Avatar name={by?.name ?? "An agent"} person={by?.id} size="lg" mark={!by || by.agent ? <Icon name="sparkles" size={18} /> : undefined} />;
}

/**
 * `decide`: every row waits for this viewer; `hand`: every row is a line due by hand; else every row
 * waits for another person. A row names its kind only in a list of every kind.
 */
function WaitingGroup({ items, decide, hand = false, looks, keyHint = false, id, limit, everyKind }: { items: readonly WaitingItem[]; decide: boolean; hand?: boolean; looks?: ReadonlyMap<string, WaitingLook>; keyHint?: boolean; id: string; limit?: number; everyKind: boolean }) {
  const title = hand ? HAND_TITLE : waitingWords(decide);
  // The drawer a row opens moves through this group alone: the kinds it shows, and whose they are to
  // decide.
  const scope: ReviewScope = { kinds: everyKind ? [] : items.map((item) => item.kind), decide };
  return (
    <section className="growth-waiting" aria-label={title} id={id}>
      <WaitingQueue
        label={title}
        head={{
          title,
          actions:
            keyHint && items.length ? (
              <span className="growth-key-hint" aria-hidden="true">
                <kbd className="fx-kbd">J</kbd>
                <kbd className="fx-kbd">K</kbd> move <kbd className="fx-kbd">Enter</kbd> review
              </span>
            ) : undefined,
        }}
        limit={limit}
        pageKeys={keyHint}
        goLabel={hand ? "Open" : undefined}
        items={items.map((item) => {
          const look = looks?.get(askKey(item));
          const detail = item.kind === "post" && item.detail ? lineBeyondName(item.detail, item.title) || item.detail : item.detail;
          const line = item.kind === "campaign" && look?.subject ? `“${look.subject}”${look.preheader ? `: ${look.preheader}` : ""}` : (item.kind === "post" || item.kind === "reply") && detail ? `“${detail}”` : detail;
          const many = item.kind === "campaign" ? reach(item.where) : null;
          const handNet = item.byHand && !look?.networks?.length ? networkNamed(item.where) : null;
          const nets = handNet ? [handNet] : ((look?.networks ?? []).filter((n) => n !== "email") as Channel[]);
          const service = item.byHand && !nets.length && !look?.picture ? serviceNamed(item.where) : null;
          const lead = look?.picture ? "picture" : nets.length ? "networks" : service ? "service" : "face";
          // A journey's trigger is read whole: cut mid-sentence it says something else.
          const whole = item.kind === "journey" && line ? <span className="growth-line-whole">{line}</span> : line;
          return {
            id: askKey(item),
            // A line due by hand opens on its post's page, where its person copies it and marks it posted.
            href: item.byHand || item.onPage ? item.href : reviewHref(item, scope),
            title: item.title,
            line: whole || undefined,
            thumb:
              lead === "picture" ? <PhotoThumb src={look!.picture!} /> : service ? (
                <span className="growth-thumb-nets" aria-hidden="true"><ServiceMark service={service} size={24} /></span>
              ) : lead === "networks" ? (
                <span className="growth-thumb-nets" aria-hidden="true"><NetworkMarks channels={nets} size="lg" /></span>
              ) : (
                <AskerFace item={item} size="lg" />
              ),
            meta: (
              <>
                {everyKind && !item.byHand ? <span className="growth-meta-part growth-meta-kind">{KIND_WORDS[item.kind]}</span> : null}
                <span className="growth-meta-part">
                  {item.heldBy || item.byHand ? item.asks : asked(item.asks)}
                  {item.askedFor ? <When at={item.askedFor} /> : null}
                </span>
                {many ? <span className="growth-meta-part">{many}</span> : null}
                {nets.length && lead !== "networks" ? (
                  <span className="growth-meta-part">
                    <NetworkMarks channels={nets} size="sm" />
                  </span>
                ) : null}
                <span className="growth-meta-part growth-meta-who">
                  {/* A line to post by hand has nobody who asked and no rule that holds it: its time stands alone. */}
                  {lead !== "face" && !item.byHand ? <AskerFace item={item} size="xs" /> : null}
                  {item.byHand ? (
                    <span>Due <LocalTime at={item.askedAt} format="relative" /></span>
                  ) : item.heldBy ? (
                    <>
                      <b>{named(item.heldBy)}</b> <span>Held <LocalTime at={item.askedAt} format="relative" /></span>
                    </>
                  ) : (
                    <>
                      <b>{item.askedBy?.name ?? "An agent"}</b> <span>Asked <LocalTime at={item.askedAt} format="relative" /></span>
                    </>
                  )}
                </span>
              </>
            ),
          };
        })}
      />
    </section>
  );
}
