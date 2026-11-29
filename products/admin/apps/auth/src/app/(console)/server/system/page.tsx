import { Fragment, Suspense } from "react";
import Link from "next/link";
import { CardBody, CardHeader, CardSep } from "@brand/react/Card";
import { Card, Chip, buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Dot } from "@brand/react/Marks";
import { Skeleton } from "@brand/react/Skeleton";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { AppMark, appDisplayName } from "@/components/app-mark";
import { DomainField } from "@/components/domain-check";
import { RefreshStatus } from "@/components/refresh-status";
import { DemoKeepsOff, ServerActionsOff } from "@/components/server-actions-off";
import { ServerOpDialog } from "@/components/server-op";
import { Disclosure } from "@/components/ui";
import { SettingLink, WorkspaceHeader } from "@/components/workspace";
import { env } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";
import { loadWorkspace } from "@/lib/workspace";
import { productName } from "@/lib/workspace-products";
import { servesCliReleases } from "@/modules/cli-artifacts/service";
import { controlState, tryControlRead } from "@/modules/server-control/client";
import { healthView, sharedDomain, type HealthItem } from "@/modules/server-control/readers";

export const metadata = { title: "System" };
export const dynamic = "force-dynamic";

/** A web address or an IP number in what the server saw: said only inside a row's details, never on the row. */
const ADDRESS = /https?:\/\/[^\s)]+|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b|\blocalhost\b/i;
const ADDRESS_ANYWHERE = new RegExp(ADDRESS.source, "gi");

interface HealthGroup {
  label: string;
  state: HealthItem["state"];
  seen: string;
  todo: string | null;
  /** Every product it is about, each with the page that deals with it for that product, when there is one. */
  products: { id: string; link: HealthItem["link"] }[];
  /** The one page that deals with it, when it is the same for every product. */
  link: HealthItem["link"];
  /** What the server saw where it names an address, for the row's details. */
  raw: { products: string[]; text: string }[];
}

/**
 * One row for one cause, whatever the product: the same failure in six products reads as one row naming the six. The
 * server's list keeps two products apart when the page that fixes it differs (each has its own settings), so this
 * puts them together again by what was seen, with an address taken out of the comparison.
 */
function groupHealth(items: readonly HealthItem[]): HealthGroup[] {
  const causes = new Map<string, HealthItem[]>();
  for (const item of items) {
    const key = [item.label, item.state, item.seen.replace(ADDRESS_ANYWHERE, "an address"), item.todo].join("\u0000");
    causes.set(key, [...(causes.get(key) ?? []), item]);
  }
  return [...causes.values()].map((cause) => {
    const first = cause[0]!;
    const links = [...new Map(cause.flatMap((item) => (item.link ? [[item.link.href, item.link] as const] : []))).values()];
    const products = cause.flatMap((item) => item.products.map((id) => ({ id, link: item.link })));
    return {
      label: first.label,
      state: first.state,
      seen: first.seen,
      todo: first.todo,
      products: products.filter((product, at) => products.findIndex((other) => other.id === product.id) === at),
      link: links.length === 1 && cause.every((item) => item.link) ? links[0]! : null,
      raw: cause.filter((item) => ADDRESS.test(item.seen)).map((item) => ({ products: item.products, text: item.seen })),
    };
  });
}

const nameOf = (id: string) => appDisplayName(id as AppId);

/** Names in a sentence: "A, B and C". */
function named(ids: readonly string[]) {
  return ids.map(nameOf).reduce<string>((text, name, at) => (at === 0 ? name : `${text}${at === ids.length - 1 ? " and " : ", "}${name}`), "");
}

/**
 * One cause, one row: what it is about and for how many products, what was seen, what to do, the products by name
 * (each leads to its own page when the fix is one page a product) and the page that does it. Where what was seen
 * names an address, the row says so in a few words and keeps the server's own sentence behind "Details".
 */
function healthRow(group: HealthGroup, at: number) {
  const technical = group.raw.length > 0;
  // One page a product (each has its own settings): the names are the links, and the lead-in says what they open.
  const perProduct = group.link === null ? group.products.find((product) => product.link)?.link ?? null : null;
  return <Fragment key={at}>
    {at > 0 && <CardSep />}
    <SettingsRow
      icon={<Dot tone={group.state === "fail" ? "urgent" : "attention"} />}
      label={<>{group.label}{group.products.length > 1 && <> <Chip size="sm">{group.products.length} products</Chip></>}</>}
      hint={<>
        {technical ? (group.state === "fail" ? "It did not pass this check." : "It needs a look.") : group.seen}
        {group.todo && <span className="block">{group.todo}</span>}
        {group.products.length > 0 && <span className="block">
          {perProduct && `${perProduct.label}: `}
          {group.products.map((product, index) => <Fragment key={product.id}>
            {index > 0 && (index === group.products.length - 1 ? " and " : ", ")}
            {perProduct && product.link ? <Link className="admin-text-link" href={product.link.href}>{nameOf(product.id)}</Link> : nameOf(product.id)}
          </Fragment>)}
        </span>}
      </>}>
      {group.state === "fail" && <Chip tone="danger">Failed</Chip>}
      {group.link && <Link href={group.link.href} className={buttonClass({ variant: "secondary", size: "sm" })}>{group.link.label}</Link>}
    </SettingsRow>
    {technical && <Disclosure flush summary="Details">
      {group.raw.map((entry, index) => <p key={index}>{entry.products.length > 0 && <strong>{named(entry.products)}: </strong>}<code className="fx-code">{entry.text}</code></p>)}
    </Disclosure>}
  </Fragment>;
}

