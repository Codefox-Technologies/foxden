import { isVisibility, type Visibility } from "@codefox/shared/access";
import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { clampLimit } from "@codefox/shared/list/params";
import { isSourceFilter, type SourceFilter } from "@/lib/import/origin";
import { searchMeetings, SEARCH_LIMIT, type SearchFilters } from "@/lib/search";

export const dynamic = "force-dynamic";

/**
 * Full-text search across org-visible meetings. Filters compose; empty `q`
 * returns the most-recent slice. `q` is never logged verbatim — it may contain
 * PII the user typed — only its length + the org id.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const filters: SearchFilters = {
    q: searchParams.get("q") ?? undefined,
    platform: parsePlatform(searchParams.get("platform")),
    source: parseSource(searchParams.get("source")),
    fromISO: searchParams.get("from") ?? undefined,
    toISO: searchParams.get("to") ?? undefined,
    personEmail: searchParams.get("person") ?? undefined,
    topic: searchParams.get("topic") ?? undefined,
    visibility: parseVisibility(searchParams.get("visibility")),
    scope: parseScope(searchParams.get("scope")),
    cursor: searchParams.get("cursor") ?? undefined,
    limit: clampLimit(searchParams.get("limit"), SEARCH_LIMIT),
  };

  if (filters.fromISO && Number.isNaN(new Date(filters.fromISO).getTime())) {
    return NextResponse.json({ error: "Invalid from" }, { status: 400 });
  }
  if (filters.toISO && Number.isNaN(new Date(filters.toISO).getTime())) {
    return NextResponse.json({ error: "Invalid to" }, { status: 400 });
  }

  try {
    const { results, nextCursor } = await searchMeetings(ctx, filters);
    return NextResponse.json({ results, nextCursor });
  } catch (err) {
    // Log without q (may contain PII); use length + org id + the error itself
    // so the trace is preserved without leaking the raw query.
    console.error(
      `[search] failed org=${ctx.orgId} q.len=${filters.q?.length ?? 0}`,
      err
    );
    return NextResponse.json({ error: "Search failed" }, { status: 500 });
  }
}

function parsePlatform(
  raw: string | null
): "google_meet" | "zoom" | "teams" | "unknown" | undefined {
  if (raw === "google_meet" || raw === "zoom" || raw === "teams" || raw === "unknown") {
    return raw;
  }
  return undefined;
}

/** Unknown sources are dropped, like platform: no filter, never an error. */
function parseSource(raw: string | null): SourceFilter | undefined {
  return isSourceFilter(raw) ? raw : undefined;
}

/**
 * The sharing-level filter chip. Unknown values are dropped rather than
 * rejected — an unrecognised level means "no level filter", the same forgiving
 * reading `parseScope` below applies, and never a widening: the visibility
 * predicate in `searchMeetings` still decides what the caller may see.
 */
function parseVisibility(raw: string | null): Visibility | undefined {
  return isVisibility(raw) ? raw : undefined;
}

/**
 * Whose meetings the caller wants. Unknown values are dropped rather than
 * rejected — an unrecognised scope means "no scope filter", never a 400 and
 * never a widening. The tenancy clause in `searchMeetings` applies either way.
 */
function parseScope(raw: string | null): "mine" | "org" | undefined {
  if (raw === "mine" || raw === "org") return raw;
  return undefined;
}
