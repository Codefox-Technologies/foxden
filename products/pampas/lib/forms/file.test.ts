import { expect, it } from "vitest";
import { LIMITS, validateDefinition } from "@codefoxai/pampas-core";
import { listTemplates, loadTemplate } from "@/lib/templates/registry";
import { formFile, readFormFile } from "./file";

/** Nothing of a form is lost in its file: every template, read and written back, is the same definition to the last id. */
it.each((await listTemplates()).map((t) => t.id))("%s reads back as it was", async (id) => {
  const checked = validateDefinition((await loadTemplate(id)).definition);
  if (!checked.ok) throw new Error(checked.issues.map((i) => i.path).join());
  const form = { name: id, definition: checked.definition };
  const back = readFormFile(formFile(form), { ...form, answered: true }, { themes: new Map(), dev: false });
  expect(back).toMatchObject({ ok: true, name: id });
  expect(back.ok && back.definition).toEqual(checked.definition);
});

/** The process that reads a file also serves the public forms, so no file may hold it: one of these did for 109 seconds. */
it.each([
  ["options", `fields:\n${`- label: a\n  options: [${"a,".repeat(9_900)}]\n`.repeat(12)}`, "200 at most"],
  ["matrix rows", `fields:\n${`- label: a\n  columns: [b]\n  rows: [${"a,".repeat(9_900)}]\n`.repeat(12)}`, "200 at most"],
  ["questions", `steps:\n${`- fields: [${"a,".repeat(9_900)}]\n`.repeat(12)}`, `${LIMITS.fields} at most`],
  ["steps", `steps:\n${"- {}\n".repeat(9_900)}`, `${LIMITS.fields} at most`],
  ["rules about no question", `fields:\n${Array.from({ length: LIMITS.fields }, (_, i) => `- q${i}\n`).join("")}rules:\n${`- when: { field: q1, is: a }\n  then: { show: [${"x,".repeat(9_900)}] }\n`.repeat(12)}`, "No question has the key"],
])("a file with far too many %s is refused before it holds the process", (_, text, said) => {
  // Processor time, not the clock: most of it is reading 240 KB of YAML, a second or so.
  const before = process.cpuUsage();
  const read = readFormFile(text, null, { themes: new Map(), dev: false });
  expect(process.cpuUsage(before).user / 1_000).toBeLessThan(5_000);
  expect(read).toMatchObject({ ok: false, problems: expect.arrayContaining([expect.objectContaining({ line: expect.any(Number), message: expect.stringContaining(said) })]) });
}, 30_000);
