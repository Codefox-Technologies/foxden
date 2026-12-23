import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, Chip, Field, Input } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { Accordion } from "@brand/react/Navigation";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { MAILBOX_KEYS, STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { appDisplayName } from "@/components/app-mark";
import { ServerOpButton, ServerOpDialog, ServerOpFailures, ServerOpSwitch } from "@/components/server-op";
import { WorkspaceHeader } from "@/components/workspace";
import { requireAdmin } from "@/lib/session";
import { maySetUp } from "@/modules/signin/demo-door";
import { loadWorkspace } from "@/lib/workspace";
import { controlState, tryControlRead } from "@/modules/server-control/client";
import { clearsToOn, configGroups, configView, type ConfigKey } from "@/modules/server-control/readers";
import { CAPTCHA_KEYS, CaptchaSection, hasCaptcha } from "./captcha-section";
import { MailboxSection, hasMailbox } from "./mailbox-section";

export const metadata = { title: "Product settings" };
export const dynamic = "force-dynamic";

const words = (key: string) => { const text = key.toLowerCase().replace(/_+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };

/**
 * The server never sends a value, so a form starts empty. What every product shares is set on Connections and
 * is not listed here. A change takes effect when the product restarts.
 */
export default async function ProductSettingsPage({ params }: { params: Promise<{ app: string }> }) {
  const [admin, { app }, workspace, control] = await Promise.all([requireAdmin(), params, loadWorkspace(), controlState()]);
  const own = app === "management" && control.state === "on" && control.info.products.includes("management");
  const product = own ? { id: "management" as AppId, name: appDisplayName("management") } : workspace.products.find((row) => row.id === app);
  if (!product) notFound();
  // The demo shows a product's settings and changes none.
  const owner = maySetUp(admin);
  const canAsk = control.state === "on" && control.info.reads.includes("config");
  const keys = canAsk ? configView(await tryControlRead("config", product.id as AppId)) : null;
  const offers = (op: string) => owner && control.state === "on" && control.info.ops.includes(op);
  // One setting, not three rows: the keys work only together.
  const captcha = keys !== null && hasCaptcha(keys);
  // Likewise: two values that work only together.
  const mailbox = keys !== null && hasMailbox(keys);
  const together: readonly string[] = [...(captcha ? CAPTCHA_KEYS : []), ...(mailbox ? MAILBOX_KEYS : [])];
  const groups = configGroups((keys ?? []).filter((row) => !together.includes(row.key)));
  const mirror = own ? null : workspace.products.find((row) => row.id === app)?.mirror ?? null;
  const shown = (captcha ? 1 : 0) + (mailbox ? 1 : 0) + groups.needed.length + groups.main.length + groups.more.length + groups.kept.length;

  const row = (setting: ConfigKey) => (
    <SettingsRow key={setting.key} icon={<Icon name={setting.secret ? "key-round" : "sliders-horizontal"} />} label={words(setting.key)} hint={<>{setting.about && <>{setting.about} </>}<code className="fx-code">{setting.key}</code></>}>
      <span className="inline-flex flex-wrap items-center justify-end gap-2">
        {setting.web && setting.shape !== null && setting.on !== null && offers("config-set") && offers("config-unset")
          ? <ServerOpSwitch op="config-set" fields={{ product: product.id, key: setting.key, value: "1" }} opOff="config-unset" fieldsOff={{ product: product.id, key: setting.key }} on={setting.on} label={`${words(setting.key)} is ${setting.on ? "on" : "off"} for ${product.name}`} doneOn={`${words(setting.key)} is on. Restart ${product.name} to use it.`} doneOff={`${words(setting.key)} is off. Restart ${product.name} to use it.`} />
          : <>
            <Chip tone={setting.set ? "success" : setting.required ? "warning" : "neutral"} title={setting.web ? undefined : (setting.refusal ?? undefined)}>{setting.set ? "Set" : setting.required ? "Needed" : "Not set"}</Chip>
            {setting.web && offers("config-set") && <ServerOpDialog op="config-set" trigger={setting.set ? "Change" : "Set"} variant={setting.required && !setting.set ? "primary" : "secondary"} title={words(setting.key)} description={<>{setting.about ?? "A setting of this product."} It applies when {product.name} restarts.{setting.set ? " The current value is never shown: type the new one." : ""}</>} done={`${words(setting.key)} is saved. Restart ${product.name} to use it.`} submit="Save">
              <input type="hidden" name="product" value={product.id} />
              <input type="hidden" name="key" value={setting.key} />
              <Field label="Value" hint={setting.hint ?? (setting.secret ? "It is never shown again." : undefined)}><Input name="value" type={setting.secret ? "password" : "text"} autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>
            </ServerOpDialog>}
            {setting.web && setting.set && !setting.required && offers("config-unset") && <ServerOpButton op="config-unset" fields={{ product: product.id, key: setting.key }} label="Clear" variant="ghost" done={`${words(setting.key)} is cleared. Restart ${product.name} to apply it.`} confirm={`Clear ${words(setting.key)}?\n\n${clearsToOn(setting.key) ? `What it switches off in ${product.name} comes back on` : `What depends on it in ${product.name} stops working`} once it restarts.`} />}
          </>}
      </span>
    </SettingsRow>
  );

  const folded = [
    ...(groups.more.length > 0 ? [{ value: "more", title: "More settings", meta: <Chip tone="neutral">{groups.more.length}</Chip>, content: <>
      <p className="fx-hint">The product does not describe these, so they go by name.</p>
      {groups.more.map(row)}
    </> }] : []),
    ...(groups.kept.length > 0 ? [{ value: "kept", title: "Kept by the server", meta: <Chip tone="neutral">{groups.kept.length}</Chip>, content: <>
      <p className="fx-hint">The server made these at install, or they tie {product.name} to its database and your other products. They are shown, not changed here.</p>
      {groups.kept.map(row)}
    </> }] : []),
  ];

  return (
    <div className="admin-page">
      <WorkspaceHeader title={product.name} description="Its own settings on the server." back={{ href: "/products", label: "Products" }}
        actions={offers("restart") && <ServerOpButton op="restart" fields={{ product: product.id }} label="Restart to apply" icon="refresh" size="default" done={`${product.name} is back, with its settings as they are now.`}
          confirm={own ? `Restart ${product.name}?\n\nThis console is away for a minute or two, and this page carries on by itself.` : `Restart ${product.name}?\n\nPeople using it are interrupted for a minute or two.`} />} />
      <ServerOpFailures />

      {keys === null && <Card><EmptyState title="Nothing to show for this product" hint={control.state === "unreachable" ? "The server did not answer just now. Try again in a moment." : "Its settings are kept on the server, and Admin does not read them on this server."} /></Card>}

      {keys !== null && <div className="admin-settings">
        {groups.needed.length > 0 && <SettingsGroup title={`Needed (${groups.needed.length})`}>{groups.needed.map(row)}</SettingsGroup>}
        {captcha && <CaptchaSection product={product} keys={keys} canSet={offers("captcha-set")} canClear={offers("captcha-clear")} />}
        {mailbox && <MailboxSection product={product} origin={originFor(product.id as AppId, process.env)} keys={keys}
          arrived={mirror?.config?.links?.some((end) => end.id === STEP_FACTS.culpeoMailArrived && end.ready) ?? false}
          canSend={mirror?.config?.items.some((item) => item.id === "email" && item.status === "ready") ?? false}
          canSet={offers("config-set") && offers("restart")} />}
        {groups.main.length > 0 && <SettingsGroup title="Settings" description="A change takes effect when the product restarts.">{groups.main.map(row)}</SettingsGroup>}
        {folded.length > 0 && <Card><Accordion flush type="multiple" aria-label="The rest of this product's settings" items={folded} /></Card>}
        {shown === 0 && <Card><EmptyState title="Nothing of its own to set" hint="What it needs is shared with the others, on Connections." /></Card>}
        <p className="fx-hint">Email, Google and Microsoft are shared by every product: set them once on <Link className="admin-text-link" href="/server/connections">Connections</Link>.</p>
      </div>}
    </div>
  );
}
