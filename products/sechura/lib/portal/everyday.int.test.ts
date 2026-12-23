import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { parseDay } from "@/components/ui/DatePicker";
import { buildDigest } from "@/lib/core/digest/digest";
import { createView } from "@/lib/core/views/commands";
import { registerCardHooks } from "@/lib/core/card/notify";
import { rows, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { drainJobs } from "@/lib/test/jobs";
import { portalRequest } from "./actions";
import { setPortalEnabled } from "./auth/settings";
import { configure, world } from "./test-support";

test("a date typed without a year is the next one coming, or one of the last 14 days", () => {
  const at = (text: string) => parseDay(text, "2026-12-22");
  expect(at("5 Jan")).toBe("2027-01-05");
  expect(at("20 Dec")).toBe("2026-12-20");
  expect(at("8 Dec")).toBe("2026-12-08");
  expect(at("7 Dec")).toBe("2027-12-07");
  expect(at("5/1")).toBe("2027-01-05");
  expect(at("5 Jan 2026")).toBe("2026-01-05");
  expect(at("29 Feb")).toBe("2028-02-29");
  expect(at("31 Apr")).toBeNull();
  expect(parseDay("28 Dec", "2027-01-05")).toBe("2026-12-28");
});

test("a client's request is told once: to the board's owner, or with none to the managers", async () => {
  const w = await world();
  registerCardHooks();
  await withCommandTx(async (tx) => {
    await setPortalEnabled(tx, w.seed.admin, true);
    await createView(tx, w.seed.admin, { board: "jobs", key: "intake", name: "Ask", kind: "form", definition: {
      filter: null, sort: [], groupBy: null, columns: [], form: { fields: ["notes"] },
    } as never });
  });
  await configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { actions: ["request"], requestForm: "intake" } });
  const boardId = (await withReadSnapshot((tx) => rows<{ id: string }>(tx, sql`SELECT id FROM board WHERE key = 'jobs'`)))[0]!.id;
  const told = (recordId: string) => withReadSnapshot((tx) => rows<{ recipient_id: string }>(tx, sql`
    SELECT recipient_id FROM notification WHERE record_id = ${recordId} AND kind = 'request'`));

  // The board's owner is not a person here, so the workspace's manager hears it.
  const first = await portalRequest(w.ca, { boardId, title: "A new shelf" });
  await drainJobs();
  expect((await told(first.recordId)).map((r) => r.recipient_id)).toEqual([w.seed.admin.principal.id]);
  const digest = await withReadSnapshot((tx) => buildDigest(tx, w.seed.admin.principal.id, "daily", new Date(Date.now() + 1000)));
  expect(digest?.text).toContain(`${first.displayId} A new shelf: Ann at Acme sent a request.`);

  await withCommandTx((tx) => tx.execute(sql`UPDATE board SET owner_id = ${w.staff.principal.id} WHERE id = ${boardId}`));
  const second = await portalRequest(w.ca, { boardId, title: "Another shelf" });
  await drainJobs();
  expect((await told(second.recordId)).map((r) => r.recipient_id)).toEqual([w.staff.principal.id]);
});
