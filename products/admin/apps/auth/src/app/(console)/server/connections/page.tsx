import Link from "next/link";
import type { ReactNode } from "react";
import { CardBody, CardHeader } from "@brand/react/Card";
import { Card, Chip, Field, Input, buttonClass } from "@brand/react/controls";
import { GoogleMark, Icon, MicrosoftMark } from "@brand/react/icons";
import { RefreshStatus } from "@/components/refresh-status";
import { DemoKeepsOff, ServerActionsOff } from "@/components/server-actions-off";
import { ServerOpDialog } from "@/components/server-op";
import { WorkspaceHeader } from "@/components/workspace";
import { emailSignInConfig } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";
import { loadWorkspace } from "@/lib/workspace";
import { CopyField } from "@brand/react/copy";
import { controlState, tryControlRead } from "@/modules/server-control/client";
import { redirectsView } from "@/modules/server-control/readers";
import { readSetup, type SetupProduct } from "@/modules/setup/service";

export const metadata = { title: "Connections" };
export const dynamic = "force-dynamic";

const names = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

interface Shared { tone: "success" | "warning" | "neutral"; state: string; detail: string; set: boolean }

/**
 * One shared thing across the products that report it: who has it, who needs it, who could have it. The label is
 * the one each product reports it under (`@codefox/shared/contracts/config-state.ts`), so this page and Products
 * can never name a thing two ways.
 */
function shared(products: readonly SetupProduct[], label: string): Shared {
  const lines = products.flatMap((product) => product.lines.filter((line) => line.label === label).map((line) => ({ name: product.name, tone: line.tone })));
  const of = (tone: "ready" | "attention" | "optional") => lines.filter((line) => line.tone === tone).map((line) => line.name);
  const [ready, missing, open] = [of("ready"), of("attention"), of("optional")];
  if (lines.length === 0) return { tone: "neutral", state: "Not reported", detail: "No product reports this yet.", set: false };
  // Up to three names in full; more are counted, so a card stays one short line however many products there are.
  const some = (who: readonly string[]) => (who.length <= 3 ? names.format(who) : `${who.length} products`);
  const detail = [
    ready.length > 0 ? `Working in ${some(ready)}.` : null,
    missing.length > 0 ? `${some(missing)} ${missing.length === 1 ? "needs" : "need"} it.` : null,
    open.length > 0 ? `${some(open)} could use it too.` : null,
  ].filter(Boolean).join(" ");
  if (missing.length > 0) return { tone: "warning", state: ready.length === 0 ? "Needs setting up" : `Missing in ${missing.length} of ${lines.length}`, detail, set: ready.length > 0 };
  if (ready.length === 0) return { tone: "neutral", state: "Not connected", detail, set: false };
  return { tone: "success", state: "Connected", detail, set: true };
}

/** One thing every product shares: its mark and name, its state and the button that changes it, then what it is for and who uses it. */
function Tile({ id, mark, name, about, state, action }: { id: string; mark: ReactNode; name: string; about: string; state: Shared; action: ReactNode }) {
  return (
    <Card id={id}>
      <CardHeader glyph={mark} title={name} aside={<Chip tone={state.tone}>{state.state}</Chip>} actions={action || undefined} ruled />
      <CardBody className="grid content-start gap-2">
        <p className="fx-hint">{about}</p>
        <p>{state.detail}</p>
      </CardBody>
    </Card>
  );
}

/**
 * What every product on this server shares, each set once and each a button (product owner: actions,
 * not lines to copy): the email sender, the Google and Microsoft clients, the AI providers. A change is saved on the
 * server by the same `foxden` command the CLI runs, through the control service, and the products that use it are
 * restarted. While server actions are off the page shows what is set, without buttons.
 */
