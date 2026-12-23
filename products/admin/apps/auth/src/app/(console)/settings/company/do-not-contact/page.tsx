import { CardFooter } from "@brand/react/Card";
import { Chip } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu } from "@brand/react/Filter";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Pagination } from "@brand/react/Navigation";
import { Alert } from "@brand/react/Notice";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { DO_NOT_CONTACT_PRODUCTS } from "@codefox/shared/contracts/do-not-contact.ts";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { SuiteHead } from "@brand/react/SuiteHead";
import { RefusedAddresses } from "@/components/refused-addresses";
import { Card, Disclosure } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { MEDIUM_WORDS, NOT_READ_WORDS, unlistedWords } from "@/lib/do-not-contact-words";
import { requireOwner } from "@/lib/session";
import { productName } from "@/lib/workspace-products";
import { MEDIA, mayStillGetMarketing, narrow, type ProductRead } from "@/modules/do-not-contact/gather";
import { doNotContactLook } from "@/modules/do-not-contact/service";
import { FindAddress } from "./find-address";

export const metadata = { title: "Do not contact" };
export const dynamic = "force-dynamic";

const PATH = "/settings/company/do-not-contact";
const PAGE = 25;

/**
 * It shows and decides nothing: each app obeys its own list, and an entry is changed there. Owners only, since
 * it is people's addresses, and an address is never in this page's URL.
 */
export default async function DoNotContactPage({ searchParams }: { searchParams: Promise<{ app?: string; kind?: string; show?: string; page?: string }> }) {
  await requireOwner();
  const params = await searchParams;
  const app = DO_NOT_CONTACT_PRODUCTS.find((id) => id === params.app);
  const medium = MEDIA.find((m) => m === params.kind);
  const differs = params.show === "differ";
  const { at, reads, addresses } = await doNotContactLook();
  const past = mayStillGetMarketing(reads, addresses);
  const showsPast = params.show === "past";
  const rows = narrow(showsPast ? (past ?? []) : addresses, { app, medium, differs });
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1));
  const from = (page - 1) * PAGE;
  const unread = reads.flatMap((read) => ("notRead" in read && read.notRead !== "not_installed" ? [productName(read.app)] : []));
  const cut = reads.flatMap((read) => ("answer" in read && read.answer.total > read.answer.entries.length ? [`the rest of ${productName(read.app)}`] : []));
  const filters = { app, kind: medium, show: differs ? "differ" : showsPast ? "past" : undefined };
  const pageHref = (n: number) => hrefWith(PATH, { ...filters, page: n > 1 ? String(n) : undefined });

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Do not contact" description="Everybody who said no to email or calls, in every app." back={{ href: "/settings/company", label: "Company" }} />

      <Alert tone="info" title="This page only shows">Each app still follows its own list. To change an entry, open the app that holds it.</Alert>
      {unread.length > 0 && <Alert tone="warning" title={`Not read: ${unread.join(", ")}`}>People may have said no there. This page can&rsquo;t show it.</Alert>}

      <SettingsGroup title="What was read">{reads.map(readRow)}</SettingsGroup>

      <FindAddress unread={[...unread, ...cut]} />

      <Card>
        {rows.length > 0 || app || medium || differs || showsPast ? (
          <RefusedAddresses
            caption="Everybody who said no, newest first"
            addresses={rows.slice(from, from + PAGE)}
            toolbar={
              <ToolbarBand label="Filter the list"><form method="get" className="contents">
                <FilterMenu
                  size="sm"
                  submitOnChange
                  facets={[
                    { name: "show", label: "Show", anyLabel: "Everybody", options: [
                      { value: "differ", label: "Where apps differ" },
                      ...(past || showsPast ? [{ value: "past", label: "No to a sales email, may still get newsletters", hint: past?.length.toLocaleString("en-GB") ?? "Not counted" }] : []),
                    ] },
                    { name: "kind", label: "Kind", anyLabel: "Any kind", options: MEDIA.map((m) => ({ value: m, label: MEDIUM_WORDS[m] })) },
                    { name: "app", label: "App", anyLabel: "Every app", options: reads.flatMap((read) => ("answer" in read ? [{ value: read.app, label: productName(read.app) }] : [])) },
                  ]}
                  defaultValue={{ show: filters.show ?? "", kind: medium ?? "", app: app ?? "" }}
                />
              </form></ToolbarBand>
            }
          />
        ) : null}
        {rows.length === 0 && <EmptyState filtered={addresses.length > 0} title={showsPast && !past ? "These people can\u2019t be counted now" : addresses.length ? "Nobody matches these filters" : "Nobody on the lists that were read"}>
          {showsPast && !past ? "The list they would be on was not read, or not all of it." : undefined}
        </EmptyState>}
        {rows.length > PAGE && (
          <CardFooter>
            <Pagination className="flex-1" aria-label="Pages of this list" from={from + 1} to={Math.min(from + PAGE, rows.length)} total={rows.length} prevHref={page > 1 ? pageHref(page - 1) : null} nextHref={page < pages ? pageHref(page + 1) : null} />
          </CardFooter>
        )}
      </Card>
      <p className="fx-hint">Read at {formatDateTime(at, { timeZone: "UTC" })} UTC. Admin keeps no copy.</p>

      <Disclosure summary="What the list leaves out">
        <p className="fx-hint">Choices that are not about contacting somebody stay in their app: reply emails in support chats, form reminders, and ads or tracking.</p>
        {past && <p className="fx-hint">&ldquo;No to a sales email, may still get newsletters&rdquo; are people AI read a no from, who pressed No when asked, or whose stop nobody confirmed was theirs. It is a look: nobody is added to a list.</p>}
        <p className="fx-hint">&ldquo;Not in&rdquo; an app means its list does not have the address. That app may not know the person at all.</p>
      </Disclosure>
    </div>
  );
}

function readRow(read: ProductRead) {
  const icon = <SuiteHead app={read.app} tile size={20} />;
  const label = productName(read.app);
  if ("notRead" in read) return <SettingsRow key={read.app} dense icon={icon} label={label} hint={NOT_READ_WORDS[read.notRead]}><Chip tone={read.notRead === "not_installed" ? "neutral" : "warning"}>Not read</Chip></SettingsRow>;
  const { entries, total, unlisted } = read.answer;
  const inForce = entries.filter((e) => e.liftedAt === null).length;
  const n = (count: number) => count.toLocaleString("en-GB");
  const notes = [
    total > entries.length ? `Only ${n(entries.length)} of ${n(total)} entries were read` : null,
    unlisted.length ? `Not listed: ${unlisted.map((u) => unlistedWords(read.app, u.kind, u.count)).join("; ")}` : null,
  ].filter(Boolean);
  return <SettingsRow key={read.app} dense icon={icon} label={label} hint={notes.length ? `${notes.join(". ")}.` : undefined}>{inForce === 1 ? "1 refusal" : `${n(inForce)} refusals`}</SettingsRow>;
}
