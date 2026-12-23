
import { THead, TBody, Tr } from "@brand/react/Table";
import { Checkbox, CheckboxGroup } from "@brand/react/Choice";
import { FormGrid } from "@brand/react/FormLayout";
import { configuredApps } from "@/lib/configured-apps";
import { notFound } from "next/navigation";
import { EmptyState } from "@brand/react/feedback";
import { AdminPageHeader as PageHeader } from "@/components/workspace";
import { ActionForm } from "@/components/action-form";
import { PersonRecord } from "@/components/person-record";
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
import { productName } from "@/lib/workspace-products";
import { grantsForIdentity, onlyManagerOf, takenBySuspension } from "@/modules/grants/service";
import { earlierRemovals } from "@/modules/earlier-removals/service";
import { getIdentity } from "@/modules/identities/service";
import { keyExpired, listMcpKeys, type KeyLimits } from "@/modules/mcp-keys/service";
import { keysRunningSchedules } from "@/modules/suite-schedules/service";
import { listAgentOAuthClients } from "@/modules/mcp-oauth/service";

export const metadata = { title: "Person" };
export const dynamic = "force-dynamic";

/** What an Owner set on a key, in words; empty for a key that does all its agent may. */
const limitWords = (key: KeyLimits): string =>
  [key.onlyApps?.map(productName).join(", "), key.readOnly && "read only", key.sendsAlone && "sends without asking"].filter(Boolean).join("; ");

/**
 * `requireOwner()` in each action is the authority; `canWrite` only decides what is drawn.
 * An agent's keys are minted here because an agent cannot sign in; `createAgentSuiteKey` refuses for a person.
 */
export default async function PersonPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ give?: string }> }) {
  const [{ id }, { give }] = await Promise.all([params, searchParams]);
  const admin = await requireAdmin();
  const identity = await getIdentity(db, id);
  if (!identity) notFound();
  const isAgent = identity.kind === "agent";
  const [grants, taken, soleManager, earlier, owner, keys, clients] = await Promise.all([
    grantsForIdentity(db, identity.id),
    identity.status === "suspended" ? takenBySuspension(db, identity.id) : Promise.resolve([]),
    identity.status === "active" && !isAgent ? onlyManagerOf(db, identity.id) : Promise.resolve([]),
    earlierRemovals(db, identity.id),
    identity.ownerIdentityId ? getIdentity(db, identity.ownerIdentityId) : Promise.resolve(null),
    isAgent ? listMcpKeys(db, identity.id) : Promise.resolve([]),
    isAgent ? listAgentOAuthClients(db, identity.id) : Promise.resolve([]),
  ]);
  const canWrite = admin.role === "owner";
  const columns = configuredApps().sort((a, b) => Number(b === "management") - Number(a === "management"));
  // A `client_credentials` token expires within the hour, and once expired is history, unless a scheduled job
  // still runs on it: a job ignores its key's expiry, so only a revoke stops it.
  const scheduled = await keysRunningSchedules(
    db,
    keys.filter((key) => !key.revokedAt && keyExpired(key.expiresAt)).map((key) => key.id),
  );
  const suiteKeys = keys.filter(
    (key) =>
      key.resource === "suite" &&
      !(keyExpired(key.expiresAt) && key.label.startsWith("OAuth · ") && !scheduled.has(key.id)),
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

      <PersonRecord availableApps={columns} person={person} canWrite={canWrite} viewerId={admin.identityId} taken={taken} onlyManagerOf={soleManager} earlier={earlier[0]?.apps ?? []} give={give} />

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
                  <Th>Limits</Th>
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
                    <Td>{limitWords(key) || <span className="text-faint-fg">none</span>}</Td>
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
                      ) : keyExpired(key.expiresAt) && !scheduled.has(key.id) ? (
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
            // The key is shown once, in the form's notice, so the section keeps the state it started in when the page
            // draws again.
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
                <CheckboxGroup
                  name="onlyApps"
                  orientation="horizontal"
                  legend="Only these apps"
                  hint="None ticked is every app the agent has."
                  options={person.apps.map(({ app }) => ({ value: app, label: productName(app) }))}
                />
                <div className="mt-4 grid gap-2">
                  <Checkbox name="readOnly" label="Read only" />
                  <Checkbox
                    name="sendsAlone"
                    label="May send without asking"
                    description="Emails, signature requests and public links go out at once, with nobody approving them."
                  />
                </div>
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
