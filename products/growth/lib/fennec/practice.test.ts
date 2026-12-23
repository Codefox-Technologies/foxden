import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { contactAllowEmail, contactRefuseEmail } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { FIXTURES } from "@/lib/test/fennec";
import { emptyBook, practiceAnswer, readPracticeBook, writePracticeBook } from "./practice";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "practice-fennec-"));
  writePracticeBook(dir, { ...emptyBook(), contacts: structuredClone(FIXTURES.contactsPage.contacts) });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const [free, held] = FIXTURES.contactsPage.contacts;
const stop = (email: string, at: string) => practiceAnswer(dir, contactRefuseEmail.name, { email, reason: "unsubscribed", at });
const allow = (email: string, at: string) => practiceAnswer(dir, contactAllowEmail.name, { email, at, liftedAt: "2026-12-05T10:00:00.000Z", liftedBy: null }).body;
const T1 = "2026-12-03T10:00:00.000Z";
const T2 = "2026-12-04T10:00:00.000Z";

it("clears what this app asked for, never its own flag or a later ask", () => {
  stop(free!.email, T1);
  stop(free!.email, T2);
  expect(allow(free!.email, T1)).toEqual({ state: "kept" });
  expect(allow(free!.email, T2)).toEqual({ state: "allowed" });
  expect(readPracticeBook(dir).contacts.find((c) => c.id === free!.id)!.unsubscribedAt).toBeNull();
  stop(held!.email, T1);
  expect(allow(held!.email, T1)).toEqual({ state: "kept" });
  expect(allow("nobody@else.test", T1)).toEqual({ state: "nobody" });
});
