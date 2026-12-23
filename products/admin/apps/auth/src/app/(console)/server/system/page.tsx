import { Fragment, Suspense } from "react";
import Link from "next/link";
import { CardBody, CardHeader, CardSep } from "@brand/react/Card";
import { Card, Chip, buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { KeyFacts, SettingsRow } from "@brand/react/Frame";
import { Dot } from "@brand/react/Marks";
import { Meter } from "@brand/react/Notice";
import { Skeleton } from "@brand/react/Skeleton";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { formatBytes, formatDuration } from "@codefox/shared/format";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SuiteHead } from "@brand/react/SuiteHead";
import { appDisplayName } from "@/components/app-mark";
import { DomainField } from "@/components/domain-check";
import { RefreshStatus } from "@/components/refresh-status";
import { DemoKeepsOff, ServerActionsOff } from "@/components/server-actions-off";
import { ServerOpDialog } from "@/components/server-op";
import { Disclosure } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { env } from "@/config/env";
import { readServerResources, usedPercent } from "@/lib/server-resources";
import { requireAdmin } from "@/lib/session";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";
import { loadWorkspace } from "@/lib/workspace";
import { productName } from "@/lib/workspace-products";
import { controlState, tryControlRead } from "@/modules/server-control/client";
import { healthView, sharedDomain, type HealthItem } from "@/modules/server-control/readers";

export const metadata = { title: "System" };
export const dynamic = "force-dynamic";

/** An address the server saw is said only inside a row's details, never on the row. */
const ADDRESS = /https?:\/\/[^\s)]+|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b|\blocalhost\b/i;
const ADDRESS_ANYWHERE = new RegExp(ADDRESS.source, "gi");

interface HealthGroup {
  label: string;
  state: HealthItem["state"];
  seen: string;
  todo: string | null;
  products: { id: string; link: HealthItem["link"] }[];
  link: HealthItem["link"];
  raw: { products: string[]; text: string }[];
}

/**
 * One row for one cause: the server's list keeps two products apart when the page that fixes it differs, so
 * they are put together by what was seen, with addresses left out of the comparison.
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

function named(ids: readonly string[]) {
  return ids.map(nameOf).reduce<string>((text, name, at) => (at === 0 ? name : `${text}${at === ids.length - 1 ? " and " : ", "}${name}`), "");
}

function healthRow(group: HealthGroup, at: number) {
  const technical = group.raw.length > 0;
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
 * Takes a while, so it arrives after the rest of the page. The check is written for a terminal, so its words
 * are read by `healthView`, never pasted in.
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

const upFor = (seconds: number) => (seconds >= 86_400 ? `${Math.floor(seconds / 86_400)} ${seconds < 172_800 ? "day" : "days"}` : formatDuration(seconds, { minutes: true }));

/** Load is jobs waiting for a processor, so it is read against the processor count. */
async function Machine() {
  const server = await readServerResources();
  const busy = server.load === null || server.cpus === null ? null : Math.min(100, Math.round((server.load / server.cpus) * 100));
  return <Card id="server">
    <CardHeader title="This server" ruled />
    <CardBody>
      <div className="grid gap-5">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
        {server.memoryUsed !== null && server.memoryTotal !== null
          ? <Meter label="Memory" value={server.memoryUsed} max={server.memoryTotal} low={server.memoryTotal * 0.8} high={server.memoryTotal * 0.9} optimum={0} aria-valuetext={`${usedPercent(server.memoryUsed, server.memoryTotal)}% · ${formatBytes(server.memoryUsed)} of ${formatBytes(server.memoryTotal)}`} />
          : <p className="fx-hint">Memory: this server does not report it.</p>}
        {server.diskUsed !== null && server.diskTotal !== null
          ? <Meter label="Disk" value={server.diskUsed} max={server.diskTotal} low={server.diskTotal * 0.8} high={server.diskTotal * 0.9} optimum={0} aria-valuetext={`${usedPercent(server.diskUsed, server.diskTotal)}% · ${formatBytes(server.diskUsed)} of ${formatBytes(server.diskTotal)}`} />
          : <p className="fx-hint">Disk: this server does not report it.</p>}
        {busy !== null
          ? <Meter label="Processors" value={busy} max={100} low={80} high={90} optimum={0} aria-valuetext={`${busy}% busy`} />
          : <p className="fx-hint">Processors: this server does not report its load.</p>}
        </div>
        <KeyFacts
          columns={2}
          items={[
            { label: "Running for", value: server.uptimeSeconds === null ? null : upFor(server.uptimeSeconds), figure: true, sub: server.cpus === null ? "Since its last restart" : `${server.cpus} ${server.cpus === 1 ? "processor" : "processors"}, since its last restart` },
            { label: "Load, 1, 5 and 15 minutes", value: server.loads ? server.loads.map(n => n.toFixed(2)).join("  ·  ") : server.load === null ? null : server.load.toFixed(2), figure: true, sub: server.cpus === null ? undefined : `Under ${server.cpus} is comfortable` },
          ]}
        />
      </div>
    </CardBody>
  </Card>;
}

export default async function SystemPage() {
  const [admin, { products }, control] = await Promise.all([requireAdmin(), loadWorkspace(), controlState()]);
  // The server under the demo is a real one: its check and its actions stay off for the visitor.
  const demo = isDemoVisitor(admin);
  const owner = maySetUp(admin);
  const canMove = owner && control.state === "on" && control.info.ops.includes("domain-set");
  const without = products.filter((product) => !product.href).length;
  const own = env().APP_ORIGIN;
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

      {!demo && <Machine />}

      <Card id="addresses">
        <CardHeader title={apex ? "Web address" : "Web addresses"} ruled aside={<span className="inline-flex flex-wrap items-center gap-3">
          {apex ? <code className="fx-code">{apex}</code> : <span>One for each product</span>}
          {without > 0 && <Chip tone="warning">{without} without an address</Chip>}
        </span>} />
        <Table embedded caption="Where each product is reached" density="compact">
          <THead><Tr><Th>Product</Th><Th>Address</Th></Tr></THead>
          <TBody>
            <Tr>
              <Td><IdentCell lead={<SuiteHead app="management" tile size={24} />} title={appDisplayName("management")} /></Td>
              <Td><a className="admin-text-link" href={own}>{new URL(own).host}</a></Td>
            </Tr>
            {products.map((product) => <Tr key={product.id}>
              <Td><IdentCell lead={<SuiteHead app={product.id} tile size={24} />} title={productName(product.id)} /></Td>
              <Td>{product.href ? <a className="admin-text-link" href={product.href}>{new URL(product.href).host}</a> : <span className="fx-hint">No address</span>}</Td>
            </Tr>)}
          </TBody>
        </Table>
      </Card>

    </div>
  );
}
