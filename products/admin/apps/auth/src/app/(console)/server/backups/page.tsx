import { CardBody, CardHeader } from "@brand/react/Card";
import { Card } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Figure, Tiles } from "@brand/react/Figures";
import { Dot } from "@brand/react/Marks";
import { LocalTime } from "@brand/react/LocalTime";
import { Alert } from "@brand/react/Notice";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { formatBytes, formatRelativeTime } from "@codefox/shared/format/index.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { AppMark, appDisplayName } from "@/components/app-mark";
import { RefreshStatus } from "@/components/refresh-status";
import { DemoKeepsOff, ServerActionsOff } from "@/components/server-actions-off";
import { ServerOpButton, ServerOpDialog, ServerOpFailures, ServerOpMenu } from "@/components/server-op";
import { Field, Input, Select } from "@brand/react/controls";
import { WorkspaceHeader } from "@/components/workspace";
import { requireAdmin } from "@/lib/session";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";
import { controlState, tryControlRead } from "@/modules/server-control/client";
import { backupsView, copyState, type BackupRow } from "@/modules/server-control/readers";

export const metadata = { title: "Backups" };
export const dynamic = "force-dynamic";

const DAY = 24 * 60 * 60 * 1000;
const names = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/**
 * Where a product's newest backup is. "Copied" is said only when the server says that backup is in the bucket: a
 * destination that is set, with nothing in it yet, is "Not copied yet".
 */
function copyCell(row: BackupRow) {
  switch (copyState(row)) {
    case "copied": return <Dot tone="success" className="whitespace-nowrap">Copied</Dot>;
    case "pending": return <Dot tone="attention" className="whitespace-nowrap" title="A destination is set, and its newest backup is not there yet. The next backup is copied.">Not copied yet</Dot>;
    case "failed": return <Dot tone="urgent" className="whitespace-nowrap" title={row.copyError ?? undefined}>Copy failed</Dot>;
    case "local": return <span className="whitespace-nowrap">This server only</span>;
    default: return <span className="fx-hint whitespace-nowrap" title={row.error ? undefined : "A destination is set. The server does not say whether its newest backup is there."}>Not known</span>;
  }
}

/**
 * Backups, read from the server and run from here (product owner: actions, not lines to copy). The
 * server takes and keeps them itself; through the control service Admin sees the newest backup of each product,
 * whether a copy of it has left the server, and can ask for one now. Putting a backup back stays on the server:
 * it replaces data, often on a new machine, and Admin may be the thing put back.
 */
