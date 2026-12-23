import { afterAll, beforeAll, expect, it } from "vitest";
import { monthSpans } from "@codefox/shared/contracts/month.ts";
import { getDb } from "@/lib/db/client";
import { contacts, formSignups, forms } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { signUpsMonth } from "./month";

beforeAll(resetDb);
afterAll(resetDb);

let n = 0;
async function signUp(confirmed: string | null, made = confirmed!) {
  n += 1;
  const [con, id] = [`con_${n}`, `fsu_${n}`];
  await getDb().insert(contacts).values({ id: con, email: `p${n}@example.test`, normalizedEmail: `p${n}@example.test`, source: "form" });
  await getDb().insert(formSignups).values({ id, formId: "frm_month", contactId: con, state: confirmed ? "confirmed" : "pending", topicIds: [], createdAt: new Date(made), confirmedAt: confirmed ? new Date(confirmed) : null });
}

it("counts a sign-up on the day it was confirmed, and one still waiting not at all", async () => {
  await getDb().insert(forms).values({ id: "frm_month", publicKey: "month", name: "News", title: "News", consentWording: "Yes, send me news." });
  await signUp("2026-12-03T00:00:00Z");
  await signUp("2026-12-01T10:00:00Z", "2026-11-28T00:00:00Z");
  await signUp(null, "2026-12-10T00:00:00Z");
  await signUp("2026-11-05T00:00:00Z", "2026-10-30T00:00:00Z");
  await signUp("2026-11-28T00:00:00Z");
  await signUp("2026-10-31T00:00:00Z");
  expect(await signUpsMonth(getDb(), monthSpans(new Date("2026-12-23T09:00:00Z")))).toEqual({ sign_ups: { now: { count: 2 }, last: { sameDay: { count: 1 }, whole: { count: 2 } } } });
});
