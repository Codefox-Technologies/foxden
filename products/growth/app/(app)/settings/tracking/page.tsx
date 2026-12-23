import type { Metadata } from "next";
import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { CopyButton } from "@/packages/brand/react/copy";
import { Alert } from "@/packages/brand/react/Notice";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { InLink } from "@/components/results/revenue/InLink";
import { TrackingAsk } from "@/components/results/revenue/TrackingAsk";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { cardDocument, cardLook } from "@/lib/revenue/card";
import { REGION_NAMES, RULE_REGIONS } from "@/lib/revenue/regions";
import { askerOf, cardWords, getRevenueSettings, privacyWords, ruleChangeWords, RULES_SEND_BACK_MAX, rulesAskFingerprint, shownCardWords } from "@/lib/revenue/rules";
import { listTrackedSites } from "@/lib/revenue/sites";
import { CARD_WORD_LABELS, CARD_WORD_LIMITS, FIXED_RULES, MODE_WORDS, ONE_LINE, RULE_WORDS, UNKNOWN_RULE_WORDS, DEFAULT_KNOWN_LINE, GPC_WORDS, KNOWN_LINE_LABEL, KNOWN_LINE_MAX, KNOWN_NEEDS_YES_LABEL, KNOWN_NEEDS_YES_LINE, PRIVACY_ADVICE, PRIVACY_TWO, type CardWords } from "@/lib/revenue/words";
import { companyBrand } from "@/lib/settings/workspace";
import "@/components/results/revenue/revenue.css";
import { settingsPage } from "@/lib/settings/pages";
import { answerRulesAskAction, saveRulesInputAction } from "./actions";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { HOLD_WHO, waitingWords } from "@/lib/outward/words";
import { StateMark } from "@/components/moments/StateMark";
import { ResultsRulesSection } from "./ResultsRules";
import { WebAddresses } from "./WebAddresses";
import { CardWord, RegionRule, RuleSwitch } from "./TrackingForms";
import { HEAD } from "@/lib/brand/head";

export const metadata: Metadata = { title: "Websites" };
export const dynamic = "force-dynamic";

const MODE_TONE = { off: "neutral", count: "info", remember: "success" } as const;

