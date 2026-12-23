import Link from "next/link";
import { sql } from "drizzle-orm";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { listApiKeys } from "@/lib/auth/api-keys";
import type { Actor } from "@/lib/access/actor";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import { EmptyState } from "@/packages/brand/react/feedback";
import { MintKeyForm } from "./MintKeyForm";
import { KeysForm } from "./KeysForm";
import { List, ListItem } from "@/packages/brand/react/List";

const CHANNEL: Record<string, string> = { api_key: "API key", agent: "Agent credential" };

/** Credentials, so this asks for a recent sign-in. */
export async function Keys({ actor }: { actor: Actor }) {
  if (!actor.recentAuth) {
    return (
      <section id="keys" aria-labelledby="sx-keys">
        <h2 id="sx-keys">API keys</h2>
        <EmptyState bare moment="waiting" headingLevel={3} title="Confirm it's you first" hint="Keys are credentials, so they ask for a recent sign-in."
          action={<Link className="fx-btn fx-btn-sm" href={`/reauth?next=${encodeURIComponent("/settings/security")}`}>Confirm it&apos;s you</Link>} />
      </section>
    );
  }
  const admin = capabilitiesOf(actor).has("members.manage");
  const data = await withReadSnapshot(async (tx) => ({
    keys: await listApiKeys(tx, actor),
    names: new Map((await rows<{ id: string; name: string }>(tx, sql`SELECT id, name FROM principal WHERE workspace_id = ${actor.principal.workspaceId}`)).map((p) => [p.id, p.name])),
  }));
  const live = data.keys.filter((k) => !k.revokedAt && k.channel !== "oauth");

  return (
    <section id="keys" aria-labelledby="sx-keys">
      <h2 id="sx-keys">{admin ? "API keys in this workspace" : "API keys"}</h2>
        {live.length === 0 && <EmptyState title="No keys yet" hint="Create a key below to use the REST API." />}
        {live.length > 0 && (
          <List className="sx-cfg-list">
            {live.map((k) => (
              <ListItem key={k.id} wrap title={k.label}
                sub={<>
                  {CHANNEL[k.channel] ?? k.channel} · {k.scope === "read" ? "read only" : "read and write"} · <span className="wl-mono">{k.prefix}…</span>
                  {admin && <> · {data.names.get(k.principalId) ?? "someone"}</>}
                  {" · "}created <LocalTime at={k.createdAt} zone={false} />{k.lastUsedAt ? <>, last used <LocalTime at={k.lastUsedAt} zone={false} /></> : ", never used"}
                </>}
                trail={<KeysForm action="revoke" label={`Revoke ${k.label}`} submit="Revoke" hidden={{ id: k.id }} inline ghost />} />
            ))}
          </List>
        )}
      <details className="sx-cfg-item-more">
        <summary>New key</summary>
        <p className="wl-muted">For a client that can&apos;t sign in through the browser. A key acts as you until it is revoked.</p>
        <MintKeyForm liveIds={live.map((k) => k.id)} />
      </details>
    </section>
  );
}
