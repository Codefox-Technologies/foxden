import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import type { SignupState } from "@/lib/db/schema";
import { archiveForm, formsConfirmDefault, getForm, listForms, listSignups, setFormsConfirmDefault, shareOf, topicNamesOf, type FormStats } from "@/lib/forms/forms";
import { confirmationProblem } from "@/lib/forms/switched-off";
import { FORM_CONFIRM_COPY, FORM_REFUSE, MAIL_PROBLEM_COPY, SIGNUP_BLOCK_COPY, SIGNUP_STATE_COPY, SIGNUP_STATES } from "@/lib/forms/words";
import { embedClickLine } from "@/lib/paid/clicks";
import { availability, formFiles } from "./form-files";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * A sign-up's evidence (the request's address and browser string, the wording it was shown) is never in an answer: it
 * stays on the contact's page.
 */

const FORM_ID = { type: "string", description: "A form_id from list_forms" } as const;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function statsOut(s: FormStats) {
  return { signups: s.signups, confirmed: s.confirmed, pending: s.pending, expired: s.expired, confirmed_share: s.confirmedShare, last_signup_at: iso(s.lastSignupAt) };
}

const listFormsTool: Tool = {
  def: {
    name: "list_forms",
    title: "List subscribe forms",
    description:
      "List the subscribe forms, as the Forms page shows them, most recently changed first: each form_id, name, topics, " +
      "whether it confirms by email, its link, its file (/swift/forms/<name>.yaml in foxden_shell, where its settings are " +
      "read and changed), and its sign-ups (all, confirmed, pending, expired, the share confirmed, the last one). When no " +
      "visitor can fill one in now, it says why. archived lists the archived ones. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "true: the archived forms instead" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const rows = await listForms(getDb(), { archived: args.archived === true });
    const [problem, files] = await Promise.all([confirmationProblem(getDb()), formFiles(getDb())]);
    const fileOf = new Map(files.map((f) => [f.form.id, `/swift/forms/${f.file}.yaml`]));
    return answer({
      forms: rows.map((f) => ({ form_id: f.id, name: f.name, topics: f.topicNames, confirm: f.confirm, link: shareOf(f).link, file: fileOf.get(f.id) ?? null, ...statsOut(f.stats), archived: f.archivedAt !== null, ...availability(f, problem), waiting_for_person: f.askedAt !== null })),
    });
  },
};

const archiveFormTool: Tool = {
  def: {
    name: "archive_form",
    title: "Archive a subscribe form",
    description:
      "Archive a form, as its page's Archive does, for a person who can manage the app: its link then says the sign-up " +
      "has closed and it takes no more. Its sign-ups and the contacts they made stay. Returns { form_id, archived }.",
    inputSchema: { type: "object", properties: { form_id: FORM_ID }, required: ["form_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveForm(getDb(), ctx.user, strArg(args.form_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ form_id: done.form.id, archived: true, changed: done.changed });
  },
};

const getFormEmbedTool: Tool = {
  def: {
    name: "get_form_embed",
    title: "Get a form's link and embed code",
    description:
      "Read where a form lives and how a website puts it on a page, as its Share panel shows: the link to share, the " +
      "embed's address, an iframe to paste into the site, and the sites allowed to embed it (only those may frame it; " +
      "allowed_sites in the form's file changes them). The link and the frame lead to the form on Pampas. For a form that asks about ads, the optional script " +
      "that carries an ad's click id from the site's page into the form. Changes nothing.",
    inputSchema: { type: "object", properties: { form_id: FORM_ID }, required: ["form_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const form = await getForm(getDb(), strArg(args.form_id));
    if (!form) return refuse(FORM_REFUSE.notFound);
    const share = shareOf(form);
    return answer({ form_id: form.id, link: share.link, embed_url: share.embed, iframe: share.iframe, allowed_origins: share.allowedOrigins, ...(form.asksAds ? { click_ids_script: embedClickLine(share.embed) } : {}) });
  },
};

const listSignupsTool: Tool = {
  def: {
    name: "list_form_signups",
    title: "List a form's sign-ups",
    description:
      "List the people who signed up through a form, newest first, as its Sign-ups list shows them: each contact_id, " +
      "address, name, state (pending: waiting for confirmation; confirmed; expired: the link ran out), the topics, whether " +
      "it was confirmed by email, and, when nothing could be mailed, why. state narrows it; next_cursor pages it. The " +
      "evidence each sign-up keeps is shown only on the contact's page. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        form_id: FORM_ID,
        state: { type: "string", enum: SIGNUP_STATES, description: "Only sign-ups in this state" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "How many (default 50)" },
      },
      required: ["form_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const form = await getForm(db, strArg(args.form_id));
    if (!form) return refuse(FORM_REFUSE.notFound);
    const state = typeof args.state === "string" && (SIGNUP_STATES as string[]).includes(args.state) ? (args.state as SignupState) : undefined;
    const page = await listSignups(db, form.id, { state, cursor: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : undefined });
    const names = await topicNamesOf(db, page.rows.flatMap((r) => r.topicIds));
    return answer({
      total: page.total,
      signups: page.rows.map((r) => ({
        contact_id: r.contactId,
        email: r.email,
        name: r.name,
        state: r.state,
        state_words: SIGNUP_STATE_COPY[r.state].label,
        topics: r.topicIds.map((t) => names.get(t) ?? null),
        confirmed_by_email: r.confirmation === "email",
        not_mailed: r.notMailable ? SIGNUP_BLOCK_COPY[r.notMailable] : r.mailProblem ? (MAIL_PROBLEM_COPY[r.mailProblem] ?? null) : null,
        signed_up_at: r.createdAt.toISOString(),
        confirmed_at: iso(r.confirmedAt),
      })),
      next_cursor: page.next,
    });
  },
};

const getFormsDefaultTool: Tool = {
  def: {
    name: "get_forms_default",
    title: "Get the default for new forms",
    description:
      "Read the confirm setting a new subscribe form starts with, off by default. Whatever it says, a sign-up through a form " +
      "fed by Pampas always waits for the person's click in a confirmation email. Forms already made keep their own confirm. " +
      "Returns { confirm, words }. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const on = await formsConfirmDefault(getDb());
    return answer({ confirm: on, words: on ? FORM_CONFIRM_COPY.defaultOn : FORM_CONFIRM_COPY.defaultOff });
  },
};

const setFormsDefaultTool: Tool = {
  def: {
    name: "set_forms_default",
    title: "Set the default for new forms",
    description:
      "Set the confirm setting every new subscribe form starts with, for a manager. On, turning it off for one form is a " +
      "manager's. Whatever it says, a sign-up through a form fed by Pampas always waits for the person's click in a " +
      "confirmation email. Forms already made keep their own. Returns { confirm, changed }.",
    inputSchema: { type: "object", properties: { confirm: { type: "boolean", description: "true: new forms start with confirm on; false: with confirm off" } }, required: ["confirm"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setFormsConfirmDefault(getDb(), ctx.user, args.confirm);
    if (isRefused(done)) return refuse(done.error);
    return answer({ confirm: done.on, changed: done.changed });
  },
};

export const formTools: readonly Tool[] = [listFormsTool, archiveFormTool, getFormEmbedTool, listSignupsTool, getFormsDefaultTool, setFormsDefaultTool];
