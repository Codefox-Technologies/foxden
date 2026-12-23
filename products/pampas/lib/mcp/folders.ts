import { createHash } from "node:crypto";
import { and, asc, count, eq, gt, isNull, or, sql } from "drizzle-orm";
import { FormDefinitionSchema, ThemeSchema, validateDefinition, type Field, type FormDefinition, type Theme } from "@codefoxai/pampas-core";
import { slugify } from "@codefox/shared/format/slug.ts";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { FILE_LIST_MAX, refuseWrite, titleFromFile, type FileProblem, type FileWrite, type ToolFolder } from "@codefox/shared/mcp/files.ts";
import { writeAudit } from "@/lib/audit/write";
import { definitionDiff } from "@/lib/builder/diff";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { destinations, forms, recipients, themePresets } from "@/lib/db/schema";
import { formKeysLocked } from "@/lib/forms/admin";
import { currentShape, formFile, readFormFile, readThemeFile, sameValue, themeFile } from "@/lib/forms/file";
import { FORM_KEY, slugifyFormKey } from "@/lib/forms/keys";
import { DefinitionInvalid, deleteDraftForm, importDefinition, renameForm, updateWorkingDefinition, type FormRow } from "@/lib/forms/service";
import { deleteThemePreset, saveThemePreset, updateThemePreset, type ThemePreset } from "@/lib/forms/theme-presets";
import { listTemplates, loadTemplate } from "@/lib/templates/registry";
import { destructiveRefund, destructiveTrip, mcpActor } from "./actor";
import { FORMS_README, TEMPLATES_README, THEMES_README } from "./readmes";
import type { McpKeyCtx } from "./server";

/**
 * Pampas's content as files in the gateway's shell (`@codefox/shared/mcp/files.ts`): forms to write, saved themes to
 * write, templates to read. The format is `lib/forms/file.ts`; every write goes through the functions the builder and
 * the API save with, as the person the call names, and saves a draft: `publish_form` is what puts a form live.
 */

type Folder = ToolFolder<McpKeyCtx>;

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 20);
/** A write on an older revision than the one that is there. */
const changed = (what: "form" | "theme") => refuseWrite("conflict", `The ${what} changed since it was read. Read it again and make your change on that.`);
/** A write as new, or on another revision, of a file that is there. */
const clash = (what: "form" | "theme", revision: string | null) =>
  revision === null ? refuseWrite("conflict", `There is a ${what} with this name already. Read it before writing it, or use another name.`) : changed(what);
const auditMeta = (ctx: McpKeyCtx) => ({ keyLabel: ctx.key.label });

// ---- Forms --------------------------------------------------------------------------------------------------------

/** Every save of a definition moves `definition_revision`; the name is the one other thing in the file, and moves alone. */
const formRevision = (form: { definitionRevision: number; name: string }) => `${form.definitionRevision}.${digest(form.name)}`;

const formColumns = {
  id: forms.id, key: forms.key, name: forms.name, status: forms.status, publishedVersionId: forms.publishedVersionId,
  definition: forms.workingDefinition, definitionRevision: forms.definitionRevision,
};

async function formByKey(key: string) {
  const [form] = await db.select(formColumns).from(forms).where(eq(forms.key, key)).limit(1);
  return form ?? null;
}

const savedThemes = async (): Promise<ReadonlyMap<string, Theme>> =>
  new Map((await db.select({ name: themePresets.name, theme: themePresets.theme }).from(themePresets)).map((p) => [p.name, ThemeSchema.parse(p.theme)]));

const cssNote = (stripped: number) => (stripped ? [`The theme's css had ${stripped} rule${stripped === 1 ? "" : "s"} that may not load here (an address on another site, or script), so ${stripped === 1 ? "it was" : "they were"} left out.`] : []);

