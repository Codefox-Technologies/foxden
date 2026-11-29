"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Loader2, Monitor, RotateCw, ShieldAlert, Smartphone } from "lucide-react";
import { Button, Card, Chip, Field, Input } from "@brand/react/controls";
import { withBasePath } from "@codefox/shared/http/base-path";
import { Alert } from "@brand/react/Notice";
import { useSettingsHomes } from "@/components/Providers";
import { platformSupportLabel } from "@/lib/types";

/**
 * Connect the notetaker's accounts.
 *
 * The admin types the bot account's email and password, and the bot-service
 * signs itself in (bot-service/src/connectDriver.ts). What the provider asks of
 * a person comes back here as one small step: a code field, "tap 47 on your
 * phone". The live browser (noVNC) only appears when the provider wants
 * something we can't relay (a captcha, SSO, a security key), or when the admin
 * asks for it, and the sign-in still finishes by itself once they are through.
 *
 * Three accounts: Google (Meet joins), Zoom (for hosts that only admit
 * signed-in Zoom users) and Microsoft 365 (Teams joins as a member of the
 * organization's own tenant). `?account=zoom` / `?account=teams` opens on one.
 */

type Account = "google" | "zoom" | "teams";
type CodeMethod = "sms" | "authenticator" | "email" | "unknown";

type SignState =
  | { phase: "working"; step: "opening" | "email" | "password" | "code" | "finishing" }
  | { phase: "code"; method: CodeMethod; destination?: string; error?: "wrong_code" }
  | { phase: "approve"; number?: string }
  | { phase: "browser"; reason: string }
  | { phase: "error"; error: "wrong_email" | "wrong_password" }
  | { phase: "signed_in" };

interface Status {
  active: boolean;
  account?: Account | null;
  connected: boolean;
  zoomConnected?: boolean;
  teamsConnected?: boolean;
  startedAt: number | null;
  noVncPort?: number;
  sign?: SignState | null;
  last?: { account: Account; startedAt: number; outcome: "signed_in" | "closed" } | null;
  emails?: Partial<Record<Account, string | null>>;
  totpSaved?: Partial<Record<Account, boolean>>;
  keeper?: {
    enabled: boolean;
    accounts: Partial<Record<Account, { outcome: KeeperOutcome; lastCheckAt: number; nextEligibleAt: number }>>;
  };
  error?: string;
  /** Set by the route when it refuses: `managers_only` for a member. */
  code?: string;
}

type KeeperOutcome = "fresh" | "reauthed" | "needs_person" | "error" | "busy" | "unknown";

const ACCOUNTS: readonly Account[] = ["google", "zoom", "teams"];

const META: Record<
  Account,
  {
    name: string;
    provider: string;
    required: boolean;
    why: string;
    without: string;
    placeholder: string;
    /** Whether the bot can use a remembered password later (the server keeps a key for it). */
    canRemember: boolean;
    remember: string;
    success: string;
    /** The Settings key its 2FA setup key is saved under, if the bot can keep one. */
    totpKey?: string;
  }
> = {
  google: {
    name: "Google Meet",
    provider: "Google",
    required: false,
    why: "Needed for meetings that let in signed-in people only, such as calls inside your Google Workspace. Without it the notetaker asks to join as a guest.",
    without: "Not connected",
    placeholder: "notetaker@your-company.com",
    canRemember: true,
    remember: "Keep the password so the notetaker can answer Google's “verify it's you” checks by itself.",
    success: "The notetaker joins Meet as this account from now on.",
    totpKey: "BOT_GOOGLE_TOTP_SECRET",
  },
  zoom: {
    name: platformSupportLabel("zoom"),
    provider: "Zoom",
    required: false,
    why: "Only needed for hosts that admit signed-in Zoom users only.",
    without: "Joins as a guest",
    placeholder: "notetaker@your-company.com",
    canRemember: true,
    remember: "Keep the password so the notetaker can sign in again by itself when Zoom asks.",
    success: "Zoom joins carry this account from now on.",
    totpKey: "BOT_ZOOM_TOTP_SECRET",
  },
  teams: {
    name: platformSupportLabel("teams"),
    provider: "Microsoft",
    required: false,
    why: "Signed in, the notetaker joins your organization's meetings as a member, not an “Unverified” guest.",
    without: "Joins as a guest",
    placeholder: "notetaker@your-company.onmicrosoft.com",
    canRemember: true,
    remember: "Keep the password so the notetaker can sign Teams in again by itself when its session expires.",
    success: "Teams joins in your organization carry this account from now on.",
    totpKey: "BOT_TEAMS_TOTP_SECRET",
  },
};

