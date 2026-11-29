
import { THead, TBody, Tr } from "@brand/react/Table";
import { FormGrid } from "@brand/react/FormLayout";
import { configuredApps } from "@/lib/configured-apps";
import { notFound } from "next/navigation";
import { EmptyState } from "@brand/react/feedback";
import { AdminPageHeader as PageHeader } from "@/components/workspace";
import { ActionForm } from "@/components/action-form";
import { PersonRecord } from "@/components/people-table";
import { ConsoleRowActions } from "@/components/row-actions";
import { StickyDisclosure } from "@/components/sticky-disclosure";
import { Badge, Card, Disclosure, Field, Input, Mono, Select, TableWrap, Td, Th, When } from "@/components/ui";
import {
  createAgentOAuthClientAction,
  createAgentSuiteKeyAction,
  deleteAgentOAuthClientAction,
  revokeMcpKeyAction,
} from "@/app/(console)/actions";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { grantsForIdentity } from "@/modules/grants/service";
import { getIdentity } from "@/modules/identities/service";
import { keyExpired, listMcpKeys } from "@/modules/mcp-keys/service";
import { listAgentOAuthClients } from "@/modules/mcp-oauth/service";

export const metadata = { title: "Person" };
export const dynamic = "force-dynamic";

/**
 * One person's record as a page, with the same controls the People drawer has.
 *
 * **This is the no-JavaScript path.** The drawer is a `<dialog>` opened by a
 * script, so a browser that runs none (the day something else is broken)
 * can read the People table but never reach a Suspend or Revoke button. The
 * table's Open control is a real link to here; with scripts on it opens the
 * drawer instead, and nothing about the scripted console changes.
 *
 * Every control below is a server action on a plain `<form>`, which posts back
 * to this URL and re-renders it with the result. `requireOwner()` in each
 * action is still the authority; `canWrite` only decides what is drawn.
 *
 * **An agent's record also carries its suite keys**, the one place a key is
 * minted for somebody other than its holder, because an agent cannot sign in
 * to mint its own (`createAgentSuiteKey` refuses for a person). The unattended
 * sign-in is the rarer way in, so it is folded.
 */
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const admin = await requireAdmin();
  const identity = await getIdentity(db, id);
  if (!identity) notFound();
  const isAgent = identity.kind === "agent";
  const [grants, owner, keys, clients] = await Promise.all([
    grantsForIdentity(db, identity.id),
    identity.ownerIdentityId ? getIdentity(db, identity.ownerIdentityId) : Promise.resolve(null),
    isAgent ? listMcpKeys(db, identity.id) : Promise.resolve([]),
    isAgent ? listAgentOAuthClients(db, identity.id) : Promise.resolve([]),
  ]);
  const canWrite = admin.role === "owner";
  const columns = configuredApps().sort((a, b) => Number(b === "management") - Number(a === "management"));
  // Tokens from the client_credentials grant expire within the hour and arrive
  // one per exchange; once expired they are history, not something to manage.
  const suiteKeys = keys.filter(
    (key) => key.resource === "suite" && !(keyExpired(key.expiresAt) && key.label.startsWith("OAuth · ")),
  );

  const person = {
    id: identity.id,
    email: identity.email,
    name: identity.name,
    status: identity.status,
    kind: identity.kind,
    ownerName: owner ? (owner.name ?? owner.email) : null,
    lastLoginAt: identity.lastLoginAt,
    apps: grants.map(({ app, role }) => ({ app, role })),
  };

  return (
    <div className="admin-page">
      <PageHeader title={person.name ?? person.email} description={person.name ? person.email : undefined} back={{ href: "/people", label: "People" }} />

      <div className="fx-card">
        <PersonRecord availableApps={columns} person={person} canWrite={canWrite} viewerId={admin.identityId} className="admin-person-drawer" />
      </div>

      {isAgent && (
        <Card title="Suite keys">
          {suiteKeys.length === 0 ? (
            <EmptyState fox="peek" bare>
              No keys yet. Give the agent access above, then mint one.
            </EmptyState>
          ) : (
            <TableWrap stack>
              <caption>Suite keys</caption>
              <THead>
                <Tr>
                  <Th>Label</Th>
                  <Th>Prefix</Th>
                  <Th className="fit text-right">Created</Th>
                  <Th className="fit text-right">Last used</Th>
                  <Th className="fit text-right">Expires</Th>
                  <Th className="fit" />
                </Tr>
              </THead>
              <TBody>
                {suiteKeys.map((key) => (
                  <Tr key={key.id}>
                    <Td className="text-fg fx-cell-primary">{key.label}</Td>
                    <Td>
                      <Mono>{key.prefix}…</Mono>
                    </Td>
                    <Td className="fit text-right fx-col-optional">
                      <When value={key.createdAt} />
                    </Td>
                    <Td className="fit text-right">
                      {key.lastUsedAt ? (
                        <When value={key.lastUsedAt} />
                      ) : (
                        <span className="text-faint-fg">never used</span>
                      )}
                    </Td>
                    <Td className="fit text-right">
                      {key.expiresAt ? (
                        <When value={key.expiresAt} />
                      ) : (
                        <span className="text-faint-fg">never</span>
                      )}
                    </Td>
                    <Td className="fit text-right fx-cell-end">
                      {key.revokedAt ? (
                        <Badge tone="neutral">revoked</Badge>
                      ) : keyExpired(key.expiresAt) ? (
                        <Badge tone="neutral">expired</Badge>
                      ) : canWrite ? (
                        <ConsoleRowActions
                          label={`Actions for ${key.label}`}
                          actions={[
                            {
                              label: "Revoke",
                              tone: "danger",
                              action: revokeMcpKeyAction,
                              fields: { keyId: key.id },
                              confirm: `Revoke "${key.label}"?\n\nThe agent is refused on its next call with it.`,
                            },
                          ]}
                        />
                      ) : null}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </TableWrap>
          )}
          {canWrite && (
            // Open while there is no key: minting one is what comes next. The key itself is shown once, in the form's
            // notice, so the section keeps the state it started in when the page draws again.
            <StickyDisclosure flush defaultOpen={suiteKeys.length === 0} summary="Mint a key">
              <ActionForm action={createAgentSuiteKeyAction} submitLabel="Mint key" tone="primary">
                <input type="hidden" name="identityId" value={identity.id} />
                <FormGrid>
                  <Field label="Label" hint="Where it runs.">
                    <Input name="label" required maxLength={64} placeholder="agent box" autoComplete="off" />
                  </Field>
                  <Field label="Expires">
                    <Select name="expires" defaultValue="default">
                      <option value="default">Default lifetime</option>
                      <option value="30">30 days</option>
                      <option value="90">90 days</option>
                      <option value="365">1 year</option>
                      <option value="never">Never (until revoked)</option>
                    </Select>
                  </Field>
                </FormGrid>
              </ActionForm>
            </StickyDisclosure>
          )}
        </Card>
      )}

      {isAgent && (
        <Disclosure summary="Unattended sign-in" hint={clients.length === 0 ? "No client" : clients.length === 1 ? "1 client" : `${clients.length} clients`}>
          <p className="fx-hint">The agent trades a secret for a token that lasts under an hour, so no long-lived key sits on its box.</p>
          {canWrite && (
            <ActionForm action={createAgentOAuthClientAction} submitLabel="Create client" tone="primary">
              <input type="hidden" name="identityId" value={identity.id} />
              <p className="fx-hint">The secret is shown once. A second client lets you rotate without a gap.</p>
            </ActionForm>
          )}
          {clients.length === 0 ? (
            <p className="fx-hint">No client yet. Create one to sign the agent in without a key.</p>
          ) : (
            <TableWrap stack narrow>
              <caption>Unattended sign-in clients</caption>
              <thead>
                <tr>
                  <Th>Client id</Th>
                  <Th className="fit text-right">Created</Th>
                  <Th className="fit" />
                </tr>
              </thead>
              <tbody>
                {clients.map((client) => (
                  <tr key={client.clientId}>
                    <Td className="text-fg fx-cell-primary">
                      <Mono>{client.clientId}</Mono>
                    </Td>
                    <Td className="fit text-right">
                      <When value={client.createdAt} />
                    </Td>
                    <Td className="fit text-right fx-cell-end">
                      {canWrite ? (
                        <ConsoleRowActions
                          label={`Actions for client ${client.clientId}`}
                          actions={[
                            {
                              label: "Remove",
                              tone: "danger",
                              action: deleteAgentOAuthClientAction,
                              fields: { identityId: identity.id, clientId: client.clientId },
                              confirm: "Remove this client?\n\nIts secret stops working at once.",
                            },
                          ]}
                        />
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Disclosure>
      )}
    </div>
  );
}