/** The questions a published version had that `now` does not, each as it last was. */
async function goneFields(formId: string, now: FormDefinition): Promise<Field[]> {
  const rows = await db.execute<{ field: Field }>(sql`
    SELECT DISTINCT ON (f->>'id') f AS field FROM form_versions v, jsonb_array_elements(v.definition->'fields') f
    WHERE v.form_id = ${formId} ORDER BY f->>'id', v.number DESC`);
  const here = new Set(now.fields.map((f) => f.id));
  return rows.map((r) => r.field).filter((f) => !here.has(f.id) && f.type !== "statement" && f.type !== "section");
}

/** What a form has that its file does not say, so that deleting it (the second half of an `mv`) would lose it. */
async function besideFile(form: FormRow, tx: DbOrTx): Promise<string[]> {
  const [[to], [people]] = await Promise.all([
    tx.select({ n: count() }).from(destinations).where(eq(destinations.formId, form.id)),
    tx.select({ n: count() }).from(recipients).where(and(eq(recipients.formId, form.id), isNull(recipients.deletedAt))),
  ]);
  const { antiSpam, ...settings } = form.settings;
  return [
    ...(antiSpam && (antiSpam.captcha !== "off" || antiSpam.minFillSeconds !== undefined) ? ["its captcha and spam checks"] : []),
    ...(form.allowedOrigins.length ? [`the sites that may embed it (${form.allowedOrigins.join(", ")})`] : []),
    ...(form.passwordHash ? ["its password"] : []),
    ...(form.customHeadHtml ? ["its page scripts"] : []),
    ...(form.testMode ? ["test mode"] : []),
    ...(Object.keys(settings).length ? [`other settings (${Object.keys(settings).join(", ")})`] : []),
    ...(to!.n ? [`${to!.n} destination${to!.n === 1 ? "" : "s"}`] : []),
    ...(people!.n ? [`${people!.n} recipient${people!.n === 1 ? "" : "s"}`] : []),
  ];
}

const label = (f: { key: string; label: string }) => `"${f.label}" (${f.key})`;