export default async function BackupsPage() {
  const admin = await requireAdmin();
  const control = await controlState();
  const view = control.state === "on" ? backupsView(await tryControlRead("backups")) : null;
  // The playground's shared demo shows the backups and runs none (`maySetUp`).
  const owner = maySetUp(admin);
  const canAct = owner && control.state === "on" && control.info.ops.includes("backup-run");
  const name = (id: string) => appDisplayName(id as AppId);
  const list = (ids: readonly string[]) => names.format(ids.map(name));
  const stale = view?.oldest ? Date.now() - view.oldest.getTime() > 1.5 * DAY : false;
  const backed = view ? view.rows.length - view.missing.length : 0;
  // A destination is set for at least one product: the copy can be changed or stopped, and its state is worth saying.
  const copying = view ? view.rows.some((row) => row.offsite) : false;
  const failed = view?.rows.find((row) => copyState(row) === "failed");
  // Where the copies stand, in one line beside the destination. A failed copy has the alert above instead.
  const copyLine: { tone: "success" | "attention" | "neutral"; text: string } | null = !view || !copying || view.copyFailed.length > 0 ? null
    : view.uncopied.length > 0 ? { tone: "attention", text: `${view.copied.length === 0 ? "The next backup is the first to be copied." : `The newest backup of ${list(view.uncopied)} is not in the bucket yet.`} Old backups stay on this server; a copy leaves with each new one.${canAct ? " Back up now to copy today." : ""}` }
    : view.onsiteOnly.length > 0 ? { tone: "attention", text: `${list(view.onsiteOnly)} ${view.onsiteOnly.length === 1 ? "is" : "are"} kept on this server only.` }
    : view.copied.length < view.rows.length ? { tone: "neutral", text: "The server does not say whether the copies arrived." }
    : { tone: "success", text: "The newest backup of every product is in the bucket." };

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Backups" description="Copies of each product's data." actions={control.state === "on" ? <>
        <RefreshStatus />
        {canAct && <ServerOpButton op="backup-run" fields={{ product: "all" }} label="Back up now" icon="archive" variant="primary" size="default" done="Every product is backed up." />}
      </> : undefined} />
      {isDemoVisitor(admin) && <DemoKeepsOff />}
      {owner && control.state !== "on" && <ServerActionsOff state={control.state} />}
      {/* What a button on this page could not do, with the server's reason, until it is dismissed. */}
      <ServerOpFailures />

      {view && failed && <Alert tone="danger" title="The last off-site copy failed">
        {failed.copyError} The backups are still on this server. Check the destination below, then back up again.
      </Alert>}

      {/* Two figures a person acts on: a product with no backup, and how far behind the oldest one is. The schedule
          and the off-site copy are said where they are set. */}
      {view && <Tiles label="Backups at a glance" layout="hero">
        <Figure lead name="Backed up" value={backed} unit={`of ${view.rows.length} products`} tone={view.missing.length > 0 ? "urgent" : view.unscheduled.length > 0 ? "attention" : "plain"} act={view.missing.length > 0}
          detail={view.missing.length > 0 ? `${list(view.missing)} ${view.missing.length === 1 ? "has" : "have"} no backup yet` : view.unscheduled.length > 0 ? `${list(view.unscheduled)} ${view.unscheduled.length === 1 ? "is" : "are"} backed up only when asked` : "Every product has one the server can put back"} />
        <Figure name="Oldest backup" value={view.oldest ? formatRelativeTime(view.oldest) : "None yet"} tone={stale ? "attention" : "plain"} detail={stale ? "Older than a day and a half" : "No product is further behind"} />
      </Tiles>}

      {view && control.state === "on" && control.info.ops.includes("backup-offsite-set") && <Card id="offsite">
        <CardHeader title="Off-site copy" ruled
          actions={owner && <>
            {copying && control.info.ops.includes("backup-offsite-clear") && <ServerOpButton op="backup-offsite-clear" label="Stop the copy" done="Backups now stay on this server only." confirm={"Stop copying backups off-site?\n\nBackups stay on this server only. What is already in the bucket is left as it is."} />}
            <ServerOpDialog op="backup-offsite-set" trigger={copying ? "Change" : "Set up"} variant={copying ? "secondary" : "primary"} title="Off-site copy" description="Create a bucket with your storage provider and a key that may write to it, then paste them here. Every product's next backup is copied there; the backups already on this server are not." done="The destination is saved. The next backup is the first to be copied." submit="Save destination">
              {copying && <input type="hidden" name="force" value="true" />}
              <Field label="Storage"><Select name="provider" defaultValue="s3" required><option value="s3">Amazon S3, or anything S3-compatible</option><option value="b2">Backblaze B2</option></Select></Field>
              <Field label="Bucket"><Input name="bucket" placeholder="company-backups" autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>
              <Field label="Folder" hint="Optional. A folder inside the bucket."><Input name="prefix" placeholder="suite" autoComplete="off" autoCapitalize="none" spellCheck={false} /></Field>
              <Field label="Endpoint" hint="Only for S3-compatible storage that is not Amazon's, such as Hetzner or Cloudflare R2."><Input name="endpoint" placeholder="https://fsn1.your-objectstorage.com" autoComplete="off" autoCapitalize="none" spellCheck={false} /></Field>
              <Field label="Region" hint="Optional."><Input name="region" placeholder="eu-central-1" autoComplete="off" autoCapitalize="none" spellCheck={false} /></Field>
              <Field label="Key ID"><Input name="accessKeyId" autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>
              <Field label="Key secret" hint="It is never shown again."><Input name="secretAccessKey" type="password" autoComplete="off" required /></Field>
            </ServerOpDialog>
          </>} />
        <CardBody>
          <div className="grid gap-2">
            <p>{view.destination?.bucket ? `Copies go to the bucket ${view.destination.bucket}${view.destination.provider === "b2" ? ", on Backblaze B2" : ""}.` : "No destination yet. Losing this server would lose the data."}</p>
            {copyLine && <p><Dot tone={copyLine.tone}>{copyLine.text}</Dot></p>}
            <p className="fx-hint">Copies are encrypted on the server first. The passphrase stays on it.</p>
          </div>
        </CardBody>
      </Card>}

      {view && <Card id="backups">
        <CardHeader title="Each product" ruled />
        <Table embedded caption="The newest backup of each product" density="compact" stack="line">
          <THead><Tr><Th>Product</Th><Th>Last backup</Th><Th>Size</Th><Th>Off-site</Th>{canAct && <Th><span className="sr-only">Actions</span></Th>}</Tr></THead>
          <TBody>
            {view.rows.map((row) => <Tr key={row.product}>
              <Td><IdentCell lead={<AppMark appId={row.product as AppId} className="size-8" />} title={name(row.product)} titleText={name(row.product)} /></Td>
              <Td className="whitespace-nowrap">{row.at ? <LocalTime at={row.at} format="relative" /> : <Dot tone="urgent" title={row.error ?? undefined}>{row.error ? "Could not be read" : "None yet"}</Dot>}</Td>
              {/* On a phone the row's second line holds when and where; the size is the one to give up. */}
              <Td className="whitespace-nowrap max-sm:hidden">{row.bytes !== null ? formatBytes(row.bytes) : <span className="fx-hint">Not known</span>}</Td>
              <Td>{copyCell(row)}</Td>
              {canAct && <Td><ServerOpMenu name={name(row.product)} entries={[{ label: "Back up", op: "backup-run", fields: { product: row.product }, done: `${name(row.product)} is backed up.` }]} /></Td>}
            </Tr>)}
          </TBody>
        </Table>
        <CardBody size="sm"><p className="fx-hint">Putting a backup back is done on the server, not here: it replaces data.</p></CardBody>
      </Card>}

      {control.state === "on" && !view && <Card><EmptyState title="The server did not say" hint="It answered, but not with its backups. Check again in a moment." /></Card>}
      {/* Backups stays in the sidebar on every server (no hidden rows): here the page says why it is empty and what
          would fill it, never a command to copy. */}
      {control.state === "off" && <Card><EmptyState title="Admin cannot see this server's backups" hint="Admin reads backups through the server's control service, and this server does not run it, so whether its products are backed up is not known here. On a server installed with Foxden the control service is on: each product's newest backup, its off-site copy and a Back up now button then show on this page." /></Card>}
      {!owner && control.state === "unreachable" && <Card><EmptyState title="The server is not answering" hint="Each product's backups show here again when it answers. Check again in a moment." /></Card>}
    </div>
  );
}
