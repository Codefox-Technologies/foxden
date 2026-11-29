import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import { migrateDefinition, validateDefinition, type FormDefinition } from "@codefoxai/pampas-core";
import { writeAudit } from "@/lib/audit/write";
import { definitionDiff } from "@/lib/builder/diff";
import { db } from "@/lib/db/client";
import { destinations, forms, formVersions } from "@/lib/db/schema";
import { getPairing } from "@/lib/destinations/pairing";
import { createDestination, updateDestination } from "@/lib/destinations/service";
import { publishForm } from "@/lib/forms/publish";
import { DefinitionInvalid, importDefinition, updateWorkingDefinition } from "@/lib/forms/service";
import {
  PARTNER_LEAD_FORM_KEY,
  PARTNER_LEAD_FORM_NAME,
  PARTNER_LEAD_MAPPING,
  partnerLeadDefinition,
  portalOrigin,
} from "./partner-lead";

/**
 * Stand up the partner referral form a Fennec portal embeds: the form, the
 * portal's origin on its allowed list, its Fennec destination with every field
 * mapped to its own lead field, and a published version.
 *
 * Additive and idempotent. Each step is skipped when it is already true, and an
 * existing form's definition, destination and origins are never overwritten —
 * the origin is ADDED, a destination is created only when the form has none.
 * Without `apply` nothing is written. Run it again after a partial failure and
 * it finishes the job.
 *
 * `updateDefinition` is the one exception, and it has to be asked for: it
 * brings an EXISTING form to the code's definition (saved through the same
 * service as the builder, so the same validation and revision check), brings
 * its Fennec mapping in line, and republishes with the retention it already
 * has. Past responses stay as they were, each pinned to the version it was
 * submitted against, and a delivery still in flight loses nothing: an answer
 * the new mapping does not name rides in the lead's message as a
 * `Label: value` line. The order (definition, mapping, publish) is what keeps
 * it so: the live form changes last.
 *
 * It does not switch the portal screen on: that is Fennec's
 * `partner_lead_form` setting.
 */

export interface ProvisionStep {
  step: "form" | "origin" | "definition" | "destination" | "publish";
  /** Already true before this run. */
  already: boolean;
  detail: string;
  /** What would change, one line each, for a person to read before applying. */
  changes?: string[];
}

export interface ProvisionResult {
  steps: ProvisionStep[];
  /** Why the run could not finish, when it could not. */
  blocked: string | null;
  formId: string | null;
}

const SYSTEM = { type: "system" as const };

/** The code's definition as Pampas stores it, so it compares with a saved one. */
function codeDefinition(origin: string, dev: boolean): FormDefinition {
  const r = validateDefinition(migrateDefinition(partnerLeadDefinition(origin)), { dev });
  if (!r.ok) throw new DefinitionInvalid(r.issues);
  return r.definition;
}

/** What `to` changes on `from`, in words a reviewer can check. */
function describeDefinitionChange(from: FormDefinition, to: FormDefinition): string[] {
  const diff = definitionDiff(from, to);
  const name = (f: { key: string; label: string }) => `${f.key} (${f.label})`;
  const pages = (d: FormDefinition) => d.pages.map((p) => p.id).join(", ");
  const toById = new Map(to.fields.map((f) => [f.id, f]));
  const changed = from.fields.filter((f) => toById.has(f.id) && !isDeepStrictEqual(f, toById.get(f.id)));
  const other = (Object.keys({ ...from, ...to }) as Array<keyof FormDefinition>).filter(
    (k) => k !== "fields" && k !== "pages" && !isDeepStrictEqual(from[k], to[k]),
  );
  return [
    ...(isDeepStrictEqual(from.pages, to.pages) ? [] : [`pages: ${pages(from)} -> ${pages(to)}`]),
    ...(diff.fieldsRemoved.length ? [`remove: ${diff.fieldsRemoved.map(name).join(", ")}`] : []),
    ...(diff.fieldsAdded.length ? [`add: ${diff.fieldsAdded.map(name).join(", ")}`] : []),
    ...(changed.length ? [`change: ${changed.map((f) => f.key).join(", ")}`] : []),
    ...(other.length ? [`also replaces: ${other.join(", ")}`] : []),
  ];
}

/** A mapping change, lead field by lead field. */
function describeMappingChange(from: Record<string, string>, to: Record<string, string>): string[] {
  return [...new Set([...Object.keys(from), ...Object.keys(to)])]
    .filter((lead) => from[lead] !== to[lead])
    .map((lead) => `${lead}: ${from[lead] ?? "-"} -> ${to[lead] ?? "-"}`);
}

