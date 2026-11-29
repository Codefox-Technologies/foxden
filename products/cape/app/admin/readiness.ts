/**
 * Admin in direction A (design pass phase 7): what each number's readiness
 * LEDs say, and the few readings the admin instruments share. Pure, so Setup
 * and Numbers agree on what "ready" means and the rules are unit-tested.
 */
import { SERVER_SETUP_COPY } from "@codefox/shared/access";
import type { ProductRole } from "@/lib/auth/roles";
import { roleWord } from "@/lib/role-words";

export type Tone = "on" | "off" | "warn" | "danger";
export interface Led { key: "driver" | "brand" | "greeting" | "menu"; label: string; tone: Tone; value: string }
export interface NumberLike {
  label: string | null; greeting: string | null; menuTemplate: "straight-to-queue" | "open-closed" | "menu";
  menuSettings: { options?: unknown[] } | null; driver?: string | null;
}
const driverNames: Record<string, string> = { telnyx: "Telnyx", twilio: "Twilio" };
const driverName = (id: string) => driverNames[id] ?? id;

/**
 * `instanceDriver` null = not known (an older server): shown, never a fault.
 * `hoursSet` null = hours not read: an open/closed number is shown unlit, not warned.
 * A driver other than the instance's is a fault — `patchNumber` refuses every save to it.
 */
export function numberReadiness(number: NumberLike, context: { instanceDriver: string | null; hoursSet: boolean | null }): { ready: boolean; leds: Led[] } {
  const driver: Led = !number.driver ? { key: "driver", label: "Driver", tone: "off", value: "Not known" }
    : !context.instanceDriver ? { key: "driver", label: "Driver", tone: "off", value: driverName(number.driver) }
    : number.driver === context.instanceDriver ? { key: "driver", label: "Driver", tone: "on", value: driverName(number.driver) }
    : { key: "driver", label: "Driver", tone: "danger", value: `${driverName(number.driver)}, but this instance runs ${driverName(context.instanceDriver)}` };
  // Attaching a number names it "<Provider> <e164>" (`lib/admin/provider-number.ts`, the column is NOT NULL): a
  // placeholder, not a brand an agent should see on the offer card, so it is not "Set".
  const placeholder = /^(Telnyx|Twilio) \+\d+$/.test(number.label?.trim() ?? "");
  const label = placeholder ? "" : number.label?.trim(), greeting = number.greeting?.trim();
  const brand: Led = { key: "brand", label: "Brand", tone: label ? "on" : "off", value: label ? "Set" : placeholder ? "Not set, still the attach placeholder" : "Not set" };
  const greet: Led = { key: "greeting", label: "Greeting", tone: greeting ? "on" : "off", value: greeting ? "Set" : "Not set" };
  const keys = number.menuSettings?.options?.length ?? 0;
  const menu: Led = number.menuTemplate === "menu" ? { key: "menu", label: "Menu", tone: "on", value: `1–5 menu · ${keys} ${keys === 1 ? "key" : "keys"}` }
    : number.menuTemplate === "straight-to-queue" ? { key: "menu", label: "Menu", tone: "on", value: "Straight to queue" }
    : context.hoursSet === false ? { key: "menu", label: "Menu", tone: "warn", value: "Open/closed: no weekly hours, so always closed" }
    : { key: "menu", label: "Menu", tone: context.hoursSet ? "on" : "off", value: "Open/closed by hours" };
  const leds = [driver, brand, greet, menu];
  return { ready: !leds.some(led => led.tone === "danger" || led.tone === "warn") && !!label && !!greeting, leds };
}

/** "+27215550100" → "+27 21 555 0100"; any other shape is shown as stored. */
export function displayNumber(e164: string) {
  const m = /^\+27(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+27 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

export function waitReading(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "–:––";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The local day a recording made on `today` is deleted, `days` later. */
export function retentionEnd(today: string, days: number) {
  if (!Number.isFinite(days) || days < 0) return null;
  return new Date(Date.parse(`${today}T12:00:00Z`) + Math.round(days) * 86_400_000).toISOString().slice(0, 10);
}

/**
 * A Setup step whose settings live in Codefox Admin once Admin holds them (a setting has one home; product owner).
 * `url` is Admin's page for the step, or null while the step is Cape's own, as it always is for a Cape
 * running alone.
 */
export interface StepWords { detail: string; action: string; url: string | null }

/** "Invite your agents": Cape's own invitations, or Admin's People page while Admin manages people. */
export function inviteStep(peopleUrl: string | null): StepWords {
  const everyone = `Everyone active in Cape takes calls, ${roleWord("admin", 2)} and ${roleWord("lead", 2)} too.`;
  return peopleUrl
    ? { detail: `People are invited in Codefox Admin, which decides who is in Cape and at which level. ${everyone}`, action: "Open People in Codefox Admin", url: peopleUrl }
    : { detail: `${everyone} Create an invitation for each agent and share its link with them.`, action: "Invite agents", url: null };
}

/**
 * The "Invite your agents" step's state (Dorian's fresh-install report: it stayed red with only the Owner
 * signed in). Going available checks no role (`/api/agent/session` asks only for a signed-in user), so whoever is active
 * takes calls and an Owner running Cape alone can answer. Done once anyone active is here; while that is only Managers,
 * inviting agents is optional and said quietly ("Optional"), never a step left to do. An invitation nobody has opened
 * is not anyone yet: counted apart, as invited.
 */
export function peopleStep(users: { role: ProductRole; active: boolean; invitedAt?: string | null }[]) {
  const active = users.filter(user => user.active && !user.invitedAt);
  return { active: active.length, count: (role: ProductRole) => active.filter(user => user.role === role).length,
    invited: users.filter(user => user.active && user.invitedAt).length,
    complete: active.length > 0, chip: active.some(user => user.role !== "admin") ? undefined : "Optional" };
}

/** "Sign-in": how people get in is the server's fact, so with Admin connected the step leads to Admin's setup page. */
export function signInStep(setupUrl: string | null): StepWords {
  return setupUrl
    ? { detail: "Sign-in is set up once for every product on this server. Codefox Admin shows how people get in and what is missing.", action: SERVER_SETUP_COPY.link, url: setupUrl }
    : { detail: "Passwords from invite links always work. Single sign-on and Codefox Admin’s access grants are optional, set in the server’s environment.", action: "Review users", url: null };
}

/** The AI step's sentence. AI is Codefox Admin's gateway or off: Cape holds no key of its own (`lib/ai/mode.ts`). */
export const AI_STEP_DETAIL = "Optional. Transcribe recorded calls and summarise them, through Codefox Admin’s AI gateway: Admin chooses the models and sets Cape’s limits. Without Admin, there is no AI. On from the first day where Admin was connected when Cape was set up; anywhere else, off until you switch it on.";
