import { SettingsPage } from "@/components/config/SettingsPage";
import { PresenceSetting } from "@/components/live/Presence";
import { sharesPresence, type NotificationPrefsT, type PresencePrefsT } from "@/lib/core/preferences/keys";
import { readPreferences } from "@/lib/core/preferences/store";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { listOwnSecurityEvents, listOwnSessions, endOwnSession } from "@/lib/audit/own";
import { METHOD_LABELS, ownActionLabel, ownDetailText } from "@/lib/audit/labels";
import { clientIp, SESSION_COOKIE } from "@/lib/auth/cookies";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { pushKeys } from "@/lib/push/config";
import { BreakGlass } from "./BreakGlass";
import { Keys } from "./Keys";
import { PushDevice } from "./PushDevice";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Security" };

const PATH = "/settings/security";

/** Never the session making this request: that is "Sign out". */
async function endSession(form: FormData) {
  "use server";
  const actor = await requirePageActor(PATH);
  const h = await headers();
  let notice = "ended";
  try {
    await withCommandTx((tx) => endOwnSession(tx, actor, String(form.get("session") ?? ""), { ip: clientIp(h), userAgent: h.get("user-agent") ?? undefined }));
  } catch (e) {
    if (!isDomainError(e)) throw e;
    notice = "gone";
  }
  redirect(`${PATH}?notice=${notice}`);
}

const NOTICE: Record<string, string> = { password: "Your recovery password is set.", password_cleared: "Your recovery password is removed.", ended: "That session is ended: it is signed out.", gone: "That session had already ended." };

export default async function SecuritySettings({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor(PATH);
  const own = await withReadSnapshot((tx) => readPreferences(tx, actor, ["presence", "notifications"]));
  const share = sharesPresence(own.presence as PresencePrefsT | undefined);
  const push = pushKeys();
  const sp = await searchParams;
  const cursor = textParam(sp.cursor);
  const notice = NOTICE[textParam(sp.notice) ?? ""];
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  const { sessions, page, error } = await withReadSnapshot(async (tx) => {
    const sessions = await listOwnSessions(tx, actor, token);
    try {
      return { sessions, page: await listOwnSecurityEvents(tx, actor, { cursor }), error: null };
    } catch (e) {
      if (!isDomainError(e) || e.code !== "validation") throw e;
      return { sessions, page: { events: [], nextCursor: null }, error: e.message };
    }
  });

  return (
    <SettingsPage className="wl-settings sx-security" title="Security" description="Where you're signed in, your keys, and what has happened to your account. Only you see its activity.">
      {notice && <Alert tone="success">{notice}</Alert>}
      {textParam(sp.error) && <Alert tone="danger" live="assertive">{textParam(sp.error)}</Alert>}

      <PresenceSetting initial={share} />
      {push && <PushDevice publicKey={push.publicKey} prefs={(own.notifications as NotificationPrefsT | undefined) ?? null} />}
      <section aria-labelledby="sx-sessions">
        <h2 id="sx-sessions">Where you&apos;re signed in</h2>
        <div className="fx-table-wrap">
          <table className="fx-table fx-table-stack" aria-label="Sessions">
            <thead><tr><th scope="col">Device</th><th scope="col">Signed in with</th><th scope="col">Signed in</th><th scope="col" className="fx-col-secondary">IP address</th><th scope="col"><span className="fx-sr-only">End</span></th></tr></thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td className="fx-cell-primary sx-security-device">{s.userAgent ?? "Unknown device"}</td>
                  <td>{METHOD_LABELS[s.method] ?? s.method}</td>
                  <td><LocalTime at={s.signedInAt} format="relative" past /></td>
                  <td className="fx-col-secondary">{s.ip ?? ""}</td>
                  <td className="fx-cell-end">
                    {s.current ? <span className="fx-chip fx-chip-accent">This browser</span> : (
                      <ServerForm action={endSession}>
                        <input type="hidden" name="session" value={s.id} />
                        <PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">End session</PendingButton>
                      </ServerForm>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Keys actor={actor} />
      {actor.principal.kind === "member" && actor.principal.role === "admin" && <BreakGlass actor={actor} />}

      <section aria-labelledby="sx-activity">
        <h2 id="sx-activity">Recent activity</h2>
        {error && <Alert tone="danger" live="assertive">{error} <Link href={PATH}>Newest</Link></Alert>}
        {page.events.length === 0 ? <EmptyState title="Nothing yet" hint="Sign-ins and changes to your keys appear here." /> : (
          <div className="fx-table-wrap">
            <table className="fx-table fx-table-stack" aria-label="Security activity">
              <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Details</th><th scope="col" className="fx-col-secondary">IP address</th></tr></thead>
              <tbody>
                {page.events.map((e) => (
                  <tr key={e.id}>
                    <td className="sx-audit-when"><LocalTime at={e.at} format="relative" past /></td>
                    <td className="fx-cell-primary">{ownActionLabel(e.action)}{e.by && !e.by.you ? <span className="wl-muted"> by {e.by.name}</span> : null}</td>
                    <td>{ownDetailText(e.detail)}</td>
                    <td className="fx-col-secondary">{e.ip ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(cursor || page.nextCursor) && (
          <nav className="sx-audit-pager" aria-label="Pages">
            {cursor && <Link className="fx-btn fx-btn-ghost fx-btn-sm" href={PATH}>Newest</Link>}
            {page.nextCursor && <Link className="fx-btn fx-btn-sm" href={hrefWith(PATH, { cursor: page.nextCursor })}>Older</Link>}
          </nav>
        )}
      </section>
    </SettingsPage>
  );
}