const formsFolder: Folder = {
  path: "forms",
  ext: ".yaml",
  title: "Forms",
  readme: FORMS_README,

  async list(_ctx, { cursor, query }) {
    const q = query?.toLowerCase();
    const rows = await db
      .select({ key: forms.key, name: forms.name, status: forms.status, updatedAt: forms.updatedAt, definitionRevision: forms.definitionRevision })
      .from(forms)
      .where(and(
        cursor ? gt(forms.key, cursor) : undefined,
        q ? or(sql`position(${q} in lower(${forms.name})) > 0`, sql`position(${q} in ${forms.key}) > 0`) : undefined,
      ))
      .orderBy(asc(forms.key))
      .limit(FILE_LIST_MAX + 1);
    const page = rows.slice(0, FILE_LIST_MAX);
    return {
      entries: page.map((f) => ({ name: f.key, title: f.name, state: f.status, updatedAt: f.updatedAt.toISOString(), revision: formRevision(f) })),
      nextCursor: rows.length > page.length ? page.at(-1)!.key : null,
    };
  },

  async read(_ctx, name) {
    const form = await formByKey(name);
    return form && { text: formFile(form), revision: formRevision(form) };
  },

  async write(ctx, name, text, at) {
    const dev = env().NODE_ENV === "development";
    const actor = mcpActor(ctx);
    const form = await formByKey(name);

    if (!form) {
      if (at.revision !== null) return refuseWrite("conflict", "This form is no longer here. Write it as a new file to make it again.");
      // A new key has no hyphen, in the builder and the API too; an older form's may, so a copy named like one is saved with _.
      const key = name.replaceAll("-", "_");
      if (!FORM_KEY.test(key)) return refuseWrite("invalid", `A form's file is named with lower-case letters, digits and _, starting with a letter: ${slugifyFormKey(name) || "my_form"}.yaml.`);
      if (key !== name && (await formByKey(key))) return refuseWrite("conflict", `A new form's name takes _ for -, and there is a form ${key}.yaml already. Use another name.`);
      const read = readFormFile(text, null, { themes: await savedThemes(), dev });
      if (!read.ok) return refuseWrite("invalid", ...read.problems);
      const title = read.name ?? titleFromFile(name);
      try {
        const made = await importDefinition(read.definition, { key, name: title, dev, createdBy: ctx.key.createdBy });
        await writeAudit(db, { actor, action: "form.create", targetType: "form", targetId: made.formId, meta: { fields: read.definition.fields.length, pages: read.definition.pages.length, ...auditMeta(ctx) } });
        return {
          ok: true, name: key, revision: formRevision({ definitionRevision: 1, name: title }),
          notes: [`Made as a draft; its form id is ${made.formId}. publish_form puts it live.`, ...cssNote(made.stripped.length)],
        };
      } catch (e) {
        if (isUniqueViolation(e)) return refuseWrite("conflict", "A form with this name was made just now. Read it before writing it.");
        if (e instanceof DefinitionInvalid) return refuseWrite("invalid", ...e.issues.map((i) => ({ path: i.path, message: i.message })));
        throw e;
      }
    }

    const revision = formRevision(form);
    if (text === formFile(form)) return { ok: true, name, revision, notes: [] };
    if (at.revision !== revision) return clash("form", at.revision);
    const answered = await formKeysLocked(form.id);
    const read = readFormFile(text, { name: form.name, definition: form.definition, answered, gone: answered ? await goneFields(form.id, form.definition) : [] }, { themes: await savedThemes(), dev });
    if (!read.ok) return refuseWrite("invalid", ...read.problems);
    const before = currentShape(form.definition);
    const rename = read.name !== null && read.name !== form.name ? read.name : null;
    const redraft = !sameValue(read.definition, before);
    if (!rename && !redraft) return { ok: true, name, revision, notes: [] };

    // Both halves or neither, and only while the form is still the one this change was made on.
    const saved = await db.transaction(async (tx): Promise<{ ok: true; definitionRevision: number; css: number } | { ok: false; answer: FileWrite }> => {
      const stale = { ok: false as const, answer: changed("form") };
      const [now] = await tx.select({ name: forms.name, definitionRevision: forms.definitionRevision }).from(forms).where(eq(forms.id, form.id)).for("update");
      if (!now || formRevision(now) !== revision) return stale;
      let after = { definitionRevision: now.definitionRevision, css: 0 };
      if (redraft) {
        const result = await updateWorkingDefinition(form.id, { definition: read.definition, revision: now.definitionRevision }, actor, { auditMeta: auditMeta(ctx), conn: tx });
        if (!result.ok) {
          if (result.code !== "definition_invalid") return result.code === "too_large" ? { ok: false, answer: refuseWrite("invalid", "The form is larger than 2 MB. Shorten its css or its lists of options.") } : stale;
          const keyed = new Map(before.fields.map((f) => [f.id, f.key]));
          return { ok: false, answer: refuseWrite("invalid", ...(result.issues ?? []).flatMap((issue): Array<string | FileProblem> => {
            const field = issue.code === "key_locked" ? read.definition.fields[Number(issue.path.split(".")[1])] : undefined;
            if (!field) return [{ path: issue.path, message: issue.message }];
            return read.pathOf(field.id).map((p) => ({ ...p, message: `This form has answers under the key "${keyed.get(field.id)}", so it stays that. Change the label instead.` }));
          })) };
        }
        after = { definitionRevision: result.revision, css: result.cssReport.length };
      }
      if (rename) await renameForm(form.id, actor, rename, tx);
      return { ok: true, ...after };
    });
    if (!saved.ok) return saved.answer;

    const diff = definitionDiff(before, read.definition);
    const live = form.publishedVersionId !== null;
    const kept = answered ? " Answers already given to it are kept with their responses." : "";
    const optionsOut = diff.optionsRemoved.filter((o) => !diff.fieldsRemoved.some((f) => f.key === o.fieldKey));
    return {
      ok: true, name, revision: formRevision({ definitionRevision: saved.definitionRevision, name: rename ?? form.name }),
      notes: [
        ...(redraft ? [`Saved as a draft${live ? "; people still see the published version" : ""}. publish_form (form id ${form.id}) puts it live.`] : []),
        ...(rename ? [`The form is now called "${rename}"${live ? ", on the live form too" : ""}.`] : []),
        ...(diff.fieldsRemoved.length ? [`Taken out: ${diff.fieldsRemoved.map(label).join(", ")}.${kept}`] : []),
        ...(optionsOut.length ? [`Options taken out: ${optionsOut.map((o) => `"${o.label}" (${o.fieldKey})`).join(", ")}.${kept}`] : []),
        ...(diff.fieldsRetyped.length ? [`Type changed: ${diff.fieldsRetyped.map((f) => `${f.key} from ${f.from} to ${f.to}`).join(", ")}.${kept}`] : []),
        ...cssNote(saved.css),
      ],
    };
  },

  async remove(ctx, name, { revision }) {
    const form = await formByKey(name);
    if (!form) return { ok: false, code: "not_found", message: "There is no such form." };
    const trip = destructiveTrip(ctx);
    if (trip) return { ok: false, code: "refused", message: trip };
    const gone = await deleteDraftForm(form.id, mcpActor(ctx), auditMeta(ctx), async (now, tx) => {
      if (revision && revision !== formRevision(now)) return "The form changed since it was read. Read it again before deleting it.";
      const beside = await besideFile(now, tx);
      return beside.length ? `Not deleted, because it has what its file does not say and a copy of the file does not have: ${beside.join(", ")}. A person can delete it in the list of forms.` : null;
    });
    if (gone.ok) return { ok: true };
    destructiveRefund(ctx);
    return { ok: false, code: "refused", message: gone.reason ?? `Only a draft that was never published and has no responses, test ones included, can be deleted. unpublish_form (form id ${form.id}) closes it and keeps its responses.` };
  },
};

