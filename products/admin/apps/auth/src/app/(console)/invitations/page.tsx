
import { SubmitButton } from "@brand/react/ActionForm";
import { CardBody } from "@brand/react/Card";
import { FormActions, FormGrid } from "@brand/react/FormLayout";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { buttonClass } from "@brand/react/controls";

import { THead, TBody, Tr } from "@brand/react/Table";
import { configuredApps } from "@/lib/configured-apps";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { ActionForm } from "@/components/action-form";
import { ConsoleRowActions } from "@/components/row-actions";
import { AppMark } from "@/components/app-mark";
import { productName } from "@/lib/workspace-products";
import { levelLabel, levelsLeastFirst } from "@/lib/access-words";
import { Badge, Card, Disclosure, Field, Input, Select, TableWrap, Td, Th, When } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { WorkspaceHeader } from "@/components/workspace";
import Link from "next/link";
import { Alert } from "@brand/react/Notice";
import { emailSignInConfig, entraConfig, googleOidcConfig } from "@/config/env";
import { Person } from "@brand/react/Avatar";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { createInvitationAction, revokeInvitationAction } from "../actions";
import { listPendingInvitations } from "@/modules/invitations/service";
import { listOrgs } from "@/modules/orgs/service";

export const metadata = { title: "Invitations" };
export const dynamic = "force-dynamic";

/**
 * Invitations: the membership list a domain mapping is not. Who is still to accept first, then the one form that
 * adds to it.
 *
 * **This service does not mail invitations, on purpose** (invariant 5).
 * Creating one returns a URL for the admin to send however they already talk to
 * that person. There *is* now a Resend key in this tree (the email sign-in
 * fallback needs one), so the reason is no longer "we can't"; it is that
 * putting delivery on the onboarding path adds an outage surface in exchange
 * for saving one paste, and an invitation that silently fails to send is worse
 * than one an admin knows they still have to hand over.
 *
 * The link lands on `/invite/<token>`, which shows the invitee what they are
 * accepting before they sign in. It is shown here exactly once: only its hash
 * is stored, so a lost link is re-issued rather than looked up, and the copy on
 * the page says so (the alternative is somebody closing the tab and asking
 * where the email went).
 */
export default async function InvitationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdmin();
  const GRANTABLE = configuredApps();
  const [pending, orgs] = await Promise.all([
    listPendingInvitations(db),
    listOrgs(db),
  ]);
  const canWrite = admin.role === "owner";
  const canSignIn = [googleOidcConfig(), entraConfig(), emailSignInConfig()].some(Boolean);
  // Admin manages one company: every invitation is into it.
  const homeOrgId = orgs.find((org) => org.kind === "home")?.id ?? admin.orgId;
  // Admin first, then the products, as a person's record lists them.
  const offered = [...GRANTABLE.filter((app) => app === "management"), ...GRANTABLE.filter((app) => app !== "management")];

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Invitations" description="Invite people, then send each their link." back={{ href: "/people", label: "People" }} />
      {!canSignIn && <Alert tone="warning" title="Nobody you invite can sign in yet" action={<Link href="/server/connections" className={buttonClass({ variant: "primary", size: "sm" })}>Set up sign-in</Link>}>
        Connect Google or Microsoft, or set an email sender.
      </Alert>}

      {/* The list leads when there is one. With nothing waiting, an Owner has the form to use, so no empty card says so. */}
      {(pending.length > 0 || !canWrite) && (
        <Card title="Pending" count={pending.length}>
          {pending.length === 0 ? (
            <EmptyState bare fox="curl">
              No invitations waiting.
            </EmptyState>
          ) : (
            <TableWrap stack>
              <caption>Pending invitations</caption>
              <THead>
                <Tr>
                  <Th>Invitee</Th>
                  <Th>Access</Th>
                  <Th className="fit text-right">Expires</Th>
                  {canWrite && <Th className="fit"><span className="sr-only">Actions</span></Th>}
                </Tr>
              </THead>
              <TBody>
                {pending.map((invitation) => (
                  <Tr key={invitation.id}>
                    <Td className="sm:max-w-64 text-fg fx-cell-primary">
                      <Person
                        name={invitation.name ?? invitation.email}
                        detail={invitation.name ? invitation.email : undefined}
                      />
                    </Td>
                    <Td>
                      {invitation.apps.length === 0 ? (
                        <span className="fx-hint">No access yet</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {invitation.apps.map((entry) => (
                            <Badge key={`${entry.app}:${entry.role}`} tone="neutral">
                              {productName(entry.app as AppId)}: {levelLabel(entry.app, entry.role)}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </Td>
                    <Td className="fit text-right fx-col-optional">
                      <When value={invitation.expiresAt} />
                    </Td>
                    {canWrite && (
                      <Td className="fit text-right fx-cell-end">
                        <ConsoleRowActions
                          label={`Actions for ${invitation.email}`}
                          actions={[
                            {
                              label: "Withdraw",
                              tone: "danger",
                              action: revokeInvitationAction,
                              fields: { invitationId: invitation.id },
                              confirm: `Withdraw the invitation for ${invitation.email}?\n\nThe link stops working immediately.`,
                            },
                          ]}
                        />
                      </Td>
                    )}
                  </Tr>
                ))}
              </TBody>
            </TableWrap>
          )}
        </Card>
      )}

      {canWrite && (
        <Card title="Invite someone">
          <CardBody>
            <ActionForm action={createInvitationAction} submitLabel="Create invitation" hideSubmit className="admin-settings">
              <input type="hidden" name="orgId" value={homeOrgId} />
              <FormGrid>
                <Field label="Email">
                  <Input
                    name="email"
                    type="email"
                    required
                    placeholder="person@acme.com"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </Field>
                <Field label="Name" hint="Optional. Shown to your team.">
                  <Input name="name" placeholder="Alex Rivera" autoComplete="off" />
                </Field>
              </FormGrid>

              {/* Everything starts at No access, so this is optional: one row per product, as on a person's record. It
                  stays in the form while folded, so what is chosen is posted. */}
              <Disclosure summary="Product access" hint="Starts at no access">
                <SettingsGroup>
                  {offered.map((app) => (
                    <SettingsRow
                      key={app}
                      className="admin-access-row"
                      dense
                      icon={<AppMark appId={app} className="size-6" />}
                      label={productName(app)}
                      control={
                        <Select id={`invite-level-${app}`} search={false} className="admin-access-select" name="apps" defaultValue="">
                          <option value="">No access</option>
                          {levelsLeastFirst(app).map(role => <option key={role} value={`${app}:${role}`}>{levelLabel(app, role)}</option>)}
                        </Select>
                      }
                    />
                  ))}
                </SettingsGroup>
              </Disclosure>

              <FormActions className="admin-settings-actions">
                <span className="fx-hint">You get a link to send. Nothing is emailed.</span>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Creating…">Create invitation</SubmitButton>
              </FormActions>
            </ActionForm>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
