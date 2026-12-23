import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { dayWords } from "@/lib/time/words";
import { buttonClass } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { ChangeLink, LinkSwitch, RemovePassword } from "@/components/pages/LinkForms";
import { PageDaysChart } from "@/components/pages/PageDaysChart";
import { LinkParts } from "@/components/pages/LinkParts";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { linkParts } from "@/lib/pages/link-parts";
import { RESULT_DAYS, resultDays } from "@/lib/pages/results";
import { QrCard } from "@/components/pages/LinkQr";
import { qrAddress } from "@/lib/links/qr-modules";
import { figure } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { getShortLink, LINK_LIMITS, linkAddressChoices, linkClicks, linkClicksByDay, linkTagsInUse } from "@/lib/pages/links";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { listPages } from "@/lib/pages/pages";
import { DOMAIN_COPY, DOMAIN_STATE_COPY, LINK_COUNTRY_WORDS, LINK_REFUSE } from "@/lib/pages/words";
import { saveLinkCountriesAction } from "@/components/analytics/actions";
import { CollectSwitch } from "@/components/analytics/site/CollectForms";
import { answerLinkAskAction, removeLinkPasswordAction, turnOffShortLinkAction, turnOnShortLinkAction, updateShortLinkAction } from "../actions";
import "@/components/pages/pages.css";
import "@/components/audience/audience.css";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import { linkStateMark } from "@/components/pages/states";

export const metadata: Metadata = { title: "Short link" };
export const dynamic = "force-dynamic";

