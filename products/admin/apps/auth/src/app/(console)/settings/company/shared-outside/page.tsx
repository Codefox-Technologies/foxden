import { CardFooter } from "@brand/react/Card";
import { Chip } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu } from "@brand/react/Filter";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Pagination } from "@brand/react/Navigation";
import { Alert } from "@brand/react/Notice";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { OUTSIDE_SHARE_KINDS, OUTSIDE_SHARE_PRODUCTS } from "@codefox/shared/contracts/outside-shares.ts";
import { formatDate, formatDateTime } from "@codefox/shared/format/index.ts";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { ActionForm } from "@/components/action-form";
import { SuiteHead } from "@brand/react/SuiteHead";
import { AppLabel } from "@/components/app-mark";
import { Card } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { KIND_WORDS, NOT_READ_WORDS, audienceWords, stopQuestion, titleOf } from "@/lib/outside-shares-words";
import { requireOwner } from "@/lib/session";
import { productName } from "@/lib/workspace-products";
import { productOrigin } from "@/modules/mirror/service";
import { sharedOutsideLook, type ProductRead, type SharedOutside } from "@/modules/outside-shares/service";
import { stopSharedOutsideAction } from "./actions";

export const metadata = { title: "Shared outside" };
export const dynamic = "force-dynamic";

const PATH = "/settings/company/shared-outside";
const PAGE = 25;
const day = (iso: string) => formatDate(iso, { timeZone: "UTC" });

/**
 * Owners only; Admin keeps no copy. Something private to its owner is listed by what kind of thing it is,
 * never by its title, and no link or address is on this page.
 */
export default async function SharedOutsidePage({ searchParams }: { searchParams: Promise<{ app?: string; kind?: string; page?: string }> }) {
  await requireOwner();
  const params = await searchParams;
  const app = OUTSIDE_SHARE_PRODUCTS.find((id) => id === params.app);
  const kind = OUTSIDE_SHARE_KINDS.find((k) => k === params.kind);
  const { at, reads, shared } = await sharedOutsideLook();
  const rows = shared.filter((entry) => (!app || entry.app === app) && (!kind || entry.kind === kind));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1));
  const from = (page - 1) * PAGE;
  const unread = reads.flatMap((read) => ("notRead" in read && read.notRead !== "not_installed" ? [productName(read.app)] : []));
  const kinds = OUTSIDE_SHARE_KINDS.filter((k) => shared.some((entry) => entry.kind === k));
  const pageHref = (n: number) => hrefWith(PATH, { app, kind, page: n > 1 ? String(n) : undefined });

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Shared outside" description="Everything people outside the company can open, in every app." back={{ href: "/settings/company", label: "Company" }} />

      {unread.length > 0 && <Alert tone="warning" title={`Not read: ${unread.join(", ")}`}>Something may be shared there. This page can&rsquo;t show it.</Alert>}

      <SettingsGroup title="What was read">{reads.map(readRow)}</SettingsGroup>

      <Card>
        {(rows.length > 0 || app || kind) && (
          <Table
            embedded
            stack
            caption="What is shared outside, newest first"
            toolbar={
              <ToolbarBand label="Filter the list"><form method="get" className="contents">
                <FilterMenu
                  size="sm"
                  submitOnChange
                  facets={[
                    { name: "app", label: "App", anyLabel: "Every app", options: reads.flatMap((read) => ("answer" in read ? [{ value: read.app, label: productName(read.app) }] : [])) },
                    { name: "kind", label: "Kind", anyLabel: "Any kind", options: kinds.map((k) => ({ value: k, label: KIND_WORDS[k].name })) },
                  ]}
                  defaultValue={{ app: app ?? "", kind: kind ?? "" }}
                />
              </form></ToolbarBand>
            }
          >
            <THead><Tr><Th>What</Th><Th>App</Th><Th>Shared by</Th><Th>Who can open it</Th><Th>Open</Th><Th>Last opened</Th><Th><span className="sr-only">Stop</span></Th></Tr></THead>
            <TBody>{rows.slice(from, from + PAGE).map(shareRow)}</TBody>
          </Table>
        )}
        {rows.length === 0 && (
          <EmptyState filtered={shared.length > 0} title={shared.length ? "Nothing matches these filters" : "Nothing is shared outside in the apps that were read"}>
            {unread.length ? `Not read: ${unread.join(", ")}.` : undefined}
          </EmptyState>
        )}
        {rows.length > PAGE && (
          <CardFooter>
            <Pagination className="flex-1" aria-label="Pages of this list" from={from + 1} to={Math.min(from + PAGE, rows.length)} total={rows.length} prevHref={page > 1 ? pageHref(page - 1) : null} nextHref={page < pages ? pageHref(page + 1) : null} />
          </CardFooter>
        )}
      </Card>
      <p className="fx-hint">Read at {formatDateTime(at, { timeZone: "UTC" })} UTC. Admin keeps no copy, and each app records a stop in its own activity log.</p>
    </div>
  );
}

function shareRow(entry: SharedOutside) {
  const words = KIND_WORDS[entry.kind];
  const origin = productOrigin(entry.app);
  const title = titleOf(entry);
  return (
    <Tr key={`${entry.app} ${entry.kind} ${entry.id}`}>
      <Td className="max-w-96">
        <IdentCell
          title={entry.manage && origin ? <a className="fx-link" href={`${origin.replace(/\/+$/, "")}${entry.manage}`}>{title}</a> : title}
          titleText={title}
          sub={words.name}
          flags={entry.title === null ? <Chip tone="neutral">Private</Chip> : undefined}
        />
      </Td>
      <Td><AppLabel appId={entry.app} className="whitespace-nowrap" /></Td>
      <Td className="whitespace-nowrap">{entry.sharedBy ?? "Not known"}</Td>
      <Td>{audienceWords(entry.people)}</Td>
      <Td><IdentCell title={entry.since ? `Since ${day(entry.since)}` : "Since: not known"} sub={entry.until ? `Until ${day(entry.until)}` : "Until stopped"} /></Td>
      <Td className="whitespace-nowrap">{entry.lastOpenedAt === undefined ? "Not known" : entry.lastOpenedAt === null ? "Never" : day(entry.lastOpenedAt)}</Td>
      <Td>
        <ActionForm action={stopSharedOutsideAction} submitLabel={words.stop} submitAriaLabel={`${words.stop}: ${title}`} tone="danger" size="sm" confirm={stopQuestion(entry)} inline noticeAsToast>
          <input type="hidden" name="app" value={entry.app} />
          <input type="hidden" name="kind" value={entry.kind} />
          <input type="hidden" name="id" value={entry.id} />
        </ActionForm>
      </Td>
    </Tr>
  );
}

function readRow(read: ProductRead) {
  const icon = <SuiteHead app={read.app} tile size={20} />;
  const label = productName(read.app);
  if ("notRead" in read) return <SettingsRow key={read.app} dense icon={icon} label={label} hint={NOT_READ_WORDS[read.notRead]}><Chip tone={read.notRead === "not_installed" ? "neutral" : "warning"}>Not read</Chip></SettingsRow>;
  const { entries, total } = read.answer;
  const n = (count: number) => count.toLocaleString("en-GB");
  return (
    <SettingsRow key={read.app} dense icon={icon} label={label} hint={total > entries.length ? `Only the newest ${n(entries.length)} of ${n(total)} were read.` : undefined}>
      {total === 0 ? "Nothing shared" : total === 1 ? "1 thing shared" : `${n(total)} things shared`}
    </SettingsRow>
  );
}
