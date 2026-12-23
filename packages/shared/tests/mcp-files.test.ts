import { describe, expect, it } from "vitest";
import { formatYamlFile, parseYamlFile } from "../src/mcp/files-yaml.ts";
import type { ToolFolder } from "../src/mcp/files.ts";
import { handleToolRequest, type McpCallStatus, type McpServerOptions, type McpToolDef } from "../src/mcp/server.ts";

/** Content as files goes through every gate a tool call does, and a hostile file cannot stop the product. */

type Ctx = { person: string };
const store = new Map<string, { owner: string; text: string; revision: string }>();
const forms: ToolFolder<Ctx> = {
  path: "forms",
  ext: ".yaml",
  title: "Forms",
  readme: "",
  visible: (ctx) => ctx.person !== "guest",
  list: async (ctx) => ({
    entries: [...store].filter(([, f]) => f.owner === ctx.person).map(([name, f]) => ({ name, title: name, state: "draft", updatedAt: null, revision: f.revision })),
    nextCursor: null,
  }),
  read: async (ctx, name) => {
    const file = store.get(name);
    return file?.owner === ctx.person ? file : null;
  },
  write: async (ctx, name, text, { revision }) => {
    const now = store.get(name);
    if ((now?.revision ?? null) !== revision) return { ok: false, code: "conflict", problems: [{ path: "", message: "changed" }] };
    store.set(name, { owner: ctx.person, text, revision: `${Number(revision ?? 0) + 1}` });
    return { ok: true, name, revision: store.get(name)!.revision, notes: [] };
  },
  remove: async (_ctx, name) => (store.delete(name) ? { ok: true } : { ok: false, code: "not_found", message: "none" }),
};

function endpoint(person: string, parked: string[] = []) {
  const audit: Array<{ tool: string; status: McpCallStatus; errorCode: string | null }> = [];
  const options: McpServerOptions<Ctx, McpToolDef> = {
    serverInfo: { name: "t", title: "t", version: "1" },
    folders: [forms],
    hooks: {
      audit: ({ tool, status, errorCode, ...rest }) => {
        expect(JSON.stringify(rest)).not.toContain("SECRET WORDS");
        audit.push({ tool, status, errorCode });
      },
      checkRefusal: async ({ tool }) => (parked.includes(tool) ? "tool_disabled" : null),
    },
  };
  return { audit, send: async (method: string, params: object = {}) => handleToolRequest({ method, params }, { person }, [], options) as Promise<{ result?: any; error?: { code: string } }> };
}