export default async function ShortLinkRecord({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const days = resultDays(Number((await searchParams).days) || 30);
  const db = getDb();
  const view = await getShortLink(db, id);
  if (!view) notFound();
  const { link } = view;
  const [c7, c30, c90, byDay, pageViews, choices] = await Promise.all([
    linkClicks(db, [id], 7).then((m) => m.get(id) ?? 0),
    linkClicks(db, [id], 30).then((m) => m.get(id) ?? 0),
    linkClicks(db, [id], 90).then((m) => m.get(id) ?? 0),
    linkClicksByDay(db, id, days),
    listPages(db),
    linkAddressChoices(db),
  ]);
  const tagsInUse = await linkTagsInUse(db);
  const parts = await linkParts(db, id, days);
  const short = view.shortAddress;
  const bare = (a: string) => a.replace(/^https:\/\//, "");
  const pages = pageViews.map((v) => ({ id: v.page.id, name: v.page.name, live: Boolean(v.live) }));
  const day = (d: string) => dayWords(d, { axis: true });
  return (
    <>
      <PageHead composition="record"
          back={{ href: "/links", label: "Short links" }}
          title={link.name}
          state={<StateMark {...linkStateMark(link.state, view.ended, user.kind !== "agent", link)} />}
          description={
            link.state === "live" && view.ended && link.endsAt ? (
              <>
                Ended on <LocalTime at={link.endsAt.toISOString()} format="datetime" />: {view.afterEnd.goesTo ? `people are sent to ${view.afterEnd.page?.name ?? view.afterEnd.goesTo}.` : "people are told it has ended."}
              </>
            ) : link.state === "live" ? (
              "It sends people on now."
            ) : link.state === "waiting" ? (
              `It waits for ${user.kind !== "agent" ? "you" : "a person"} to turn it on.`
            ) : (
              "Off: anyone who opens it is told it is no longer available."
            )
          }
          actions={link.state === "waiting" ? undefined : <LinkSwitch live={link.state === "live"} name={link.name} run={link.state === "live" ? turnOffShortLinkAction.bind(null, id) : turnOnShortLinkAction.bind(null, id, view.fingerprint)} />}>
          <div className="growth-head-address"><CopyField value={short} label="The short address" action="Copy" buttonClassName={buttonClass({ variant: "secondary" })} /></div>
        </PageHead>
      <div className="growth-body">
        {link.state === "waiting" && link.askedAt ? (
          <ReleaseCard
            by={view.askedByName ? { name: view.askedByName, agent: view.askedByAgent } : null}
            at={link.askedAt}
            note={link.askNote}
            asks="turn this link on"
            release={
              user.kind !== "agent"
                ? {
                    says: RELEASE_SAYS.linkOn,
                    release: { shape: "form", act: answerLinkAskAction.bind(null, id, true, view.fingerprint), fields: {} },
                    failWords: "Not turned on",
                    sendBack: { shape: "form", act: answerLinkAskAction.bind(null, id, false, ""), fields: {} },
                    reasonMax: LINK_LIMITS.reason,
                    stays: "The link stays off.",
                  }
                : null
            }
          />
        ) : null}
        {link.state === "off" && link.sentBackNote ? (
          <Alert tone="warning" title="Sent back">
            {link.sentBackNote}
          </Alert>
        ) : null}
        {view.page && !view.page.live ? <Alert tone="info" title="Its page is not live">Nobody is sent anywhere until the page is published again.</Alert> : null}
        {view.passwordLockedToday ? (
          <Alert tone="warning" title="The password form is closed">
            Too many wrong passwords today: the form is closed until midnight UTC. Replace the password to open it now.
          </Alert>
        ) : null}
        {view.domain?.removed ? (
          <Alert tone="warning" title="Its address was removed">
            {LINK_REFUSE.addressRemoved}
          </Alert>
        ) : !view.addressReady && view.domain ? (
          <Alert tone="info" title="Its address is not ready yet">
            {`${view.domain.host} does not point here yet. Until it does, the link also works at ${bare(view.ownAddress)}.`}
          </Alert>
        ) : null}
        <section className="growth-stack">
          <SectionHead
            title="Clicks"
            aside={c90 > 0 ? (c7 === c90 ? `${figure(c90)} ${c90 === 1 ? "click" : "clicks"}, all in the last 7 days.` : `${figure(c7)} in the last 7 days, ${figure(c30)} in 30 and ${figure(c90)} in 90.`) : undefined}
            actions={<SegmentedLinks label="Period" size="sm" value={String(days)} href={(v) => `/links/${id}?days=${v}`} options={RESULT_DAYS.map((d) => ({ value: String(d), label: `${d} days` }))} />}
          />
          {byDay.some((d) => d.clicks > 0) ? <PageDaysChart label={`Clicks by day, the last ${days} days`} days={byDay.map((d) => day(d.day))} name="Clicks" values={byDay.map((d) => d.clicks)} /> : null}
          <LinkParts parts={parts} noCountries={link.noCountries} />
          <p className="growth-muted growth-small">{/* The switch under it says how the country is found; this line says only what is never kept. */}
            {link.noCountries ? "Nothing is kept about who clicked: no address, no browser, no country." : "Nothing is kept about who clicked: no address, no browser."}</p>
          <CollectSwitch
            name="no_countries"
            label={LINK_COUNTRY_WORDS.label}
            description={link.noCountries ? (link.state === "live" ? LINK_COUNTRY_WORDS.onLive : LINK_COUNTRY_WORDS.on) : LINK_COUNTRY_WORDS.off}
            checked={link.noCountries}
            save={saveLinkCountriesAction.bind(null, id)}
            readOnly={link.noCountries && link.state === "live"}
          />
        </section>
        <QrCard encodes={qrAddress(short)} label={`QR code for ${bare(short)}`} files={`/api/links/${id}/qr`} />
        <div className="growth-columns">
          <section className="growth-stack">
            <SectionHead title="Where it sends people" />
              <Facts
                items={[
                  { label: "Goes to", value: view.goesTo ? <span className="growth-break">{view.goesTo}</span> : "Nowhere now" },
                  ...(view.page
                    ? [
                        {
                          label: "The page",
                          value: (
                            <Link asChild>
                              <NextLink href={`/pages/${view.page.id}`}>{view.page.name}</NextLink>
                            </Link>
                          ),
                        },
                      ]
                    : []),
                  {
                    label: "Shown at",
                    value: view.domain
                      ? (() => {
                          const said = [
                            view.domain.serves === "links" ? null : `shared with ${DOMAIN_COPY.servesChip[view.domain.serves].replace(/^The /, "the ")}`,
                            view.domain.removed ? "removed" : view.domain.state !== "ready" ? DOMAIN_STATE_COPY[view.domain.state].label.toLowerCase() : null,
                          ].filter(Boolean);
                          return said.length ? `${view.domain.host} (${said.join(", ")})` : view.domain.host;
                        })()
                      : `${bare(view.ownAddress).split("/")[0]} (${HEAD.place}'s own)`,
                  },
                  { label: "Tags", value: link.tags.length ? link.tags.join(", ") : "None" },
                  { label: "Campaign tags", value: [link.utmSource, link.utmMedium, link.utmCampaign].filter(Boolean).join(", ") || "None" },
                  { label: "Ends", value: link.endsAt ? <LocalTime at={link.endsAt.toISOString()} format="datetime" /> : "Never" },
                  ...(link.endsAt ? [{ label: "After it ends", value: view.afterEnd.page ? `The page ${view.afterEnd.page.name}` : link.afterEndDestination ? <span className="growth-break">{link.afterEndDestination}</span> : "People are told it has ended" }] : []),
                  {
                    label: "Password",
                    value:
                      view.hasPassword && link.passwordSetAt ? (
                        <span className="growth-actions">
                          <span>
                            Set <LocalTime at={link.passwordSetAt.toISOString()} format="date" />
                            {view.passwordSetByName ? ` by ${view.passwordSetByName}` : ""}
                          </span>
                          <a className={buttonClass({ variant: "ghost", size: "sm" })} href="#change-it">
                            Replace
                          </a>
                          {link.state === "live" ? null : <RemovePassword name={link.name} run={removeLinkPasswordAction.bind(null, id)} />}
                        </span>
                      ) : (
                        "None"
                      ),
                  },
                  { label: "Made", value: <LocalTime at={link.createdAt.toISOString()} format="datetime" /> },
                ].filter((f) => f.value !== "None")}
              />
          </section>
          <section id="change-it" className="growth-stack">
            <SectionHead title="Change it" aside={link.state === "waiting" ? "A change to a link that waits sends the ask back." : undefined} />
              <ChangeLink
                action={updateShortLinkAction.bind(null, id)}
                name={link.name}
                pages={pages}
                addresses={choices.addresses}
                locked={link.state === "live" ? LINK_REFUSE.live : null}
                more={{
                  endsAt: link.endsAt?.toISOString() ?? "",
                  afterTo: link.afterEndPageId ? "page" : link.afterEndDestination ? "address" : "none",
                  afterPageId: link.afterEndPageId ?? "",
                  afterDestination: link.afterEndDestination ?? "",
                  password: view.hasPassword ? "A password is set" : null,
                  live: link.state === "live",
                  tags: link.tags,
                  tagsInUse,
                }}
                start={{ to: link.pageId ? "page" : "address", pageId: link.pageId ?? "", destination: link.destination ?? "", code: link.code, domainId: link.domainId && !view.domain?.removed ? link.domainId : "", utmSource: link.utmSource ?? "", utmMedium: link.utmMedium ?? "", utmCampaign: link.utmCampaign ?? "" }}
              />
          </section>
        </div>
      </div>
    </>
  );
}
