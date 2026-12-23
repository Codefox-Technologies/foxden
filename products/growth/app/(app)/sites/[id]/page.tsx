import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { Accordion } from "@/packages/brand/react/Navigation";
import { SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { SiteHead } from "@/components/sites/SiteHead";
import { PopupEditor, type PopupPieceOption } from "@/components/sites/PopupEditor";
import { SitePieces, type PieceOption } from "@/components/sites/SitePieces";
import { HeldSiteChange, SiteSwitchedOff } from "@/components/sites/SiteWaiting";
import { CountVisits } from "@/components/sites/CountVisits";
import { InLink } from "@/components/results/revenue/InLink";
import { SiteWhere } from "@/components/sites/SiteWhere";
import { SiteWalls } from "@/components/sites/SiteWalls";
import { listTestimonials, testimonialUse } from "@/lib/feedback/testimonials";
import { wallPlaceholder, wallsOf } from "@/lib/sites/walls";
import { SurveysOn } from "@/components/feedback/SurveysOn";
import { liveSiteSurveys } from "@/lib/feedback/surveys";

import { figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { forms, guides } from "@/lib/db/schema";
import { libraryImage, listImages } from "@/lib/design/images";
import { MODE_WORDS } from "@/lib/revenue/words";
import { siteCounting } from "@/lib/sites/counting";
import { siteConfig } from "@/lib/sites/config";
import { LOADER_PATH, placeholder, snippet } from "@/lib/sites/loader";
import { popupFingerprint, popupOf } from "@/lib/sites/popup";
import { openSiteChange, releaseNames, SEND_BACK_MAX, siteChangeFingerprint, siteReleaseRows } from "@/lib/sites/held-changes";
import { SITE_RESULT_DAYS, siteResults } from "@/lib/sites/results";
import { getSite, seenFrom, siteState, trackingPrivacyUrl } from "@/lib/sites/sites";
import { siteAskFingerprint } from "@/lib/sites/switched-off";
import { SITE_COPY, SITE_COUNTING, SITE_POPUP_COPY } from "@/lib/sites/words";
import { asker } from "@/lib/outward/asker";
import {
  answerSiteAskAction,
  archiveSiteAction,
  countSiteVisitsAction,
  releaseSiteChangeAction,
  restoreSiteAction,
  saveSiteAction,
  sendBackSiteChangeAction,
  setSitePopupAction,
  turnOffSiteAction,
  turnOffSitePopupAction,
  turnOffSiteSurveyAction,
  turnOnSiteAction,
  turnOnSitePopupAction,
} from "../actions";

export const metadata: Metadata = { title: "Site" };
export const dynamic = "force-dynamic";

export default async function SitePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const daysAsked = Number(textParam((await searchParams).days));
  const days = (SITE_RESULT_DAYS as readonly number[]).includes(daysAsked) ? daysAsked : 30;
  const db = getDb();
  const site = await getSite(db, id);
  if (!site) notFound();
  const [held, liveForms, liveGuides, results, imageRows, previewConfig, agreed, counting, trackingPrivacy] = await Promise.all([
    openSiteChange(db, site.id),
    db.select({ id: forms.id, name: forms.name, key: forms.publicKey }).from(forms).where(and(eq(forms.kind, "growth"), isNull(forms.archivedAt), isNull(forms.switchedOffAt))),
    db.select({ id: guides.id, name: guides.name, key: guides.publicKey }).from(guides).where(and(isNull(guides.archivedAt), isNull(guides.switchedOffAt))),
    siteResults(db, site, days),
    listImages(db),
    siteConfig(db, site, site.origins[0]!, undefined, undefined, { preview: true }),
    listTestimonials(db, { filter: "agreed", limit: 200 }),
    siteCounting(db, site),
    trackingPrivacyUrl(db),
  ]);
  // The same line counts visits too, on an address a tracked site that is on holds.
  const tracked = counting.tracked.some((t) => t.mode !== "off");
  const surveysOn = await liveSiteSurveys(db, site.id);
  // Only the agreed testimonials a wall may show now, featured first.
  const quotes = agreed.rows
    .flatMap((t) => (testimonialUse(t).ok ? [{ id: t.id, name: t.shownAs, words: t.text, featured: t.featured }] : []))
    .sort((a, b) => Number(b.featured) - Number(a.featured))
    .map(({ featured: _f, ...q }) => q);
  const walls = wallsOf(site.walls);
  // The site's own privacy notice, else Site tracking's.
  const privacyNow = site.privacyUrl || trackingPrivacy || "";
  const manage = canManage(user);
  const person = user.kind !== "agent";
  const state = siteState(site);
  const archived = site.archivedAt !== null;
  const base = env().BASE_URL.replace(/\/+$/, "");
  const growthOrigin = new URL(base).origin;

  // The live ones, and any it lists that are no longer live (so a person can take them off).
  const listed = [...site.formIds.map((x) => `form:${x}`), ...site.guideIds.map((x) => `guide:${x}`)];
  const stale = listed.filter((v) => !liveForms.some((f) => `form:${f.id}` === v) && !liveGuides.some((g) => `guide:${g.id}` === v));
  const staleRows = stale.length
    ? [
        ...(await db.select({ id: forms.id, name: forms.name, key: forms.publicKey }).from(forms).where(inArray(forms.id, stale.filter((v) => v.startsWith("form:")).map((v) => v.slice(5)).concat("")))).map((f) => ({ ...f, kind: "form" as const })),
        ...(await db.select({ id: guides.id, name: guides.name, key: guides.publicKey }).from(guides).where(inArray(guides.id, stale.filter((v) => v.startsWith("guide:")).map((v) => v.slice(6)).concat("")))).map((g) => ({ ...g, kind: "guide" as const })),
      ]
    : [];
  const options: PieceOption[] = [
    ...liveForms.map((f) => ({ value: `form:${f.id}`, label: f.name, kind: "form" as const, placeholder: placeholder("form", f.key) })),
    ...liveGuides.map((g) => ({ value: `guide:${g.id}`, label: g.name, kind: "guide" as const, placeholder: placeholder("guide", g.key) })),
    ...staleRows.map((p) => ({ value: `${p.kind}:${p.id}`, label: `${p.name} (no longer live)`, kind: p.kind, placeholder: placeholder(p.kind, p.key) })),
  ];

  let heldView = null;
  if (held) {
    // Each testimonial a wall names is shown as the public reads it.
    const names = await releaseNames(db, site, held.change as Record<string, unknown>);
    heldView = {
      askedBy: await asker(db, held.askedBy),
      askedAt: held.askedAt.toISOString(),
      note: held.askNote,
      // Every field the release is bound to: what changes, then the rest as it stands.
      parts: siteReleaseRows(site, held.change as Record<string, unknown>, names),
    };
  }
  const whereHeld = held ? held.fields.some((f) => f === "origins" || f === "privacyUrl") : false;

  const popupOptions: PopupPieceOption[] = [
    ...liveForms.filter((f) => site.formIds.includes(f.id)).map((f) => ({ value: `form:${f.id}`, label: f.name, kind: "form" as const, key: f.key })),
    ...liveGuides.filter((g) => site.guideIds.includes(g.id)).map((g) => ({ value: `guide:${g.id}`, label: g.name, kind: "guide" as const, key: g.key })),
  ];
  const { popup: _none, ...previewBase } = previewConfig;
  const popupAsked = held ? held.fields.includes("popupOn") : false;
  const popupCame = results.popupSignups + results.popupRequests;
  // A longer survey in Pampas is framed from the Pampas form's own address.
  const framed = (await db.execute(sql`
    SELECT DISTINCT s.pampas_address FROM site_surveys v JOIN surveys s ON s.id = v.survey_id
    WHERE v.site_id = ${site.id} AND v.archived_at IS NULL AND s.kind = 'pampas' AND s.pampas_address IS NOT NULL`)) as unknown as Array<{ pampas_address: string }>;
  const frameOrigins = [...new Set(framed.flatMap((f) => (URL.canParse(f.pampas_address) ? [new URL(f.pampas_address).origin] : [])))];
  const csp = `script-src ${growthOrigin};\nconnect-src ${growthOrigin};\nimg-src ${growthOrigin};${frameOrigins.length ? `\nframe-src ${frameOrigins.join(" ")};` : ""}`;
  const here = `/sites/${site.id}`;
  const siteSeen = seenFrom(site).reduce<Date | null>((m, x) => (x.at && (!m || x.at > m) ? x.at : m), null);

  return (
    <>
      <SiteHead
        name={site.name}
        state={state}
        manage={manage && person}
        asked={site.askedAt !== null}
        turnOn={turnOnSiteAction.bind(null, site.id, siteAskFingerprint(site))}
        turnOff={turnOffSiteAction.bind(null, site.id)}
        archive={archiveSiteAction.bind(null, site.id)}
        restore={restoreSiteAction.bind(null, site.id)}
      />
      <div className="growth-body growth-stack growth-site-page">
        {site.switchedOffAt && site.askedAt && !archived ? (
          <SiteSwitchedOff
            ask={{ askedBy: await asker(db, site.askedBy), askedAt: site.askedAt.toISOString(), note: site.askNote }}
            manage={manage}
            decide={person}
            turnOn={turnOnSiteAction.bind(null, site.id, siteAskFingerprint(site))}
            sendBack={answerSiteAskAction.bind(null, site.id, siteAskFingerprint(site))}
            reasonMax={SEND_BACK_MAX}
          />
        ) : null}
        {held && heldView ? (
          <HeldSiteChange
            change={heldView}
            decide={person}
            mayRelease={!whereHeld || manage}
            popupOn={held.fields.includes("popupOn")}
            release={releaseSiteChangeAction.bind(null, site.id, held.id, siteChangeFingerprint(held, site))}
            sendBack={sendBackSiteChangeAction.bind(null, site.id, held.id)}
            reasonMax={SEND_BACK_MAX}
          />
        ) : null}

        <section className="growth-stack growth-site-results" aria-labelledby="growth-site-results">
          <SectionHead
            id="growth-site-results"
            title="Results"
            actions={<SegmentedLinks label="Over the last" size="sm" value={String(days)} href={(v) => hrefWith(here, { days: v === "30" ? undefined : v })} options={SITE_RESULT_DAYS.map((d) => ({ value: String(d), label: `${d} days` }))} />}
          />
          <p className="growth-page-results-line">
            {results.drawn ? (
              <>
                In the last {days} days your website drew its forms and guides <b>{figure(results.drawn)}</b> {results.drawn === 1 ? "time" : "times"}{results.pieces.length ? "." : <>: <b>{figure(results.signups)}</b> {results.signups === 1 ? "sign-up" : "sign-ups"} and <b>{figure(results.requests)}</b> guide {results.requests === 1 ? "request" : "requests"} came through.</>}
              </>
            ) : (
              <>Nothing drawn in the last {days} days.</>
            )}
          </p>
          {results.pieces.length ? (
            <Table caption="Each form and guide, the last days" stack="line" className="growth-lined" layout="fixed" embedded>
              <THead>
                <Tr>
                  <Th>Form or guide</Th>
                  <Th width={130} align="end">Drawn</Th>
                  <Th width={170} align="end">Came through</Th>
                </Tr>
              </THead>
              <TBody>
                {results.pieces.map((p) => (
                  <Tr key={p.key}>
                    <Td>
                      <span className="growth-stack-tight">
                        <span>{p.name}</span>
                        <span className="growth-muted">{p.kind === "form" ? "Sign-up form" : "Guide"}</span>
                      </span>
                    </Td>
                    <Td label="Drawn" align="end" numeric>{figure(p.drawn)}</Td>
                    <Td align="end" numeric>{p.kind === "form" ? `${figure(p.came)} ${p.came === 1 ? "sign-up" : "sign-ups"}` : `${figure(p.came)} ${p.came === 1 ? "request" : "requests"}`}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : null}
          {results.shown ? (
            <div className="growth-site-popup-results">
              <p className="growth-page-results-line">
                The pop-up was shown <b>{figure(results.shown)}</b> {results.shown === 1 ? "time" : "times"} and closed <b>{figure(results.closed)}</b>. It brought <b>{figure(results.popupSignups)}</b> {results.popupSignups === 1 ? "sign-up" : "sign-ups"} and <b>{figure(results.popupRequests)}</b> guide {results.popupRequests === 1 ? "request" : "requests"}, counted in the table with the rest.
              </p>
              <FluidBarList
                rows={[
                  { label: "Pop-up shown", value: results.shown, valueLabel: figure(results.shown) },
                  { label: "Signed up or asked for the guide", meta: `${Math.round((popupCame / results.shown) * 100)}% of the times it was shown`, value: popupCame, valueLabel: figure(popupCame) },
                ]}
              />
            </div>
          ) : null}
          <MoreAbout title="What these figures count">
            <p className="growth-muted growth-site-note">
              Counted in UTC days. {tracked ? SITE_COPY.resultsTracked : SITE_COPY.results} {results.shown || site.popupOn ? (tracked ? SITE_POPUP_COPY.resultsTracked : SITE_POPUP_COPY.results) : null}
            </p>
          </MoreAbout>
        </section>

        <section aria-label="Set up" className="growth-site-setup-band">
          <Accordion
            flush
            className="growth-site-setup"
            defaultValue={siteSeen ? [] : ["setup"]}
            items={[
              {
                value: "setup",
                title: "Set up on your website",
                meta: siteSeen ? (
                  <span>
                    Done, seen <LocalTime at={siteSeen} format="relative" />
                  </span>
                ) : (
                  "Done once: nothing shows until the site is on"
                ),
                content: (
                  <ol className="growth-site-steps">
                    <li>
                      <div className="growth-site-step">
                        <h3>Paste this line before &lt;/body&gt; on every page</h3>
                        <CodeBlock label="The site's line" language="html" code={snippet(base, site.publicKey)} wrap />
                        <p className="growth-muted">{tracked ? SITE_COPY.keepsTracked : SITE_COPY.keeps}</p>
                      </div>
                    </li>
                    <li>
                      <div className="growth-site-step">
                        <h3>Put a placeholder where each form or guide should appear</h3>
                        <p className="growth-muted">Each one under What it shows has its own line. It keeps its room while the page loads, and shows nothing if the site is switched off.</p>
                      </div>
                    </li>
                    <li>
                      <div className="growth-site-step">
                        <h3>If your website sends a Content-Security-Policy, add these</h3>
                        <CodeBlock label="Content-Security-Policy" code={csp} wrap />
                        <p className="growth-muted">While a burst of sign-ups turns a captcha on, its provider&apos;s address is needed too.</p>
                        {frameOrigins.length ? <p className="growth-muted">A longer survey opens in a frame on your pages: in Forms, the form&apos;s allowed embed addresses must list this site&apos;s addresses too.</p> : null}
                      </div>
                    </li>
                    <li>
                      <div className="growth-site-step">
                        <h3>Seen from your site</h3>
                        <ul className="growth-site-seen" aria-label="When each address last asked for what to show">
                          {seenFrom(site).map((s) => (
                            <li key={s.origin}>
                              <span className="fx-code">{s.origin}</span>
                              {s.at ? (
                                <span>
                                  Seen <LocalTime at={s.at} format="relative" />
                                </span>
                              ) : (
                                <span className="growth-muted">{SITE_COPY.notSeen}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </li>
                  </ol>
                ),
              },
            ]}
          />
        </section>

        <section id="shows" className="growth-stack" aria-labelledby="growth-site-shows">
          <SectionHead id="growth-site-shows" title="What it shows" aside="Each form and guide where its placeholder is." />
            <SitePieces options={options} initial={listed} save={saveSiteAction.bind(null, site.id)} canShow={privacyNow !== "" || !site.needsPrivacyNotice} advise={privacyNow === ""} readOnly={archived} />
        </section>

        <section id="walls" className="growth-stack" aria-labelledby="growth-site-walls">
          <SectionHead id="growth-site-walls" title="Testimonial walls" aside="Customers' agreed words, each wall where its placeholder is." />
            <SiteWalls walls={walls} quotes={quotes} placeholders={Object.fromEntries(walls.map((w) => [w.key, wallPlaceholder(w.key)]))} save={saveSiteAction.bind(null, site.id)} readOnly={archived} />
        </section>

        <PopupEditor
          popup={popupOf(site.popup)}
          on={site.popupOn}
          waiting={popupAsked}
          options={popupOptions}
          base={previewBase}
          images={imageRows.map(libraryImage)}
          loader={LOADER_PATH}
          siteHost={new URL(site.origins[0]!).hostname}
          scriptHost={new URL(base).hostname}
          company={previewConfig.company.name}
          tracked={tracked}
          readOnly={archived}
          save={setSitePopupAction.bind(null, site.id)}
          turnOn={turnOnSitePopupAction.bind(null, site.id, popupFingerprint(site))}
          turnOff={turnOffSitePopupAction.bind(null, site.id)}
        />

        <SurveysOn items={surveysOn} line="Your website asks these. No new survey is made here." turnOff={turnOffSiteSurveyAction} />

        <section className="growth-stack" aria-labelledby="growth-site-where">
          <SectionHead id="growth-site-where" title="Addresses and privacy" aside="A copy of the line on any other address draws nothing." />
            <SiteWhere origins={site.origins} privacy={site.privacyUrl} trackingPrivacy={trackingPrivacy} needsPrivacy={site.needsPrivacyNotice} save={saveSiteAction.bind(null, site.id)} manage={manage} readOnly={archived} />
        </section>

        <section id="counting" className="growth-stack" aria-labelledby="growth-site-counting">
          <SectionHead id="growth-site-counting" title="Counting visits" aside="Through the same line, on this site's addresses." />
          {counting.tracked.map((t) => (
            <p key={t.id}>
              {`${MODE_WORDS[t.mode].label}. ${MODE_WORDS[t.mode].line} `}
              {t.lastHeardAt ? (
                <span className="growth-muted">
                  Last heard <LocalTime at={t.lastHeardAt} format="relative" />.{" "}
                </span>
              ) : null}
              <InLink href={`/settings/tracking/${t.id}`}>What is counted</InLink>
            </p>
          ))}
          {counting.uncounted.length ? (
            <div className="growth-actions">
              <span className="growth-muted">{counting.tracked.length ? SITE_COUNTING.missing(counting.uncounted) : SITE_COUNTING.none}</span>
              {manage && person && !archived ? <CountVisits label={counting.tracked.length ? SITE_COUNTING.addMissing : SITE_COUNTING.add} count={countSiteVisitsAction.bind(null, site.id)} /> : null}
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}