describe("a folder's files", () => {
  it("are listed, read and written only by who the product lets, and a changed file is never overwritten", async () => {
    store.clear();
    const ada = endpoint("ada");
    const text = "title: SECRET WORDS\n";
    expect((await ada.send("files/write", { folder: "forms", name: "contact", text, revision: null })).result.structuredContent).toMatchObject({ ok: true, revision: "1" });
    expect((await ada.send("files/read", { folder: "forms", name: "contact" })).result.structuredContent).toEqual({ ok: true, text, revision: "1" });
    for (const revision of [null, "0"]) {
      const late = (await ada.send("files/write", { folder: "forms", name: "contact", text: "x", revision })).result;
      expect(late).toMatchObject({ isError: true, structuredContent: { code: "conflict" } });
    }
    expect(store.get("contact")!.text).toBe(text);
    // No revision at all is refused, not read as "whatever is there".
    expect((await ada.send("files/write", { folder: "forms", name: "contact", text: "x" })).result.structuredContent.code).toBe("invalid");

    const bob = endpoint("bob");
    expect((await bob.send("files/read", { folder: "forms", name: "contact" })).result.structuredContent).toEqual({ ok: false, code: "not_found" });
    const guest = endpoint("guest");
    expect((await guest.send("files/folders")).result.folders).toEqual([]);
    for (const verb of ["list", "read", "write", "remove"]) expect((await guest.send(`files/${verb}`, { folder: "forms", name: "contact" })).error?.code).toBe("unknown_folder");
    for (const name of ["../contact", "a/b", ".env", "", "x".repeat(121), { toString: "contact" }]) {
      expect((await ada.send("files/read", { folder: "forms", name })).result.structuredContent.code).toBe("not_found");
      expect((await ada.send("files/write", { folder: "forms", name, text: "x", revision: null })).result.structuredContent.code).toBe("invalid");
    }
    expect(ada.audit[0]).toEqual({ tool: "files.forms.write", status: "succeeded", errorCode: null });
  });

  it("stop at a parked verb and at the confirm echo, and both are audited", async () => {
    store.clear();
    store.set("contact", { owner: "ada", text: "a", revision: "1" });
    const parked = endpoint("ada", ["files.forms.write"]);
    expect((await parked.send("files/write", { folder: "forms", name: "contact", text: "b", revision: "1" })).result.isError).toBe(true);
    const ada = endpoint("ada");
    expect((await ada.send("files/remove", { folder: "forms", name: "contact" })).result.content[0].text).toMatch(/^Confirmation required: call again with confirm set to "contact"\.$/);
    expect(store.get("contact")!.text).toBe("a");
    expect([...parked.audit, ...ada.audit]).toEqual([
      { tool: "files.forms.write", status: "refused", errorCode: "tool_disabled" },
      { tool: "files.forms.remove", status: "failed", errorCode: "confirmation_required" },
    ]);
  });
});

describe("a hostile YAML file", () => {
  it.each([
    ["aliases that stand for gigabytes", `a: &a [x,x,x,x,x,x,x,x]\n${"bcdefgh".split("").map((k, i) => `${k}: &${k} [${Array(8).fill(`*${"abcdefg"[i]}`).join(",")}]`).join("\n")}\n`],
    ["a tag that would run code", "run: !!js/function 'function () {}'\n"],
    // Ran the YAML composer out of stack inside V8's regexp compiler, which no `catch` sees.
    ["a list nested too deeply", "- ".repeat(120_000)],
    ["a bracket nested too deeply", "[".repeat(250_000)],
    ["a repeated key", "a: 1\na: 2\n"],
    ["a second document", "a: 1\n---\nb: 2\n"],
    ["a file past the limit", "x".repeat(300_000)],
  ])("is refused: %s", (_, text) => {
    expect(parseYamlFile(text).ok).toBe(false);
  });
  it("a number that would lose its form is refused on its line, and one that keeps it is read", () => {
    for (const lossy of ["+447700900123", "0044", "007", "1.0", "1e3", "0x10", "12345678901234567890"]) {
      expect(parseYamlFile(`a: 1\nb: [x, ${lossy}]\n`)).toMatchObject({ ok: false, problems: [{ line: 2, message: expect.stringContaining("quotes") }] });
      expect(parseYamlFile(`b: ["${lossy}"]\n`)).toMatchObject({ ok: true, value: { b: [lossy] } });
    }
    const numbers = [0, -5, 0.5, 2024, 1e-7, 1e21];
    expect(parseYamlFile(formatYamlFile(numbers))).toMatchObject({ ok: true, value: numbers });
  });
  it("does not reach a prototype, and a long honest file is read", () => {
    // Processor time, not the clock: a check that is quadratic in the keys takes several seconds of it, a busy machine none.
    const before = process.cpuUsage();
    const many = parseYamlFile(Array.from({ length: 20_000 }, (_, i) => `k${i}: x`).join("\n"));
    expect(many.ok).toBe(true);
    expect(process.cpuUsage(before).user / 1_000).toBeLessThan(4_000);
    const own = parseYamlFile("__proto__:\n  admin: true\n");
    expect(own.ok && (own.value as { admin?: unknown }).admin).toBeUndefined();
    expect(({} as { admin?: unknown }).admin).toBeUndefined();
  }, 30_000);
});