export default async function SiteTrackingPage() {
  const user = await requirePageUser();
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const [sites, rules, brand, notice] = await Promise.all([listTrackedSites(db), getRevenueSettings(db), companyBrand(), privacyWords(db)]);
  const page = settingsPage("tracking");
  const card = cardWords(rules);
  const look = cardLook(brand?.accent ?? null, brand?.logoUrl ?? null);
  const waiting = sites.filter((s) => s.site.askedAt);
  const rulesAsk = rules.askedRules && rules.askedAt ? rules : null;
  const rulesAsker = rulesAsk ? await askerOf(db, rulesAsk.askedBy) : null;
  const wordRow = (field: keyof CardWords, kind: "text" | "textarea") =>
    manager ? (
      <CardWord field={field} label={CARD_WORD_LABELS[field]} value={card[field]} max={CARD_WORD_LIMITS[field]} kind={kind} save={saveRulesInputAction} />
    ) : (
      card[field]
    );
  return (
    <SettingsFrame user={user} current="tracking">
      {rulesAsk ? (
        <TrackingAsk
          asks="change the rules for asking"
          askedBy={rulesAsker}
          askedAt={rulesAsk.askedAt!}
          changes={Object.entries(rulesAsk.askedRules!).map(([k, v]) => ruleChangeWords(rules, k, v))}
          note={rulesAsk.askNote}
          release={manager ? { says: RELEASE_SAYS.trackingRules, release: { shape: "form", act: answerRulesAskAction.bind(null, true, rulesAskFingerprint(rulesAsk)), fields: {} }, sendBack: { shape: "form", act: answerRulesAskAction.bind(null, false, ""), fields: {} }, reasonMax: RULES_SEND_BACK_MAX, stays: "The rules stay as they are." } : null}
        />
      ) : null}
      {rules.sentBackNote && !rulesAsk ? (
        <Alert tone="warning" title="A change to the rules was sent back">
          {rules.sentBackNote}
        </Alert>
      ) : null}
      <SettingsSection id="sites" title="Your sites" description={page.blurb}>
        <div className="growth-stack">
          <p className="growth-muted growth-touch-links">
            {ONE_LINE} <InLink href="/sites">Add or open a website</InLink>
          </p>
          {sites.length === 0 ? (
            <EmptyState
              headingLevel={3}
              title="No site yet"
              hint={manager ? "Add your website on On your site, and its visits are counted." : `A person who can manage ${HEAD.name} adds your website on On your site.`}
              action={
                manager ? (
                  <NextLink className={buttonClass({ variant: "primary" })} href="/sites">
                    Go to On your site
                  </NextLink>
                ) : undefined
              }
            />
          ) : (
            <Table embedded caption="Your sites" stack>
              <THead>
                <Tr>
                  <Th>Site</Th>
                  <Th>Mode</Th>
                  <Th>Last heard</Th>
                </Tr>
              </THead>
              <TBody>
                {sites.map(({ site }) => (
                  <Tr key={site.id} href={`/settings/tracking/${site.id}`}>
                    <Td>
                      <IdentCell title={<InLink href={`/settings/tracking/${site.id}`}>{site.name}</InLink>} titleText={site.name} sub={site.hosts.join(", ")} />
                    </Td>
                    <Td label="Mode">
                      <span className="growth-actions">
                        <Chip size="sm" tone={MODE_TONE[site.mode]}>
                          {MODE_WORDS[site.mode].label}
                        </Chip>
                        {site.askedAt ? (
                          <StateMark state="waiting" label={waitingWords(manager)} />
                        ) : null}
                      </span>
                    </Td>
                    <Td label="Last heard">{site.lastHeardAt ? <LocalTime at={site.lastHeardAt.toISOString()} format="relative" /> : <span className="growth-muted">Nothing heard yet</span>}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
          {waiting.length ? <p className="growth-muted">{manager ? (waiting.length === 1 ? "One site has a change waiting for you: open it to decide." : `${waiting.length} sites have a change waiting for you: open each to decide.`) : `${waiting.length === 1 ? "One site has a change" : `${waiting.length} sites have a change`} waiting for a person. ${HOLD_WHO.managers}.`}</p> : null}
        </div>
      </SettingsSection>

      <SettingsSection id="asked-first" title="Who is asked first" description="By the visitor's own time zone, never their address.">
        <div className="growth-stack">
          {RULE_REGIONS.map((r) => {
            const value = r.id === "eu" ? rules.ruleEu : r.id === "uk" ? rules.ruleUk : rules.ruleElsewhere;
            return (
              <div key={r.id} className="growth-rv-rule">
                <div className="growth-stack-tight">
                  <strong>{r.label}</strong>
                  <span className="growth-muted">{RULE_WORDS[value].line}</span>
                </div>
                {manager ? <RegionRule name={`rule_${r.id}`} label={r.label} value={value} save={saveRulesInputAction} readOnly={false} /> : <Chip size="sm">{RULE_WORDS[value].label}</Chip>}
              </div>
            );
          })}
          <div className="growth-rv-rule">
            <div className="growth-stack-tight">
              <strong>{REGION_NAMES.unknown}</strong>
              <span className="growth-muted">{UNKNOWN_RULE_WORDS[rules.ruleUnknown].line}</span>
            </div>
            {manager ? (
              <RegionRule
                name="rule_unknown"
                label={REGION_NAMES.unknown}
                value={rules.ruleUnknown}
                save={saveRulesInputAction}
                readOnly={false}
                options={(["elsewhere", "ask"] as const).map((v) => ({ value: v, label: UNKNOWN_RULE_WORDS[v].label }))}
              />
            ) : (
              <Chip size="sm">{UNKNOWN_RULE_WORDS[rules.ruleUnknown].label}</Chip>
            )}
          </div>
          <RuleSwitch name="honour_gpc" label={GPC_WORDS.label} description={GPC_WORDS.description} checked={rules.honourGpc} save={saveRulesInputAction} readOnly={!manager} />
          <p className="growth-measure growth-muted">{FIXED_RULES}</p>
        </div>
      </SettingsSection>

      <SettingsSection id="card" title="What visitors read" description="The card at the foot of your site, in your company's colour and logo. A visitor is asked one question at most.">
        <div className="growth-stack">
          <div className="growth-columns">
            <figure className="growth-rv-card">
              <figcaption className="growth-muted">Asked to count: a region asked first, on a site that counts</figcaption>
              <PreviewFrame title="The count question as a visitor sees it" scale={0.8} height={240} html={cardDocument(card, "count", look, rules.privacyUrl)} />
            </figure>
            <figure className="growth-rv-card">
              <figcaption className="growth-muted">Told: a region told, on a site that remembers</figcaption>
              <PreviewFrame title="The notice as a visitor sees it" scale={0.8} height={240} html={cardDocument(shownCardWords(rules), "notice", look, rules.privacyUrl)} />
            </figure>
            <figure className="growth-rv-card">
              <figcaption className="growth-muted">Asked to remember: a region asked first, or a site that remembers only after a yes</figcaption>
              <PreviewFrame title="The remember question as a visitor sees it" scale={0.8} height={240} html={cardDocument(shownCardWords(rules), "remember", look, rules.privacyUrl)} />
            </figure>
          </div>
          <MoreAbout title={manager ? "Change the card's words" : "The card's words, one by one"}>
            <Facts
              columns={1}
              items={[
                { label: CARD_WORD_LABELS.countTitle, value: wordRow("countTitle", "text") },
                { label: CARD_WORD_LABELS.countBody, value: wordRow("countBody", "textarea") },
                { label: CARD_WORD_LABELS.yesCount, value: wordRow("yesCount", "text") },
                { label: CARD_WORD_LABELS.rememberTitle, value: wordRow("rememberTitle", "text") },
                { label: CARD_WORD_LABELS.rememberBody, value: wordRow("rememberBody", "textarea") },
                { label: CARD_WORD_LABELS.yesRemember, value: wordRow("yesRemember", "text") },
                { label: CARD_WORD_LABELS.noticeTitle, value: wordRow("noticeTitle", "text") },
                { label: CARD_WORD_LABELS.noticeBody, value: wordRow("noticeBody", "textarea") },
                { label: CARD_WORD_LABELS.yesNotice, value: wordRow("yesNotice", "text") },
                { label: CARD_WORD_LABELS.noLabel, value: wordRow("noLabel", "text") },
                {
                  label: "Your privacy notice",
                  value: manager ? (
                    <CardWord field="privacy_url" label="Your privacy notice's address" value={rules.privacyUrl ?? ""} max={2000} kind="text" save={saveRulesInputAction} />
                  ) : (
                    (rules.privacyUrl ?? "Not set")
                  ),
                },
              ]}
            />
          </MoreAbout>
          <MoreAbout title="Words on visits for your privacy notice">
            <div className="growth-stack">
              {notice.paragraphs.map((p) => (
                <p key={p}>{p}</p>
              ))}
              <CopyButton value={notice.text} label="Copy the words" />
            </div>
          </MoreAbout>
          <p className="growth-muted">{PRIVACY_TWO}</p>
          {rules.privacyUrl ? null : <p className="growth-muted">{PRIVACY_ADVICE}</p>}
        </div>
      </SettingsSection>

      <SettingsSection id="more-rules" title="More rules" description="The defaults suit most companies. Turn one on or off where your own rules ask for it.">
        <MoreAbout title="Email links, ad click ids and named answers">
          <div className="growth-stack">
            <RuleSwitch name="join_from_email" label="Join visitors from your emails" description="Sites that remember: a remembered browser's visits join the person who clicked." checked={rules.joinFromEmail} save={saveRulesInputAction} readOnly={!manager} />
            <RuleSwitch name="tag_email_links" label="Add campaign tags to links to your sites" description="Added as the link is clicked, so the email you released does not change." checked={rules.tagEmailLinks} save={saveRulesInputAction} readOnly={!manager} />
            <RuleSwitch name="keep_click_ids" label="Keep ad click ids, 90 days" description="Kept to measure your ads once conversions are connected; nothing reads them before. For a remembered browser that sends no Global Privacy Control, while an ad account is connected; never for a person who said no to ads, and only beside a yes while Settings, Privacy keeps click ids only for people who said yes. Each site can read them only after a yes." checked={rules.keepClickIds} save={saveRulesInputAction} readOnly={!manager} />
            <RuleSwitch name="known_needs_yes" label={KNOWN_NEEDS_YES_LABEL} description={KNOWN_NEEDS_YES_LINE} checked={rules.knownNeedsYes} save={saveRulesInputAction} readOnly={!manager} />
            {rules.knownNeedsYes ? (
              <Facts
                columns={1}
                items={[
                  {
                    label: KNOWN_LINE_LABEL,
                    value: manager ? <CardWord field="known_line" label={KNOWN_LINE_LABEL} value={rules.knownLine ?? DEFAULT_KNOWN_LINE} max={KNOWN_LINE_MAX} kind="textarea" save={saveRulesInputAction} /> : (rules.knownLine ?? DEFAULT_KNOWN_LINE),
                  },
                ]}
              />
            ) : null}
          </div>
        </MoreAbout>
      </SettingsSection>

      {manager ? <WebAddresses /> : null}
      {manager ? <ResultsRulesSection user={user} /> : null}
    </SettingsFrame>
  );
}
