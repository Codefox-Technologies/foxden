import Link from "next/link";
import { SubHead } from "@brand/react/Card";
import { FormGrid } from "@brand/react/FormLayout";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Accordion } from "@brand/react/Navigation";
import { TBody, THead, Tr } from "@brand/react/Table";
import { buttonClass } from "@brand/react/controls";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DirectoryAction } from "@codefox/shared/directory/plan.ts";
import type { DirectoryProvider } from "@codefox/shared/directory/types.ts";
import {
  addDirectoryRuleAction,
  applyDirectoryAction,
  checkDirectoryAction,
  deleteDirectoryRuleAction,
  disconnectDirectoryAction,
} from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { appDisplayName } from "@/components/app-mark";
import { ConsoleRowActions } from "@/components/row-actions";
import { StickyDisclosure } from "@/components/sticky-disclosure";
import { Field, Notice, Select, TableWrap, Td, Th, When } from "@/components/ui";
import { entraDirectoryConfig, googleDirectoryConfig } from "@/config/env";
import { db } from "@/db/client";
import { levelLabel, levelsLeastFirst } from "@/lib/access-words";
import { EVERYONE, listRules, liveConnections, providerName, type ConnectionRow, type DirectorySyncReport, type RuleRow } from "@/modules/directory/service";

/**
 * Nothing here changes anybody's access except Apply, which names the plan drawn here and is refused when the
 * directory says something else by then (`applyDirectorySync`), and removing the last rule, which says so
 * first.
 */

const PROVIDERS: readonly DirectoryProvider[] = ["entra", "google"];

const ERRORS: Record<string, string> = {
  not_configured: "That provider is not set up on this server yet. Set it up on Connections first.",
  state_mismatch: "The approval did not come back to this browser. Start again.",
  tenant_not_allowed: "That Microsoft tenant is not allowed on this server. Allowed tenants are set on Connections.",
  already_connected: "That directory is already connected. Disconnect it first.",
  access_denied: "The approval was declined.",
  consent_required: "Somebody who manages that Microsoft tenant has to approve it.",
  read_failed: "The provider refused to be read. The server log has its status code.",
};

/** The changes that take something away come first. */
const KINDS: ReadonlyArray<[DirectoryAction["kind"], string]> = [
  ["suspend", "Suspended"],
  ["revoke", "Access taken away"],
  ["create", "New people"],
  ["grant", "Access given"],
  ["reactivate", "Let back in"],
  ["link_subject", "Matched to their directory account"],
];

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const waiting = (report: DirectorySyncReport | null) => (report?.plan ? report.actions.length : 0);

export async function PeopleDirectory({ orgId, apps, arrived }: { orgId: string; apps: readonly AppId[]; arrived: string | undefined }) {
  const connections = await liveConnections(db, orgId);
  const rules = await Promise.all(connections.map((connection) => listRules(db, connection.id)));
  const toLookAt = connections.reduce((sum, connection) => sum + waiting(connection.lastSync), 0);
  const hint = toLookAt > 0 ? `${count(toLookAt, "change")} to look at` : connections.map((c) => providerName(c.provider)).join(", ") || undefined;
  const rest = PROVIDERS.filter((provider) => !connections.some((c) => c.provider === provider));
  const refused = arrived && arrived !== "connected" ? (ERRORS[arrived] ?? "That did not work. Start again.") : null;

  return (
    <section id="directory">
      <StickyDisclosure summary="Bring people in from Microsoft 365 or Google Workspace" hint={hint} defaultOpen={arrived !== undefined || toLookAt > 0}>
        <div className="grid gap-6">
          {refused && <Notice tone="bad">{refused}</Notice>}
          {connections.map((connection, i) => (
            <Connected key={connection.id} connection={connection} rules={rules[i]!} apps={apps} />
          ))}
          {rest.length > 0 && (
            <SettingsGroup title="Connect" description="Admin reads people and groups. It never changes them there.">
              {rest.map((provider) => (
                <SettingsRow
                  key={provider}
                  icon={provider === "entra" ? <MicrosoftMark size={18} /> : <GoogleMark size={18} />}
                  label={providerName(provider)}
                  control={
                    (provider === "entra" ? entraDirectoryConfig() : googleDirectoryConfig()) ? (
                      <a href={`/api/directory/${provider}/start?org=${encodeURIComponent(orgId)}`} aria-label={`Connect ${providerName(provider)}`} className={buttonClass({ size: "sm" })}>
                        Connect
                      </a>
                    ) : (
                      <Link href={`/server/connections#${provider === "entra" ? "microsoft" : "google"}`} aria-label={`Set up ${providerName(provider)}`} className={buttonClass({ size: "sm" })}>
                        Set up first
                      </Link>
                    )
                  }
                />
              ))}
            </SettingsGroup>
          )}
        </div>
      </StickyDisclosure>
    </section>
  );
}

