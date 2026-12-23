import { beforeAll, expect, it } from "vitest";
import type { EmailPreferences, PreferencesChange } from "@codefox/shared/notifications/email.ts";
import { digestHour, digestPreference, setDigestHour, setDigestPreference } from "@/lib/core/digest/digest";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { makePrincipal, seedWorkspace } from "@/lib/test/factories";
import type { Actor } from "@/lib/access/actor";
import { suiteInbox } from "./suite";

let ada: Actor;
const { inbox, conn } = suiteInbox;
const now = () => inbox.preferences(conn(), ada.principal.id) as Promise<EmailPreferences>;
const choose = (change: Partial<PreferencesChange>) => inbox.applyPreferences(conn(), ada.principal.id, { email: {}, inbox: {}, ...change });
const mailed = async () => (await now()).topics.filter((t) => t.email === "digest").map((t) => t.id);
const frequency = () => withReadSnapshot((tx) => digestPreference(tx, ada.principal.id));

beforeAll(async () => {
  await resetDb();
  ada = await makePrincipal(await seedWorkspace(), { name: "Ada" });
});

it("no digest is every topic off by email, and the first topic back brings the digest with that topic alone", async () => {
  await withCommandTx((tx) => setDigestPreference(tx, ada, "off"));
  expect(await mailed()).toEqual([]);
  expect((await now()).digest).toBeNull();
  await choose({ email: { mention: "digest" } });
  expect(await mailed()).toEqual(["mention"]);
  expect(await frequency()).toBe("daily");
});

it("a change to the bell or to what is followed leaves the digest as it was", async () => {
  await withCommandTx((tx) => setDigestPreference(tx, ada, "weekly"));
  await choose({ inbox: { reply: false } });
  await choose({ extras: { "follow-created": "on" } });
  const prefs = await now();
  expect(await frequency()).toBe("weekly");
  expect(prefs.topics.find((t) => t.id === "reply")!.inbox).toBe(false);
  expect(Object.fromEntries(prefs.extras!.map((e) => [e.id, e.value]))).toEqual({ "follow-commented": "on", "follow-created": "on", "follow-assigned": "off" });
});

it("offers no switch for a reminder somebody set themselves: it always reaches the bell", async () => {
  expect((await now()).topics.find((t) => t.id === "reminder")).not.toHaveProperty("inbox");
});

it("somebody who moved their digest's hour can move it back, and nobody else is asked", async () => {
  expect((await now()).extras!.some((e) => e.id === "hour")).toBe(false);
  await withCommandTx((tx) => setDigestHour(tx, ada, 17));
  expect((await now()).extras!.find((e) => e.id === "hour")).toMatchObject({ value: "17", options: [{ value: "6" }, { value: "17" }] });
  await choose({ extras: { hour: "6" } });
  expect(await withReadSnapshot((tx) => digestHour(tx, ada.principal.id))).toBe(6);
});
