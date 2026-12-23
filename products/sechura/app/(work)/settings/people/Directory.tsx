import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { Actor } from "@/lib/access/actor";
import { withReadSnapshot } from "@/lib/db/tx";
import { listScimEvents, type ScimEventView } from "@/lib/scim/audit";
import { scimBase } from "@/lib/scim/http";
import { listScimTokens } from "@/lib/scim/tokens";
import { CopyField } from "@/packages/brand/react/copy";
import { ScimForm } from "./ScimForm";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { Chip } from "@/packages/brand/react/controls";

const ACTIONS: Record<string, string> = {
  "user.create": "added", "user.adopt": "took over", "user.update": "updated", "user.deactivate": "deactivated",
  "user.reactivate": "reactivated", "user.delete": "removed (deactivated)", "users.list": "listed people", "users.get": "read",
  "group.create": "created the team", "group.update": "updated the team", "group.delete": "archived the team",
  "groups.list": "listed teams", "groups.get": "read the team",
  "token.mint": "created the token", "token.revoke": "revoked the token", "token.refused": "was refused: revoked token",
};

const REASONS: Record<string, string> = {
  hand_deactivated: "They were deactivated in Sechura, so SCIM left them deactivated. Only a manager here reactivates them.",
  hand_membership: "Someone was added to this team in Sechura, so SCIM left them in it.",
  last_admin: "This is the last active manager, so they stay active.",
  admin_email: "A manager's email address changes only in Sechura.",
  uniqueness: "That name or address is already in use here.",
  not_found: "No such person or team for SCIM.",
  unknown_member: "A member it named isn't someone SCIM manages.",
  revoked: "The token was revoked.",
  domain_not_allowed: "That address isn't on one of the workspace's allowed sign-in domains.",
  email_needs_domains: "A new sign-in address needs a list of allowed sign-in domains on this server: without it, the address could be anyone's, and it would sign in as this person.",
  create_needs_domains: "Adding someone needs a list of allowed sign-in domains on this server: without it, sign-in admits no new address.",
  invalid_name: "A team name can't contain invisible or control characters.",
};

function Row({ e, reactivate }: { e: ScimEventView; reactivate: boolean }) {
  const what = ACTIONS[e.action] ?? e.action;
  return (
    <ListItem wrap title={`${e.channel === "ui" ? `${e.by} ${what}` : `SCIM (${e.by}) ${what}`}${e.target ? ` ${e.target}` : ""}`}
      sub={e.reason ? REASONS[e.reason] ?? e.reason : undefined} meta={<LocalTime at={e.at} zone={false} />}
      trail={<>
        {e.outcome !== "ok" && <Chip tone={e.outcome === "refused" ? "danger" : "warning"}>{e.outcome === "refused" ? "Refused" : "Kept"}</Chip>}
        {reactivate && e.targetId && (
          <ScimForm action="reactivate" label={`Reactivate ${e.target ?? "this person"}`} submit="Reactivate" hidden={{ id: e.targetId }} inline />
        )}
      </>} />
  );
}

/** Only for managers of an install that signs people in by itself. */
export async function Directory({ actor }: { actor: Actor }) {
  const [tokens, events] = await withReadSnapshot(async (tx) => [await listScimTokens(tx, actor), await listScimEvents(tx, actor, { limit: 20 })] as const);
  const live = tokens.filter((t) => !t.revokedAt);
  const offered = new Set<string>();
  const canReactivate = (e: ScimEventView) => {
    if (e.action !== "user.reactivate" || e.outcome !== "kept" || !e.targetDeactivated || !e.targetId || offered.has(e.targetId)) return false;
    offered.add(e.targetId);
    return true;
  };
  return (
    <details className="fx-card wl-settings-card" id="directory" open={live.length > 0}>
      <summary className="wl-section-title">Company directory (SCIM)</summary>
      <p className="wl-muted">Let Microsoft Entra ID, Okta or another identity provider add, update and deactivate members, and keep teams in step with its groups. It never makes anyone a manager and never brings back someone deactivated here.</p>
      <CopyField value={scimBase()} label="SCIM base URL (Entra: Tenant URL)" />
      <ScimForm action="mint" label="Create a SCIM token" submit="Create token">
        <Field label="Token label"><Input id="scim-label" name="label" required maxLength={100} placeholder="Entra ID" /></Field>
      </ScimForm>
      {tokens.length > 0 && (
        <List>
          {tokens.map((t) => (
            <ListItem key={t.id} wrap title={t.label}
              sub={<><code>{t.prefix}…</code> · by {t.createdBy}, <LocalTime at={t.createdAt} zone={false} /> · {t.lastUsedAt ? <>last used <LocalTime at={t.lastUsedAt} zone={false} /></> : "never used"}{t.revokedAt ? <> · revoked <LocalTime at={t.revokedAt} zone={false} /></> : ""}</>}
              trail={!t.revokedAt && <ScimForm action="revoke" label={`Revoke ${t.label}`} submit="Revoke" hidden={{ id: t.id }} inline ghost />} />
          ))}
        </List>
      )}
      {events.length > 0 && (
        <>
          <h3 className="wl-section-title">Recent activity</h3>
          <List>{events.map((e) => <Row key={e.id} e={e} reactivate={canReactivate(e)} />)}</List>
        </>
      )}
    </details>
  );
}