// ---- Saved themes ------------------------------------------------------------------------------------------------

/** Each theme with its file's name: its own in lower case, and its id after it where an earlier one has that name. */
async function themeFiles(): Promise<Array<ThemePreset & { file: string }>> {
  const taken = new Set<string>();
  return (await db.select().from(themePresets).orderBy(asc(themePresets.createdAt), asc(themePresets.id))).map((preset) => {
    const base = slugify(preset.name, { decompose: "strip-marks", maxLength: 90, retrimAfterCut: true, fallback: preset.id });
    const file = taken.has(base) ? `${base}-${preset.id}` : base;
    taken.add(file);
    return { ...preset, file };
  });
}

const themeText = (preset: ThemePreset) => themeFile({ name: preset.name, theme: ThemeSchema.parse(preset.theme) });

const themesFolder: Folder = {
  path: "themes",
  ext: ".yaml",
  title: "Saved themes",
  readme: THEMES_README,

  async list(_ctx, { query }) {
    const q = query?.toLowerCase() ?? "";
    const all = (await themeFiles()).filter((p) => p.name.toLowerCase().includes(q) || p.file.includes(q));
    return { entries: all.map((p) => ({ name: p.file, title: p.name, state: null, updatedAt: p.createdAt.toISOString(), revision: digest(themeText(p)) })), nextCursor: null };
  },

  async read(_ctx, name) {
    const preset = (await themeFiles()).find((p) => p.file === name);
    if (!preset) return null;
    const text = themeText(preset);
    return { text, revision: digest(text) };
  },

  async write(ctx, name, text, at) {
    const all = await themeFiles();
    const preset = all.find((p) => p.file === name);
    const now = preset && themeText(preset);
    if (now === text) return { ok: true, name, revision: digest(text), notes: [] };
    if (now !== undefined && at.revision !== digest(now)) return clash("theme", at.revision);
    if (now === undefined && at.revision !== null) return refuseWrite("conflict", "This theme is no longer here. Write it as a new file to make it again.");

    const read = readThemeFile(text);
    if (!read.ok) return refuseWrite("invalid", ...read.problems);
    // A copy still says the name of what it was copied from, so a new file's name that is taken gives way to the file's.
    const taken = !preset && all.some((p) => p.name === read.name?.trim());
    const title = taken ? titleFromFile(name) : (read.name ?? preset?.name ?? name);
    const theme = ThemeSchema.safeParse(read.theme);
    if (!theme.success) return refuseWrite("invalid", ...theme.error.issues.flatMap(read.issue));
    // A form's own rules for a theme's addresses, which the schema alone does not check.
    const worn = validateDefinition({ ...BARE_FORM, theme: theme.data }, { dev: env().NODE_ENV === "development" });
    if (!worn.ok) return refuseWrite("invalid", ...worn.issues.flatMap((i) => read.issue({ path: i.path.split(".").slice(1), message: i.message })));
    const saved = preset
      ? await updateThemePreset(mcpActor(ctx), preset, title, theme.data, auditMeta(ctx))
      : await saveThemePreset(mcpActor(ctx), ctx.key.createdBy, title, theme.data, auditMeta(ctx));
    if (!saved.ok) {
      switch (saved.code) {
        case "changed": return changed("theme");
        case "name_taken": return refuseWrite("invalid", { path: "name", message: `A theme is called "${title}" already. Use another name.` });
        case "name_too_long": return refuseWrite("invalid", { path: "name", message: "Keep the name under 120 characters." });
        default: return refuseWrite("invalid", { path: "name", message: "Give the theme a name." });
      }
    }
    const kept = (await themeFiles()).find((p) => p.id === saved.id);
    if (!kept) return refuseWrite("conflict", "The theme was deleted just now.");
    return {
      ok: true, name: kept.file, revision: digest(themeText(kept)),
      notes: [...(taken ? [`It is called ${title}, from the file's name: ${read.name} is another one's.`] : []), ...(kept.file === name ? [] : [`Its file is named after it: /pampas/themes/${kept.file}.yaml.`]), ...cssNote(saved.stripped)],
    };
  },

  async remove(ctx, name, { revision }) {
    const preset = (await themeFiles()).find((p) => p.file === name);
    if (!preset) return { ok: false, code: "not_found", message: "There is no such theme." };
    const stale = { ok: false, code: "refused", message: "The theme changed since it was read. Read it again before deleting it." } as const;
    if (revision && revision !== digest(themeText(preset))) return stale;
    const trip = destructiveTrip(ctx);
    if (trip) return { ok: false, code: "refused", message: trip };
    if (await deleteThemePreset(mcpActor(ctx), preset.id, auditMeta(ctx), revision ? preset : undefined)) return { ok: true };
    destructiveRefund(ctx);
    return revision ? stale : { ok: false, code: "not_found", message: "There is no such theme." };
  },
};

