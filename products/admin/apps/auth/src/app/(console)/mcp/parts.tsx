import Link from "next/link";
import type { ReactNode } from "react";
import { Person } from "@brand/react/Avatar";
import { FilterMenu, Segmented } from "@brand/react/Filter";
import { Badge, Mono } from "@/components/ui";
import { appDisplayName } from "@/components/app-mark";
import { CONSOLE_APP_IDS } from "@/lib/console-apps";
import { CATEGORY_LABEL, TOOL_CATEGORIES } from "@/lib/tool-categories";
import type { CallerIdentity } from "@/modules/mcp-events/service";
import { PERIOD_OPTIONS, type CallParams } from "./call-filters";

/**
 * The pieces the Assistants pages draw the same way: the filter bar, a caller and a call's outcome.
 */

const STATUS_WORDS = { succeeded: "Succeeded", failed: "Failed", refused: "Refused" } as const;

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "succeeded" ? "good" : status === "failed" ? "bad" : "warn";
  return <Badge dot tone={tone}>{STATUS_WORDS[status as keyof typeof STATUS_WORDS] ?? status}</Badge>;
}

/** What a caller Admin cannot name is called on every Assistants page: a person, never the ref. */
export const UNLINKED_CALLER = "Someone not in People";

/**
 * Who made a call, by name when Admin knows them, with an agent chip for a non-human principal. A caller Admin cannot
 * name reads as a person not in People, with the ref its product gave on a quiet second line: that ref is what a rule
 * on the Rules page is keyed by.
 */
export function Caller({ caller, identityRef, href }: { caller?: CallerIdentity | null; identityRef: string; href?: string }) {
  if (!caller) {
    const face = (
      <span className="block min-w-0" title={identityRef}>
        <span className="block truncate text-fg">{UNLINKED_CALLER}</span>
        <Mono className="block truncate">{identityRef}</Mono>
      </span>
    );
    return href ? <Link href={href} className="block min-w-0 hover:underline">{face}</Link> : face;
  }
  const face = (
    <span className="inline-flex min-w-0 items-center gap-2" title={identityRef}>
      <Person name={caller.name ?? caller.email} detail={caller.name ? caller.email : undefined} />
      {caller.kind === "agent" && <Badge tone="brand">Agent</Badge>}
    </span>
  );
  return href ? <Link href={href} className="min-w-0 hover:underline">{face}</Link> : face;
}

/**
 * What an error code means, in plain words. The codes are the ones products and the gateway report
 * (`packages/shared/src/mcp/server.ts`, `shouldRefuseMcpCall`, the gateway's upstream calls); a code not named here
 * falls back to words for its outcome, and the code itself always follows in small mono type.
 */
const ERROR_PHRASES: Record<string, string> = {
  confirmation_required: "Needed someone to confirm",
  upstream_timeout: "The product took too long to answer",
  upstream_unreachable: "Could not reach the product",
  upstream_http: "The product answered with an error",
  upstream_bad_response: "The product sent an answer that could not be read",
  upstream_rpc_error: "The product reported an error",
  tool_error: "The tool reported a problem",
  handler_threw: "The tool broke while running",
  server_error: "Something went wrong on the server",
  gateway_error: "Something went wrong in the gateway",
  runner_error: "A scheduled run went wrong",
  key_disabled: "This connection is paused",
  identity_disabled: "This person's assistant is paused",
  tool_disabled: "The tool is switched off",
  tool_call_limit_exceeded: "The tool reached its daily limit",
  rate_limited: "Too many calls in a short time",
  directive_unavailable: "The rules could not be read, so the call was refused",
  access_denied: "The person has no access to this",
  owner_required: "Only an Owner may do this",
  page_limit: "Asked for more than one page may hold",
  text_limit: "The text was longer than allowed",
};

export function errorPhrase(code: string | null | undefined, status: string): string {
  if (code && ERROR_PHRASES[code]) return ERROR_PHRASES[code];
  if (status === "refused") return "Refused by a rule";
  if (status === "failed") return code ? "The tool reported a problem" : "Failed with no reason given";
  return "Finished";
}

/** A call's reason: the plain phrase first, the code after it in small mono type for whoever fixes it. */
export function ErrorReason({ code, status, stacked = false }: { code: string | null | undefined; status: string; stacked?: boolean }) {
  return (
    <span className={stacked ? "block min-w-0" : "inline-flex min-w-0 flex-wrap items-baseline gap-x-2"}>
      <span className={stacked ? "block" : undefined}>{errorPhrase(code, status)}</span>
      {code && <Mono className={stacked ? "block" : undefined}>{code}</Mono>}
    </span>
  );
}

/**
 * The filter bar both the calls and the failures pages wear: a GET form, each control submitting on change. `tool`
 * and `identityRef` are reached by a link (a row of a table), so they ride along hidden and narrowing anything else
 * keeps them. After the person, app and kind of tool comes the page's own choice (the outcome of a call, or where a
 * failure stands: `children`), then the period.
 */
export function CallsToolbar({ params, people, status = true, hidden = {}, children }: { params: CallParams; people: readonly CallerIdentity[]; status?: boolean; hidden?: Record<string, string>; children?: ReactNode }) {
  return (
    <form method="get" className="console-toolbar">
      {params.tool && <input type="hidden" name="tool" value={params.tool} />}
      {params.identityRef && <input type="hidden" name="identityRef" value={params.identityRef} />}
      {Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <FilterMenu
        size="sm"
        submitOnChange
        facets={[
          {
            name: "person",
            label: "Person",
            anyLabel: "Everyone",
            options: people.map((person) => ({ value: person.identityId, label: person.name ?? person.email })),
          },
          {
            name: "app",
            label: "App",
            anyLabel: "All apps",
            options: CONSOLE_APP_IDS.map((id) => ({ value: id, label: appDisplayName(id) })),
          },
          {
            name: "category",
            label: "Kind of tool",
            anyLabel: "Every kind",
            options: [...TOOL_CATEGORIES, "other" as const].map((id) => ({ value: id, label: CATEGORY_LABEL[id] })),
          },
        ]}
        defaultValue={{ person: params.person ?? "", app: params.app ?? "", category: params.category ?? "" }}
      />
      {status && (
        <Segmented
          key={`status-${params.status ?? ""}`}
          label="Outcome"
          size="sm"
          name="status"
          submitOnChange
          defaultValue={params.status ?? ""}
          options={[
            { value: "", label: "All" },
            { value: "succeeded", label: "Succeeded" },
            { value: "failed", label: "Failed" },
            { value: "refused", label: "Refused" },
          ]}
        />
      )}
      {children}
      <Segmented
        key={`period-${params.period}`}
        label="Period"
        size="sm"
        name="period"
        submitOnChange
        defaultValue={params.period}
        options={PERIOD_OPTIONS.map(({ value, label }) => ({ value, label }))}
      />
    </form>
  );
}

/** A count in a table cell: the number, or a quiet dash for none, so the eye goes to what is there. */
export function CountCell({ value, tone }: { value: number; tone?: "bad" | "warn" }) {
  if (value === 0) return <span className="text-faint-fg">0</span>;
  return tone ? <Badge tone={tone}>{value.toLocaleString("en-GB")}</Badge> : <>{value.toLocaleString("en-GB")}</>;
}

/** A share of calls that ended well, as a whole percent; null when there were none. */
export function successRate(totals: { total: number; failed: number; refused: number }): number | null {
  if (totals.total === 0) return null;
  return Math.round(((totals.total - totals.failed - totals.refused) / totals.total) * 100);
}
