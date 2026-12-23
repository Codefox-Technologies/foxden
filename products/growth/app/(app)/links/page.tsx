import type { Metadata } from "next";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Icon } from "@/packages/brand/react/icons";
import { buttonClass } from "@/packages/brand/react/controls";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { ListFilters } from "../campaigns/ListFilters";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { waitingLooks } from "@/lib/home/brief";
import { NewShortLink } from "@/components/pages/LinkForms";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { waitingForPeople } from "@/lib/outward/registry";
import { linkAddressChoices, linkClicks, linkTagsInUse, listShortLinks, madeCode } from "@/lib/pages/links";
import { listPages } from "@/lib/pages/pages";
import { LINKS_EMPTY } from "@/lib/pages/words";
import { createShortLinkAction, turnOffShortLinkAction, turnOnShortLinkAction } from "./actions";
import { createShortLinkInPlanAction } from "@/app/(app)/plans/in-plan-actions";
import { LinkRowActions } from "@/components/pages/LinkQr";
import { qrAddress } from "@/lib/links/qr-modules";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import { linkStateMark } from "@/components/pages/states";
import "@/components/audience/audience.css";

export const metadata: Metadata = { title: "Short links" };
export const dynamic = "force-dynamic";

const SHOW = { live: "live", waiting: "waiting", off: "off", ended: "ended" } as const;
const STATE_WORDS = { live: "Live", waiting: "Waiting", off: "Off", ended: "Ended" } as const;

/**
 * Short links: each one's short address to copy, where it goes, its tags, its state and its clicks in the last 7 days,
 * filtered by state and tag and searched by name or code (`?show=`, `?tag=`, `?q=`). Each row's menu
 * copies it, turns it on or off and has its QR code. New short link makes one, live at once. What a tool asked to turn on waits at the top. Reached from Pages.
 */
export default async function ShortLinksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const show = textParam(query.show);
  // Opened from a plan (`?plan=`): the link it makes is added to that plan.
  const plan = textParam(query.plan);
  const state = show && show in SHOW ? SHOW[show as keyof typeof SHOW] : undefined;
  const tag = textParam(query.tag)?.trim() || undefined;
  const q = textParam(query.q)?.trim() || "";
  const db = getDb();
  const [links, waiting, pageViews, choices, tagsInUse] = await Promise.all([listShortLinks(db, { state, tag, query: q }), waitingForPeople(db, user, "short_link"), listPages(db), linkAddressChoices(db), linkTagsInUse(db)]);
  // Each row as Home draws it: the thing's picture, its words, its networks.
  const looks = await waitingLooks(db, waiting);
  const clicks = await linkClicks(db, links.map((l) => l.link.id));
  const pages = pageViews.map((v) => ({ id: v.page.id, name: v.page.name, live: Boolean(v.live) }));
  const filtered = Boolean(state || tag || q);
  const nothingAtAll = links.length === 0 && !filtered;
  // A list's create button is the filled one (the UI pass): a waiting link is decided in its row's drawer.
  const make = (label?: string) => <NewShortLink openNow={Boolean(plan)} action={plan ? createShortLinkInPlanAction.bind(null, plan) : createShortLinkAction} pages={pages} code={madeCode()} addresses={choices.addresses} domainId={choices.defaultId} label={label} primary tagsInUse={tagsInUse} />;
  const where = (l: (typeof links)[number]) => (l.page ? `The page ${l.page.name}${l.page.live ? "" : " (not live)"}` : l.goesTo ? `${new URL(l.goesTo).host}${new URL(l.goesTo).pathname === "/" ? "" : new URL(l.goesTo).pathname}` : "");
  return (
    <>
      <PageHead
        title="Short links"
        description="Short addresses that count each click, with a QR code for print."
        actions={nothingAtAll ? null : make()}
      />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        {nothingAtAll ? (
          <EmptyState
            headingLevel={2}
            title={LINKS_EMPTY.title}
            hint={LINKS_EMPTY.hint}
            action={make(LINKS_EMPTY.action)}
          />
        ) : (
          <Table
            caption="Short links"
            stack="line"
            layout="fixed"
            className="growth-link-table growth-lines"
            toolbar={
              <ToolbarBand label="Which links">
                <ListFilters
                  facets={[
                    { name: "show", label: "State", options: Object.entries(STATE_WORDS).map(([value, label]) => ({ value, label })) },
                    ...(tagsInUse.length ? [{ name: "tag", label: "Tag", options: tagsInUse.map((t) => ({ value: t, label: t })) }] : []),
                  ]}
                  values={{ show: state ?? "", tag: tag ?? "" }}
                  matching={links.length === 1 ? "1 link" : `${links.length.toLocaleString("en-GB")} links`}
                  search={{ q, label: "Search short links", placeholder: "Name or code" }}
                />
              </ToolbarBand>
            }
          >
            {links.length === 0 ? (
              <TBody>
                <Tr>
                  <Td colSpan={8}>
                    <EmptyState headingLevel={2} filtered title="No links match" hint="Try another state, tag or word." action={<NextLink className={buttonClass({ variant: "secondary" })} href="/links">Clear the filters</NextLink>} />
                  </Td>
                </Tr>
              </TBody>
            ) : (
              <>
                <THead>
                  <Tr>
                    <Th>Name</Th>
                    {/* The name is what a person scans for, its short path and tags under it: it takes the room, the address
                        it goes to cuts first. Copy is in the row's menu, not a button on every row. */}
                    <Th width="26%">Goes to</Th>
                    <Th width={140}>State</Th>
                    <Th width={84} numeric>
                      Clicks, 7 days
                    </Th>
                    <Th width={52}>
                      <span className="fx-sr-only">Actions</span>
                    </Th>
                  </Tr>
                </THead>
                <TBody>
                  {links.map((l) => (
                    <Tr key={l.link.id}>
                      <Td>
                        <IdentCell
                          lead={<Icon name={l.hasPassword ? "lock" : "link-2"} />}
                          title={
                            <Link asChild>
                              <NextLink href={`/links/${l.link.id}`}>{l.link.name}</NextLink>
                            </Link>
                          }
                          titleText={l.link.name}
                          // The code, not the domain every row shares: the whole address is in its title.
                          sub={
                            <span className="growth-ellipsis" title={[l.shortAddress, ...l.link.tags].join(", ")}>
                              <span className="growth-link-code">{l.shortAddress.replace(/^https?:\/\/[^/]+/, "") || "/"}</span>
                              {l.link.tags.length ? `, ${l.link.tags.join(", ")}` : null}
                            </span>
                          }
                        />
                      </Td>
                      <Td label="Goes to">
                        <span className="growth-link-to" title={where(l)}>
                          {where(l)}
                        </span>
                      </Td>
                      <Td>
                        <span className="growth-nowrap">
                          <StateMark {...linkStateMark(l.link.state, l.ended, user.kind !== "agent", l.link)} />
                        </span>
                      </Td>
                      <Td label="Clicks, 7 days" numeric>
                        {(clicks.get(l.link.id) ?? 0).toLocaleString("en-GB")}
                      </Td>
                      <Td end>
                        <LinkRowActions
                          name={l.link.name}
                          shortAddress={l.shortAddress}
                          encodes={qrAddress(l.shortAddress)}
                          files={`/api/links/${l.link.id}/qr`}
                          live={l.link.state === "live"}
                          waiting={l.link.state === "waiting"}
                          turnOn={turnOnShortLinkAction.bind(null, l.link.id, l.fingerprint)}
                          turnOff={turnOffShortLinkAction.bind(null, l.link.id)}
                        />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </>
            )}
          </Table>
        )}
      </div>
    </>
  );
}