/**
 * The server's own check of itself: ports, disk, DNS, mail, each product's settings. It takes a while, so it arrives
 * after the rest of the page. What needs a person comes first, one row for each cause; what is optional or only a
 * reminder is folded under "Good to know" and is not counted; what passed is counted. The check is written for a
 * terminal, so its words are read by `healthView`, never pasted in.
 */
async function Health() {
  const view = healthView(await tryControlRead("doctor"));
  if (!view) return <Card id="health"><CardHeader title="Health check" ruled /><CardBody><EmptyState bare title="The server did not say" hint="It answered, but not with a health check. Check again in a moment." /></CardBody></Card>;
  const open = groupHealth(view.open);
  const notes = groupHealth(view.notes);
  const failing = open.filter((group) => group.state === "fail").length;
  const warnings = open.length - failing;
  const things = (count: number) => `${count} ${count === 1 ? "thing" : "things"}`;
  return <Card id="health">
    <CardHeader title="Health check" ruled={open.length > 0} aside={<span className="inline-flex flex-wrap items-center gap-3">
      <Dot tone={failing > 0 ? "urgent" : warnings > 0 ? "attention" : "success"}>{failing > 0 ? `${things(failing)} to fix` : warnings > 0 ? `${things(warnings)} to look at` : "Everything checks out"}</Dot>
      <span>{view.passed} of {view.total} checks passed</span>
    </span>} />
    {open.map(healthRow)}
    {notes.length > 0 && <Disclosure flush summary="Good to know" hint={String(notes.length)}>
      <p className="fx-hint">Nothing is wrong without these.</p>
      {notes.map(healthRow)}
    </Disclosure>}
  </Card>;
}

/**
 * The server itself: what is wrong with it first, then the address everything is reached at, and the way to the
 * command-line tool. Its memory, disk and load are on Home, the one dashboard. With server actions on, the domain is
 * changed and the check is run from here (product owner: actions, not lines to copy).
 */
export default async function SystemPage() {
  const [admin, { products }, control] = await Promise.all([requireAdmin(), loadWorkspace(), controlState()]);
  // The playground's shared demo shows where each product is reached, and keeps the box's own check and its
  // actions off: the server under it is a real one (`maySetUp`).
  const demo = isDemoVisitor(admin);
  const owner = maySetUp(admin);
  const canMove = owner && control.state === "on" && control.info.ops.includes("domain-set");
  const without = products.filter((product) => !product.href).length;
  // Admin is a product on this server too, and the first address a person needs: it leads the table.
  const own = env().APP_ORIGIN;
  // The domain the server was told, or the one every address is plainly under.
  const apex = process.env.CODEFOX_APEX?.trim() || sharedDomain([own, ...products.flatMap((product) => (product.href ? [product.href] : []))]);

  return (
    <div className="admin-page">
      <WorkspaceHeader title="System" description="Where your products are reached, and the server's health." actions={control.state === "on" ? <>
        <RefreshStatus />
        {canMove && <ServerOpDialog op="domain-set" trigger={apex ? "Change domain" : "Use your own domain"} size="default" title="Move to a domain" description="Every product moves to an address under this domain and restarts, Admin included. Add one DNS record first, *.your-domain pointing at this server, or nobody will reach them. When Admin answers at its new address this page takes you there, and you sign in again." done="Every product has moved to the new domain." submit="Move everything">
          <DomainField current={apex} />
        </ServerOpDialog>}
      </> : undefined} />
      {demo && <DemoKeepsOff />}
      {owner && control.state !== "on" && <ServerActionsOff state={control.state} />}

      {!demo && control.state === "on" && control.info.reads.includes("doctor") && <Suspense fallback={<Card id="health">
        <CardHeader title="Health check" ruled aside="Checking. This takes a few seconds." />
        <CardBody><Skeleton className="h-5 w-64" /></CardBody>
      </Card>}>
        <Health />
      </Suspense>}

      <Card id="addresses">
        <CardHeader title={apex ? "Web address" : "Web addresses"} ruled aside={<span className="inline-flex flex-wrap items-center gap-3">
          {apex ? <code className="fx-code">{apex}</code> : <span>One for each product</span>}
          {without > 0 && <Chip tone="warning">{without} without an address</Chip>}
        </span>} />
        <Table embedded caption="Where each product is reached" density="compact">
          <THead><Tr><Th>Product</Th><Th>Address</Th></Tr></THead>
          <TBody>
            <Tr>
              <Td><IdentCell lead={<AppMark appId="management" className="size-6" />} title={appDisplayName("management")} /></Td>
              <Td><a className="admin-text-link" href={own}>{new URL(own).host}</a></Td>
            </Tr>
            {products.map((product) => <Tr key={product.id}>
              <Td><IdentCell lead={<AppMark appId={product.id} className="size-6" />} title={productName(product.id)} /></Td>
              <Td>{product.href ? <a className="admin-text-link" href={product.href}>{new URL(product.href).host}</a> : <span className="fx-hint">No address</span>}</Td>
            </Tr>)}
          </TBody>
        </Table>
      </Card>

      {!demo && servesCliReleases() && <SettingsGroup>
        <SettingLink href="/cli-access" icon="code" title="Command-line tool" description="Install codes for your team." />
      </SettingsGroup>}
    </div>
  );
}
