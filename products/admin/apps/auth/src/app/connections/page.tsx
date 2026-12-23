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
import { SuiteHead } from "@brand/react/SuiteHead";
import { AuthShell } from "@/components/auth-shell";
import { Button } from "@/components/ui";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { grantsForIdentity } from "@/modules/grants/service";
import { keyExpired, listMcpKeys, maySuiteConnect } from "@/modules/mcp-keys/service";
import { keysRunningSchedules } from "@/modules/suite-schedules/service";
import { suiteRunWithoutAsking } from "@/modules/orgs/service";
import { listStandingReads } from "@/modules/suite-read/standing";
import { resolveReach } from "@/suite-mcp/reach";
import { redirect } from "next/navigation";
import { getProfile } from "@/modules/profile/service";
import { ProfileFrame, withFrom } from "../profile/frame";
import { revokeOwnConnection } from "./actions";
import { ClientPicker } from "./client-picker";
import { connectionApps } from "./reach-summary";
import { StandingReads } from "./standing-reads";

// Not "Connections": that is the server's page, and two pages cannot share a name.
const TITLE = "Connect your assistant";
export const metadata = { title: TITLE };
export const dynamic = "force-dynamic";

/**
 * How to connect is public: the address and the client lines are the same for everybody and hold nothing
 * secret. What a connection reaches, the organisation's setting and a person's connections need a session.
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

  const [mine, canConnect, standing, grants] = await Promise.all([
    listMcpKeys(db, identity.identityId),
    maySuiteConnect(db, identity.identityId),
    listStandingReads(db, identity.identityId),
    grantsForIdentity(db, identity.identityId),
  ]);
  // An expired key stays here while a scheduled job still runs on it: a job ignores its key's expiry, so only
  // disconnecting stops it.
  const scheduled = await keysRunningSchedules(db, mine.filter((k) => !k.revokedAt && keyExpired(k.expiresAt)).map((k) => k.id));
  const keys = mine.filter((k) => !k.revokedAt && (!keyExpired(k.expiresAt) || scheduled.has(k.id)));
  // A product the person uses, or one they still allow, so they can always take it back.
  const holds = new Set<string>(grants.map((g) => g.app));
  const awayReads = standing.filter((row) => row.since !== null || holds.has(row.requester));
  const [apps, withoutAsking] =
    canConnect && !disabled
      ? await Promise.all([
          // The gateway's own answer, so the list is exactly what a connection reaches.
          resolveReach(db, identity.identityId, env() as unknown as Record<string, string | undefined>).then(connectionApps),
          suiteRunWithoutAsking(db, identity.orgId),
        ])
      : ([null, false] as const);

  const profile = await getProfile(db, identity.identityId);
  if (!profile) redirect("/signin");

  return (
    <ProfileFrame profile={profile} from={from} wide fox={<ConnectFox />}>
      <Heading level="h2" />

      {disabled ? <Unavailable />
        : canConnect && apps ? <section className="mt-5 space-y-5" aria-label="Connect an assistant">
          <ConnectSteps origin={origin} />

          {apps.reached.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-label="What your assistant reaches">
            {apps.reached.map((app) => (
              <span key={app.app} className="inline-flex items-center gap-1.5 text-sm text-fg">
                <SuiteHead app={app.app} tile size={20} />{app.name}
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

      <StandingReads rows={awayReads} />

      <p className="mt-6 flex flex-wrap gap-x-4"><a className="admin-text-link" href={withFrom("/waiting", from)}>Waiting for your OK</a><a className="admin-text-link" href={withFrom("/profile", from)}>Your profile</a></p>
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

function ConnectFox() {
  return <Fox moment="perched" welcomeBack celebrates className="fx-screen-fox" />;
}

function Unavailable() {
  return <p role="status" className="mt-5 text-sm text-muted-fg">Assistant connections are temporarily unavailable on this installation.</p>;
}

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