export async function provisionPartnerLeadForm(input: {
  portalOrigin: string;
  apply: boolean;
  dev?: boolean;
  /** Bring an existing form's definition and Fennec mapping to the code's. */
  updateDefinition?: boolean;
}): Promise<ProvisionResult> {
  const origin = portalOrigin(input.portalOrigin);
  const steps: ProvisionStep[] = [];
  let blocked: string | null = null;

  let [form] = await db.select().from(forms).where(eq(forms.key, PARTNER_LEAD_FORM_KEY)).limit(1);
  const existed = Boolean(form);
  steps.push({
    step: "form",
    already: existed,
    detail: form
      ? `form ${form.key} exists (${form.id})${input.updateDefinition ? "" : "; its definition is left as it is"}`
      : `create form ${PARTNER_LEAD_FORM_KEY}`,
  });
  if (!form && input.apply) {
    const { formId } = await importDefinition(partnerLeadDefinition(origin), {
      key: PARTNER_LEAD_FORM_KEY,
      name: PARTNER_LEAD_FORM_NAME,
      dev: input.dev ?? false,
    });
    [form] = await db.select().from(forms).where(eq(forms.id, formId)).limit(1);
  }

  const hasOrigin = Boolean(form?.allowedOrigins.includes(origin));
  steps.push({ step: "origin", already: hasOrigin, detail: `${origin} on the allowed origins` });
  if (form && !hasOrigin && input.apply) {
    const next = [...new Set([...form.allowedOrigins, origin])];
    const formId = form.id;
    await db.transaction(async (tx) => {
      await tx.update(forms).set({ allowedOrigins: next, updatedAt: new Date() }).where(eq(forms.id, formId));
      await writeAudit(tx, { actor: SYSTEM, action: "form.origins_update", targetType: "form", targetId: formId, meta: { count: next.length } });
    });
  }

  // Only an existing form has a definition that can be behind the code's.
  let republish = false;
  if (form && existed && input.updateDefinition) {
    const target = codeDefinition(origin, input.dev ?? false);
    const [live] = form.publishedVersionId
      ? await db.select({ definition: formVersions.definition }).from(formVersions).where(eq(formVersions.id, form.publishedVersionId)).limit(1)
      : [];
    const needsSave = !isDeepStrictEqual(form.workingDefinition, target);
    republish = Boolean(live) && !isDeepStrictEqual(live.definition, target);
    // What partners see today, when they see anything; the draft otherwise.
    const changes = describeDefinitionChange(live?.definition ?? form.workingDefinition, target);
    steps.push({
      step: "definition",
      already: !needsSave && !republish,
      detail: "the form's definition is the code's",
      ...(changes.length ? { changes } : {}),
    });
    if (needsSave && input.apply) {
      const saved = await updateWorkingDefinition(form.id, { definition: target, revision: form.definitionRevision }, SYSTEM);
      if (!saved.ok) {
        blocked = saved.code === "revision_conflict"
          ? "the form was edited while this ran; run it again"
          : `the definition was refused: ${saved.code}`;
      }
    }
  }

  const [existing] = form
    ? await db
        .select({ id: destinations.id, config: destinations.config })
        .from(destinations)
        .where(and(eq(destinations.formId, form.id), eq(destinations.type, "fennec")))
        .limit(1)
    : [];
  const mapping = existing?.config.type === "fennec" ? existing.config.mapping : null;
  const remap = Boolean(input.updateDefinition && mapping && !isDeepStrictEqual(mapping, PARTNER_LEAD_MAPPING));
  steps.push({
    step: "destination",
    already: Boolean(existing) && !remap,
    detail: !existing
      ? "a Fennec destination with every field mapped to its own lead field"
      : input.updateDefinition
        ? `the Fennec destination (${existing.id}) maps every field to its own lead field`
        : `a Fennec destination exists (${existing.id}); its mapping is left as it is`,
    ...(remap && mapping ? { changes: describeMappingChange(mapping, PARTNER_LEAD_MAPPING as Record<string, string>) } : {}),
  });
  if (!existing) {
    if (!(await getPairing("fennec"))) {
      blocked ??= "this Pampas is not paired with Fennec. Pair it, then run this again";
    } else if (form && input.apply && !blocked) {
      const created = await createDestination(SYSTEM, form.id, { type: "fennec", mapping: PARTNER_LEAD_MAPPING });
      if ("error" in created) blocked = `the Fennec destination was refused: ${created.error}`;
    }
  } else if (remap && form && input.apply && !blocked) {
    // After the definition: the mapping is checked against the saved fields.
    const updated = await updateDestination(SYSTEM, form.id, existing.id, { type: "fennec", mapping: PARTNER_LEAD_MAPPING });
    if ("error" in updated) blocked = `the Fennec mapping was refused: ${updated.error}`;
  }

  const published = Boolean(form?.publishedVersionId);
  steps.push({
    step: "publish",
    already: published && !republish,
    detail: !published
      ? "published, keeping responses 365 days"
      : republish
        ? "republished with the code's definition, keeping its retention as it is"
        : "published",
  });
  if (form && input.apply && !blocked) {
    // No retention passed on a republish: the stored choice stands.
    if (!published) await publishForm(form.id, SYSTEM, { retention: { responseDays: 365, fileDays: 365 } });
    else if (republish) await publishForm(form.id, SYSTEM);
  }

  return { steps, blocked, formId: form?.id ?? null };
}

/**
 * At every worker start, while this Pampas is paired with Fennec: the partner
 * referral form stands, so Fennec's portal has one to embed with no script run
 * by hand (soft-launch test). The run above, applied: on a fresh
 * install it makes the form, on an existing one it finds everything already
 * true and writes nothing, and it never changes a form somebody edited. The
 * portal's origin is Fennec's, the pairing's address. A failure is logged and
 * never stops the worker.
 */
export async function provisionPartnerLeadOnBoot(): Promise<void> {
  try {
    const pairing = await getPairing("fennec");
    if (!pairing) return;
    const result = await provisionPartnerLeadForm({ portalOrigin: pairing.baseUrl, apply: true, dev: process.env.NODE_ENV === "development" });
    if (result.blocked) console.warn(`[pampas] partner referral form not provisioned: ${result.blocked}`);
  } catch (err) {
    console.warn(`[pampas] partner referral form not provisioned: ${err instanceof Error ? err.message : String(err)}`);
  }
}