const STEP_TEXT: Record<Extract<SignState, { phase: "working" }>["step"], string> = {
  opening: "Opening the sign-in page…",
  email: "Checking the email…",
  password: "Checking the password…",
  code: "Checking the code…",
  finishing: "Finishing up…",
};

function isConnected(s: Status | null, a: Account): boolean {
  if (!s) return false;
  return a === "zoom" ? !!s.zoomConnected : a === "teams" ? !!s.teamsConnected : !!s.connected;
}

/**
 * The one-line note about automatic upkeep for an account. The notetaker keeps
 * its own sessions alive and signs back in on its own; the admin only needs to
 * act when it says it can't.
 */
function keeperNote(s: Status | null, a: Account, connected: boolean): { text: string; tone: "muted" | "warn" } | null {
  if (!s?.keeper?.enabled) return null;
  const outcome = s.keeper.accounts?.[a]?.outcome;
  if (outcome === "needs_person") {
    return { text: "Auto-reconnect needs a hand. Sign in again below.", tone: "warn" };
  }
  // Only reassure once a check has actually confirmed the session, and only for
  // a connected account. Before the first check (outcome undefined), or on a
  // transient/busy result, say nothing rather than claim upkeep that hasn't run.
  if (!connected) return null;
  if (outcome === "reauthed") return { text: "Kept signed in automatically (last renewed itself).", tone: "muted" };
  if (outcome === "fresh") return { text: "Kept signed in automatically.", tone: "muted" };
  return null;
}

