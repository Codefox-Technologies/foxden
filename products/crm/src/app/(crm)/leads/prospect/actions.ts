"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { importProspects, searchProspects } from "@/modules/integrations/lusha/prospecting";
import { renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import type { LushaCandidate, LushaProspectFilters } from "@/modules/integrations/lusha/types";

export interface ProspectSearchState {
  status?: "ok" | "error";
  message?: string;
  requestId?: string;
  total?: number;
  candidates?: LushaCandidate[];
}

/** Split a comma/newline-separated field into a trimmed, non-empty list. */
function list(v: FormDataEntryValue | null): string[] | undefined {
  if (typeof v !== "string") return undefined;
  const items = v
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

/** Search Lusha by ICP filters → masked candidates (no reveal, no lead created). */
export async function searchProspectsAction(
  _prev: ProspectSearchState,
  formData: FormData,
): Promise<ProspectSearchState> {
  await requireUser();
  const multi = (k: string) => {
    const v = formData.getAll(k).map(String).filter(Boolean);
    return v.length ? v : undefined;
  };
  const seniority = formData
    .getAll("seniority")
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n));
  const companySizes = formData
    .getAll("companySize")
    .map(String)
    .map((v) => v.split("-").map(Number))
    .filter(
      (parts): parts is [number, number] =>
        parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]),
    )
    .map(([min, max]) => ({ min, max }));

  const filters: LushaProspectFilters = {
    jobTitles: list(formData.get("jobTitles")),
    locations: list(formData.get("locations")),
    industries: multi("industries"),
    departments: multi("departments"),
    seniority: seniority.length ? seniority : undefined,
    companySizes: companySizes.length ? companySizes : undefined,
  };
  if (!Object.values(filters).some(Boolean)) {
    return { status: "error", message: "Add at least one filter to search Lusha." };
  }

  const res = await searchProspects(filters);
  if (!res.ok) {
    const messages: Record<string, string> = {
      not_configured: "Lusha isn't configured (set LUSHA_API_KEY).",
      auth: "Lusha rejected the API key.",
      rate_limited: "Lusha rate limit reached: try again in a minute.",
    };
    return {
      status: "error",
      message: messages[res.reason] ?? (res.detail ? `Lusha error: ${res.detail}` : "Lusha search failed."),
    };
  }
  const shown = res.candidates.length;
  const credits = `${res.creditsCharged} search credit${res.creditsCharged === 1 ? "" : "s"}`;
  return {
    status: "ok",
    requestId: res.requestId,
    total: res.total,
    candidates: res.candidates,
    message: `${res.total.toLocaleString()} match${res.total === 1 ? "" : "es"} · showing ${shown} · ${credits}`,
  };
}

export interface ProspectImportState {
  status?: "ok" | "error";
  message?: string;
  created?: { contactId: string; leadId: string; name: string }[];
}

/**
 * Reveal + import the checked candidates as fresh, owned outbound leads. Reads the
 * requestId (hidden field) and the checked contactIds (`contactId` checkboxes)
 * straight from the form. Spends Lusha reveal credits.
 */
export async function importProspectsAction(
  _prev: ProspectImportState,
  formData: FormData,
): Promise<ProspectImportState> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const contactIds = formData.getAll("contactId").map(String).filter(Boolean);
  if (!requestId || contactIds.length === 0) {
    return { status: "error", message: "Select at least one prospect to import." };
  }

  const res = await importProspects({ requestId, contactIds, actorUserId: user.id });
  if (!res.ok) {
    return { status: "error", message: res.detail ? `Import failed: ${res.detail}` : "Import failed." };
  }
  revalidatePath("/leads");
  const { leadNoun } = await getSettings(db);
  const parts = [renameLead(`${res.created.length} lead${res.created.length === 1 ? "" : "s"} created`, leadNoun)];
  if (res.skipped) parts.push(`${res.skipped} skipped (no contact data)`);
  if (res.errors) parts.push(`${res.errors} failed`);
  parts.push(`${res.creditsCharged} credit${res.creditsCharged === 1 ? "" : "s"}`);
  return { status: "ok", message: parts.join(" · "), created: res.created };
}
