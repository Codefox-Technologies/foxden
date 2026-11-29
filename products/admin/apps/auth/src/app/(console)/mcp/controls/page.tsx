import type { ReactNode } from "react";
import { THead, TBody, Tr } from "@brand/react/Table";
import { ActionForm } from "@/components/action-form";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { AppLabel, appDisplayName } from "@/components/app-mark";
import { Badge, Card, Field, Input, Mono, Select, TableWrap, Td, Th, When } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { requireOwner } from "@/lib/session";
import { listRecentDirectives } from "@/modules/mcp-events/service";
import {
  publishMcpIdentityDisableAction,
  publishMcpIdentityEnableAction,
  publishMcpKeyDisableAction,
  publishMcpKeyEnableAction,
  publishMcpToolDisableAction,
  publishMcpToolEnableAction,
  publishMcpToolLimitAction,
} from "../../actions";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { CONSOLE_APP_IDS } from "@/lib/console-apps";
import { mcpDirectives } from "@/db/schema";
import { standingRules, type RuleKind, type StandingRule } from "./standing";

export const metadata = { title: "Assistant rules" };
export const dynamic = "force-dynamic";

/**
 * The narrow-to-wide levers for the fleet-wide MCP surface.
 *
 * Every form on this page publishes a directive. Nothing here RPCs another
 * product; admin never sits on a request path (invariant §1). A directive
 * takes effect on the target product's next 60-second poll, and the table at
 * the bottom shows what has been published.
 *
 * Order on the page is deliberate: key-level (narrowest, fastest to reverse)
 * first, identity next, tool third, ceiling last. That mirrors the
 * `/access` page's ordering rationale: an operator does the narrow thing
 * far more often than the estate-wide one.
 *
 * Whether assistants ask before acting is one setting, and it lives on the
 * Assistants page, not here.
 *
 * `requireOwner()` here is defense in depth. The actions each require
 * `management:owner` on their own, but a page that a member can't reach at
 * all is a page a member can't be socially engineered into submitting.
 */
