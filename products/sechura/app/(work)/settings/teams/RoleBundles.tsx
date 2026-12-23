import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { BUNDLE_CAPABILITY_TEXT, bundleCannot } from "@/lib/access/rules/bundle-text";
import { listAccessRules } from "@/lib/access/rules/read";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import { RenameInPlace } from "@/components/config/RenameInPlace";
import { renameInPlaceAction } from "../cfg-actions";
import { ConfigForm, LifecycleButton } from "../ConfigForm";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";

interface Person { email: string; name: string; admin: boolean }

function Fields({ b, people }: { b?: { name: string; capabilities: string[] | null; members: string[] }; people: Person[] }) {
  return (<>
    {!b && <>
      <Field label="Name"><Input name="name" required maxLength={200} placeholder="Field crew" /></Field>
      <Field label="Key" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
    </>}
    {b && <Field label="Name"><Input name="name" required maxLength={200} defaultValue={b.name} /></Field>}
    <label className="wl-row"><input type="checkbox" name="narrow" defaultChecked={!!b?.capabilities} /> Limit what its members can do (otherwise the bundle only names people for column and record permissions)</label>
    <fieldset className="wl-form-set sx-bundle-limits"><legend>Members can</legend>
      <div className="wl-row" style={{ flexWrap: "wrap" }}>
        {BUNDLE_CAPABILITY_TEXT.map((c) => (
          <label key={c.cap} className="wl-row"><input type="checkbox" name="capabilities" value={c.cap} defaultChecked={b?.capabilities ? b.capabilities.includes(c.cap) : true} /> {c.can}</label>
        ))}
      </div>
    </fieldset>
    <fieldset className="wl-form-set"><legend>Members</legend>
      <div className="wl-row" style={{ flexWrap: "wrap" }}>
        {people.map((p) => (
          <label key={p.email} className="wl-row"><input type="checkbox" name="members" value={p.email} defaultChecked={b?.members.includes(p.email) ?? false} /> {p.name}{p.admin && <span className="wl-muted"> (manager: never limited)</span>}</label>
        ))}
        {/* Someone suspended stays in it: dropped here, they would come back without its limits. */}
        {b?.members.filter((m) => !people.some((p) => p.email === m)).map((m) => (
          <label key={m} className="wl-row"><input type="checkbox" name="members" value={m} defaultChecked /> {m} <span className="wl-muted">(no access now)</span></label>
        ))}
      </div>
    </fieldset>
  </>);
}

/**
 * A bundle may only LIMIT its members: someone in limited bundles keeps only what every one of them allows,
 * never more than the member role. Admins keep everything. Who is in a bundle is never changed by an agent or
 * key.
 */
export async function RoleBundles({ actor }: { actor: Actor }) {
  const data = await withReadSnapshot(async (tx) => ({
    view: await listAccessRules(tx, actor),
    people: await rows<Person>(tx, sql`
      SELECT email, name, role = 'admin' AS admin FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND kind = 'member'
        AND deactivated_at IS NULL AND email IS NOT NULL ORDER BY lower(name)`),
    archived: await rows<{ key: string; name: string }>(tx, sql`
      SELECT key, name FROM role_bundle WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NOT NULL ORDER BY lower(name)`),
  }));
  const names = new Map(data.people.map((p) => [p.email, p.name]));
  return (
    <section id="roles" className="sx-cfg-section" aria-labelledby="role-bundles">
      <h2 id="role-bundles">Role bundles</h2>
      <p className="sx-section-note">Named groups of people for a column&apos;s or a record&apos;s permissions. A bundle can also limit what its members do; it never gives more.</p>
      {data.view.roleBundles.map((b) => {
        const cannot = bundleCannot(b.capabilities);
        return (
          <section key={b.key} className="wl-card" aria-label={`Role bundle ${b.name}`}>
            <div className="sx-cfg-bundle-head">
              <h3><RenameInPlace value={b.name} label={`Name of role bundle ${b.name}`} save={renameInPlaceAction.bind(null, "role_bundle", b.key)} /></h3>
              <small className="wl-muted">{(b.members ?? []).length} {(b.members ?? []).length === 1 ? "member" : "members"}</small>
            </div>
            <p className="wl-muted">{(b.members ?? []).map((m) => names.get(m) ?? m).join(", ") || "Nobody yet."}</p>
            <p className="wl-muted" data-testid={`cannot-${b.key}`}>
              {b.capabilities === null ? "Doesn't limit its members: it only names them for permissions."
                : cannot.length ? `Members in this bundle can't ${cannot.join(", ")}.` : "Lists everything the member role allows: limits nothing."}
            </p>
            <details>
              <summary>Edit</summary>
              <ConfigForm form="bundle.update" label={`Edit role bundle ${b.name}`} submit="Save bundle" hidden={{ key: b.key }}>
                <Fields b={{ name: b.name, capabilities: b.capabilities, members: b.members ?? [] }} people={data.people} />
              </ConfigForm>
            </details>
            <LifecycleButton op="archive_role_bundle" keyName={b.key} label="Archive" />
          </section>
        );
      })}
      <details className="sx-cfg-item-more">
        <summary>New role bundle</summary>
        <ConfigForm form="bundle.create" label="New role bundle" submit="Add bundle"><Fields people={data.people} /></ConfigForm>
      </details>
      {data.archived.length > 0 && (
        <details className="sx-archived">
          <summary>Archived bundles</summary>
          <List className="sx-cfg-list">{data.archived.map((b) => <ListItem key={b.key} title={b.name} sub={b.key} trail={<LifecycleButton op="restore_role_bundle" keyName={b.key} label="Restore" />} />)}</List>
        </details>
      )}
    </section>
  );
}
