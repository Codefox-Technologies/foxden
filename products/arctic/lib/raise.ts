import "server-only";
import { formatRelativeTime } from "@codefox/shared/format";
import { listMeetings } from "./db";
import { seriesKey } from "./meeting-history";
import type { Meeting } from "./types";

/**
 * `@arctic raise` — the one or two things outside the room that are worth
 * saying out loud in it.
 *
 * The bot already knows what is being said; this is the other half. It asks
 * Linear what is on fire, GitHub Actions what is red, and ARCTIC ITSELF what
 * this group agreed to and never finished — then ranks the candidates and
 * posts AT MOST TWO lines. That cap is the feature, not a limitation: this
 * goes into a meeting chat mid-conversation, where a six-item status dump is
 * read by nobody. Anything longer belongs in the app.
 *
 * The third source is the one that always works. Arctic's own history needs no
 * credentials — the open action items from earlier instances of this meeting
 * are already in the database, and "we said we'd do this two weeks ago" is
 * usually the more useful interruption anyway. So an unconfigured deployment
 * still answers with something real; the integrations only widen the net.
 *
 * The two external sources are opt-in by env and independently optional:
 *
 *   LINEAR_API_KEY     personal API key (read scope is enough)
 *   LINEAR_TEAM_KEY    optional, e.g. "COD" — restricts to one team
 *   GITHUB_TOKEN       PAT with `repo`/`actions:read`
 *   GITHUB_REPOS       comma-separated "owner/name" list (required with the token)
 *
 * Deployment-wide, not per-org: Arctic's other integrations (CRM webhook,
 * Resend) are env-configured the same way, and a per-org credential store is a
 * much bigger change than this verb justifies. On a shared deployment every org
 * would see the same board — so leave the vars unset there and the verb falls
 * back to that org's own meeting history rather than leaking one team's
 * backlog into another's call.
 *
 * Never throws and never blocks the call: each source has its own timeout and
 * a source that fails is dropped, leaving whatever the others found.
 */

const SOURCE_TIMEOUT_MS = 4000;
/** How far back a red CI run still counts as news worth interrupting for. */
const CI_WINDOW_HOURS = 24;
/** Chat, not a dashboard — see the module note. */
export const MAX_POINTS = 2;
const MAX_LINE = 110;

export interface RaisePoint {
  /** The bullet as it appears in chat, already trimmed to length. */
  text: string;
  source: "ci" | "linear" | "recall";
  /** Higher wins. Compared only against other points, never displayed. */
  weight: number;
}

const clip = (s: string, max = MAX_LINE) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

const hoursSince = (iso: string): number => (Date.now() - Date.parse(iso)) / 3_600_000;

/**
 * Default branch per repo. Cached for the process because it is the one fact
 * here that effectively never changes, and it would otherwise double the number
 * of API calls on every `raise`.
 */
const defaultBranches = new Map<string, string>();

