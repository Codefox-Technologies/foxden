// Demo only: fills a workspace with Larkmoor Supply Co.'s client work, the company the suite's other demo
// seeds tell. Run from products/sechura, or inside the app's image, with the app's own environment: npm run
// demo-seed
// Every address is on the reserved .example domain. Only "Requests" takes a request form, because the portal
// lists a board with a form to every client by name, and the project boards are named after their clients.
// The app's write hooks are deliberately not registered here, and the one approval's email and timer jobs are
// closed as they are booked, so the run sends no mail and no notification and calls nothing outside the
// database.
// Idempotent: what exists is found by its key, address or title and left as it is. Nothing is ever deleted. A
// workspace holding records this seed did not write is refused unless the run says --allow-existing-work.
import { sql } from "drizzle-orm";
import { loadActor, loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { applyNow } from "@/lib/changesets/proposals";
import { addClientContact, listClientContacts } from "@/lib/clients/contacts";
import { requestApproval } from "@/lib/core/approvals/approvals";
import { addDays } from "@/lib/core/capacity/time";
import { commentOnRecord, type CommentVisibility } from "@/lib/core/card/comments";
import { todayIn } from "@/lib/core/query/list";
import { createRecord, linkRecords, updateRecord } from "@/lib/core/records/commands";
import { addField, addStage, createBoard, createObjectType } from "@/lib/core/schema/commands";
import type { Id } from "@/lib/core/types";
import { createView } from "@/lib/core/views/commands";
import { pgClient } from "@/lib/db/client";
import { one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { authorizeClientAction } from "@/lib/portal/actions/authorize";
import { portalOpen, setPortalBranding, setPortalEnabled } from "@/lib/portal/auth/settings";
import type { PortalActor } from "@/lib/portal/contract";
import { rebuildBoard } from "@/lib/portal/rebuild";
import { createPrincipal, provisionWorkspace } from "@/lib/principals/commands";

const COMPANY = "Larkmoor Supply Co.";
const ZONE = "America/New_York";
const TYPE_KEY = "client_task";
const POLICY = "client_signoff";
const ALLOW_FLAG = "--allow-existing-work";

/**
 * The people every suite demo shares (demo/seed). The addresses are theirs in Admin, so each signs in there
 * and finds their own tasks here.
 */
const TEAM = {
  tamsin: { name: process.env.DEMO_NAME?.trim() || "Tamsin Reed", email: (process.env.DEMO_EMAIL?.trim() || "demo@example.com").toLowerCase() },
  ruth: { name: "Ruth Calder", email: "ruth@example.com" },
  jonah: { name: "Jonah Pell", email: "jonah@example.com" },
} as const;
type Who = keyof typeof TEAM;

/** Companies and contacts as the suite's Fennec demo has them, so an account can be linked to its company there. */
const CLIENTS = {
  velmora: { name: "Velmora Logistics", contact: "Nina Hale", email: "nina@velmora-logistics.example" },
  quillbrook: { name: "Quillbrook Foods", contact: "Priya Nand", email: "priya@quillbrook-foods.example" },
  orrinfield: { name: "Orrinfield Motors", contact: "Grace Oduya", email: "grace@orrinfield-motors.example" },
  brennow: { name: "Brennow Textiles", contact: "Hana Sato", email: "hana@brennow-textiles.example" },
} as const;
type Client = keyof typeof CLIENTS;

interface Task {
  title: string;
  status: "todo" | "doing" | "done";
  /** Days from the day of the first run. An open task with a negative one is late. */
  due: number;
  owner: Who;
  /** Shown to the client in the portal. Everything else stays with the team. */
  shown?: true;
  /** The title of the task on the same board it waits for. */
  after?: string;
  phase?: (typeof PHASES)[number][0];
}
interface Project { key: string; name: string; client?: Client; lead: Who; tasks: Task[]; phased?: true }

/** In their order, with each one's colour. */
const PHASES = [["Plan", "sky"], ["Order", "sand"], ["Install", "moss"]] as const;

const task = (title: string, status: Task["status"], due: number, owner: Who, more: Pick<Task, "shown" | "after" | "phase"> = {}): Task =>
  ({ title, status, due, owner, ...more });
const shown = true as const;

const PROJECTS: Project[] = [
  { key: "velmora_racking", name: "Velmora: second warehouse racking", client: "velmora", lead: "jonah", phased: true, tasks: [
    task("Survey the new warehouse", "done", -24, "jonah", { shown, phase: "Plan" }),
    task("Draw the racking layout", "done", -15, "ruth", { shown, phase: "Plan" }),
    task("Confirm floor loading with the landlord", "doing", -6, "jonah", { phase: "Plan" }),
    task("Order pallet racking uprights and beams", "todo", -2, "ruth", { shown, phase: "Order", after: "Confirm floor loading with the landlord" }),
    task("Install and load test the racking", "todo", 9, "jonah", { shown, phase: "Install", after: "Order pallet racking uprights and beams" }),
    task("Price the handling gear and check margin", "todo", 3, "tamsin", { phase: "Order" }),
  ] },
  { key: "orrinfield_fitout", name: "Orrinfield: workshop fit-out", client: "orrinfield", lead: "ruth", tasks: [
    task("Measure the service workshop", "done", -30, "ruth", { shown }),
    task("Quote the benches and tool wall", "done", -21, "tamsin", { shown }),
    task("Deliver the workbenches", "doing", -4, "ruth", { shown }),
    task("Fit the tool storage wall", "todo", 5, "jonah", { shown, after: "Deliver the workbenches" }),
    task("Chase the deposit invoice", "todo", -1, "tamsin"),
    task("Walk through the handover", "todo", 12, "ruth", { shown, after: "Fit the tool storage wall" }),
  ] },
  { key: "quillbrook_coldroom", name: "Quillbrook: cold room shelving", client: "quillbrook", lead: "ruth", tasks: [
    task("Survey both cold rooms", "done", -12, "ruth", { shown }),
    task("Approve the shelving drawings", "doing", 3, "ruth", { shown, after: "Survey both cold rooms" }),
    task("Check the supplier's lead time", "todo", 2, "jonah"),
    task("Order the stainless shelving", "todo", 8, "ruth", { shown, after: "Approve the shelving drawings" }),
    task("Install at the first site", "todo", 22, "jonah", { shown, after: "Order the stainless shelving" }),
    task("Install at the second site", "todo", 29, "jonah", { shown, after: "Install at the first site" }),
  ] },
  { key: "velmora_dock", name: "Velmora: loading dock barriers", client: "velmora", lead: "ruth", tasks: [
    task("Agree where the barriers go", "done", -8, "ruth", { shown }),
    task("Order bollards and barriers", "doing", 4, "ruth", { shown }),
    task("Book the installers", "todo", 7, "ruth"),
    task("Install the dock barriers", "todo", 18, "jonah", { shown, after: "Order bollards and barriers" }),
  ] },
  { key: "brennow_seating", name: "Brennow: showroom seating", client: "brennow", lead: "tamsin", tasks: [
    task("Send fabric samples", "done", -5, "ruth", { shown }),
    task("Confirm the seat count", "doing", 2, "tamsin", { shown }),
    task("Place the chair order", "todo", 6, "tamsin", { shown, after: "Confirm the seat count" }),
    task("Deliver and set out the chairs", "todo", 27, "ruth", { shown, after: "Place the chair order" }),
  ] },
  { key: "brennow_supply", name: "Brennow: monthly supply", client: "brennow", lead: "ruth", tasks: [
    task("Deliver the last replenishment order", "done", -20, "ruth", { shown }),
    task("Count stock at the Brennow store", "doing", 1, "ruth", { shown }),
    task("Send this month's replenishment order", "todo", 5, "ruth", { shown, after: "Count stock at the Brennow store" }),
    task("Deliver packaging and shelf bins", "todo", 11, "jonah", { shown, after: "Send this month's replenishment order" }),
    task("Review the account and pricing", "todo", 24, "tamsin"),
  ] },
  { key: "larkmoor_spring", name: "Spring catalogue and trade show", lead: "tamsin", tasks: [
    task("Book the trade show stand", "done", -10, "tamsin"),
    task("Photograph the new seating range", "doing", 6, "ruth"),
    task("Update the price list", "todo", 14, "tamsin"),
    task("Draft the spring catalogue", "todo", 20, "ruth", { after: "Photograph the new seating range" }),
    task("Order samples for the stand", "todo", 25, "ruth"),
  ] },
];

/**
 * Where clients raise requests: the one board every account is shown, so its name says nothing about anyone. A client
 * reads only their own requests on it.
 */
const INTAKE: Project = { key: "requests", name: "Requests", lead: "ruth", tasks: [] };
const BOARDS = [...PROJECTS, INTAKE];

const REQUEST = {
  client: "velmora" as const,
  title: "Can you add two returns bays to our new racking?",
  details: "Our returns are stacking up by door three. Two bays of the same racking would do, if the floor allows it.",
  due: 20,
  owner: "jonah" as const,
};

/** In the order they were written. `by` is a team member, or "client" for the project's contact. */
const MESSAGES: Array<{ project: string; on: string; by: Who | "client"; visibility: CommentVisibility; daysAgo: number; body: string }> = [
  { project: "velmora_racking", on: "Order pallet racking uprights and beams", by: "ruth", visibility: "internal", daysAgo: 3,
    body: "The steel supplier has moved the beams by a week. Please do not promise a date until the landlord confirms the floor." },
  { project: "velmora_racking", on: "Order pallet racking uprights and beams", by: "jonah", visibility: "client", daysAgo: 2,
    body: "We are waiting for the floor loading figures from your landlord before we order. We will confirm a new install date as soon as we have them." },
  { project: "velmora_racking", on: "Order pallet racking uprights and beams", by: "client", visibility: "client", daysAgo: 1,
    body: "Understood. I chased the landlord this morning and asked them to send the figures to you directly." },
  { project: "orrinfield_fitout", on: "Deliver the workbenches", by: "ruth", visibility: "internal", daysAgo: 3,
    body: "The carrier missed the slot. I am rebooking and asking for the charge back." },
  { project: "orrinfield_fitout", on: "Deliver the workbenches", by: "ruth", visibility: "client", daysAgo: 2,
    body: "The bench delivery is running a few days behind. We will send you a new time today." },
  { project: "quillbrook_coldroom", on: "Approve the shelving drawings", by: "ruth", visibility: "client", daysAgo: 1,
    body: "The drawings for both cold rooms are ready. Once you approve them we can order the stainless shelving." },
  { project: "quillbrook_coldroom", on: "Approve the shelving drawings", by: "ruth", visibility: "internal", daysAgo: 1,
    body: "If sign-off slips past the end of the week, the first install date moves." },
];

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

/**
 * How many records in this workspace the seed did not write: every record of another type, and any task of the seed's
 * type whose board and title are not in the lists above.
 */
async function otherWork(tx: Tx): Promise<number> {
  const ours = new Set(PROJECTS.flatMap((p) => p.tasks.map((t) => `${p.key}\n${t.title}`)));
  ours.add(`${INTAKE.key}\n${REQUEST.title}`);
  const all = (await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM record_index`))!.n;
  const type = await one<{ table_name: string }>(tx, sql`SELECT table_name FROM object_type WHERE key = ${TYPE_KEY}`);
  if (!type) return all;
  const tasks = await rows<{ board: string; title: string }>(tx, sql`
    SELECT b.key AS board, r.title FROM ${sql.identifier(type.table_name)} r JOIN board b ON b.id = r.board_id`);
  return all - tasks.filter((t) => ours.has(`${t.board}\n${t.title}`)).length;
}

/** The workspace and a manager to act as. A new database gets Larkmoor; an existing one keeps its name and people. */
async function workspace(): Promise<{ workspaceId: Id; adminId: Id; fresh: boolean }> {
  const found = await withCommandTx((tx) => one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`));
  if (!found) {
    const made = await withCommandTx((tx) => provisionWorkspace(tx, { name: COMPANY, timezone: ZONE, admin: TEAM.tamsin }));
    return { workspaceId: made.workspaceId, adminId: made.adminId, fresh: true };
  }
  const other = await withCommandTx(otherWork);
  if (other && !process.argv.includes(ALLOW_FLAG))
    throw new Error(`This workspace already holds ${other} record(s) the demo seed did not write, so nothing was changed. To add the demo beside them, run it again with ${ALLOW_FLAG}.`);
  const admin = await withCommandTx((tx) => one<{ id: Id }>(tx, sql`
    SELECT id FROM principal WHERE workspace_id = ${found.id} AND kind = 'member' AND role = 'admin' AND deactivated_at IS NULL
    ORDER BY (email = ${TEAM.tamsin.email}) DESC, created_at LIMIT 1`));
  if (!admin) throw new Error("This workspace has no active manager to seed as.");
  return { workspaceId: found.id, adminId: admin.id, fresh: false };
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL (and the rest of the app's environment) first.");
  const { workspaceId, adminId, fresh } = await workspace();
  const system = await withCommandTx(async (tx) => systemActor(await loadSystemPrincipal(tx, workspaceId)));
  const admin: Actor = await withCommandTx((tx) => loadActor(tx, adminId, { recentAuth: true }));

  // ── people ──
  const people = {} as Record<Who, Id>;
  for (const [key, p] of Object.entries(TEAM) as Array<[Who, (typeof TEAM)[Who]]>) {
    people[key] = await withCommandTx(async (tx) => {
      const have = await one<{ id: Id }>(tx, sql`SELECT id FROM principal WHERE workspace_id = ${workspaceId} AND email = ${p.email} AND kind <> 'client'`);
      return have?.id ?? (await createPrincipal(tx, system, { kind: "member", role: "member", name: p.name, email: p.email })).id;
    });
  }

  // ── one task type, shared by every board ──
  const typeId = await withCommandTx(async (tx) => {
    const have = await one<{ id: Id }>(tx, sql`SELECT id FROM object_type WHERE workspace_id = ${workspaceId} AND key = ${TYPE_KEY}`);
    if (have) return have.id;
    const type = await createObjectType(tx, system, { key: TYPE_KEY, name: "Task", numberPrefix: "LM" });
    const status = await addField(tx, system, { objectTypeId: type.id, key: "status", name: "Status", type: "status" });
    for (const [position, [key, label, category, colour]] of ([
      ["todo", "To do", "open", "grey"], ["doing", "Doing", "open", "sky"], ["done", "Done", "done", "moss"],
    ] as const).entries()) await addStage(tx, system, { fieldId: status.id, key, label, category, colour, position });
    await addField(tx, system, { objectTypeId: type.id, key: "owner", name: "Owner", type: "person" });
    await addField(tx, system, { objectTypeId: type.id, key: "due", name: "Due", type: "date" });
    await addField(tx, system, { objectTypeId: type.id, key: "after", name: "Waits for", type: "dependency", options: { targetObjectTypeId: type.id } });
    await addField(tx, system, { objectTypeId: type.id, key: "details", name: "Details", type: "long_text" });
    await addField(tx, system, { objectTypeId: type.id, key: "client_visible", name: "Client can see", type: "checkbox" });
    return type.id;
  });

  await withCommandTx(async (tx) => {
    if (await one(tx, sql`SELECT 1 FROM field WHERE object_type_id = ${typeId} AND key = 'phase' AND dropped_at IS NULL`)) return;
    await addField(tx, system, { objectTypeId: typeId, key: "phase", name: "Phase", type: "select",
      options: { choices: PHASES.map(([label, colour]) => ({ label, colour })) as never } });
  });

  for (const p of BOARDS) {
    await withCommandTx(async (tx) => {
      const have = await one<{ type: Id }>(tx, sql`SELECT object_type_id AS type FROM board WHERE workspace_id = ${workspaceId} AND key = ${p.key}`);
      if (have && have.type !== typeId) throw new Error(`The board "${p.key}" already exists and holds something else.`);
      if (!have) await createBoard(tx, system, { key: p.key, name: p.name, objectTypeId: typeId, visibility: "org", editPreset: "edit_all", ownerId: people[p.lead] });
      // The table of tasks, made first so a board opens on it rather than on its request form.
      if (await one(tx, sql`SELECT 1 FROM board_view v JOIN board b ON b.id = v.board_id WHERE b.workspace_id = ${workspaceId} AND b.key = ${p.key} AND v.key = 'tasks'`)) return;
      await createView(tx, admin, { board: p.key, key: "tasks", name: "Tasks", kind: "table", definition: {
        filter: null, sort: [], groupBy: p.phased ? { field: "phase" } : null, columns: ["number", "title", "status", "owner", "due"],
      } });
    });
  }

  // ── client accounts, their contacts and what the portal shows them ──
  const contacts = {} as Record<Client, { principalId: Id; accountId: Id }>;
  for (const [key, c] of Object.entries(CLIENTS) as Array<[Client, (typeof CLIENTS)[Client]]>) {
    const account = () => withCommandTx((tx) => one<{ id: Id }>(tx, sql`SELECT id FROM client_account WHERE workspace_id = ${workspaceId} AND key = ${key}`));
    if (!(await account())) await applyNow(admin, { operations: [{ op: "create_client_account", key, name: c.name }] as never });
    const accountId = (await account())!.id;
    const principalId = await withCommandTx(async (tx) => {
      const have = (await listClientContacts(tx, admin, key)).find((x) => x.email === c.email);
      return have?.id ?? (await addClientContact(tx, admin, { account: key, name: c.contact, email: c.email })).id;
    });
    contacts[key] = { principalId, accountId };
  }

  await withCommandTx(async (tx) => {
    if (await portalOpen(tx, workspaceId)) return;
    await setPortalEnabled(tx, admin, true);
    if (fresh) await setPortalBranding(tx, admin, { displayName: COMPANY });
  });

  await withCommandTx(async (tx) => {
    if (await one(tx, sql`SELECT 1 FROM board_view v JOIN board b ON b.id = v.board_id WHERE b.workspace_id = ${workspaceId} AND b.key = ${INTAKE.key} AND v.key = 'client_request'`)) return;
    await createView(tx, admin, { board: INTAKE.key, key: "client_request", name: "Raise a request", kind: "form", definition: {
      filter: null, sort: [], groupBy: null, columns: [], form: {
        fields: ["details", "due"], heading: "Raise a request", intro: "Tell us what you need and we will come back to you.",
        titleLabel: "What do you need?", submitLabel: "Send request", thanks: "Thank you, we have it.",
      },
    } });
  });
  for (const p of BOARDS.filter((x) => x.client || x === INTAKE)) {
    const published = await withCommandTx((tx) => one(tx, sql`
      SELECT 1 FROM board_portal bp JOIN board b ON b.id = bp.board_id WHERE b.workspace_id = ${workspaceId} AND b.key = ${p.key}`));
    if (published) continue;
    await applyNow(admin, { operations: [{ op: "set_board_portal", board: p.key, set: {
      // Hidden by default: a client reads a task only when it is ticked "Client can see".
      enabled: true, exposure: { op: "eq", left: { field: "client_visible" }, right: true }, fields: ["status", "due", "details"],
      ...(p === INTAKE ? { actions: ["comment", "request", "follow"], requestForm: "client_request" } : { actions: ["comment", "approve", "follow"] }),
    } }] as never });
  }
  if (!(await withCommandTx((tx) => one(tx, sql`SELECT 1 FROM approval_policy WHERE workspace_id = ${workspaceId} AND key = ${POLICY}`)))) {
    await applyNow(admin, { operations: [{ op: "create_approval_policy", key: POLICY, name: "Client sign-off", objectType: TYPE_KEY, definition: {
      steps: [{ key: "client", name: "Client", approvers: [{ by: "client" }] }],
      timeout: { amount: 30, unit: "days" }, remindAfter: { amount: 14, unit: "days" }, escalateAfter: { amount: 21, unit: "days" },
      escalateTo: [{ by: "role", role: "admin" }],
    } }] as never });
  }
  // Publish each newly shown board now, so the portal is readable without waiting for the worker.
  for (const g of await withCommandTx((tx) => rows<{ board_id: Id; target: number }>(tx, sql`
    SELECT g.board_id, g.target FROM portal_generation g JOIN board b ON b.id = g.board_id
    WHERE g.workspace_id = ${workspaceId} AND g.live IS DISTINCT FROM g.target AND b.object_type_id = ${typeId}`)))
    await rebuildBoard({ workspaceId, boardId: g.board_id, target: Number(g.target) });

  // ── tasks and the dependencies between them ──
  const today = todayIn(await withCommandTx(async (tx) => (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${workspaceId}`))!.timezone));
  const table = await withCommandTx(async (tx) => (await one<{ table_name: string }>(tx, sql`SELECT table_name FROM object_type WHERE id = ${typeId}`))!.table_name);
  const findTask = (tx: Tx, board: string, title: string) => one<{ id: Id }>(tx, sql`
    SELECT r.id FROM ${sql.identifier(table)} r JOIN board b ON b.id = r.board_id WHERE b.key = ${board} AND r.title = ${title}`);
  const ids = new Map<string, Id>();
  const idOf = (board: string, title: string) => ids.get(`${board}\n${title}`)!;
  for (const p of PROJECTS) {
    await withCommandTx(async (tx) => {
      for (const [i, t] of p.tasks.entries()) {
        let id = (await findTask(tx, p.key, t.title))?.id;
        if (!id) {
          id = (await createRecord({ tx, actor: admin, now: ago(32 - i) }, {
            board: p.key, title: t.title, clientAccount: p.client ?? null,
            values: {
              status: t.status, due: addDays(today, t.due), owner: people[t.owner],
              ...(t.shown ? { client_visible: true } : {}), ...(t.phase ? { phase: t.phase } : {}),
            },
          })).id;
          if (t.after) await linkRecords({ tx, actor: admin }, { recordId: id, field: "after", targetId: idOf(p.key, t.after) });
        }
        ids.set(`${p.key}\n${t.title}`, id);
      }
    });
  }

  // ── the client's request, raised as the client through the portal's own gate ──
  const portalActor = (client: Client): PortalActor => ({
    kind: "portal", workspaceId, principalId: contacts[client].principalId, clientAccountId: contacts[client].accountId,
    name: CLIENTS[client].contact, email: CLIENTS[client].email, sessionId: null,
  });
  if (!(await withCommandTx((tx) => findTask(tx, INTAKE.key, REQUEST.title)))) {
    await withCommandTx(async (tx) => {
      const board = await one<{ id: Id }>(tx, sql`SELECT id FROM board WHERE workspace_id = ${workspaceId} AND key = ${INTAKE.key}`);
      const gate = await authorizeClientAction(tx, portalActor(REQUEST.client), "request", { board: board!.id });
      const made = await createRecord({ tx, actor: gate.actor, causeRef: "portal" }, {
        board: board!.id, title: REQUEST.title, values: { details: REQUEST.details, due: addDays(today, REQUEST.due) },
      });
      await updateRecord({ tx, actor: admin }, { recordId: made.id, set: { owner: people[REQUEST.owner], client_visible: true } });
    });
  }

  // ── messages ──
  for (const m of MESSAGES) {
    const project = PROJECTS.find((p) => p.key === m.project)!;
    await withCommandTx(async (tx) => {
      const recordId = idOf(m.project, m.on);
      if (await one(tx, sql`SELECT 1 FROM comment WHERE record_id = ${recordId} AND body = ${m.body}`)) return;
      const actor = m.by === "client"
        ? (await authorizeClientAction(tx, portalActor(project.client!), "comment", recordId)).actor
        : await loadActor(tx, people[m.by]);
      await commentOnRecord({ tx, actor, now: ago(m.daysAgo) }, { recordId, body: m.body, visibility: m.visibility });
    });
  }

  // ── one task waiting on its client ──
  await withCommandTx(async (tx) => {
    const recordId = idOf("quillbrook_coldroom", "Approve the shelving drawings");
    if (await one(tx, sql`SELECT 1 FROM approval WHERE record_id = ${recordId}`)) return;
    const { approvalId } = await requestApproval(tx, admin, { recordId, policy: POLICY });
    // The request books an email to the client and timers that would mail later. Close them in the same
    // transaction, so no worker ever runs them: the demo's approval just waits.
    await tx.execute(sql`
      UPDATE job_outbox SET status = 'done', done_at = now()
      WHERE kind IN ('approval.external', 'approval.timer') AND payload->>'approvalId' = ${approvalId}`);
  });

  const boards = BOARDS.length;
  const tasks = PROJECTS.reduce((n, p) => n + p.tasks.length, 0) + 1;
  console.log(`Demo ready: ${boards} boards, ${tasks} tasks, ${Object.keys(CLIENTS).length} client accounts.`);
  console.log(`To sign in as a manager on an install without Codefox Admin: npm run set-break-glass -- ${TEAM.tamsin.email}`);
  console.log(`Clients sign in at /portal by emailed link, for example ${CLIENTS.quillbrook.email}.`);
  await pgClient().end();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