export default async function ConnectionsPage() {
  const admin = await requireAdmin();
  const [products, workspace, control] = await Promise.all([readSetup(), loadWorkspace(), controlState()]);
  // The playground's shared demo shows what is set and changes none of it (`maySetUp`).
  const demo = isDemoVisitor(admin);
  const canAct = maySetUp(admin) && control.state === "on";
  const offers = (op: string) => canAct && control.info!.ops.includes(op);
  const mail = emailSignInConfig();
  const providers = workspace.providers?.length ?? 0;
  const [email, google, microsoft] = [shared(products, "Email"), shared(products, "Google"), shared(products, "Microsoft")];
  const verb = (state: Shared) => (state.set ? "Change" : "Set up");
  // The addresses a provider must be told about before its client works: the server's own list, so nobody looks
  // for them in a terminal. Empty when the server does not offer the read.
  const redirects = control.state === "on" && control.info.reads.includes("redirects") ? redirectsView(await tryControlRead("redirects")) : { google: [], microsoft: [] };
  const register = (urls: readonly string[], where: string) => urls.length > 0 && <div className="grid gap-2">
    <p className="fx-hint">In {where}, add each of these as an authorised redirect address:</p>
    {urls.map((url) => <CopyField key={url} label={`Redirect address ${url}`} value={url} />)}
  </div>;

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Connections" description="What every product on this server shares, each set once." actions={<RefreshStatus />} />
      {demo && <DemoKeepsOff />}
      {maySetUp(admin) && control.state !== "on" && <ServerActionsOff state={control.state} />}

      <div className="admin-two-columns">
        <Tile id="email" mark={<Icon name="mail" />} name="Email" about="Sign-in links, invitations and each product's own mail." state={mail ? { ...email, detail: `${email.detail} Admin sends from ${mail.from}.` } : email}
          action={offers("email-set") && (
            <ServerOpDialog op="email-set" trigger={verb(email)} variant={email.set ? "secondary" : "primary"} title="Email sender" description="One sender for every product. Verify the sender's domain with your mail provider first. The products that send email restart when you save." done="The email sender is saved." submit="Save sender">
              <Field label="Sender" hint="The name and address your emails come from."><Input name="from" placeholder="Company <hello@company.com>" defaultValue={mail?.from ?? ""} autoComplete="off" /></Field>
              <Field label="Provider key" hint="Your Resend API key. Leave blank to keep the one already saved. It is never shown again."><Input name="apiKey" type="password" placeholder="re_…" autoComplete="off" /></Field>
            </ServerOpDialog>
          )} />

        <Tile id="google" mark={<GoogleMark size={22} />} name="Google" about="Sign-in, calendar and mail with Google." state={google}
          action={offers("suite-set") && (
            <ServerOpDialog op="suite-set" trigger={verb(google)} variant={google.set ? "secondary" : "primary"} title="Google client" description="Create an OAuth client in Google Cloud, then paste its ID and secret here. Every product uses this one client, and restarts when you save." done="The Google client is saved." submit="Save client">
              <p className="fx-hint">In Google Cloud, enable the Gmail, Google Calendar, People and Admin SDK APIs your products use, and choose the consent screen&apos;s audience.</p>
              {register(redirects.google, "your Google client")}
              {google.set && <input type="hidden" name="force" value="true" />}
              <Field label="Client ID"><Input name="fact:GOOGLE_CLIENT_ID" placeholder="1234567890-abc.apps.googleusercontent.com" autoComplete="off" required /></Field>
              <Field label="Client secret" hint="It is never shown again."><Input name="fact:GOOGLE_CLIENT_SECRET" type="password" autoComplete="off" required /></Field>
            </ServerOpDialog>
          )} />

        <Tile id="microsoft" mark={<MicrosoftMark size={22} />} name="Microsoft" about="Sign-in, calendar and mail with Microsoft 365." state={microsoft}
          action={offers("suite-set") && (
            <ServerOpDialog op="suite-set" trigger={verb(microsoft)} variant={microsoft.set ? "secondary" : "primary"} title="Microsoft client" description="Register an app in Microsoft Entra, then paste its ID and secret here. Every product uses this one app, and restarts when you save." done="The Microsoft client is saved." submit="Save client">
              <p className="fx-hint">In Entra, add the optional ID claims <code className="fx-code">email</code> and <code className="fx-code">xms_edov</code> under Token configuration: without <code className="fx-code">xms_edov</code> every Microsoft sign-in is refused.</p>
              {register(redirects.microsoft, "your Microsoft app")}
              {microsoft.set && <input type="hidden" name="force" value="true" />}
              <Field label="Application (client) ID"><Input name="fact:ENTRA_CLIENT_ID" placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" required /></Field>
              <Field label="Client secret" hint="It is never shown again."><Input name="fact:ENTRA_CLIENT_SECRET" type="password" autoComplete="off" required /></Field>
              <Field label="Allowed tenants" hint="Optional. Directory (tenant) IDs whose members may join without an invitation, separated by commas. Without any, Microsoft sign-in follows the same rules as Google, which needs a multitenant app. Leave blank to keep what is set."><Input name="fact:ENTRA_ALLOWED_TENANTS" autoComplete="off" /></Field>
            </ServerOpDialog>
          )} />

        <Tile id="ai" mark={<Icon name="sparkles" />} name="AI providers" about="One set of keys for every product."
          state={providers > 0 ? { tone: "success", state: "Connected", detail: `${providers} provider${providers === 1 ? "" : "s"} connected.`, set: true } : { tone: "warning", state: "Needs setting up", detail: "No provider is connected, so AI is off in every product.", set: false }}
          action={!demo && <Link href="/usage#providers" className={buttonClass({ variant: providers > 0 ? "secondary" : "primary", size: "sm" })}>{providers > 0 ? "Manage keys" : "Add a key"}</Link>} />
      </div>
    </div>
  );
}
