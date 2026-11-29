
import { CardBody, CardSep, SubHead } from "@brand/react/Card";
import { FormGrid } from "@brand/react/FormLayout";
import { Facts, KeyFacts, SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import { LocalTime } from "@brand/react/LocalTime";
import { Accordion } from "@brand/react/Navigation";
import { THead, TBody, Tr } from "@brand/react/Table";
import { configuredApps } from "@/lib/configured-apps";
import Link from "next/link";
import { APP_ROLE_VOCABULARY, grantableApps } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { GOOGLE_DIRECTORY_SCOPES } from "@codefox/shared/directory/google.ts";
import { ENTRA_DIRECTORY_PERMISSIONS } from "@codefox/shared/directory/graph.ts";
import type { DirectoryAction } from "@codefox/shared/directory/plan.ts";
import type { DirectoryProvider } from "@codefox/shared/directory/types.ts";
import { Chip, buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { WorkspaceHeader } from "@/components/workspace";
import { Person } from "@brand/react/Avatar";
import { ActionForm } from "@/components/action-form";
import { AppMark, appDisplayName } from "@/components/app-mark";
import { AppRoleSelect } from "@/components/app-role-select";
import { ConsoleRowActions } from "@/components/row-actions";
import { StickyDisclosure } from "@/components/sticky-disclosure";
import { Badge, Card, Disclosure, Field, Mono, Notice, Select, TableWrap, Td, Th, When } from "@/components/ui";
import { entraDirectoryConfig, env, googleDirectoryConfig } from "@/config/env";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import {
  EVERYONE,
  listRules,
  liveConnections,
  previewDirectorySync,
  providerName,
  type ConnectionRow,
  type DirectorySyncReport,
  type RuleRow,
} from "@/modules/directory/service";
import { listOrgs } from "@/modules/orgs/service";
import { invitationExpiry, type InvitationStatus } from "@/modules/provision/service";
import {
  addDirectoryRuleAction,
  deleteDirectoryRuleAction,
  disconnectDirectoryAction,
  resendInvitationAction,
  syncDirectoryAction,
} from "../actions";
import { levelLabel } from "@/lib/access-words";
import { connectionsCanSetUp, connectionsHref, setUpFirst, setUpLabel } from "./setup";
import { controlState } from "@/modules/server-control/client";
import { maySetUp } from "@/modules/signin/demo-door";

export const metadata = { title: "Company directory" };
export const dynamic = "force-dynamic";

/**
 * An organization's Microsoft 365 or Google Workspace directory: connect it, map its groups to product access,
 * preview, apply, and sync again.
 *
 * State first: a connected directory leads with whether it is connected, when it last synced and what the sync left
 * for review. The rules, the last report and the connection's own details are folded under it, and open only when
 * they hold what is next (no rule yet) or what is wrong (a failed sync, rows left for review). A provider not yet
 * connected is one row of one group.
 *
 * The page reads and draws; every decision is `modules/directory/service.ts`'s
 * and every write is a server action behind `requireOwner()`. A preview is a
 * GET (`?preview=<connection>`) so it renders server-side and writes nothing;
 * Apply re-reads the directory rather than replaying what was shown.
 */

const PROVIDERS: readonly DirectoryProvider[] = ["entra", "google"];

/** Invitation results worth sending again: a lapsed one, or one that never landed. */
const RESENDABLE = new Set<InvitationStatus>(["invited", "unreachable", "failed"]);

/** The codes the connect routes send back, in words. */
const ERRORS: Record<string, string> = {
  not_configured: "That provider is not set up on this server yet. Set it up on Connections first.",
  state_mismatch: "The consent did not come back to the flow this browser started. Start again.",
  tenant_not_allowed: "That Microsoft tenant is not allowed on this server. Allowed tenants are set on Connections.",
  already_connected: "That directory is already connected. Disconnect it first.",
  org_not_found: "The company was not found.",
  access_denied: "Consent was declined.",
  consent_required: "Someone who manages that Microsoft tenant has to grant consent.",
  read_failed: "The provider refused the first read. The server log has its status code.",
  invalid_callback: "The provider's redirect was malformed. Start again.",
};

const ACTION_LABEL: Record<DirectoryAction["kind"], string> = {
  create: "New people",
  link_subject: "Linked to their directory account",
  grant: "Access given",
  revoke: "Access removed",
  suspend: "Suspended",
  reactivate: "Reinstated",
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function DirectoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdmin();
  const [params, orgs] = await Promise.all([searchParams, listOrgs(db)]);
  const canWrite = admin.role === "owner";

  // Admin manages one company: the directory is always its own.
  const org = orgs.find((o) => o.id === env().HOME_ORG_ID) ?? orgs.find((o) => o.kind === "home") ?? null;
  if (!org) {
    return <EmptyState title="No company yet">Finish the first-run setup, then connect a directory.</EmptyState>;
  }

  const connections = await liveConnections(db, org.id);
  const rules = new Map(await Promise.all(connections.map(async (c) => [c.id, await listRules(db, c.id)] as const)));
  const previewId = typeof params.preview === "string" ? params.preview : null;
  const previewed = connections.find((c) => c.id === previewId);
  const preview = previewed ? await previewDirectorySync(db, previewed.id) : null;
  const configured: Record<DirectoryProvider, boolean> = {
    entra: entraDirectoryConfig() !== null,
    google: googleDirectoryConfig() !== null,
  };
  // Connections finishes a provider's setup only where it draws its button; asked only when something is missing.
  const canSetUp = !(configured.entra && configured.google) && connectionsCanSetUp(maySetUp(admin), await controlState());
  const apps = grantableApps(org.kind).filter((app) => APP_ROLE_VOCABULARY[app].length > 0 && configuredApps().includes(app));
  const error = typeof params.error === "string" ? (ERRORS[params.error] ?? `Refused: ${params.error}.`) : null;
  const connected = params.connected === "entra" || params.connected === "google" ? params.connected : null;
  // The providers still to connect, in the order the page has always listed them.
  const unconnected = PROVIDERS.filter((provider) => !connections.some((c) => c.provider === provider));

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Company directory" description="Groups in your directory give people product access." back={{ href: "/people", label: "People" }} />

      {error && <Notice tone="bad">{error}</Notice>}
      {connected && <Notice tone="good">{providerName(connected)} connected and synced. Add a rule, then preview.</Notice>}

      {connections.map((connection) => (
        <ConnectionCard
          key={connection.id}
          connection={connection}
          rules={rules.get(connection.id) ?? []}
          preview={previewed?.id === connection.id ? preview : null}
          apps={apps}
          canWrite={canWrite}
        />
      ))}

      {unconnected.length > 0 && <ConnectGroup providers={unconnected} orgId={org.id} configured={configured} canWrite={canWrite} canSetUp={canSetUp} />}

      <Disclosure summary="How syncing works">
        <div className="grid gap-2">
          <p>A rule gives a directory group a product and a level.</p>
          <p>A sync applies the rules, when you connect and when you press Sync now.</p>
          <p>A person is known by one email: a directory never makes a second copy of someone Admin already knows.</p>
        </div>
      </Disclosure>
    </div>
  );
}

/** The providers not connected yet, one row each: Connect where the server is set up for it, Set up where it is not. */
function ConnectGroup({
  providers,
  orgId,
  configured,
  canWrite,
  canSetUp,
}: {
  providers: readonly DirectoryProvider[];
  orgId: string;
  configured: Record<DirectoryProvider, boolean>;
  canWrite: boolean;
  canSetUp: boolean;
}) {
  // What it asks for, for whoever has to approve it: folded, since most people never need it.
  const asking = providers.filter((provider) => configured[provider]);
  return (
    <>
      <SettingsGroup title="Connect a directory" description="Admin only reads your people and groups. It never changes them.">
        {providers.map((provider) => (
          <SettingsRow
            key={provider}
            icon={provider === "entra" ? <MicrosoftMark size={18} /> : <GoogleMark size={18} />}
            label={providerName(provider)}
            // Set up where every shared connection is: Server, Connections, on that provider's card. One sentence and
            // the way there, never a command to copy.
            hint={configured[provider] ? (canWrite ? undefined : "An Owner connects it.") : setUpFirst(provider, canSetUp)}
            control={
              configured[provider] ? (
                canWrite ? (
                  <a
                    href={`/api/directory/${provider}/start?org=${encodeURIComponent(orgId)}`}
                    aria-label={`Connect ${providerName(provider)}`}
                    className={buttonClass({ variant: "primary", size: "sm" })}
                  >
                    Connect
                  </a>
                ) : undefined
              ) : canSetUp ? (
                <Link href={connectionsHref(provider)} className={buttonClass({ size: "sm" })}>
                  {setUpLabel(provider)}
                </Link>
              ) : undefined
            }
          />
        ))}
      </SettingsGroup>
      {asking.length > 0 && (
        <Disclosure summary="Permissions it asks for">
          <div className="grid gap-4">
            {asking.map((provider) => (
              <div key={provider} className="grid gap-2">
                <SubHead>{providerName(provider)}</SubHead>
                <ul className="grid gap-2">
                  {(provider === "entra" ? ENTRA_DIRECTORY_PERMISSIONS : GOOGLE_DIRECTORY_SCOPES).map((p) => (
                    <li key={p} className="min-w-0 max-w-full"><Mono className="break-all">{p}</Mono></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Disclosure>
      )}
    </>
  );
}

/** What the last sync did, in a few words, for the folded row's hint. */
function syncWords(report: DirectorySyncReport): string {
  if (report.error) return "Failed";
  return report.actions.length === 0 ? "Nothing changed" : count(report.actions.length, "change");
}

function ConnectionCard({
  connection,
  rules,
  preview,
  apps,
  canWrite,
}: {
  connection: ConnectionRow;
  rules: RuleRow[];
  preview: DirectorySyncReport | null;
  apps: readonly AppId[];
  canWrite: boolean;
}) {
  const name = providerName(connection.provider);
  const last = connection.lastSync;
  const groups = last?.groups ?? [];
  const failed = Boolean(last?.error);
  const left = last?.problems.length ?? 0;
  const field = { connectionId: connection.id };
  return (
    <Card
      title={name}
      aside={<Chip tone="success">Connected</Chip>}
      actions={
        canWrite && (
          <div className="flex flex-wrap items-start gap-2">
            <Link href={`/directory?org=${connection.orgId}&preview=${connection.id}`} className={buttonClass({ size: "sm" })}>
              Preview
            </Link>
            <ActionForm action={syncDirectoryAction} submitLabel="Sync now" size="sm" tone="primary">
              <Hidden fields={field} />
            </ActionForm>
          </div>
        )
      }
    >
      <CardBody>
        <KeyFacts
          columns={2}
          items={[
            {
              label: "Last sync",
              value: failed ? "Failed" : connection.lastSyncedAt ? <LocalTime at={connection.lastSyncedAt} format="relative" /> : "Not yet",
              tone: failed ? "urgent" : undefined,
              sub: failed ? last?.error ?? undefined : last ? `${count(last.users, "person", "people")}, ${count(groups.length, "group")} read` : "Press Sync now.",
            },
            { label: "Left for review", value: left, figure: true, tone: left > 0 ? "attention" : undefined, sub: left > 0 ? "Not changed by the last sync" : undefined },
          ]}
        />
      </CardBody>

      {preview && (
        <>
          <CardSep />
          <CardBody>
            <div className="grid gap-3">
              <SubHead>Preview</SubHead>
              <Report report={preview} canWrite={false} />
              {canWrite && !preview.error && preview.actions.length > 0 && (
                <ActionForm action={syncDirectoryAction} submitLabel="Apply" tone="primary">
                  <Hidden fields={field} />
                  <p className="fx-hint">Apply reads the directory again, so the result can differ.</p>
                </ActionForm>
              )}
            </div>
          </CardBody>
        </>
      )}

      {/* Open while there is no rule: adding one is what comes next, and it is the form that must not shut over its own
          notice once the first rule is saved. */}
      <StickyDisclosure flush defaultOpen={rules.length === 0} summary="Rules" hint={rules.length === 0 ? undefined : count(rules.length, "rule")}>
        <div className="grid gap-4">
          {rules.length === 0 ? (
            <p className="fx-hint">No rules yet. A sync links people to their directory accounts and grants nothing.</p>
          ) : (
            <TableWrap narrow>
              <caption>Directory rules</caption>
              <THead>
                <Tr>
                  <Th>Group</Th>
                  <Th>Gets</Th>
                  {canWrite && <Th className="fit"><span className="sr-only">Actions</span></Th>}
                </Tr>
              </THead>
              <TBody>
                {rules.map((rule) => (
                  <Tr key={rule.id}>
                    <Td className="text-fg">{rule.groupName}</Td>
                    <Td>
                      <AppRole app={rule.app} role={rule.role} />
                    </Td>
                    {canWrite && (
                      <Td className="fit text-right fx-cell-end">
                        <ConsoleRowActions
                          label={`Actions for the rule ${rule.groupName}`}
                          actions={[
                            {
                              label: "Remove",
                              tone: "danger",
                              action: deleteDirectoryRuleAction,
                              fields: { ruleId: rule.id },
                              confirm: `Remove the rule ${rule.groupName}: ${appDisplayName(rule.app)}, ${levelLabel(rule.app, rule.role)}?\n\nThe next sync withdraws what only this rule gave. If it is the last rule, its grants are revoked now.`,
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
          {canWrite && (
            <ActionForm action={addDirectoryRuleAction} submitLabel="Add rule" size="sm">
              <Hidden fields={field} />
              <FormGrid>
                <Field label="Group">
                  <Select name="group" required defaultValue={EVERYONE}>
                    <option value={EVERYONE}>Everyone in the directory</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.members})
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Product and level" hint="The first matching rule wins.">
                  <AppRoleSelect apps={apps} />
                </Field>
              </FormGrid>
            </ActionForm>
          )}
        </div>
      </StickyDisclosure>

      {last && (
        // Open when the last sync failed or left rows alone: that is what a person has to read.
        <StickyDisclosure flush defaultOpen={failed || left > 0} summary="Last sync report" hint={syncWords(last)}>
          <Report report={last} canWrite={canWrite} />
        </StickyDisclosure>
      )}

      <Disclosure flush summary="Connection">
        <div className="grid gap-4">
          <Facts items={[{ label: "Tenant", value: <Mono>{connection.tenantId}</Mono> }, { label: "Connected", value: <When value={connection.createdAt} /> }]} />
          {canWrite && (
            <ActionForm
              action={disconnectDirectoryAction}
              submitLabel="Disconnect"
              size="sm"
              tone="danger"
              confirm={`Disconnect ${name}?\n\nSyncing stops and the stored credential is deleted. People and grants it made stay as they are.`}
            >
              <Hidden fields={field} />
            </ActionForm>
          )}
        </div>
      </Disclosure>
    </Card>
  );
}

/**
 * Actions grouped by kind, problems grouped by code, and each product invitation with when it lapses (products
 * expire them, and nothing here re-sends on a timer, so the operator re-sends from this table).
 */
function Report({ report, canWrite }: { report: DirectorySyncReport; canWrite: boolean }) {
  if (report.error) return <Notice tone="bad">{report.error}</Notice>;
  const byKind = new Map<DirectoryAction["kind"], DirectoryAction[]>();
  for (const action of report.actions) byKind.set(action.kind, [...(byKind.get(action.kind) ?? []), action]);
  const byCode = new Map<string, DirectorySyncReport["problems"]>();
  for (const problem of report.problems) byCode.set(problem.code, [...(byCode.get(problem.code) ?? []), problem]);

  return (
    <div className="grid gap-4 text-sm">
      <p className="text-muted-fg">
        {count(report.users, "person", "people")} and {count(report.groups.length, "group")} read.{" "}
        {report.actions.length === 0
          ? report.applied
            ? "Nothing needed changing."
            : "Nothing would change."
          : `${count(report.actions.length, "change")} ${report.applied ? "applied" : "would apply"}.`}
      </p>

      {byKind.size > 0 && (
        <Accordion
          type="multiple"
          items={[...byKind].map(([kind, actions]) => ({
            value: kind,
            title: ACTION_LABEL[kind],
            meta: actions.length,
            content: (
              <ul className="grid gap-2">
                {actions.map((action, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2">
                    <Person name={action.kind === "create" ? action.name || action.email : action.email} detail={action.kind === "create" && action.name ? action.email : undefined} />
                    {action.kind === "grant" && <AppRole app={action.app} role={action.role} />}
                    {action.kind === "revoke" && <Badge>{appDisplayName(action.app)}</Badge>}
                  </li>
                ))}
              </ul>
            ),
          }))}
        />
      )}

      {byCode.size > 0 && (
        <div className="grid gap-2">
          <SubHead>Left for review</SubHead>
          <Accordion
            type="multiple"
            items={[...byCode].map(([code, problems]) => ({
              value: code,
              title: <Mono>{code}</Mono>,
              meta: problems.length,
              content: (
                <ul className="grid gap-1 text-xs text-muted-fg">
                  {problems.map((p, i) => (
                    <li key={i}>
                      <Mono>{p.ref}</Mono>: {p.detail}
                    </li>
                  ))}
                </ul>
              ),
            }))}
          />
        </div>
      )}

      {report.invitations.length > 0 && (
        <TableWrap narrow>
          <caption>Product invitations sent by the sync</caption>
          <THead>
            <Tr>
              <Th>Invited</Th>
              <Th>Product</Th>
              <Th>Result</Th>
              {canWrite && <Th className="fit"><span className="sr-only">Actions</span></Th>}
            </Tr>
          </THead>
          <TBody>
            {report.invitations.map((inv, i) => (
              <Tr key={i}>
                <Td>
                  <Person name={inv.email} />
                </Td>
                <Td>{appDisplayName(inv.app)}</Td>
                <Td>
                  <Badge tone={inv.status === "invited" || inv.status === "linked" || inv.status === "already_linked" ? "good" : "warn"} dot>
                    {inv.status.replace("_", " ")}
                  </Badge>
                  {inv.detail && <span className="fx-hint ml-2">{inv.detail}</span>}
                  {inv.status === "invited" && (
                    <span className="fx-hint ml-2">
                      lapses <When value={invitationExpiry(inv.app, new Date(report.at))} />
                    </span>
                  )}
                </Td>
                {canWrite && (
                  <Td className="fit text-right fx-cell-end">
                    {RESENDABLE.has(inv.status) && inv.identityId && (
                      <ConsoleRowActions
                        label={`Actions for ${inv.email} in ${appDisplayName(inv.app)}`}
                        actions={[{ label: "Re-send", action: resendInvitationAction, fields: { identityId: inv.identityId, app: inv.app } }]}
                      />
                    )}
                  </Td>
                )}
              </Tr>
            ))}
          </TBody>
        </TableWrap>
      )}
    </div>
  );
}

function AppRole({ app, role }: { app: AppId; role: string }) {
  return (
    <Badge>
      <AppMark appId={app} className="size-3.5 rounded" />
      {appDisplayName(app)}: {levelLabel(app, role)}
    </Badge>
  );
}

function Hidden({ fields }: { fields: Record<string, string> }) {
  return (
    <>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}
