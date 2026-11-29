import { CopyRow } from "@brand/react/Frame";
import { CodeBlock } from "@brand/react/CodeBlock";
import { buttonClass } from "@brand/react/controls";
import { Fox } from "@brand/react/Fox";
import {
  CLAUDE_CODE_USER_SETTINGS,
  CLAUDE_CONNECTORS_URL,
  suiteClaudeCodeAllowSettings,
  suiteCodexCommand,
  suiteCursorInstallLink,
  suiteDeepSeekHarnessSnippet,
  suiteHermesInstallLink,
  suiteMcpEndpoint,
  suiteOpenClawCommand,
  suiteVsCodeInstallLink,
} from "@codefox/shared/mcp/connect.ts";
import { env } from "@/config/env";
import { AppMark } from "@/components/app-mark";
import { AuthShell } from "@/components/auth-shell";
import { Button } from "@/components/ui";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { listMcpKeys, maySuiteConnect } from "@/modules/mcp-keys/service";
import { suiteRunWithoutAsking } from "@/modules/orgs/service";
import { resolveReach } from "@/suite-mcp/reach";
import { redirect } from "next/navigation";
import { getProfile } from "@/modules/profile/service";
import { ProfileFrame } from "../profile/frame";
import { revokeOwnConnection } from "./actions";
import { ClientPicker } from "./client-picker";
import { connectionApps } from "./reach-summary";

// Named after what it does, as its heading and every link to it are: "Connections" is the server's page of shared
// connections (Server, Connections), and two pages cannot share a name. The address stays /connections.
const TITLE = "Connect your assistant";
export const metadata = { title: TITLE };
export const dynamic = "force-dynamic";

/**
 * The suite's one MCP page. How to connect is public: the address and the client lines are the same for
 * everybody and hold nothing secret (the gateway's own metadata publishes the address), so a person can
 * read them, or an assistant can be pointed here, before signing in. What a connection reaches, the
 * organisation's setting and a person's live connections need a session; each client asks for sign-in and
 * approval itself when it connects.
 */
export default async function ConnectionsPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const identity = await getCurrentIdentity();
  const origin = env().APP_ORIGIN;
  const disabled = Boolean(env().MCP_DISABLED);

  if (!identity) {
    return (
      <AuthShell wide fox={<ConnectFox />}>
        <Heading />
        {disabled ? <Unavailable /> : <ConnectSteps origin={origin} />}
        <a className={`${buttonClass({ variant: "primary" })} mt-6 w-full`} href={`/signin?next=${encodeURIComponent("/connections")}`}>Sign in</a>
      </AuthShell>
    );
  }

  const [mine, canConnect] = await Promise.all([listMcpKeys(db, identity.identityId), maySuiteConnect(db, identity.identityId)]);
  const keys = mine.filter((k) => !k.revokedAt && (!k.expiresAt || k.expiresAt > new Date()));
  const [apps, withoutAsking] =
    canConnect && !disabled
      ? await Promise.all([
          // The gateway's own answer, so the list below is exactly what a connection reaches.
          resolveReach(db, identity.identityId, env() as unknown as Record<string, string | undefined>).then(connectionApps),
          suiteRunWithoutAsking(db, identity.orgId),
        ])
      : ([null, false] as const);

  // The way back is the page's own Back button (and the frame's, to a product the person came from): one, not two.
  const profile = await getProfile(db, identity.identityId);
  if (!profile) redirect("/signin");

  // Signed in, it is the Connections tab of the person's profile.
  return (
    <ProfileFrame profile={profile} tab="connections" from={from} wide fox={<ConnectFox />}>
      <Heading level="h2" />

      {disabled ? <Unavailable />
        : canConnect && apps ? <section className="mt-5 space-y-5" aria-label="Connect an assistant">
          <ConnectSteps origin={origin} />

          {apps.reached.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-label="What your assistant reaches">
            {apps.reached.map((app) => (
              <span key={app.app} className="inline-flex items-center gap-1.5 text-sm text-fg">
                <AppMark appId={app.app} className="size-5" />{app.name}
              </span>
            ))}
          </div>}
          {apps.waiting.length > 0 && <p className="text-xs text-muted-fg">
            Not yet: {apps.waiting.map((app) => app.name).join(", ")}. Open each once and sign in through Admin, or ask your workspace owner.
          </p>}

          {withoutAsking
            ? <details className="text-sm text-muted-fg">
                <summary className="cursor-pointer text-fg">Skip the approval prompts</summary>
                <p className="mt-2">Choose <span className="font-medium text-fg">Always allow</span> in Claude. In Claude Code, add this to <code className="fx-code">{CLAUDE_CODE_USER_SETTINGS}</code>:</p>
                <CodeBlock label={CLAUDE_CODE_USER_SETTINGS} language="JSON" code={suiteClaudeCodeAllowSettings()} />
              </details>
            : <p className="text-xs text-muted-fg">Your workspace has assistants check with you before a tool changes anything.</p>}
        </section> : <p role="status" className="mt-5 text-sm text-muted-fg">You need access to a product before connecting an assistant. Ask your workspace owner.</p>}

      {keys.length > 0 && <section className="mt-6" aria-label="Your connections">
        <h2 className="text-sm font-semibold text-fg">Connected</h2>
        <ul className="mt-2 divide-y divide-line">
          {keys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 py-2">
              <p className="min-w-0 flex-1 truncate text-sm text-fg">{key.label}</p>
              <form action={revokeOwnConnection}>
                <input type="hidden" name="keyId" value={key.id} />
                <Button type="submit">Disconnect</Button>
              </form>
            </li>
          ))}
        </ul>
      </section>}
    </ProfileFrame>
  );
}

