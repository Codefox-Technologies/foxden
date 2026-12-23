/**
 * Pure. Every rule about what is valid stays in the appliers, which the proposal's preview runs before
 * anything is saved.
 */
export class FormProblem extends Error {}

type Form = Pick<FormData, "get" | "getAll">;
const str = (f: Form, k: string) => String(f.get(k) ?? "").trim();
const opt = (f: Form, k: string) => str(f, k) || undefined;
const num = (f: Form, k: string): number | undefined => {
  const s = str(f, k);
  if (!s) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new FormProblem(`"${s}" isn't a number.`);
  return n;
};
const lines = (f: Form, k: string) => str(f, k).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export const WEEKDAYS = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"]] as const;

/** `mon_start`/`mon_end`, a pair for each range; a day left blank is not worked. */
export function calendarDefinition(f: Form) {
  const week: Record<string, Array<[string, string]>> = {};
  for (const [d, label] of WEEKDAYS) {
    const ends = f.getAll(`${d}_end`).map(String);
    for (const [i, s] of f.getAll(`${d}_start`).map(String).entries()) {
      const e = ends[i] ?? "";
      if (!s && !e) continue;
      if (!s || !e) throw new FormProblem(`${label} needs a start and an end, or neither.`);
      (week[d] ??= []).push([s, e]);
    }
  }
  const customDays = lines(f, "customDays").map((l) => {
    const m = /^(\d{4}-\d{2}-\d{2})\s+(.+)$/.exec(l);
    if (!m) throw new FormProblem(`"${l}" should be a date and a name, like 2026-12-24 Christmas Eve.`);
    return { date: m[1]!, name: m[2]! };
  });
  return {
    timezone: str(f, "timezone"),
    week,
    regions: f.getAll("regions").map(String).filter(Boolean),
    customDays,
    excludedDays: lines(f, "excludedDays"),
  };
}

const target = (f: Form, prefix: string) => {
  const hours = num(f, `${prefix}Hours`);
  if (hours === undefined) return undefined;
  return { hours, clock: str(f, `${prefix}Clock`) === "elapsed" ? "elapsed" : "business" };
};

/** left_start_stage, client_comment, booking_scheduled, assigned:<field>, stage:<stage>. */
function metBy(v: string) {
  if (v.startsWith("assigned:")) return { kind: "assigned", field: v.slice(9) };
  if (v.startsWith("stage:")) return { kind: "stage", stage: v.slice(6) };
  if (["left_start_stage", "client_comment", "booking_scheduled"].includes(v)) return { kind: v };
  throw new FormProblem("Say what meets the response target.");
}

export function slaDefinition(f: Form) {
  const response = target(f, "response");
  const resolution = target(f, "resolution");
  if (!response && !resolution) throw new FormProblem("Give a response or a resolution target (or both).");
  const start = str(f, "start");
  const boards = f.getAll("boards").map(String).filter(Boolean);
  const warn = str(f, "warnAt");
  const field = opt(f, "matchField");
  const values = str(f, "matchValues").split(",").map((s) => s.trim()).filter(Boolean);
  if (field && !values.length) throw new FormProblem("Enter at least one matching value or choose (any record) to remove the filter.");
  if (!field && values.length) throw new FormProblem("Choose a field for the matching values or clear them to include every record.");
  return {
    ...(opt(f, "statusField") ? { statusField: str(f, "statusField") } : {}),
    match: { ...(boards.length ? { boards } : {}), ...(field && values.length ? { fields: [{ field, anyOf: values }, ...(opt(f, "moreFields") ? json(f, "moreFields") as unknown[] : [])] } : {}) },
    start: start.startsWith("stage:") ? { on: "stage", stage: start.slice(6) } : { on: "created" },
    ...(response ? { response: { target: response, metBy: metBy(str(f, "metBy")) } } : {}),
    ...(resolution ? { resolution: { target: resolution } } : {}),
    reopen: str(f, "reopen") === "stay_met" ? "stay_met" : "restart",
    warnAt: warn ? warn.split(",").map((s) => {
      const n = Number(s.trim().replace(/%$/, ""));
      if (!(n > 0 && n < 100)) throw new FormProblem("Warnings are percentages between 1 and 99.");
      return n / 100;
    }) : [],
    ...(opt(f, "calendar") ? { calendar: str(f, "calendar") } : {}),
  };
}

function json(f: Form, k: string): unknown {
  try { return JSON.parse(str(f, k)); } catch { throw new FormProblem("The definition isn't valid JSON."); }
}

/** By its hidden `form` field. */
export function opsFromForm(f: Form): unknown[] {
  const key = str(f, "key");
  const name = str(f, "name");
  switch (str(f, "form")) {
    case "calendar.create":
      return [{ op: "create_calendar", key, name, isDefault: f.get("isDefault") === "on", definition: calendarDefinition(f) }];
    case "calendar.update":
      return [{ op: "update_calendar", key, set: { name, isDefault: f.get("isDefault") === "on", definition: calendarDefinition(f) } }];
    case "sla.create":
      return [{ op: "create_sla_policy", key, name, objectType: str(f, "objectType"), ...(num(f, "rank") !== undefined ? { rank: num(f, "rank") } : {}), definition: slaDefinition(f) }];
    case "sla.update":
      return [{ op: "update_sla_policy", key, set: { name, ...(num(f, "rank") !== undefined ? { rank: num(f, "rank") } : {}), definition: slaDefinition(f) } }];
    case "approval.create":
      return [{ op: "create_approval_policy", key, name, objectType: str(f, "objectType"), definition: json(f, "definition") }];
    case "approval.update":
      return [{ op: "update_approval_policy", key, set: { name, definition: json(f, "definition") } }];
    case "bundle.create": case "bundle.update": {
      const narrow = f.get("narrow") === "on";
      const capabilities = narrow ? f.getAll("capabilities").map(String) : null;
      const members = f.getAll("members").map(String).filter(Boolean);
      return str(f, "form") === "bundle.create"
        ? [{ op: "create_role_bundle", key, name, ...(capabilities ? { capabilities } : {}), members }]
        : [{ op: "update_role_bundle", key, set: { name, capabilities, members } }];
    }
    case "lifecycle": {
      // The op name comes from a fixed list.
      const op = str(f, "op");
      if (!/^(archive|restore)_(calendar|sla_policy|recurrence_rule|approval_policy|role_bundle)$/.test(op)) throw new FormProblem("That can't be done here.");
      return [{ op, key }];
    }
    default:
      throw new FormProblem("That form isn't known.");
  }
}