function Connected({ connection, rules, apps }: { connection: ConnectionRow; rules: RuleRow[]; apps: readonly AppId[] }) {
  const name = providerName(connection.provider);
  const report = connection.lastSync;
  const id = <input type="hidden" name="connectionId" value={connection.id} />;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SubHead>{name}</SubHead>
        <div className="flex flex-wrap items-center gap-2">
          <ActionForm action={checkDirectoryAction} submitLabel="Check for changes" size="sm" inline>
            {id}
          </ActionForm>
          <ConsoleRowActions
            label={`Actions for ${name}`}
            actions={[
              {
                label: "Disconnect",
                tone: "danger",
                action: disconnectDirectoryAction,
                fields: { connectionId: connection.id },
                confirm: `Disconnect ${name}?\n\nIts rules stop and the stored key is deleted. People and access it gave stay as they are.`,
              },
            ]}
          />
        </div>
      </div>

      {report && <Report report={report} connectionId={connection.id} />}

      {rules.length > 0 && (
        <TableWrap narrow>
          <caption>Who gets what from {name}</caption>
          <THead>
            <Tr>
              <Th>Group</Th>
              <Th>Gets</Th>
              <Th className="fit"><span className="sr-only">Actions</span></Th>
            </Tr>
          </THead>
          <TBody>
            {rules.map((rule) => (
              <Tr key={rule.id}>
                <Td className="text-fg">{rule.groupName}</Td>
                <Td>{level(rule.app, rule.role)}</Td>
                <Td className="fit text-right fx-cell-end">
                  <ConsoleRowActions
                    label={`Actions for the rule ${rule.groupName}`}
                    actions={[
                      {
                        label: "Remove",
                        tone: "danger",
                        action: deleteDirectoryRuleAction,
                        fields: { ruleId: rule.id, connectionId: connection.id },
                        confirm: `Remove the rule ${rule.groupName}: ${level(rule.app, rule.role)}?\n\n${
                          rules.length === 1 ? "It is the last rule, so the access it gave is taken away now." : "The access only it gave is taken away when you next apply."
                        }`,
                      },
                    ]}
                  />
                </Td>
              </Tr>
            ))}
          </TBody>
        </TableWrap>
      )}
      {rules.length > 1 && <p className="fx-hint">For each product, the first rule that fits a person wins.</p>}

      <ActionForm action={addDirectoryRuleAction} submitLabel="Add rule" size="sm">
        {id}
        <FormGrid>
          <Field label="Group">
            <Select name="group" required defaultValue={EVERYONE}>
              <option value={EVERYONE}>Everyone in the directory</option>
              {(report?.groups ?? []).map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name} ({group.members})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Gets">
            <Select name="level" required defaultValue="">
              <option value="" disabled>
                Select a product and level
              </option>
              {apps.map((app) => (
                <optgroup key={app} label={appDisplayName(app)}>
                  {levelsLeastFirst(app).map((role) => (
                    <option key={role} value={`${app}:${role}`}>
                      {level(app, role)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Field>
        </FormGrid>
      </ActionForm>

    </div>
  );
}

const level = (app: AppId, role: string) => `${appDisplayName(app)}: ${levelLabel(app, role)}`;

/** What takes something away is never folded. */
function Report({ report, connectionId }: { report: DirectorySyncReport; connectionId: string }) {
  if (report.error) return <Notice tone="bad">The directory could not be read: {report.error}</Notice>;
  const n = report.actions.length;
  const kinds = KINDS.map(([kind, title]) => ({ kind, title, actions: report.actions.filter((action) => action.kind === kind) })).filter((k) => k.actions.length > 0);
  const untold = report.invitations.filter((i) => i.status === "failed" || i.status === "unreachable");
  const left = [
    ...report.problems.map((problem) => `${problem.ref}: ${problem.detail}`),
    ...untold.map((i) => `${i.email}: ${appDisplayName(i.app)} could not be told${i.detail ? ` (${i.detail})` : ""}`),
  ];
  const suspended = report.actions.filter((action) => action.kind === "suspend").length;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <SubHead>{report.applied ? `${count(n, "change")} applied` : n === 0 ? "Nothing would change" : `${count(n, "change")} to look at`}</SubHead>
        <span className="fx-hint">
          {report.applied ? "Applied" : "Checked"} <When value={report.at} />
        </span>
      </div>
      {(kinds.length > 0 || left.length > 0) && (
        <Accordion
          type="multiple"
          defaultValue={["suspend", "revoke"]}
          items={[
            ...kinds.map(({ kind, title, actions }) => ({ value: kind as string, title, meta: actions.length, content: <Lines lines={actions.map(line)} /> })),
            ...(left.length > 0 ? [{ value: "left", title: "Left alone, for you to look at", meta: left.length, content: <Lines lines={left} /> }] : []),
          ]}
        />
      )}
      {report.plan && n > 0 && (
        <ActionForm
          action={applyDirectoryAction}
          submitLabel={`Apply ${count(n, "change")}`}
          tone="primary"
          confirm={`Apply ${count(n, "change")}?\n\n${suspended > 0 ? `${count(suspended, "person is", "people are")} suspended and signed out. ` : ""}People and their access change as listed.`}
        >
          <input type="hidden" name="connectionId" value={connectionId} />
          <input type="hidden" name="plan" value={report.plan} />
        </ActionForm>
      )}
    </div>
  );
}

function line(action: DirectoryAction): string {
  if (action.kind === "create") return action.name ? `${action.name}, ${action.email}` : action.email;
  if (action.kind === "grant") return `${action.email}, ${level(action.app, action.role)}`;
  if (action.kind === "revoke") return `${action.email}, ${appDisplayName(action.app)}`;
  return action.email;
}

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="grid gap-1">
      {lines.map((text, i) => (
        <li key={i} className="break-words">{text}</li>
      ))}
    </ul>
  );
}