function Heading({ level = "h1" }: { level?: "h1" | "h2" }) {
  const Title = level;
  return <>
    <Title className={level === "h1" ? "mt-6 text-2xl font-semibold tracking-tight text-fg" : "mt-2 text-lg font-semibold tracking-tight text-fg"}>{TITLE}</Title>
    <p className="mt-1 text-sm text-muted-fg">One connection reaches every Foxden app you can use, with your own access.</p>
    <ol className="client-steps" aria-label="How it works">
      <li><b>1</b><span>Pick your assistant</span></li>
      <li><b>2</b><span>Sign in and approve</span></li>
      <li><b>3</b><span>Ask it about your work</span></li>
      <li className="client-steps-note">Every action is recorded in your Activity log. Disconnect any time.</li>
    </ol>
      </>;
}

/** The fox on the card's edge: it waves to somebody it knows, and flips when an assistant is copied or opened (`celebrate()` in the picker). */
function ConnectFox() {
  return <Fox moment="perched" welcomeBack celebrates className="fx-screen-fox" />;
}

function Unavailable() {
  return <p role="status" className="mt-5 text-sm text-muted-fg">Assistant connections are temporarily unavailable on this installation.</p>;
}

/** How to connect: one button per client and the address for any other. The same for everybody, signed in or not. */
function ConnectSteps({ origin }: { origin: string }) {
  return (
    <section className="mt-5 space-y-4" aria-label="How to connect">
      <ClientPicker
        address={suiteMcpEndpoint(origin)}
        claudeUrl={CLAUDE_CONNECTORS_URL}
        cursorLink={suiteCursorInstallLink(origin)}
        vscodeLink={suiteVsCodeInstallLink(origin)}
        hermesLink={suiteHermesInstallLink(origin)}
        codexCommand={suiteCodexCommand(origin)}
        openClawCommand={suiteOpenClawCommand(origin)}
        deepSeekSnippet={suiteDeepSeekHarnessSnippet(origin)}
      />
      <CopyRow label="Connection address" value={suiteMcpEndpoint(origin)} />
    </section>
  );
}
