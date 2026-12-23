export type Tone = "on" | "off" | "warn" | "danger";
export interface Led { key: "driver" | "brand" | "greeting" | "menu"; label: string; tone: Tone; value: string }
interface NumberLike {
  label: string | null; greeting: string | null; menuTemplate: "straight-to-queue" | "open-closed" | "menu";
  menuSettings: { options?: unknown[] } | null; driver?: string | null;
}
const driverNames: Record<string, string> = { telnyx: "Telnyx", twilio: "Twilio" };
const driverName = (id: string) => driverNames[id] ?? id;

/**
 * `instanceDriver` null = not known (an older server): shown, never a fault. `hoursSet` null = hours not read: shown unlit,
 * not warned. A driver other than the instance's is a fault: `patchNumber` refuses every save to it.
 */
function numberReadiness(number: NumberLike, context: { instanceDriver: string | null; hoursSet: boolean | null }): { ready: boolean; leds: Led[] } {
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

export function numberHealth(number: NumberLike, context: { instanceDriver: string | null; hoursSet: boolean | null }): { tone: Tone; words: string } {
  const { ready, leds } = numberReadiness(number, context);
  if (ready) return { tone: "on", words: "Ready" };
  const led = (key: Led["key"]) => leds.find(item => item.key === key)!;
  if (led("driver").tone === "danger") return { tone: "danger", words: "On another phone provider" };
  if (led("menu").tone === "warn") return { tone: "warn", words: "Needs opening hours" };
  if (led("brand").tone !== "on") return { tone: "warn", words: "Needs a name" };
  return { tone: "warn", words: "Needs a greeting" };
}

/** "+27215550100" → "+27 21 555 0100"; any other shape is shown as stored. */
export function displayNumber(e164: string) {
  const m = /^\+27(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+27 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

export function retentionEnd(today: string, days: number) {
  if (!Number.isFinite(days) || days < 0) return null;
  return new Date(Date.parse(`${today}T12:00:00Z`) + Math.round(days) * 86_400_000).toISOString().slice(0, 10);
}