export default function ConnectPage() {
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState<Account | null>(null);
  const [managersOnly, setManagersOnly] = useState(false);
  const opened = useRef(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async (): Promise<Status | null> => {
    try {
      const r = await fetch("/api/connect", { cache: "no-store" });
      const s: Status = await r.json();
      if (r.status === 403 && s.code === "managers_only") {
        // A member: nothing to show, and not a notetaker that is down.
        setManagersOnly(true);
        setStatus(null);
        return null;
      }
      setStatus(s);
      return s;
    } catch {
      const s: Status = { active: false, connected: false, startedAt: null, error: "bot-service unreachable" };
      setStatus(s);
      return s;
    }
  }, []);

  // Poll fast while a sign-in is live (a code prompt should appear within a
  // second or two of Google asking), slowly otherwise, and not at all while
  // the tab is hidden: a backgrounded tab must not hammer the bot-service.
  const live = !!status?.active;
  useEffect(() => {
    void refresh();
    const every = live ? 1500 : 6000;
    const start = () => {
      if (!pollRef.current) pollRef.current = setInterval(refresh, every);
    };
    const stop = () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refresh();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [refresh, live]);

  // Which account to open on: a live session's, then `?account=`, then Google
  // if it still needs connecting. Read via window.location (not
  // useSearchParams) to avoid a Suspense boundary.
  useEffect(() => {
    if (!status || opened.current) return;
    opened.current = true;
    if (status.active && status.account) return setOpen(status.account);
    const requested = new URLSearchParams(window.location.search).get("account");
    if (requested === "google" || requested === "zoom" || requested === "teams") return setOpen(requested);
    if (!status.connected) setOpen("google");
  }, [status]);

  const settingsHomes = useSettingsHomes();
  const unreachable = !managersOnly && status?.error && !("active" in status && status.active);

  return (
    <main className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-6 sm:py-8 lg:px-10">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        <a href={withBasePath("/")} className="inline-flex w-fit items-center gap-1.5 text-sm text-muted hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to meetings
        </a>

        <div>
          <h1 className="font-display text-xl font-semibold text-foreground">Connect the notetaker</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            The notetaker joins meetings with accounts of its own. Give it each account once and it stays signed in.
            Use accounts made for the notetaker (like <code className="text-foreground/80">notetaker@your-company.com</code>),
            never a person&apos;s own.
          </p>
        </div>

        {managersOnly && (
          <Alert tone="info" title="Only a manager can connect the notetaker.">
            Ask someone who can manage Arctic to connect its accounts.
          </Alert>
        )}

        {unreachable && (
          <Alert
            tone="danger"
            title="Arctic could not reach the notetaker"
            action={
              settingsHomes.serverUrl ? (
                <Button size="sm" variant="primary" onClick={() => (window.location.href = settingsHomes.serverUrl ?? "")}>
                  Open server setup
                </Button>
              ) : undefined
            }
          >
            The notetaker is not answering. Whoever runs the server can restart it from server setup; once it is back, reload this page.
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">Details</summary>
              <code className="font-mono">{status?.error}</code>
            </details>
          </Alert>
        )}

        <div className={unreachable ? "hidden" : managersOnly ? "hidden" : "flex flex-col gap-3"}>
          {ACCOUNTS.map((a) => (
            <AccountCard
              key={a}
              account={a}
              status={status}
              expanded={open === a}
              locked={!!status?.active && status.account !== a}
              onToggle={() => setOpen(open === a ? null : a)}
            >
              {open === a && status && (
                <ConnectFlow
                  account={a}
                  status={status}
                  refresh={refresh}
                  onClose={() => setOpen(null)}
                  onConnected={() => {
                    if (a === "google") router.push("/?bot-connected=1");
                    else setOpen(null);
                  }}
                />
              )}
            </AccountCard>
          ))}
        </div>
      </div>
    </main>
  );
}

function AccountCard({
  account,
  status,
  expanded,
  locked,
  onToggle,
  children,
}: {
  account: Account;
  status: Status | null;
  expanded: boolean;
  locked: boolean;
  onToggle: () => void;
  children?: React.ReactNode;
}) {
  const meta = META[account];
  const connected = isConnected(status, account);
  const email = status?.emails?.[account] ?? null;
  const live = !!status?.active && status.account === account;
  const keeper = keeperNote(status, account, connected);
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5">
        <div className="min-w-[14rem] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">{meta.name}</h2>
            {meta.required ? <Chip tone="quiet">Needed for Meet</Chip> : <Chip tone="quiet">Optional</Chip>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {status === null ? (
              "Checking…"
            ) : live ? (
              "Signing in now…"
            ) : connected ? (
              <>
                Connected{email ? <> as <span className="text-foreground">{email}</span></> : null}. {meta.why}
              </>
            ) : (
              meta.why
            )}
          </p>
          {keeper && (
            <p className={`mt-1 text-xs ${keeper.tone === "warn" ? "text-warning" : "text-muted-foreground"}`}>
              {keeper.text}
            </p>
          )}
        </div>
        <Chip tone={live ? "accent" : connected ? "success" : meta.required ? "warning" : "neutral"}>
          {live ? "Signing in" : connected ? "Connected" : meta.without}
        </Chip>
        {!expanded && (
          <Button size="sm" variant={!connected && meta.required ? "primary" : "secondary"} onClick={onToggle} disabled={locked}>
            {connected ? "Reconnect" : "Connect"}
          </Button>
        )}
      </div>
      {expanded && <div className="border-t border-border px-4 py-4 sm:px-5 sm:py-5">{children}</div>}
    </Card>
  );
}

/**
 * One account's sign-in, from the form to "Connected as …". Everything after
 * the form is derived from the bot-service's status, so a reload mid-sign-in
 * lands on the same step.
 */
function ConnectFlow({
  account,
  status,
  refresh,
  onClose,
  onConnected,
}: {
  account: Account;
  status: Status;
  refresh: () => Promise<Status | null>;
  onClose: () => void;
  onConnected: () => void;
}) {
  const meta = META[account];
  const totpSaved = !!status.totpSaved?.[account];
  const [email, setEmail] = useState(status.emails?.[account] ?? "");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [showTotp, setShowTotp] = useState(false);
  const [remember, setRemember] = useState(meta.canRemember);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{ totpSecret?: string }>({});
  const [memberWarning, setMemberWarning] = useState<string | null>(null);
  const [showBrowser, setShowBrowser] = useState(false);
  const [attempt, setAttempt] = useState<number | null>(null);
  // Held only until the sign-in lands, to save it when "keep the password" is on.
  const keep = useRef<{ email: string; password: string; totpSecret: string } | null>(null);
  const [saved, setSaved] = useState<"saved" | "failed" | null>(null);

  const live = status.active && status.account === account;
  const sign = live ? (status.sign ?? null) : null;
  const done = !live && status.last?.account === account && status.last.outcome === "signed_in" && attempt !== null && status.last.startedAt === attempt;

  useEffect(() => {
    if (live && status.startedAt) setAttempt(status.startedAt);
  }, [live, status.startedAt]);

  // Signed in: save the password if asked, then forget it either way.
  useEffect(() => {
    if (!done || !keep.current) return;
    const k = keep.current;
    keep.current = null;
    setPassword("");
    setTotpSecret("");
    const patch: Record<string, string> = {};
    // Only write a password we actually captured, never blanking an existing one
    // when the admin kept only the 2FA key.
    if (k.password && account === "google") patch.BOT_GOOGLE_PASSWORD = k.password;
    if (k.password && account === "teams") patch.BOT_TEAMS_PASSWORD = k.password;
    if (k.password && account === "zoom") {
      patch.BOT_ZOOM_EMAIL = k.email;
      patch.BOT_ZOOM_PASSWORD = k.password;
    }
    // The 2FA key is saved for every account that can keep one, Teams included.
    const totpKey = META[account].totpKey;
    if (k.totpSecret && totpKey) patch[totpKey] = k.totpSecret;
    if (Object.keys(patch).length === 0) return;
    fetch("/api/settings/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
      .then((r) => setSaved(r.ok ? "saved" : "failed"))
      .catch(() => setSaved("failed"));
  }, [done, account]);

  const post = async (body: Record<string, unknown>): Promise<{ ok: boolean; json: Record<string, unknown> }> => {
    const r = await fetch("/api/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, ...body }),
    });
    const json = await r.json().catch(() => ({}));
    if (r.status === 403) {
      const error = json.code === "operator_only" && typeof json.error === "string" ? json.error : "Only a manager can connect the notetaker.";
      return { ok: false, json: { error } };
    }
    return { ok: r.ok, json };
  };

  const start = async (opts: { withPassword: boolean; allowMember?: boolean }) => {
    setBusy(true);
    setErr(null);
    setFieldErr({});
    setMemberWarning(null);
    setSaved(null);
    try {
      const { ok, json } = await post({
        action: "start",
        email: email.trim() || undefined,
        password: opts.withPassword ? password : undefined,
        totpSecret: opts.withPassword && totpSecret.trim() ? totpSecret.trim() : undefined,
        remember: opts.withPassword && remember && meta.canRemember,
        allowMember: opts.allowMember,
      });
      if (!ok) {
        if (json.code === "member_account") setMemberWarning(String(json.error));
        else if (json.field === "totpSecret") setFieldErr({ totpSecret: String(json.error) });
        else setErr(String(json.error ?? "Something went wrong"));
        return;
      }
      // Keep the password only when "keep" is on and the account can reuse one;
      // keep the 2FA key whenever one was entered, which is what makes a later
      // sign-in unattended.
      const keepPassword = opts.withPassword && remember && meta.canRemember;
      const keepTotp = opts.withPassword && !!totpSecret.trim();
      keep.current =
        keepPassword || keepTotp
          ? { email: email.trim(), password: keepPassword ? password : "", totpSecret: keepTotp ? totpSecret.trim() : "" }
          : null;
      setShowBrowser(!opts.withPassword);
      if (typeof json.startedAt === "number") setAttempt(json.startedAt);
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    keep.current = null;
    try {
      // Closing the browser still keeps a sign-in that did land.
      await post({ action: "stop" });
      await refresh();
    } finally {
      setBusy(false);
      setShowBrowser(false);
    }
  };

  if (done) {
    const connectedAs = status.emails?.[account];
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="inline-flex items-center gap-2 text-sm font-medium text-success">
          <CheckCircle2 className="h-5 w-5" />
          Connected{connectedAs ? ` as ${connectedAs}` : ""}
        </p>
        <p className="text-sm text-muted-foreground">{meta.success}</p>
        {saved === "saved" && (
          <p className="text-xs text-muted-foreground">Sign-in details are kept on the server. Connect again if you rotate them.</p>
        )}
        {saved === "failed" && (
          <p className="text-xs text-warning">
            Connected, but the password couldn&apos;t be kept, so the notetaker can&apos;t re-verify by itself. Connect again to retry.
          </p>
        )}
        <Button variant="primary" onClick={onConnected}>
          Done
        </Button>
      </div>
    );
  }

  // The form: before any attempt, after a cancel, and after a wrong email or password.
  if (!sign || sign.phase === "error") {
    const fieldError =
      sign?.phase === "error"
        ? sign.error === "wrong_email"
          ? { email: `${meta.provider} doesn't know this email.` }
          : { password: "That password didn't work. Check it and try again." }
        : {};
    return (
      <form
        className="flex max-w-md flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void start({ withPassword: true });
        }}
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          Sign the notetaker in with its own {meta.provider} account. If {meta.provider} asks for a code or a tap on a
          phone, you&apos;ll be asked for it here.
        </p>
        <Field label="Email" error={fieldError.email}>
          <Input
            type="email"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder={meta.placeholder}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setMemberWarning(null);
            }}
          />
        </Field>
        <Field label="Password" error={fieldError.password}>
          <PasswordInput value={password} onChange={setPassword} />
        </Field>

        {showTotp || totpSaved ? (
          <Field
            label="Authenticator setup key"
            error={fieldErr.totpSecret}
            hint={
              totpSaved
                ? "A 2FA key is saved for this account. Leave this blank to keep it, or paste a new one to replace it."
                : `Paste the base32 key (or otpauth:// link) from the account's two-factor setup, the one you'd scan into an authenticator app. The notetaker then answers ${meta.provider}'s code prompts itself.`
            }
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder={totpSaved ? "•••• saved, leave blank to keep" : "JBSW Y3DP EHPK 3PXP …"}
              value={totpSecret}
              onChange={(e) => {
                setTotpSecret(e.target.value);
                setFieldErr({});
              }}
              className="font-mono"
            />
          </Field>
        ) : (
          <button
            type="button"
            className="-mt-1 self-start text-xs font-medium text-foreground underline underline-offset-2"
            onClick={() => setShowTotp(true)}
          >
            This account uses an authenticator app for 2FA?
          </button>
        )}

        {meta.canRemember && (
          <label className="flex items-start gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>{meta.remember}</span>
          </label>
        )}

        {memberWarning && (
          <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-sm text-foreground">
            <span className="inline-flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <span>
                {memberWarning} Signing it in here puts that mailbox on this server and that name in every meeting the
                notetaker joins.
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="self-start"
              onClick={() => void start({ withPassword: true, allowMember: true })}
            >
              Use it anyway
            </Button>
          </div>
        )}
        {err && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" loading={busy} loadingLabel="Starting…" disabled={!email.trim() || !password}>
            Connect
          </Button>
          <Button type="button" variant="ghost" onClick={sign ? cancel : onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Signs in with SSO, a passkey or a security key?{" "}
          <button
            type="button"
            className="font-medium text-foreground underline underline-offset-2"
            onClick={() => void start({ withPassword: false })}
            disabled={busy}
          >
            Sign in in a live browser instead
          </button>
          .
        </p>
      </form>
    );
  }

  const browserNeeded = sign.phase === "browser";
  return (
    <div className="flex flex-col gap-4">
      <SignStep sign={sign} account={account} refresh={refresh} post={post} />

      {(browserNeeded || showBrowser) && <LiveBrowser status={status} title={`${meta.provider} sign-in`} />}

      <div className="flex flex-wrap items-center gap-2">
        {!browserNeeded && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setShowBrowser((v) => !v)}>
            <Monitor className="h-4 w-4" />
            {showBrowser ? "Hide the browser" : "Show the browser"}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={cancel} loading={busy} loadingLabel="Closing…">
          Cancel
        </Button>
      </div>
    </div>
  );
}

function PasswordInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input
        type={shown ? "text" : "password"}
        required
        // Not "current-password": the browser would offer the admin's own saved
        // passwords for this site, which is exactly the account we don't want.
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="pr-10"
      />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? "Hide password" : "Show password"}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

/** The one thing the sign-in needs from the admin right now. */
function SignStep({
  sign,
  account,
  refresh,
  post,
}: {
  sign: Exclude<SignState, { phase: "error" }>;
  account: Account;
  refresh: () => Promise<Status | null>;
  post: (body: Record<string, unknown>) => Promise<{ ok: boolean; json: Record<string, unknown> }>;
}) {
  const provider = META[account].provider;
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (sign.phase === "working" || sign.phase === "signed_in") {
    return (
      <p className="inline-flex items-center gap-2 text-sm text-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" />
        {sign.phase === "working" ? STEP_TEXT[sign.step] : STEP_TEXT.finishing}
      </p>
    );
  }

  if (sign.phase === "approve") {
    return (
      <div className="flex items-start gap-3" role="status">
        <Smartphone className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium text-foreground">Check the notetaker account&apos;s phone</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {sign.number ? (
              <>
                {provider} sent a sign-in prompt. Tap <span className="font-semibold text-foreground">{sign.number}</span> on
                it.
              </>
            ) : (
              <>{provider} sent a sign-in prompt. Tap Yes on it.</>
            )}{" "}
            This page carries on by itself.
          </p>
          {sign.number && (
            <p className="mt-3 font-display text-4xl font-semibold tabular-nums text-foreground">{sign.number}</p>
          )}
        </div>
      </div>
    );
  }

  if (sign.phase === "code") {
    const where =
      sign.method === "authenticator"
        ? "Open the authenticator app for the notetaker account and enter the code it shows."
        : sign.method === "sms"
          ? `${provider} texted a code to ${sign.destination ?? "the account's phone"}.`
          : sign.method === "email"
            ? `${provider} emailed a code to ${sign.destination ?? "the account's inbox"}.`
            : `${provider} sent a verification code${sign.destination ? ` to ${sign.destination}` : ""}.`;
    const submit = async () => {
      setBusy(true);
      setErr(null);
      try {
        const { ok, json } = await post({ action: "code", code });
        if (!ok) setErr(String(json.error ?? "Something went wrong"));
        else setCode("");
        await refresh();
      } finally {
        setBusy(false);
      }
    };
    return (
      <form
        className="flex max-w-md flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-sm text-foreground">{where}</p>
        <Field label="Code" error={err ?? (sign.error === "wrong_code" ? "That code didn't work. Check it and try again." : undefined)}>
          <Input
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="max-w-[12rem] font-mono tracking-widest"
          />
        </Field>
        <Button type="submit" variant="primary" className="self-start" loading={busy} loadingLabel="Checking…" disabled={code.trim().length < 4}>
          Continue
        </Button>
      </form>
    );
  }

  // browser
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-sm text-foreground">
      <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <span>
        {sign.reason} <span className="text-muted-foreground">This page finishes by itself once the account is signed in.</span>
      </span>
    </div>
  );
}