const BARE_FORM = { schemaVersion: 1, pages: [{ id: "p1" }], fields: [], screens: { thankYou: {} } };

// ---- Templates ----------------------------------------------------------------------------------------------------

async function templateText(id: string): Promise<{ name: string; text: string } | null> {
  // Decided against the index: loadTemplate also throws on a broken file, and that is a fault, not a miss.
  const template = (await listTemplates()).find((t) => t.id === id);
  if (!template) return null;
  const definition: FormDefinition = FormDefinitionSchema.parse((await loadTemplate(id)).definition);
  return { name: template.name, text: `# ${template.description}\n${formFile({ name: template.name, definition })}` };
}

const templatesFolder: Folder = {
  path: "templates",
  ext: ".yaml",
  title: "Form templates",
  readme: TEMPLATES_README,

  async list(_ctx, { query }) {
    const q = query?.toLowerCase() ?? "";
    const found = (await listTemplates()).filter((t) => `${t.id} ${t.name} ${t.description}`.toLowerCase().includes(q));
    const entries = await Promise.all(found.map(async (t) => ({ name: t.id, title: t.name, state: null, updatedAt: null, revision: digest((await templateText(t.id))!.text) })));
    return { entries, nextCursor: null };
  },

  async read(_ctx, name) {
    const template = await templateText(name);
    return template && { text: template.text, revision: digest(template.text) };
  },

  async write() {
    return refuseWrite("refused", "Templates are only read. Copy one: cp /pampas/templates/contact.yaml /pampas/forms/enquiries.yaml.");
  },
};

