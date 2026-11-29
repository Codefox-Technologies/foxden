import Link from "next/link";
import { CodeText } from "@brand/react/CodeBlock";
import { CardBody, CardHeader } from "@brand/react/Card";
import { Card, Chip, buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { Accordion } from "@brand/react/Navigation";
import { UpdatesPanel } from "@brand/react/Updates";
import { Dot } from "@brand/react/Marks";
import { Suspense, type ReactNode } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { DemoKeepsOff, ServerActionsOff } from "@/components/server-actions-off";
import { ServerOpButton, ServerOpFailures, ServerOpMenu, ServerOpSwitch, type ServerOpMenuEntry } from "@/components/server-op";
import { Disclosure } from "@/components/ui";
import { StickyDisclosure } from "@/components/sticky-disclosure";
import { controlState, tryControlRead } from "@/modules/server-control/client";
import { updatesView, type UpdateRow } from "@/modules/server-control/readers";
import { buildName, readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { updaterConfigured } from "@codefox/shared/updates/updater-client.ts";
import { AUTO_UPDATE_WORDS, UPDATE_PROMISE } from "@codefox/shared/updates/words.ts";
import { AddProduct } from "@/components/add-product";
import { AppMark, appDisplayName } from "@/components/app-mark";
import { ADMIN_UPDATER, adminOwnUpdates } from "@/lib/updater";
import { IntegrationList } from "@/components/integrations";
import { RefreshStatus } from "@/components/refresh-status";
import { WorkspaceHeader } from "@/components/workspace";
import { productName } from "@/lib/workspace-products";
import { db } from "@/db/client";
import { connectAsk, installedIntegrations, productsToWire } from "@/lib/integrations";
import { buildLabel } from "@/lib/overview";
import { requireAdmin } from "@/lib/session";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";
import { loadWorkspace } from "@/lib/workspace";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { accessHeardByApp } from "@/modules/feed/sync";
import { isMirroredApp } from "@/modules/mirror/service";
import { readSetup, type SetupLine, type SetupProduct } from "@/modules/setup/service";
import { readProductUpdate } from "@/modules/updates/suite";
import { restartProductAction, updateProductAction } from "../actions";
import { groupSetup, type SetupTask } from "@/modules/setup/groups";

export const metadata = { title: "Products" };
export const dynamic = "force-dynamic";

const list = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** Up to three names in full; more are counted here and all named inside the task. */
const some = (names: readonly string[]) => (names.length <= 3 ? list.format(names) : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`);

/**
 * What fixes a thing left to finish, as a button where the console can do it: the shared connections are set on
 * Connections, AI on its page, and a product's people are handed to Admin right here. Null where the fix is still
 * the product's own keys, which the words under the task then say.
 */
function taskAction(task: SetupTask, offers: (op: string) => boolean, setupOf: ReadonlyMap<AppId, SetupProduct>, connectAsk: string): ReactNode {
  const go = (href: string, label: string) => <Link href={href} className={buttonClass({ variant: "secondary", size: "sm" })}>{label}</Link>;
  if (task.state === UNREADABLE) return unreadableFix(task, offers, setupOf.get(task.apps[0]!)?.mirror ?? null, go);
  switch (task.label) {
    case "Email": return go("/server/connections#email", "Set up email");
    case "Google": return go("/server/connections#google", "Connect Google");
    case "Microsoft": return go("/server/connections#microsoft", "Connect Microsoft");
    case "Sign-in": return go("/server/connections", "Set up a way to sign in");
    case "AI": return go("/usage#providers", "Add an AI key");
    case "People": return offers("people-to-admin") && task.apps.length === 1
      ? <ServerOpButton op="people-to-admin" fields={{ product: task.apps[0]! }} label="Let Admin manage its people" done={`${task.products[0]}'s people are managed in Admin.`} confirm={`Hand ${task.products[0]}'s people to Admin?\n\nWho is in ${task.products[0]}, and at which level, is then set on People, and its own People page closes. It restarts and is back in a minute or two.`} />
      : null;
    case "Links to other products": return offers("link-set")
      ? <ServerOpButton op="link-set" label="Connect the products" done="Your products are connected to each other." confirm={connectAsk} />
      : null;
    default: return null;
  }
}

/** The state `groupSetup` gives a product whose setup Admin could not read. */
const UNREADABLE = "Cannot read its setup";

/**
 * What to check when Admin cannot read a product's setup, by how its report answered: a product that answers but is
 * too old to report is updated; one Admin has no address for, or cannot reach, is looked for on System, where each
 * product's address is; one that refused Admin is paired again. Said in the console's words, never a command.
 */
function unreadableFix(task: SetupTask, offers: (op: string) => boolean, status: SetupProduct["mirror"], go: (href: string, label: string) => ReactNode): ReactNode {
  const app = task.apps[0]!;
  const name = task.products[0]!;
  const say = (text: string, action: ReactNode) => <>
    <p className="fx-hint">{text}</p>
    {action && <div className="mt-3">{action}</div>}
  </>;
  switch (status) {
    case "ok": return say(`${name} answers, but runs a version from before products reported their setup. Updating it fixes this.`,
      offers("update") ? <ServerOpButton op="update" fields={{ product: app }} label={`Update ${name}`} done={`${name} is up to date.`} confirm={`Update ${name} to the newest version?\n\n${UPDATE_PROMISE}`} /> : null);
    case "unreachable": return offers("restart")
      ? say(`${name} is not answering. Restarting it usually brings it back; if it still does not answer, check its address on System.`, restartButton(app, name, offers))
      : say(`Check that ${name} is running and that its address on System is right, then refresh this page.`, go("/server/system#addresses", "Check its address"));
    case "unauthorized": return say(`${name} refused Admin's request: its pairing with Admin does not match. Restarting it makes it read its pairing again.`, restartButton(app, name, offers));
    default: return say(`Admin does not have an address for ${name}, so it cannot ask it anything. System lists where each product is reached; with a domain set there, every product gets one.`, go("/server/system#addresses", "Open System"));
  }
}

/** One thing to do, folded: what it is and for whom on the line, what it turns off and the way to fix it inside. */
const taskItems = (tasks: readonly SetupTask[], tone: "warning" | "neutral", offers: (op: string) => boolean, setupOf: ReadonlyMap<AppId, SetupProduct>, connectAsk: string) => tasks.map((task, index) => {
  const action = taskAction(task, offers, setupOf, connectAsk);
  return {
    value: `${tone}-${index}`,
    title: task.products.length === 1 && task.products[0] === task.label ? task.label : `${task.label}, for ${some(task.products)}`,
    meta: <Chip tone={tone}>{task.state}</Chip>,
    content: <>
      {task.products.length > 3 && <p className="fx-hint">{list.format(task.products)}.</p>}
      {task.turnsOff && <CodeText className="block" text={`${task.turnsOff}.`} />}
      {action ? <div className="mt-3">{action}</div> : task.fix && <CodeText className="block" text={`To fix: ${task.fix}.`} />}
      {!task.turnsOff && !task.fix && !action && "Nothing more is known about this one."}
    </>,
  };
});

/** What one product says about one setting: on, missing, not asked for, or nothing at all. */
function Cell({ product, label }: { product: SetupProduct; label: string }) {
  const line: SetupLine | undefined = product.lines.find((row) => row.label === label);
  if (!line) return <span className="sr-only">Does not apply</span>;
  return <Chip tone={line.tone === "ready" ? "success" : line.tone === "attention" ? "warning" : "neutral"} title={line.state}>{line.tone === "ready" ? "On" : line.tone === "attention" ? "Missing" : "Off"}</Chip>;
}

/** The confirmation of a product's restart, the same wherever the page offers one. */
const restartAsk = (name: string, own: boolean) => `Restart ${name}?\n\n${own ? "This console is away for a minute or two, and this page carries on by itself. Your products keep running." : "People using it are cut off for a minute or two."}`;

/** A product's restart through the server, as its row menu runs it; null where the server does not offer it. */
function restartButton(app: AppId, name: string, offers: (op: string) => boolean): ReactNode {
  return offers("restart") ? <ServerOpButton op="restart" fields={{ product: app }} label={`Restart ${name}`} done={`${name} is back.`} confirm={restartAsk(name, false)} /> : null;
}

/**
 * What a cell shows while the server's update read is out (about 1.5 seconds a product, one after another: 12 seconds
 * on a full server): a quiet bar where the answer will be. The rest of the page does not wait for it.
 */
const Pending = () => <Skeleton width="6rem" height="1.25rem" pill />;

/** Draws `children` with the read's answer once it comes; under a `Suspense`, the page streams around it. */
async function Later<T>({ read, children }: { read: Promise<T>; children: (value: T) => ReactNode }) {
  return <>{children(await read)}</>;
}

const updateAsk = (name: string, own: boolean) => `Update ${name} to the newest version?\n\n${own ? "This console is away for a minute or two, and this page carries on by itself. " : ""}${UPDATE_PROMISE}`;

/**
 * One product's setup, in its row: ready, the number of things left to finish for it (opening the list), or that it
 * has not reported. The same count the To finish list gives, because it reads the same tasks.
 */
function SetupCell({ product, todo }: { product: SetupProduct | undefined; todo: readonly SetupTask[] }) {
  if (!product) return <span className="fx-hint whitespace-nowrap">Not reported yet</span>;
  const gaps = todo.filter((task) => task.apps.includes(product.app)).length;
  if (product.unavailable) return <a className="admin-text-link whitespace-nowrap" href="#to-finish" title={product.unavailable}>Not reported yet</a>;
  if (gaps === 0) return <Chip tone="success">Ready</Chip>;
  return <a href="#to-finish" className="whitespace-nowrap"><Chip tone="warning">{gaps} to finish</Chip></a>;
}

/**
 * What a product's row menu offers: update where a newer version is out, and restart. Through the server where it
 * offers them (it restarts any product, paired with its updater or not); otherwise through the product's own updater,
 * and only where the product pairs one with its app.
 */
function menuEntries({ id, name, newer, paired, own = false, canWrite, offers }: {
  id: string; name: string; newer: boolean; paired: boolean; own?: boolean; canWrite: boolean; offers: (op: string) => boolean;
}): ServerOpMenuEntry[] {
  const entries: ServerOpMenuEntry[] = [];
  if (newer && offers("update")) entries.push({ label: "Update", op: "update", fields: { product: id }, done: `${name} is up to date.`, confirm: updateAsk(name, own) });
  else if (newer && paired && canWrite) entries.push({ label: "Update", action: updateProductAction, fields: { app: id }, confirm: updateAsk(name, false) });
  if (offers("restart")) entries.push({ label: "Restart", op: "restart", fields: { product: id }, done: `${name} is back.`, confirm: restartAsk(name, own) });
  else if (paired && canWrite) entries.push({ label: "Restart", action: restartProductAction, fields: { app: id }, confirm: `Restart ${name}?\n\nPeople using it are cut off for a minute or two. Its database is backed up first, and if it fails to start the product puts things back.` });
  return entries;
}

/**
 * Every product on this server, on one page (product owner): what each is running and whether a newer
 * version is published, with a menu to update and restart it; what the products still need before everything works;
 * and, folded away, what each product has and what the products do together.
 *
 * Read when this page loads, never on a product's request path: each product reports its own state in its mirror
 * and answers for its own updates (`modules/updates/suite.ts`). With server actions on (`modules/server-control`),
 * every product is updated and restarted from here and a thing left to finish has its button; with them off, a
 * product is updated from here only where it pairs its updater with its app. Anyone in the console reads this page;
 * the menus are an Owner's. Who has heard the latest access changes is Access changes' page; a product that has
 * not shows under its name here.
 */
export default async function ProductsPage() {
  const admin = await requireAdmin();
  // The playground's shared demo shows every product and changes none: no update, restart, install or setup list.
  const demo = isDemoVisitor(admin);
  const canWrite = maySetUp(admin);
  const [setup, workspace, control] = await Promise.all([readSetup(), loadWorkspace(), controlState()]);
  // With server actions on, every product is updated and restarted through the server, whether or not its app is
  // paired with its updater; with them off, only the paired ones are, through the product itself.
  const offers = (op: string) => canWrite && control.state === "on" && control.info.ops.includes(op);
  // The server's update read is the slow one (a command per product, one after another), so it is asked now and the
  // cells that need it fill in when it answers; everything else is drawn without waiting for it.
  const autoRead: Promise<Map<string, UpdateRow>> = control.state === "on" ? tryControlRead("updates").then(updatesView) : Promise.resolve(new Map());
  // A new key on every draw: after a job, the page's refresh shows the fresh rows at once and the slow cells wait
  // again in their own bars, instead of the old table standing until the slow read has answered.
  const drawn = String(Date.now());
  // A product's own settings open from its name where the server offers them; otherwise the name opens the product.
  const settings = control.state === "on" && control.info.reads.includes("config");
  const addable = offers("product-add") && control.state === "on" && control.info.reads.includes("installable");
  const products = workspace.products;
  const heard = await accessHeardByApp(db, products.flatMap((p) => (p.mirror ? [p.mirror] : [])));
  const statuses = await Promise.all(products.map((product) => (isMirroredApp(product.id) ? readProductUpdate(product.id) : null)));
  const reportedNewer = statuses.some((status) => status?.check.state === "available");
  const { todo, optional } = groupSetup(setup);
  const setupOf = new Map(setup.map((product) => [product.app, product]));
  // A product the server names that has no address yet is still a product on this server: it gets its row, so the
  // table and the To finish list never disagree about what is installed.
  const unlisted = setup.filter((product) => product.app !== "management" && !products.some((p) => p.id === product.app));
  // Admin is a product on this server too. Its app is kept apart from its updater on purpose (the updater's secret
  // is the box's alone, `src/config/deploy-env.test.ts`), so Admin cannot update itself: the server does, as it
  // does for every other product, and Admin is a row of the same table. Only an Admin paired with its updater by
  // hand, on a server with no control service, still acts through its own panel.
  const ownName = appDisplayName("management");
  const ownBuild = buildName(readBuildStamp(process.env));
  const ownLabel = ownBuild ? `${ownBuild.charAt(0).toUpperCase()}${ownBuild.slice(1)}` : "Not reported";
  const ownUpdates = (own: UpdateRow | undefined) => adminOwnUpdates({ canWrite, control: control.state, paired: updaterConfigured(ADMIN_UPDATER), known: own !== undefined, name: ownName });
  // The grid shows only the products that reported, and only once a product besides Admin has: a column of
  // question marks says nothing the Setup column does not.
  const reported = setup.filter((product) => !product.unavailable);
  const gridShown = reported.some((product) => product.app !== "management");
  // Every setting a product reports, in the order first seen, so the grid has one row for each and no empty rows.
  const labels = [...new Set(reported.flatMap((product) => product.lines.map((line) => line.label)))];
  const mirrors = products.flatMap((product) => (product.mirror ? [product.mirror] : []));
  const integrations = installedIntegrations(products.map((product) => product.id), mirrors);
  const unwired = integrations.filter((item) => item.state === "off").length;
  // Products not answering: their links wait on them, and Restart is their fix.
  const waiting = integrations.filter((item) => item.state === "down").length;
  // Home counts a connection that is not wired or has a step left as one that needs a step: the same count opens the disclosure.
  const behind = integrations.filter((item) => item.state === "off" || item.state === "step").length;
  const cannotCheck = integrations.filter((item) => item.state === "unknown").length;
  const linkAsk = connectAsk(productsToWire(products.map((product) => product.id), mirrors).map(productName));
  const connect = offers("link-set") && unwired > 0
    ? <ServerOpButton op="link-set" label="Connect the products" done="Your products are connected to each other." confirm={linkAsk} />
    : null;
  const updateAllButton = <ServerOpButton op="update" fields={{ product: "all" }} label="Update all" icon="refresh" variant="primary" size="default" done="Update all finished." confirm={`Update every product to its newest version?\n\n${UPDATE_PROMISE}`} />;
  // Known now when a product's own updater says so; otherwise once the server's read answers.
  const updateAll = offers("update")
    ? <Suspense key={`all-${drawn}`} fallback={reportedNewer ? updateAllButton : null}>
      <Later read={autoRead}>{(auto) => (reportedNewer || [...auto.values()].some((row) => row.newer) ? updateAllButton : null)}</Later>
    </Suspense>
    : null;
  const linksHint = behind > 0 ? `${behind} ${behind === 1 ? "needs" : "need"} a step` : waiting > 0 ? `${waiting} ${waiting === 1 ? "waits" : "wait"} on a product that is not answering` : cannotCheck > 0 ? `${cannotCheck} cannot be checked` : integrations.length > 0 ? "All working" : undefined;

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Products" description="What runs here, and what it still needs." actions={addable || updateAll ? <>
        {addable && <AddProduct />}
        {updateAll}
      </> : undefined} />
      {demo && <DemoKeepsOff />}
      {canWrite && control.state === "unreachable" && <ServerActionsOff state="unreachable" />}
      {/* What a button on this page could not do, with the server's reason, until it is dismissed. */}
      <ServerOpFailures />

      <Card id="updates">
        <CardHeader title="Every product" ruled actions={<>
          <Link className="admin-text-link" href="/feed">Access changes</Link>
          <RefreshStatus compact />
        </>} />
        <Table embedded caption="Every product on this server" density="compact" stack="line">
          <THead><Tr><Th>Product</Th><Th>Running</Th><Th>Status</Th>{!demo && <Th>Setup</Th>}{offers("update-auto") && <Th>{AUTO_UPDATE_WORDS.state}</Th>}<Th><span className="sr-only">Actions</span></Th></Tr></THead>
          <TBody>
            {products.map((product, index) => {
              const status = statuses[index];
              const isNewer = (row: UpdateRow | undefined) => status?.check.state === "available" || row?.newer === true;
              const chip = (row: UpdateRow | undefined) => isNewer(row)
                ? <Chip tone="info">Update available</Chip>
                : <Chip tone={product.state === "connected" ? "success" : product.state === "attention" ? "warning" : "neutral"}>{product.state !== "connected" ? product.statusLabel : status?.check.state === "current" || row?.checked === true ? "Up to date" : "Running"}</Chip>;
              // What the row shows before the server's read answers: the product's own word where it gave one.
              const knownNow = product.state !== "connected" || status?.check.state === "available" || status?.check.state === "current";
              // A product can be asked only when its own updater is paired with its app. Corsac and Pampas keep the
              // updater's secret out of the app on purpose, so they are updated on the server.
              const paired = status?.updater.configured === true;
              // Said under the name only when it is not so: a product that has changes it has not read yet.
              const unread = heard.get(product.id as AppId);
              const waiting = unread?.state === "waiting" ? unread : null;
              // A product that keeps its files in Library and cannot reach it says so (its mirror's `library`).
              const libraryDown = product.mirror?.library === "unreachable";
              return <Tr key={product.id}>
                <Td><IdentCell lead={<AppMark appId={product.id} className="size-8" />} title={settings ? <Link className="admin-text-link" href={`/products/${product.id}`}>{product.name}</Link> : product.href ? <a className="admin-text-link" href={product.href}>{product.name}</a> : product.name} titleText={product.name}
                  sub={waiting || libraryDown ? <>
                    {waiting && <Dot tone={waiting.tone === "bad" ? "urgent" : "attention"} title={waiting.detail}>{waiting.waiting} access {waiting.waiting === 1 ? "change" : "changes"} to read</Dot>}
                    {libraryDown && <Dot tone="urgent" title={`${product.name} keeps its files in Library: uploads fail and files cannot be opened until Library answers.`}>Library unreachable</Dot>}
                  </> : undefined} /></Td>
                <Td className="whitespace-nowrap">{buildLabel(product.mirror?.build ?? null) ?? "Not reported"}</Td>
                <Td>
                  <Suspense key={drawn} fallback={knownNow ? chip(undefined) : <Pending />}>
                    <Later read={autoRead}>{(auto) => chip(auto.get(product.id))}</Later>
                  </Suspense>
                </Td>
                {!demo && <Td><SetupCell product={setupOf.get(product.id)} todo={todo} /></Td>}
                {offers("update-auto") && <Td>
                  <Suspense key={drawn} fallback={<Pending />}>
                    <Later read={autoRead}>{(auto) => {
                      const self = auto.get(product.id)?.auto ?? null;
                      return self === null ? <span className="fx-hint">Not known</span> : <ServerOpSwitch op="update-auto" fields={{ product: product.id }} on={self} label={`${product.name} ${AUTO_UPDATE_WORDS.on}`} doneOn={`${product.name} now ${AUTO_UPDATE_WORDS.on}.`} doneOff={`${product.name} ${AUTO_UPDATE_WORDS.off}.`} />;
                    }}</Later>
                  </Suspense>
                </Td>}
                <Td>
                  {/* Restart is there at once; Update joins it when the server says a newer version is out. */}
                  <Suspense key={drawn} fallback={<ServerOpMenu name={product.name} entries={menuEntries({ id: product.id, name: product.name, newer: isNewer(undefined), paired, canWrite, offers })} />}>
                    <Later read={autoRead}>{(auto) => <ServerOpMenu name={product.name} entries={menuEntries({ id: product.id, name: product.name, newer: isNewer(auto.get(product.id)), paired, canWrite, offers })} />}</Later>
                  </Suspense>
                </Td>
              </Tr>;
            })}
            {/* Named by the server, with no address yet: what it needs is under To finish, and nothing here acts on it. */}
            {unlisted.map((product) => <Tr key={product.app}>
              <Td><IdentCell lead={<AppMark appId={product.app} className="size-8" />} title={product.name} titleText={product.name} /></Td>
              <Td className="whitespace-nowrap">Not reported</Td>
              <Td><Chip tone="neutral">No address</Chip></Td>
              {!demo && <Td><SetupCell product={product} todo={todo} /></Td>}
              {offers("update-auto") && <Td><span className="fx-hint">Not known</span></Td>}
              <Td end />
            </Tr>)}
            {/* Admin itself, last: the same columns, acted on through the server like every other product. */}
            <Tr id="admin">
              <Td><IdentCell lead={<AppMark appId="management" className="size-8" />} title={<Suspense key={drawn} fallback={ownName}>
                <Later read={autoRead}>{(auto) => (settings && auto.has("management") ? <Link className="admin-text-link" href="/products/management">{ownName}</Link> : ownName)}</Later>
              </Suspense>} titleText={ownName} /></Td>
              <Td className="whitespace-nowrap">{ownLabel}</Td>
              <Td>
                <Suspense key={drawn} fallback={<Pending />}>
                  <Later read={autoRead}>{(auto) => {
                    const own = auto.get("management");
                    return own?.newer ? <Chip tone="info">Update available</Chip> : <Chip tone="success">{own?.checked ? "Up to date" : "Running"}</Chip>;
                  }}</Later>
                </Suspense>
              </Td>
              {!demo && <Td><SetupCell product={setupOf.get("management")} todo={todo} /></Td>}
              {offers("update-auto") && <Td>
                <Suspense key={drawn} fallback={<Pending />}>
                  <Later read={autoRead}>{(auto) => {
                    const own = auto.get("management");
                    return own === undefined || own.auto === null ? <span className="fx-hint">Not known</span> : <ServerOpSwitch op="update-auto" fields={{ product: "management" }} on={own.auto} label={`${ownName} ${AUTO_UPDATE_WORDS.on}`} doneOn={`${ownName} now ${AUTO_UPDATE_WORDS.on}.`} doneOff={`${ownName} ${AUTO_UPDATE_WORDS.off}.`} />;
                  }}</Later>
                </Suspense>
              </Td>}
              <Td>
                <Suspense key={drawn} fallback={null}>
                  <Later read={autoRead}>{(auto) => {
                    const own = auto.get("management");
                    return own && <ServerOpMenu name={ownName} entries={menuEntries({ id: "management", name: ownName, newer: own.newer, paired: false, own: true, canWrite, offers })} />;
                  }}</Later>
                </Suspense>
              </Td>
            </Tr>
          </TBody>
        </Table>
        {/* Where Admin cannot act on itself just now, say so. A server with no control service has no button to
            offer and nothing for a person to do here, so nothing is said. Never a command to copy. */}
        {control.state !== "off" && <Suspense key={drawn} fallback={null}>
          <Later read={autoRead}>{(auto) => {
            const { note } = ownUpdates(auto.get("management"));
            return note ? <CardBody><p className="fx-hint">{note}</p></CardBody> : null;
          }}</Later>
        </Suspense>}
        {products.length === 0 && unlisted.length === 0 && <CardBody><EmptyState title="No products yet" hint={addable ? "Add one with the button above." : "A product installed on this server appears here."} /></CardBody>}
      </Card>

      {/* An Admin paired with its own updater by hand, on a server without the control service: the suite's panel,
          reading `/api/settings/updates`, which answers an Owner. Nowhere else: the panel speaks for a box whose
          app holds the updater's secret, and Admin's never does when the installer set it up. */}
      <Suspense key={drawn} fallback={null}>
        <Later read={autoRead}>{(auto) => ownUpdates(auto.get("management")).panel && <section className="admin-settings" aria-label="Admin's own version">
          <UpdatesPanel app="management" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
        </section>}</Later>
      </Suspense>

      {/* What is left, once, with the first thing open; what is optional folded under it. The demo's setup is not
          the server's, so a visitor is not shown it. */}
      {!demo && <Card id="to-finish">
        <CardHeader title="To finish" count={todo.length > 0 ? todo.length : undefined} ruled={todo.length === 0} />
        {todo.length > 0
          ? <Accordion flush type="multiple" aria-label="Things to finish" defaultValue="warning-0" items={taskItems(todo, "warning", offers, setupOf, linkAsk)} />
          : <CardBody><EmptyState bare title="Nothing left to finish" hint="Every product answers and has what it needs." /></CardBody>}
        {optional.length > 0 && <Disclosure flush summary={`Optional (${optional.length})`} hint="Nothing is wrong without these">
          <Accordion flush type="multiple" aria-label="Optional connections" items={taskItems(optional, "neutral", offers, setupOf, linkAsk)} />
        </Disclosure>}
      </Card>}

      {/* The demo's products are seeded to tell one story, not wired by this server, so a visitor is not shown the
          server's setup grid or the links it would wire, with instructions they cannot follow: one line instead. */}
      {demo && <Card id="links"><CardBody><p className="fx-hint">This demo's products were filled in together to tell one story, so the server's setup and the links between products are not shown here.</p></CardBody></Card>}

      {!demo && gridShown && labels.length > 0 && <div id="by-product">
        <Disclosure summary="What each product has" hint={`${labels.length} ${labels.length === 1 ? "setting" : "settings"}`}>
          <p className="fx-hint">On is set up. Missing needs a setting. Off is optional. Blank does not apply. A product that has not reported is not shown.</p>
          <Table wide caption="Settings by product" density="compact">
            <THead><Tr><Th>Setting</Th>{reported.map((product) => <Th key={product.app}><span className="inline-flex items-center gap-2"><AppMark appId={product.app} className="size-6" /><span>{product.name.split(" ")[0]}</span></span></Th>)}</Tr></THead>
            <TBody>
              {labels.map((label) => <Tr key={label}>
                <Td>{label}</Td>
                {reported.map((product) => <Td key={product.app}><Cell product={product} label={label} /></Td>)}
              </Tr>)}
            </TBody>
          </Table>
        </Disclosure>
      </div>}

      {/* Open only when a connection needs a step: that is what is wrong, and where Home sends a person to see it.
          Sticky, so connecting them does not shut the list over the answer. */}
      {!demo && <div id="links">
        <StickyDisclosure defaultOpen={behind > 0 || waiting > 0} summary="How your products work together" hint={linksHint}>
          {connect && <div className="mb-3">{connect}</div>}
          {integrations.length > 0
            ? <IntegrationList items={integrations} label="Connections between your products" acts={offers("link-set")} restart={(app) => restartButton(app, productName(app), offers)} />
            : <EmptyState bare title="Nothing to connect yet" hint="Connections appear once two products that work together are installed." />}
        </StickyDisclosure>
      </div>}
    </div>
  );
}
