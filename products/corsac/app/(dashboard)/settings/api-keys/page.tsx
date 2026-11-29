import type { Metadata } from "next";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { formatDate, formatDateTime } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { apiKeys, users } from "@/lib/db/schema";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { RowActions } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import CreateApiKeyForm from "./CreateApiKeyForm";
import AgentKeyForm from "../people/AgentKeyForm";
import { revokeApiKeyAction } from "../actions";
import s from "../settings.module.css";
import { orgName } from "@/lib/config/org";

export const metadata: Metadata = { title: "API keys" };
export const dynamic = "force-dynamic";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DAY = 24 * 60 * 60 * 1000;

export default async function SettingsApiKeysPage() {
  await requireAdminPageUser();

  // Only what the table renders — the digest never leaves the database.
  const keys = await db
    .select({
      id: apiKeys.id,
      label: apiKeys.label,
      scope: apiKeys.scope,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      expiresAt: apiKeys.expiresAt,
      owner: users.name,
      ownerEmail: users.email,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.createdBy))
    .where(isNull(apiKeys.revokedAt))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));

  // Agents come from Codefox Admin and never sign in, so somebody who manages Corsac makes their keys here.
  const agents = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.kind, "agent"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.createdAt));

  const now = Date.now();
  const usedLately = keys.filter((k) => k.lastUsedAt && now - k.lastUsedAt.getTime() <= 30 * DAY).length;
  const expired = keys.filter((k) => k.expiresAt && k.expiresAt.getTime() <= now).length;

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader
          title="API keys"
          description={`${plural(keys.length, "key")}, ${usedLately} used in the last 30 days${expired ? `, ${expired} expired` : ""}`}
        />
        <ScopeLine scope={orgName()}>
          , keys that let another app use Corsac as the person they were made for · a key is shown only once, when it is made
        </ScopeLine>
      </HeadBand>

      <div className={s.body}>
        <section className={s.list}>
          <SectionHead title="Keys" count={keys.length} aside="A revoked key stops working at once and cannot be turned back on." />
          <Table caption="API keys" layout="fixed" stack="line">
            <THead>
              <Tr>
                <Th>Key</Th>
                <Th width={120}>Scope</Th>
                <Th width={130}>Created</Th>
                <Th width={170}>Last used</Th>
                <Th width={130}>Expires</Th>
                <Th width={56}>
                  <span className="fx-sr-only">Actions</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {keys.length === 0 ? (
                <TableEmpty
                  columns={6}
                  bare
                  title="No keys yet"
                  hint="Create one below to call the API as this instance."
                />
              ) : (
                keys.map((k) => {
                  const isExpired = k.expiresAt !== null && k.expiresAt.getTime() <= now;
                  return (
                    <Tr key={k.id}>
                      <Td>
                        <IdentCell
                          title={k.label}
                          sub={k.owner || k.ownerEmail ? `For ${k.owner || k.ownerEmail}` : undefined}
                        />
                      </Td>
                      <Td>
                        <Chip tone="quiet">{k.scope === "read" ? "Read-only" : "Full access"}</Chip>
                      </Td>
                      <Td title={formatDateTime(k.createdAt)}>{formatDate(k.createdAt)}</Td>
                      <Td>{k.lastUsedAt ? formatDateTime(k.lastUsedAt) : "Never"}</Td>
                      <Td title={k.expiresAt ? formatDateTime(k.expiresAt) : undefined}>
                        {isExpired ? (
                          <Chip tone="warning">Expired</Chip>
                        ) : k.expiresAt ? (
                          formatDate(k.expiresAt)
                        ) : (
                          "Never"
                        )}
                      </Td>
                      <Td align="end">
                        {/* Destructive and immediate: anything still using the
                            key gets 401s from its next request. */}
                        <RowActions
                          label={`Actions for ${k.label}`}
                          actions={[
                            {
                              label: "Revoke",
                              tone: "danger",
                              run: revokeApiKeyAction.bind(null, k.id),
                              done: `Revoked the key ${k.label}`,
                              confirm: {
                                title: `Revoke the key “${k.label}”?`,
                                message: "Anything using it stops working at once. A revoked key cannot be turned back on.",
                                confirmLabel: "Revoke key",
                              },
                            },
                          ]}
                        />
                      </Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        </section>

        <SettingsSection title="Create a key" description="The key is shown once, here, when it is made.">
          <CreateApiKeyForm />
        </SettingsSection>

        {agents.length > 0 && (
          <details className={s.fold}>
            <summary>Make a key for an agent instead</summary>
            <SettingsSection
              title="Keys for agents"
              description="A key acts as the agent: it reaches the agent's own documents and the templates shared with the whole organization, and it stops while the agent is switched off."
            >
              <AgentKeyForm agents={agents} />
            </SettingsSection>
          </details>
        )}
      </div>
    </>
  );
}