export const pampasFolders: readonly Folder[] = [formsFolder, themesFolder, templatesFolder];

/** The tools that went, and what to do instead: the answer to a call that still names one. The folders replaced the first of them. */
const WRITE_FORM = "In foxden_shell, a form is a file: read /pampas/forms/README.md, then write /pampas/forms/<key>.yaml. publish_form still puts it live.";
const NOTICES = "Notifications for every app are in Admin's inbox.";
export const PAMPAS_GONE: Readonly<Record<string, string>> = {
  create_form: WRITE_FORM,
  generate_form: `${WRITE_FORM} You are the one who drafts it.`,
  generate_definition: `${WRITE_FORM} You are the one who drafts it.`,
  update_form_definition: "In foxden_shell, change the form's file, /pampas/forms/<key>.yaml (sed -i works), which saves the draft.",
  rename_form: "In foxden_shell, change the name line of /pampas/forms/<key>.yaml.",
  duplicate_form: "In foxden_shell: cp /pampas/forms/<key>.yaml /pampas/forms/<new key>.yaml.",
  delete_form: "In foxden_shell: rm /pampas/forms/<key>.yaml (only a draft never published and with no responses).",
  get_form: "In foxden_shell: cat /pampas/forms/<key>.yaml. list_forms gives a form's status and response count.",
  list_templates: "In foxden_shell: head -2 /pampas/templates/*.yaml.",
  get_template: "In foxden_shell: cat /pampas/templates/<id>.yaml, or cp it to /pampas/forms/<key>.yaml.",
  list_theme_presets: "In foxden_shell: cat /pampas/themes/*.yaml.",
  save_theme_preset: "In foxden_shell, write /pampas/themes/<name>.yaml; its README.md has the format.",
  delete_theme_preset: "In foxden_shell: rm /pampas/themes/<name>.yaml.",
  search_responses: "Use list_responses with query.",
  get_export: "Use download_file with the exportId; it answers status: pending until the file is ready.",
  set_destination: "Use update_destination: enabled turns one on or off, and config changes its mapping.",
  withdraw_version: "Use unpublish_form to stop answers, or restore_version and publish_form to put an earlier version live.",
  set_recipient_prefill: "A person's prefilled answers can only be given when they are added, with the REST API.",
  get_respondent_link_template: "Share in Pampas shows it, on a form that still has one.",
  set_respondent_link_template: "Personal links open on the hosted page. A form that still has its own address can drop it on Share in Pampas.",
  remove_font: "Downloaded fonts stay on the server. A form's theme says which one it uses.",
  whoami: "Use foxden_status.",
  report_bug: "Use Admin's report_bug.",
  list_activity: "Use Admin's read_activity_log, which has every app's.",
  list_api_keys: "API keys are on Settings in Pampas.",
  revoke_api_key: "API keys are revoked on Settings in Pampas.",
  get_instance_settings: "These are on Settings in Pampas.",
  update_instance_settings: "These are on Settings in Pampas.",
  clear_captcha_keys: "Captcha keys are on Pampas' page in Admin.",
  get_update_status: "Updates are on Admin's Products page.",
  apply_update: "Updates are on Admin's Products page.",
  get_api_reference: "The REST API is described in Foxden's documentation, on the Pampas API page.",
  list_notifications: NOTICES,
  mark_notifications_read: NOTICES,
  clear_notifications: NOTICES,
  get_notification_preferences: NOTICES,
  set_notification_preferences: NOTICES,
};
