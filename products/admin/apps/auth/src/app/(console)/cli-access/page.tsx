import { FormGrid } from "@brand/react/FormLayout";

import { THead, TBody, Tr } from "@brand/react/Table";
import { ActionForm } from "@/components/action-form";
import { ConsoleRowActions } from "@/components/row-actions";
import { Badge, Card, Disclosure, Field, Input, Mono, Select, TableWrap, Td, Th } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { Alert } from "@brand/react/Notice";
import { WorkspaceHeader } from "@/components/workspace";
import { Person } from "@brand/react/Avatar";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { maySetUp } from "@/modules/signin/demo-door";
import { installLine } from "@/modules/cli-artifacts/install-line";
import { listInstallCodes, servesCliReleases } from "@/modules/cli-artifacts/service";
import { listOrgs } from "@/modules/orgs/service";
import { createInstallCodeAction, revokeInstallCodeAction } from "../actions";

export const metadata = { title: "Install codes" };
export const dynamic = "force-dynamic";

/**
 * CLI access: who can download foxden, and how that is revoked.
 *
 * The problem this page exists for: foxden's releases are private, and GitHub
 * has no permission that grants release assets alone. They live under
 * **Contents**, so the smallest token that can download the binary can also
 * clone the whole monorepo, which is why, for a while, the honest answer to
 * "can you send our pilot customer the CLI?" was no.
 *
 * An install code is the answer. It is a credential of ours, not GitHub's:
 * scoped to one organization, expiring, revocable from this page, and worth
 * exactly one thing: release bytes from `/api/cli/download`. The GitHub token
 * that fetches them never leaves the server.
 *
 * Like an invitation link, a code is shown **once**: only its hash is stored,
 * so a lost code is re-issued rather than looked up.
 */
export default async function CliAccessPage() {
  const admin = await requireAdmin();
  const [codes, orgs] = await Promise.all([listInstallCodes(db), listOrgs(db)]);
  // The playground's shared demo makes no install codes (`maySetUp`).
  const canWrite = maySetUp(admin);
  const serves = servesCliReleases();
  // Admin manages one company: every code is its own.
  const homeOrgId = orgs.find((org) => org.kind === "home")?.id ?? admin.orgId;
  const now = Date.now();

  function state(code: (typeof codes)[number]): { label: string; tone: "good" | "neutral" } {
    if (code.revokedAt) return { label: "revoked", tone: "neutral" };
    if (code.expiresAt.getTime() < now) return { label: "expired", tone: "neutral" };
    if (code.uses >= code.maxUses) return { label: "spent", tone: "neutral" };
    return { label: `${code.maxUses - code.uses} left`, tone: "good" };
  }

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="Install codes"
        description="Codes that let your team install the command-line tool."
        back={{ href: "/server/system", label: "System" }}
      />

      {/* A code is worth something only on an Admin that can hand out the tool (`servesCliReleases`): Codefox's own.
          Anywhere else the form would make codes that download nothing, so it is not drawn and the page says why. */}
      {!serves && (
        <Alert tone="info" title="This server does not hand out the command-line tool">
          An install code works only on the server that holds the tool&rsquo;s releases. This one does not, so none is offered.
        </Alert>
      )}

      {canWrite && serves && (
        <Card
          title="New install code"
          subtitle="Valid for 30 days. Anyone holding a team code can use it."
        >
          <div className="px-4 py-5">
            <ActionForm action={createInstallCodeAction} submitLabel="Create install code" tone="primary">
              <FormGrid>
                <input type="hidden" name="orgId" value={homeOrgId} />
                <Field label="Label" hint="Who it is for. Shown in the list, never to them.">
                  <Input name="label" placeholder="Acme pilot, Dana" autoComplete="off" />
                </Field>
                <Field label="Type" hint="A team code is short enough to read out.">
                  <Select name="kind" defaultValue="single">
                    <option value="single">Single install: one person, one machine</option>
                    <option value="team">Team: 12 characters, 1,000 installs</option>
                  </Select>
                </Field>
              </FormGrid>
            </ActionForm>
          </div>
          <Disclosure flush summary="How they install">
            <p>They install with this line, once you send them the code:</p>
            <p><Mono>{installLine(env().APP_ORIGIN)}</Mono></p>
          </Disclosure>
        </Card>
      )}

      {/* On a server that cannot hand out the tool, an empty list is a feature that can never fill: it is not drawn.
          Codes made before (a server that once held the releases) are still listed, so they can be revoked. */}
      {(serves || codes.length > 0) && <Card title="Install codes" count={codes.length}>
        {codes.length === 0 ? (
          <EmptyState fox="hop" bare>{canWrite && serves ? "No install codes yet. Create one above." : "No install codes yet."}</EmptyState>
        ) : (
          <TableWrap stack>
            <caption className="sr-only">Install codes</caption>
            <THead>
              <Tr>
                <Th>Label</Th>
                <Th className="fit">State</Th>
                <Th className="fit text-right">Used</Th>
                <Th className="fit text-right">Expires</Th>
                <Th>Created by</Th>
                {canWrite && <Th className="fit"><span className="sr-only">Actions</span></Th>}
              </Tr>
            </THead>
            <TBody>
              {codes.map((code) => {
                const s = state(code);
                return (
                  <Tr key={code.id}>
                    <Td className="fx-cell-primary">{code.label ?? "No label"}</Td>
                    <Td className="fit">
                      <Badge dot tone={s.tone}>{s.label}</Badge>
                    </Td>
                    <Td className="fx-num fit">
                      {code.uses}/{code.maxUses}
                      {code.lastUsedAt && <span className="fx-hint block">Last {code.lastUsedAt.toISOString().slice(0, 10)}</span>}
                    </Td>
                    <Td className="fx-num fit">{code.expiresAt.toISOString().slice(0, 10)}</Td>
                    <Td className="max-w-64 fx-col-optional">
                      {code.createdByEmail ? (
                        <Person name={code.createdByEmail} />
                      ) : (
                        <span className="fx-hint">Not known</span>
                      )}
                    </Td>
                    {canWrite && (
                      <Td className="fit text-right fx-cell-end">
                        <ConsoleRowActions
                          label={`Actions for the ${code.label ?? code.orgName ?? code.orgId} install code`}
                          actions={[
                            {
                              label: "Revoke",
                              tone: "danger",
                              hidden: Boolean(code.revokedAt),
                              action: revokeInstallCodeAction,
                              fields: { installCodeId: code.id },
                              confirm: "Revoke this install code?\n\nAny download using it gets a 401 from then on.",
                            },
                          ]}
                        />
                      </Td>
                    )}
                  </Tr>
                );
              })}
            </TBody>
          </TableWrap>
        )}
      </Card>}
    </div>
  );
}