export default async function McpControlsPage() {
  await requireOwner();
  const [recent, every] = await Promise.all([
    listRecentDirectives(db, 50),
    db.select().from(mcpDirectives).orderBy(mcpDirectives.app, mcpDirectives.cursor),
  ]);
  const inForce = standingRules(every);
  const counted = (kind: RuleKind, word: string) => {
    const n = inForce.filter((rule) => rule.kind === kind).length;
    return n === 0 ? undefined : <Badge tone="warn">{n} {word}</Badge>;
  };

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Assistant rules" description="Pause assistants, switch off tools, cap daily use." back={{ href: "/assistants", label: "Assistants" }} />

      {/* Each lever is a row and its form opens over the page. They are for the day something goes wrong, so they
          should not be four open forms a person scrolls past every other day. */}
      <SettingsGroup title="Stop something" description="A product applies each change within a minute, and each one is listed under In force now until it is undone.">
        <SettingsRow icon={<Icon name="plug" />} label="One connection" hint="Refuse its calls until you resume it.">
          {counted("connection", "paused")}
          <Lever label="Pause a connection" title="Pause one connection" description="Every call this connection makes is refused until you resume it.">
            <ActionForm action={publishMcpKeyDisableAction} submitLabel="Pause connection" tone="danger" className="space-y-4">
              <AppSelect />
              <Field label="Key id" hint="The id shown beside the call on Assistant calls.">
                <Input name="keyRef" required maxLength={64} placeholder="mck_…" autoComplete="off" />
              </Field>
              <Field label="Reason" hint="Kept in the activity log. The assistant is not told.">
                <Input name="reason" maxLength={200} placeholder="suspected leak" autoComplete="off" />
              </Field>
            </ActionForm>
          </Lever>
        </SettingsRow>
        <SettingsRow icon={<Icon name="user" />} label="One person's assistant" hint="All their connections to one product. Their own access stays.">
          {counted("person", "paused")}
          <Lever label="Pause a person's assistant" title="Pause a person's assistant" description="Their assistant is refused in that product until you resume it. They can still use the product themselves.">
            <ActionForm action={publishMcpIdentityDisableAction} submitLabel="Pause person" tone="danger" className="space-y-4">
              <AppSelect />
              <Field label="Person's id in the product" hint="The id that product knows the person by: Fennec's user id, Arctic's subject.">
                <Input name="identityRef" required maxLength={128} autoComplete="off" />
              </Field>
              <Field label="Reason">
                <Input name="reason" maxLength={200} autoComplete="off" />
              </Field>
            </ActionForm>
          </Lever>
        </SettingsRow>
        <SettingsRow icon={<Icon name="shield" />} label="One tool" hint="Off for everyone until you bring it back.">
          {counted("tool", "offline")}
          <Lever label="Take a tool offline" title="Take a tool offline" description="Nobody's assistant can run it until you bring it back.">
            <ActionForm action={publishMcpToolDisableAction} submitLabel="Disable tool" tone="danger" className="space-y-4">
              <AppSelect />
              <Field label="Tool name" hint="Exactly as it appears in the tool list (snake_case).">
                <Input name="tool" required maxLength={120} placeholder="create_deal" autoComplete="off" />
              </Field>
              <Field label="Reason">
                <Input name="reason" maxLength={200} autoComplete="off" />
              </Field>
            </ActionForm>
          </Lever>
        </SettingsRow>
        <SettingsRow icon={<Icon name="gauge" />} label="A tool's daily limit" hint="Stops a loop that got away.">
          {counted("cap", "capped")}
          <Lever label="Cap a tool" title="Cap a tool's calls per day" description="Leave the number blank to take the cap off. A cap in force is listed under In force now.">
            <ActionForm action={publishMcpToolLimitAction} submitLabel="Save ceiling" tone="primary">
              <div className="space-y-4">
                <AppSelect />
                <Field label="Tool name">
                  <Input name="tool" required maxLength={120} autoComplete="off" />
                </Field>
                <Field label="Calls per day" hint="Blank means no limit.">
                  <Input
                    name="callsPerDay"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={1_000_000}
                    autoComplete="off"
                  />
                </Field>
              </div>
            </ActionForm>
          </Lever>
        </SettingsRow>
      </SettingsGroup>

      <Card title="In force now">
        {inForce.length === 0 ? (
          <EmptyState fox="listen" bare>Nothing is paused, offline or capped. Every assistant and tool runs as usual.</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                <Th className="fit">Rule</Th>
                <Th>On</Th>
                <Th className="fit">Since</Th>
                <Th>Reason</Th>
                <Th className="fit"><span className="sr-only">Action</span></Th>
              </Tr>
            </THead>
            <TBody>{inForce.map((rule) => <InForceRow key={`${rule.kind}:${rule.app}:${rule.target}`} rule={rule} />)}</TBody>
          </TableWrap>
        )}
      </Card>

      <Card title="Recent changes">
        {recent.length === 0 ? (
          <EmptyState bare>Nothing has been changed yet. Use a button above to pause or limit something.</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                <Th className="fit">When</Th>
                <Th className="fit">What</Th>
                <Th>On</Th>
                <Th>Reason</Th>
                <Th className="fit fx-col-optional">Cursor</Th>
              </Tr>
            </THead>
            <TBody>
              {recent.map((row) => (
                <Tr key={row.id}>
                  <Td className="fit">
                    <When value={row.publishedAt} />
                  </Td>
                  <Td className="fit">
                    <Badge tone={row.kind.endsWith(".enable") ? "good" : "warn"}>{DIRECTIVE_WORDS[row.kind] ?? row.kind}</Badge>
                  </Td>
                  <Td className="fx-cell-primary wrap-anywhere">
                    <span className="flex flex-wrap items-center gap-2">
                      <AppLabel appId={row.app as AppId} className="whitespace-nowrap" />
                      <Mono>{directiveTarget(row)}</Mono>
                    </span>
                  </Td>
                  <Td className="max-w-64 truncate text-xs text-muted-fg" title={row.reason ?? undefined}>
                    {row.reason}
                  </Td>
                  <Td className="fx-col-optional">
                    <Mono className="text-xs text-faint-fg">{row.cursor}</Mono>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}

/** What each published change is, in words. */
const DIRECTIVE_WORDS: Record<string, string> = {
  "key.disable": "Connection paused",
  "key.enable": "Connection resumed",
  "identity.disable": "Person's assistant paused",
  "identity.enable": "Person's assistant resumed",
  "tool.disable": "Tool taken offline",
  "tool.enable": "Tool back online",
  "app.limit.set": "Tool capped",
};

/** What a standing rule is, in words, and the one action that undoes it. */
const RULE_WORDS: Record<RuleKind, { what: string; undo: string; on: string; action: typeof publishMcpKeyEnableAction; field: string }> = {
  connection: { what: "Connection paused", undo: "Resume connection", on: "Connection", action: publishMcpKeyEnableAction, field: "keyRef" },
  person: { what: "Person's assistant paused", undo: "Resume person's assistant", on: "Person's id", action: publishMcpIdentityEnableAction, field: "identityRef" },
  tool: { what: "Tool offline", undo: "Bring tool back", on: "Tool", action: publishMcpToolEnableAction, field: "tool" },
  cap: { what: "Tool capped", undo: "Remove the cap", on: "Tool", action: publishMcpToolLimitAction, field: "tool" },
};

function InForceRow({ rule }: { rule: StandingRule }) {
  const words = RULE_WORDS[rule.kind];
  const product = appDisplayName(rule.app as AppId);
  return (
    <Tr>
      <Td className="fit"><Badge tone="warn">{words.what}</Badge></Td>
      <Td className="fx-cell-primary sm:max-w-[18rem]">
        <span className="block truncate"><Mono>{rule.target}</Mono></span>
        <span className="fx-hint block">
          {words.on} in {product}{rule.kind === "cap" && rule.callsPerDay !== null ? `, ${rule.callsPerDay.toLocaleString("en-GB")} calls a day` : ""}
        </span>
      </Td>
      <Td className="fit"><When value={rule.since} /></Td>
      <Td className="max-w-[16rem] truncate text-xs text-muted-fg">{rule.reason ?? <span className="text-faint-fg">None given</span>}</Td>
      <Td className="fit fx-cell-end">
        <ActionForm action={words.action} submitLabel={words.undo} submitAriaLabel={`${words.undo}: ${rule.target} in ${product}`} size="sm" inline>
          <input type="hidden" name="app" value={rule.app} />
          <input type="hidden" name={words.field} value={rule.target} />
        </ActionForm>
      </Td>
    </Tr>
  );
}

/** What a published change was about: the connection, the person's id or the tool, with its limit when it set one. */
function directiveTarget(row: { keyRef: string | null; identityRef: string | null; tool: string | null; callsPerDay: number | null; kind: string }): string {
  if (row.keyRef) return row.keyRef;
  if (row.identityRef) return row.identityRef;
  if (!row.tool) return "";
  if (row.callsPerDay !== null) return `${row.tool} → ${row.callsPerDay}/day`;
  return row.kind === "app.limit.set" ? `${row.tool} → uncapped` : row.tool;
}

/** One lever: a button on its row, and its form in a dialog over the page. */
function Lever({ label, title, description, children }: { label: string; title: string; description: string; children: ReactNode }) {
  return (
    <Dialog>
      <DialogTrigger className={buttonClass({ variant: "secondary", size: "sm" })}>{label}</DialogTrigger>
      <DialogContent closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <div className="mt-4">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

/** The app dropdown, used by every directive form. Kept inline because it is
 *  only meaningful here: an actions consumer picks the app from the same
 *  list of the console's app ids. */
function AppSelect() {
  return (
    <Field label="Product">
      <Select name="app" required defaultValue="">
        <option value="" disabled>
          Choose a product…
        </option>
        {CONSOLE_APP_IDS.map((id) => (
          <option key={id} value={id}>
            {appDisplayName(id)}
          </option>
        ))}
      </Select>
    </Field>
  );
}