async function githubJson<T>(path: string, token: string): Promise<T | null> {
  const resp = await fetch(`https://api.github.com${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
  });
  if (!resp.ok) return null;
  return (await resp.json()) as T;
}

async function defaultBranch(repo: string, token: string): Promise<string | null> {
  const cached = defaultBranches.get(repo);
  if (cached) return cached;
  const info = await githubJson<{ default_branch?: string }>(`/repos/${repo}`, token);
  if (!info?.default_branch) return null;
  defaultBranches.set(repo, info.default_branch);
  return info.default_branch;
}

/**
 * Failed workflow runs on each repo's DEFAULT branch in the last day.
 *
 * Default branch only, deliberately: a red run on someone's feature branch is
 * their business and is already in their PR, whereas main being broken is the
 * thing a standup should hear about. A repo whose default branch is `master`
 * (or anything else) works without configuration because the branch is read
 * from the repo rather than assumed.
 */
export async function ciPoints(): Promise<RaisePoint[]> {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repos = (process.env.GITHUB_REPOS ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(0, 5);
  if (!token || repos.length === 0) return [];

  const perRepo = await Promise.all(
    repos.map(async (repo): Promise<RaisePoint[]> => {
      try {
        const branch = await defaultBranch(repo, token);
        if (!branch) return [];
        const runs = await githubJson<{
          workflow_runs?: { name?: string; conclusion?: string; updated_at?: string; html_url?: string }[];
        }>(
          `/repos/${repo}/actions/runs?status=failure&branch=${encodeURIComponent(branch)}&per_page=5`,
          token
        );
        const fresh = (runs?.workflow_runs ?? []).filter(
          (r) => r.updated_at && hoursSince(r.updated_at) <= CI_WINDOW_HOURS
        );
        if (fresh.length === 0) return [];
        const newest = fresh[0];
        const hours = hoursSince(newest.updated_at!);
        const name = newest.name?.trim() || "a workflow";
        const also = fresh.length > 1 ? ` (+${fresh.length - 1} more)` : "";
        return [
          {
            // Weight by freshness: main broken 20 minutes ago outranks anything
            // that has already been red all day and been seen.
            weight: 100 + (CI_WINDOW_HOURS - hours),
            source: "ci",
            text: clip(
              `CI: ${name} is failing on ${branch} in ${repo.split("/").pop()}, ${formatRelativeTime(newest.updated_at!, { style: "narrow" })}${also}`
            ),
          },
        ];
      } catch {
        return []; // one unreachable repo must not cost the whole verb
      }
    })
  );
  return perRepo.flat();
}

interface LinearIssue {
  identifier: string;
  title: string;
  priority: number;
  dueDate: string | null;
  updatedAt: string;
  state: { name: string; type: string };
  assignee: { displayName: string } | null;
}

/**
 * Issues that are genuinely stuck or urgent — never "here is the board".
 *
 * The filter asks Linear for open work that is either urgent (priority 1) or
 * past its due date, which is the smallest definition of "someone should hear
 * about this" that doesn't turn into a backlog dump. Cancelled and completed
 * states are excluded server-side so the cap isn't spent on closed work.
 */
export async function linearPoints(): Promise<RaisePoint[]> {
  const key = process.env.LINEAR_API_KEY?.trim();
  if (!key) return [];
  const team = process.env.LINEAR_TEAM_KEY?.trim();
  const today = new Date().toISOString().slice(0, 10);

  const query = `
    query RaiseCandidates($filter: IssueFilter!) {
      issues(filter: $filter, first: 10, orderBy: updatedAt) {
        nodes {
          identifier title priority dueDate updatedAt
          state { name type }
          assignee { displayName }
        }
      }
    }`;
  const filter: Record<string, unknown> = {
    state: { type: { nin: ["completed", "canceled"] } },
    or: [{ priority: { eq: 1 } }, { dueDate: { lte: today } }],
    ...(team ? { team: { key: { eq: team } } } : {}),
  };

  try {
    const resp = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { authorization: key, "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { filter } }),
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
    if (!resp.ok) return [];
    const json = (await resp.json()) as { data?: { issues?: { nodes?: LinearIssue[] } } };
    const issues = json.data?.issues?.nodes ?? [];
    return issues.map((i) => {
      const overdue = !!i.dueDate && i.dueDate <= today;
      const urgent = i.priority === 1;
      const who = i.assignee?.displayName ? `, ${i.assignee.displayName}` : ", unassigned";
      const why = overdue && urgent ? "urgent, past due" : overdue ? `due ${i.dueDate}` : "urgent";
      return {
        // Urgent AND overdue beats either alone; a stale issue outranks a fresh
        // one because nothing having moved is the part worth saying.
        weight: (urgent ? 60 : 0) + (overdue ? 50 : 0) + Math.min(hoursSince(i.updatedAt) / 24, 10),
        source: "linear" as const,
        text: clip(`${i.identifier} ${i.title}: ${why} (${i.state.name})${who}`),
      };
    });
  } catch {
    return [];
  }
}

/** How far back an unfinished commitment still counts as this group's business. */
const COMMITMENT_WINDOW_DAYS = 30;

/**
 * What this group said it would do and hasn't ticked off.
 *
 * The source that always works: no token, no integration, just the summaries
 * Arctic already wrote. Only earlier instances of THIS meeting count. The reply
 * is posted into the meeting chat, which everyone in the call reads, external
 * guests included, so an item from any other call (another client, a 1:1) and
 * that call's title must never reach it. An instance of the same calendar
 * series counts whoever in the org recorded it, since it is the same event and
 * the same group; a title match counts only among the owner's own calls,
 * because a colleague's call that merely shares a name ("Weekly sync") is
 * another group. A meeting with no series (an ad-hoc call under a generated
 * title) therefore has no points from here. An item that has been open longer
 * outranks a fresh one, because age is the whole point of mentioning it.
 *
 * Recurring meetings repeat their action items across instances, so identical
 * text is deduped down to the OLDEST sighting: "still open since the 4th"
 * beats three copies of the same sentence.
 */
export async function commitmentPoints(meeting?: Meeting): Promise<RaisePoint[]> {
  if (!meeting?.orgId || !meeting.createdBy) return [];
  const key = seriesKey(meeting);
  if (!key) return [];
  try {
    const now = Date.parse(meeting.startedAt) || Date.now();
    const floor = now - COMMITMENT_WINDOW_DAYS * 86_400_000;
    // Every meeting the owner may see, colleagues' org-visible calls included.
    // `listMeetings` strips transcripts; summaries are all this needs and all
    // it loads.
    const all = await listMeetings(meeting.orgId, meeting.createdBy);
    const titleOnly = key.startsWith("title:");

    const seen = new Map<string, RaisePoint>();
    for (const m of all) {
      const at = Date.parse(m.startedAt);
      if (m.id === meeting.id || at >= now || at < floor || seriesKey(m) !== key) continue;
      if (titleOnly && m.createdBy !== meeting.createdBy) continue;
      const open = (m.summary?.actionItems ?? []).filter((a) => !a.done && a.text.trim());
      if (open.length === 0) continue;
      const days = Math.max(0, Math.round((now - at) / 86_400_000));
      for (const item of open) {
        const dedupe = item.text.trim().toLowerCase();
        const point: RaisePoint = {
          // The weight a same-series item always had, so it ranks against
          // Linear and CI exactly as before.
          weight: 70 + Math.min(days, 20),
          source: "recall",
          text: clip(
            `Still open from ${m.startedAt.slice(0, 10)}: ` +
              `${item.text.trim()}${item.owner ? ` (${item.owner})` : ""}`
          ),
        };
        // Keep the oldest sighting: `all` is newest-first, so a later loop pass
        // is always the older meeting and legitimately overwrites.
        seen.set(dedupe, point);
      }
    }
    return [...seen.values()];
  } catch {
    return [];
  }
}

/**
 * Pick the points to post. At most one per source when both have something, so
 * two red repos can't crowd out a blocked issue — the value of `raise` is the
 * spread, and the runner-up is one click away in the tools these came from.
 */
export function pickPoints(candidates: RaisePoint[], max = MAX_POINTS): RaisePoint[] {
  const ranked = [...candidates].sort((a, b) => b.weight - a.weight);
  const bestPerSource = ranked.filter(
    (p, i) => ranked.findIndex((q) => q.source === p.source) === i
  );
  // Both sources first; only then top up from whichever has more to say.
  return [...bestPerSource, ...ranked.filter((p) => !bestPerSource.includes(p))].slice(0, max);
}

/**
 * Linear and CI are opt-in for the whole deployment (RAISE_EXTERNAL=1). The
 * reply lands in a meeting chat that outside guests read, so a customer who
 * never asked for those sources never sees them named or consulted.
 */
export function raiseExternalEnabled(): boolean {
  return process.env.RAISE_EXTERNAL?.trim() === "1";
}

/** True when an EXTERNAL source is opted in AND has credentials. Arctic's own history needs none. */
export function raiseConfigured(): boolean {
  return (
    raiseExternalEnabled() &&
    (!!process.env.LINEAR_API_KEY?.trim() ||
      (!!process.env.GITHUB_TOKEN?.trim() && !!process.env.GITHUB_REPOS?.trim()))
  );
}

/**
 * The whole verb: gather, rank, format for chat. One message, ≤2 bullets,
 * bulleted for the same self-echo reason the reminder post is (see
 * bot-service/src/worker/chatGreeting.ts) — Linear titles are user-written text
 * re-entering the chat the bot parses commands from.
 */
export async function raiseBrief(meeting?: Meeting): Promise<string> {
  // Meeting history always; Linear and CI only when the deployment opted in.
  const external = raiseConfigured();
  const [ci, linear, commitments] = await Promise.all([
    external ? ciPoints() : Promise.resolve([]),
    external ? linearPoints() : Promise.resolve([]),
    commitmentPoints(meeting),
  ]);
  const points = pickPoints([...ci, ...linear, ...commitments]);
  if (points.length > 0) {
    return `Worth raising:\n${points.map((p) => `• ${p.text}`).join("\n")}`;
  }
  return external
    ? "Nothing flagged: no unfinished action items from earlier meetings in this series, red builds or urgent issues."
    : "Nothing flagged: no unfinished action items from earlier meetings in this series.";
}
