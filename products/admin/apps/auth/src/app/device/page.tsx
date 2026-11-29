
import { Button, Input } from "@brand/react/controls";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { findPendingByUserCode, formatUserCode, normalizeUserCode } from "@/modules/device/service";
import { approveDevice, denyDevice } from "./actions";

export const metadata = { title: "Connect a device" };
export const dynamic = "force-dynamic";

/**
 * Where `foxden login` sends the operator — the human half of the device grant.
 *
 * Three things this page owes the person standing in front of it:
 *
 *  1. **Sign-in first, through the console's own front door.** No new
 *     credential path: it redirects to `/signin`, which is Google (and the
 *     email fallback), and comes back here. This page never authenticates
 *     anybody itself.
 *  2. **Name the risk in the copy.** The one attack a device grant has is a
 *     stranger reading their code to somebody over the phone, so "only approve
 *     a code you are looking at in your own terminal" is the page's most
 *     load-bearing sentence, and Deny is a real button beside Approve rather
 *     than a closed tab.
 *  3. **Say who is approving.** The token is issued to the signed-in identity,
 *     not to whoever typed the code, so the address it will be bound to is on
 *     screen before the button is pressed.
 */
export default async function DevicePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const rawCode = single(params.code);
  const done = single(params.done);

  const identity = await getCurrentIdentity();
  if (!identity) {
    // Carry the code through the sign-in round trip, so the operator lands
    // back here with the form already filled rather than having to find the
    // terminal window again.
    const next = rawCode ? `/device?code=${encodeURIComponent(rawCode)}` : "/device";
    redirect(`/signin?next=${encodeURIComponent(next)}`);
  }

  if (done) return <Outcome done={done} />;

  const code = rawCode ? normalizeUserCode(rawCode) : null;
  const pending = code ? await findPendingByUserCode(db, code) : null;

  return (
    <AuthShell>
      <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">Connect a device</h1>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-fg">
        The foxden CLI is asking to sign in as{" "}
        <span className="font-medium text-fg">{identity.email}</span>.
      </p>

      {rawCode && !pending && (
        <div role="alert" className="mt-6 rounded-lg border border-bad/40 bg-bad/10 px-4 py-3.5">
          <p className="text-sm font-medium text-bad">That code isn&rsquo;t usable</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-fg">
            Codes last ten minutes and can be decided once. Run{" "}
            <code className="font-mono">foxden login</code> again for a fresh one.
          </p>
        </div>
      )}

      {pending && code ? (
        <>
          <div className="mt-7 rounded-lg border border-line bg-surface px-4 py-3.5">
            <p className="text-xs text-muted-fg">Code shown in your terminal</p>
            <p className="mt-1 font-mono text-2xl tracking-widest text-fg">
              {formatUserCode(code)}
            </p>
          </div>

          <div role="note" className="mt-5 rounded-lg border border-line bg-surface-2 px-4 py-3.5">
            <p className="text-xs leading-relaxed text-muted-fg">
              Only approve a code you are looking at in <strong className="text-fg">your own
              terminal</strong>. Nobody at Codefox will ever read you one over the phone or in a
              message. If that is how you got this code, deny it.
            </p>
          </div>

          <div className="mt-6 flex gap-3">
            {/* Plain form posts: this page has to work with no JavaScript,
                like the sign-in page it follows. */}
            <form action={approveDevice} className="flex-1">
              <input type="hidden" name="user_code" value={code} />
              <Button
                type="submit"
                className="mt-3 w-full"
              >
                Approve
              </Button>
            </form>
            <form action={denyDevice} className="flex-1">
              <input type="hidden" name="user_code" value={code} />
              <Button
                type="submit"
                className="mt-3 w-full"
              >
                Deny
              </Button>
            </form>
          </div>

          <p className="mt-8 text-xs leading-relaxed text-faint-fg">
            Approving issues a token to this device that expires in 30 days. It signs the CLI in
            as you; it does not give that device access to this console.
          </p>
        </>
      ) : (
        <form method="get" className="mt-7">
          <label htmlFor="code" className="block text-xs font-medium text-muted-fg">
            Enter the code from your terminal
          </label>
          <Input
            id="code"
            name="code"
            required
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX"
            className="mt-2 w-full"
          />
          <Button
            type="submit"
            className="mt-3 w-full"
          >
            Continue
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

function Outcome({ done }: { done: string }) {
  const copy = OUTCOME_COPY[done] ?? OUTCOME_COPY.unusable!;
  return (
    <AuthShell>
      <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">{copy.title}</h1>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-fg">{copy.body}</p>
      <a
        href="/device"
        className="mt-7 block text-center text-xs text-faint-fg underline underline-offset-4 hover:text-muted-fg"
      >
        Connect another device
      </a>
    </AuthShell>
  );
}

const OUTCOME_COPY: Record<string, { title: string; body: string }> = {
  approved: {
    title: "Device connected",
    body: "Return to your terminal: the CLI has been signed in. You can close this tab.",
  },
  denied: {
    title: "Device denied",
    body: "Nothing was issued. If you did not start that sign-in, nothing further is needed: the code is now dead.",
  },
  unusable: {
    title: "That code isn’t usable",
    body: "Codes last ten minutes and can be decided once. Run `foxden login` again for a fresh one.",
  },
};

function single(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}