/**
 * The bot's own browser, streamed. nginx proxies noVNC at /bot-connect/ in
 * production; in local dev there is no nginx, so point straight at the
 * bot-service's noVNC port (same-origin websockify path).
 */
function LiveBrowser({ status, title }: { status: Status; title: string }) {
  const [ready, setReady] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [key, setKey] = useState(0);

  useEffect(() => {
    setReady(false);
    setTimedOut(false);
    const t = setTimeout(() => setTimedOut(true), 15_000);
    return () => clearTimeout(t);
  }, [key]);

  const noVncPort = status.noVncPort ?? 6080;
  const isLocalHost =
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const src = isLocalHost
    ? `http://${window.location.hostname}:${noVncPort}/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=websockify`
    : withBasePath(`/bot-connect/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=${withBasePath("/bot-connect/websockify").slice(1)}`);

  return (
    <div className="relative overflow-hidden rounded-xl border border-border bg-black">
      <iframe
        key={key}
        title={title}
        src={src}
        onLoad={() => setReady(true)}
        className="aspect-[4/3] max-h-[calc(100dvh-18rem)] min-h-[240px] w-full sm:min-h-[420px]"
      />
      {!ready && !timedOut && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 text-white/90">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span className="text-sm">Bringing up the browser…</span>
        </div>
      )}
      {!ready && timedOut && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/90 px-4 text-center text-white/90">
          <ShieldAlert className="h-6 w-6 text-warning" />
          <span className="text-sm">The browser didn&apos;t come up.</span>
          <Button variant="secondary" size="sm" onClick={() => setKey((k) => k + 1)}>
            <RotateCw className="h-4 w-4" />
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}
