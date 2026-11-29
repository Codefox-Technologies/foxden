import Link from "next/link";
import { appDisplayName } from "@/components/app-mark";
import { Badge, Disclosure } from "@/components/ui";
import type { ReadinessCheck, SuiteReadinessRow } from "@/modules/llm/readiness";

const STATUS = {
  blocked: { tone: "bad", label: "Blocked" },
  attention: { tone: "warn", label: "Attention" },
} as const;

/** The products that use AI, split by whether each would work right now. */
export function readinessSummary(rows: SuiteReadinessRow[]) {
  const used = rows.filter((row) => row.status !== "unused");
  return {
    used,
    ready: used.filter((row) => row.status === "ready"),
    blocked: used.filter((row) => row.status === "blocked"),
    attention: used.filter((row) => row.status === "attention"),
    unused: rows.filter((row) => row.status === "unused"),
  };
}

interface Problem {
  status: keyof typeof STATUS;
  first: ReadinessCheck;
  rows: SuiteReadinessRow[];
}

/**
 * Products with the same status and the same fix share one row, so six products with no Anthropic key read as one
 * line that names them. `assessReadiness` orders blocking problems ahead of warnings, so the first check is the one
 * to show; the rest are a count on a row of one product.
 */
function groupProblems(rows: SuiteReadinessRow[]): Problem[] {
  const groups = new Map<string, Problem>();
  for (const row of rows) {
    const first = row.checks[0];
    if (!first || (row.status !== "blocked" && row.status !== "attention")) continue;
    const key = `${row.status}|${first.fix}`;
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { status: row.status, first, rows: [row] });
  }
  return [...groups.values()];
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Whether each product's AI would work right now: AI is on for it, it is within its limits, and there is a key for
 * every provider its models come from. Spend says what happened; this says what is about to fail, and the one thing
 * to change. Closed while every product is ready, open when one is not.
 */
export function Readiness({ rows }: { rows: SuiteReadinessRow[] }) {
  const { used, ready, blocked, attention, unused } = readinessSummary(rows);
  if (used.length === 0) return null;
  const problems = groupProblems([...blocked, ...attention]);
  const hint =
    problems.length === 0
      ? `${ready.length} of ${used.length} ready`
      : [
          blocked.length > 0 && `${blocked.length} blocked`,
          attention.length > 0 && `${count(attention.length, "needs", "need")} attention`,
        ]
          .filter(Boolean)
          .join(", ");
  return (
    <Disclosure flush summary="Products" hint={hint} defaultOpen={problems.length > 0}>
      <div className="grid gap-4">
        {problems.length > 0 && (
          <ul aria-label="Products to fix" className="grid gap-4">
            {problems.map(({ status, first, rows: group }) => {
              const { tone, label } = STATUS[status];
              const only = group.length === 1 ? group[0] : null;
              return (
                <li key={`${status}|${first.fix}`} className="grid gap-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge dot tone={tone}>
                      {label}
                    </Badge>
                    {group.map((row, index) => (
                      <span key={row.app}>
                        {index > 0 && ", "}
                        {/* Every fix names a section of the product's own page, so the name leads there. */}
                        <Link className="admin-text-link" href={`/usage/${row.app}`}>
                          {appDisplayName(row.app)}
                        </Link>
                      </span>
                    ))}
                  </div>
                  {only && <p className="text-sm text-fg">{first.problem}</p>}
                  <p className="text-sm text-muted-fg">
                    {first.fix}
                    {first.fixHref && (
                      <>
                        {" "}
                        <Link className="admin-text-link" href={first.fixHref}>
                          Add a key
                        </Link>
                      </>
                    )}
                  </p>
                  {only && only.checks.length > 1 && <p className="fx-hint">and {only.checks.length - 1} more</p>}
                </li>
              );
            })}
          </ul>
        )}
        {ready.length > 0 && <p className="fx-hint">Ready: {ready.map((row) => appDisplayName(row.app)).join(", ")}.</p>}
        {unused.length > 0 && (
          <p className="fx-hint">Does not use AI: {unused.map((row) => appDisplayName(row.app)).join(", ")}.</p>
        )}
      </div>
    </Disclosure>
  );
}
