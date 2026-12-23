import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { waitsWords } from "@/lib/outward/words";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { NetworkMarks } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { AD_CHANNEL } from "@/components/paid/marks";
import { conversionMark } from "@/components/paid/states";
import { SectionHead } from "@/packages/brand/react/Frame";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { AccountView } from "@/lib/paid/accounts";
import { conversionFunnel } from "@/lib/paid/conversion-events";
import type { ConversionView } from "@/lib/paid/conversions";
import "@/components/paid/paid.css";

/**
 * Conversions, on Ads under its audiences (DESIGN 3.3): what the company counts as a result, where each is told, and this month's story in one
 * line. A conversion that waits for a person is a row of the list, marked Waiting, its record holding the release card:
 * listed once, never again in a list above it (the UI pass).
 */
export async function Conversions({ user, conversions, accounts }: { user: User; conversions: readonly ConversionView[]; accounts: readonly AccountView[] }) {
  // A waiting conversion is a manager's to release: its row says whom it waits for.
  const decide = user.kind !== "agent" && canManage(user);
  const db = getDb();
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const funnels = new Map(await Promise.all(conversions.map(async (c) => [c.id, await conversionFunnel(db, c.id, month)] as const)));
  const newConversion = (
    <NextLink href="/ads?new=conversion" className={buttonClass({ variant: "secondary" })}>
      New conversion
    </NextLink>
  );
  const usable = accounts.filter((a) => a.uses.includes("conversions"));
  // The month in one sentence, as Audiences says its own: what was sent, and what waits for a person.
  const waiting = conversions.filter((c) => c.state === "waiting").length;
  const sentAll = [...funnels.values()].reduce((t, f) => t + f.sent, 0);
  const sentence: LinkSentencePart[] = [
    { href: "#conversions", count: sentAll, words: sentAll === 1 ? "conversion sent to the platforms this month" : "conversions sent to the platforms this month" },
    ...(waiting ? [", ", { href: "#conversions", count: waiting, words: waitsWords(waiting, decide) }] : []),
    ".",
  ];
  const sorted = [...conversions].sort((x, y) => Number(y.state === "waiting") - Number(x.state === "waiting"));
  return (
    <section className="growth-stack" aria-labelledby="ads-conversions">
      <SectionHead
        id="ads-conversions"
        title="Conversions"
        aside={conversions.length ? <LinkSentence as="span" size="body" parts={sentence} /> : "Tell your ad platforms which clicks became sign-ups and customers. They count them and learn from them."}
        actions={conversions.length ? newConversion : undefined}
      />
        {conversions.length === 0 ? (
          usable.length ? (
            <EmptyState headingLevel={3} title="No conversions yet" hint="A conversion tells the ad platforms that a click became a customer. Make one for your won deals and one for your sign-ups." action={newConversion} />
          ) : (
            <EmptyState
              headingLevel={3}
              title="No ad account for conversions yet"
              hint="Connect an ad account and use it for conversions to tell its platform about sign-ups and won deals."
            />
          )
        ) : (
          <Table id="conversions" caption="Conversions" className="growth-lines" stack="line" layout="fixed">
            <THead>
              <Tr>
                <Th>Conversion</Th>
                <Th width={110}>To</Th>
                <Th width={140} numeric>Sent this month</Th>
                <Th width={220} className="growth-ads-mid-hide">How they matched</Th>
                <Th width={150}>State</Th>
              </Tr>
            </THead>
            <TBody>
              {sorted.map((c) => {
                const mark = conversionMark(c.state, decide);
                const to = c.destinations.filter((d) => !d.removed);
                const f = funnels.get(c.id)!;
                return (
                  <Tr key={c.id} href={`/ads/conversions/${c.id}`} data-waiting={c.state === "waiting" || undefined}>
                    <Td className="growth-ads-name-fill">
                      <IdentCell
                        title={
                          <Link asChild>
                            <NextLink href={`/ads/conversions/${c.id}`}>{c.name}</NextLink>
                          </Link>
                        }
                        sub={`${c.sourceWords}, ${c.value.words.charAt(0).toLowerCase()}${c.value.words.slice(1)}`}
                      />
                    </Td>
                    <Td className="growth-phone-hide">{to.length ? <NetworkMarks channels={[...new Set(to.map((d) => AD_CHANNEL[d.platform]))]} size="md" /> : <span className="growth-muted">Nowhere yet</span>}</Td>
                    <Td numeric>
                      {/* One span, so on a phone the figure keeps its space before its word ("24 sent", "0 sent"). */}
                      <span className={f.happened ? undefined : "growth-muted"}>
                        {f.happened ? f.sent : 0}
                        <span className="growth-muted growth-phone-only">{"\u00a0"}sent</span>
                      </span>
                    </Td>
                    <Td className="growth-phone-hide growth-ads-mid-hide">
                      {f.happened ? (
                        <span className="growth-ads-cell">
                          <span>
                            {f.byClick} by ad click, {f.byAddress} by address
                          </span>
                          {f.notFromAd || f.notAllowed ? (
                            <span className="growth-muted">{[f.notFromAd ? `${f.notFromAd} with no ad click` : "", f.notAllowed ? `${f.notAllowed} not allowed` : ""].filter(Boolean).join(", ")}</span>
                          ) : null}
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      <StateMark state={mark.state} label={mark.label} />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
    </section>
  );
}
