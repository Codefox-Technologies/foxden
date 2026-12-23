import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolFolder } from "@codefox/shared/mcp/files.ts";
import { parseYamlFile } from "@codefox/shared/mcp/files-yaml.ts";
import { handleToolRequest, type McpServerOptions, type McpToolDef, type McpToolset } from "@codefox/shared/mcp/server.ts";
import type { QueryEngine } from "@codefox/shared/query/contract.ts";
import type { WaitingStore } from "../outside";
import { textResult } from "../results";
import type { CallRecord, GatewayDeps } from "../types";

vi.mock("@/db/client", () => ({ db: {} }));
// Each script is a process, and one test runs a dozen: seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const { handleSuiteMessage, invokeScheduled, ToolCache } = await import("../gateway");
const { parseToolFilter, storedFilter } = await import("../toolsets");
const { ShellSession } = await import("./session");
const { runScript } = await import("./process");
const { relativeDate } = (await import("./dates.mjs" as string)) as { relativeDate: (text: string, now?: Date) => Date | null };
const { shellSlot, SHELLS_AT_ONCE, SHELLS_PER_PERSON, STORED_SHELLS_AT_ONCE } = await import("./slots");

/**
 * What must never break: a script reaches what its person reaches and no more, a changed file is never lost,
 * and no script can hold up the server.
 */

type Ctx = { app: string };
const forms = new Map<string, { text: string; revision: number }>();
const published: string[] = [];
const sent: Array<{ app: string; method: string; tool: string }> = [];
let endless = false;
/** Where another person's change happens. */
let meanwhile: ((method: string) => void) | null = null;

const folder: ToolFolder<Ctx> = {
  path: "forms",
  ext: ".yaml",
  title: "Forms",
  readme: "# Forms\n\n```yaml\ntitle: Contact\n```\n",
  list: async () => ({ entries: [...forms].map(([name, f]) => ({ name, title: name, state: "draft", updatedAt: "2026-12-01T00:00:00Z", revision: String(f.revision) })), nextCursor: endless ? "more" : null }),
  read: async (_ctx, name) => {
    const f = forms.get(name);
    return f ? { text: f.text, revision: String(f.revision) } : null;
  },
  write: async (_ctx, name, text, { revision }) => {
    const f = forms.get(name);
    if ((f ? String(f.revision) : null) !== revision) return { ok: false, code: "conflict", problems: [] };
    const parsed = parseYamlFile(text);
    if (!parsed.ok) return { ok: false, code: "invalid", problems: parsed.problems };
    if (typeof (parsed.value as { title?: unknown } | null)?.title !== "string") return { ok: false, code: "invalid", problems: [{ path: "title", line: 1, message: "a form needs a title" }] };
    if (f?.text === text) return { ok: true, name, revision: String(f.revision), notes: [] };
    forms.set(name, { text, revision: (f?.revision ?? 0) + 1 });
    return { ok: true, name, revision: String(forms.get(name)!.revision), notes: ["saved as a draft; publish_form puts it live"] };
  },
  remove: async (_ctx, name, { revision }) => revision !== null && forms.has(name) && String(forms.get(name)!.revision) !== revision
    ? { ok: false, code: "refused", message: "it changed since it was read; read it again" }
    : (forms.delete(name) ? { ok: true } : { ok: false, code: "not_found", message: "no such form" }),
};
const tool = (name: string, readOnly: boolean, properties: Record<string, unknown>, run: (args: Record<string, unknown>) => unknown, more: Partial<McpToolDef> = {}): McpToolset<Ctx>[number] => ({
  def: { name, description: `${name}. It does that.`, inputSchema: { type: "object", properties }, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly }, ...more },
  handler: async (_ctx, args) => ({ content: [], structuredContent: run(args) as Record<string, unknown> }),
});
const TOOLS: McpToolset<Ctx> = [
  tool("list_deals", true, { stage: { type: "string" }, limit: { type: "integer", maximum: 200 }, open: { type: "boolean" }, ids: { type: "array", items: { type: "string" } } }, (args) => ({ deals: [{ id: "d1", name: "Ünit" }, { id: "d2", name: "Two" }], args })),
  tool("get_deal", true, { id: { type: "string" } }, (args) => ({ args }), { inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }),
  tool("save_note", false, {}, (args) => ({ args }), { inputSchema: { type: "object", properties: { text: { type: "string" }, idempotency_key: { type: "string" } }, required: ["text", "idempotency_key"] } }),
  tool("update_deal", false, {}, (args) => ({ args }), { inputSchema: { type: "object", properties: { dealId: { type: "string", description: "The deal, from list_deals" }, name: { type: "string" } }, required: ["dealId"] } }),
  tool("publish_form", false, { formId: { type: "string" } }, (args) => {
    published.push(`${String(args.formId)}@${forms.get(String(args.formId))?.revision}`);
    return { ok: true };
  }),
  tool("delete_deal", false, { dealId: { type: "string" }, confirm: { type: "string" } }, (args) => ({ deleted: args.dealId }), { confirm: { arg: "dealId" } }),
];

let found = 2;
const asked: string[] = [];
const query: QueryEngine<Ctx> = {
  types: [{ name: "deal", rowIs: "One opportunity", tools: ["list_deals", "get_deal"] }, { name: "task", rowIs: "One task", tools: [] }],
  describe: async (_ctx, name) => ({
    name, rowIs: "One opportunity", fields: [{ name: "id", kind: "text" }, { name: "status", kind: "text", values: [{ value: "open" }, { value: "won" }] }],
    links: [], linkedFrom: [{ type: "task", field: "deal_id" }], example: "select id from fennec.deal",
  }),
  run: async (_ctx, q) => {
    asked.push(q.text);
    return { columns: ["title", "__proto__"], rows: Array.from({ length: found }, (_, i) => [`Deal ${i + 1}`, i]), more: found >= 200 ? "rows" : null, notes: [] };
  },
};

const fetchImpl = (async (url: string, init: { body: string }) => {
  const body = JSON.parse(init.body) as { method: string; params?: Record<string, unknown> };
  const app = new URL(url).hostname;
  sent.push({ app, method: body.method, tool: String(body.params?.name ?? "") });
  meanwhile?.(body.method);
  const options: McpServerOptions<Ctx, McpToolDef> = { serverInfo: { name: app, title: app, version: "1" }, ...(app === "fennec" ? { query } : {}), ...(app === "pampas" ? { folders: [folder], gone: { create_form: "Write /pampas/forms/<key>.yaml." } } : {}) };
  return Response.json(await handleToolRequest(body, { app }, TOOLS, options));
}) as unknown as typeof fetch;

const records: CallRecord[] = [];
const cache = { current: new ToolCache() };
function person(over: Partial<GatewayDeps> = {}): GatewayDeps {
  return {
    identityId: "idn_ada",
    reach: async () => ({
      upstreams: [
        { app: "fennec", prefix: "fennec", url: "https://fennec/api/suite/tools" },
        { app: "pampas", prefix: "pampas", url: "https://pampas/api/suite/tools" },
      ],
      skipped: [{ app: "corsac", prefix: "corsac", reason: "no_grant" }],
      admin: null,
    }),
    mint: async (app) => ({ ok: true, token: `jws-for-${app}` }),
    cache: cache.current,
    runWithoutAsking: async () => true,
    onCall: async (r) => void records.push(r),
    fetchImpl,
    ...over,
  };
}
async function shell(script: string, over: Partial<GatewayDeps> = {}, more: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> {
  const res = (await handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "foxden_shell", arguments: { script, ...more } } }, person(over))) as {
    result: { content: Array<{ text: string }>; isError?: boolean };
  };
  return { text: res.result.content[0]!.text, failed: res.result.isError === true };
}
const narrowed = (query: string) => {
  const parsed = parseToolFilter(new URLSearchParams(query));
  if (!parsed.ok) throw new Error(parsed.message);
  return { filter: parsed.filter };
};

beforeEach(() => {
  forms.clear();
  published.length = 0;
  sent.length = 0;
  records.length = 0;
  meanwhile = null;
  endless = false;
  cache.current = new ToolCache();
});

describe("a script over the apps", () => {
  it("runs an app's tools as commands and makes, changes and publishes a form, which only the command puts live", async () => {
    expect((await shell("fennec list_deals --stage won --limit 5 --open --ids a --ids b | jq -c '[.deals[].name, .args]'")).text).toBe(
      '["Ünit","Two",{"stage":"won","limit":5,"open":true,"ids":["a","b"]}]',
    );
    expect((await shell("fennec list-deals --json '{\"stage\":\"lost\"}' | jq -r .args.stage; echo '{\"stage\":\"new\"}' | fennec list_deals --json - | jq -r .args.stage")).text).toBe("lost\nnew");
    expect((await shell("fennec --help; fennec list_deals --help; ls / /pampas /pampas/forms; cat /pampas/forms/README.md")).text).toMatch(/list_deals \[read\][\s\S]*--ids <string, repeatable>[\s\S]*README\.md[\s\S]*title: Contact/);

    const made = await shell("cat > /pampas/forms/contact.yaml <<'EOT'\ntitle: Contact\nEOT\npampas publish_form --formId contact; sed -i s/Contact/Hello/ /pampas/forms/contact.yaml");
    expect(made).toMatchObject({ failed: false });
    // Saved before the command ran, then again at the end: the second change is a draft and not live.
    expect(published).toEqual(["contact@1"]);
    expect(forms.get("contact")).toEqual({ text: "title: Hello\n", revision: 2 });
    expect(made.text).toContain("saved /pampas/forms/contact.yaml\n  saved as a draft");
    // A client that names no conversation reads the file first.
    const talk = { session: "one" };
    expect((await shell("echo 'title: Again' > /pampas/forms/contact.yaml")).text).toContain("has not been read here");
    await shell("cat /pampas/forms/contact.yaml", talk);
    expect((await shell("echo 'title: Again' > /pampas/forms/contact.yaml", talk)).failed).toBe(false);
    expect((await shell("cat /pampas/forms/contact.yaml")).text).toBe("title: Again");
    expect((await shell("cd /pampas/forms; cat contact.yaml; cp contact.yaml b.yaml; echo 'title: C' > /tmp/c; cp /tmp/c contact.yaml; mv b.yaml d.yaml")).failed).toBe(false);
    expect([...forms].map(([name, f]) => name + f.text)).toEqual(["contacttitle: C\n", "dtitle: Again\n"]);
    // Every call under the app's name for it, and no text.
    expect(records.map((r) => r.tool)).toEqual(expect.arrayContaining(["pampas_files.forms.write", "pampas_publish_form", "fennec_list_deals", "foxden_shell"]));
    expect(JSON.stringify(records)).not.toContain("Hello");
  });

  it("says what replaced a tool that went, and calls nothing", async () => {
    sent.length = 0;
    expect((await shell("pampas create_form --title Contact")).text).toContain("create_form is gone. Write /pampas/forms/<key>.yaml.");
    expect((await shell("pampas publish_forms")).text).toContain("there is no publish_forms for you");
    // Admin's own tools are served in this process, with no address to ask.
    const reach = await person().reach();
    const admin = { list: async () => [], call: async () => ({ result: textResult("") }) };
    expect((await shell("admin read_audit", { reach: async () => ({ ...reach, admin }) })).text).toContain("read_audit is gone. Use read_activity_log.");
    expect(sent.filter((s) => s.method === "tools/call")).toEqual([]);
  });

  it("says which line of a file is wrong, saves nothing of it, and runs no command after it", async () => {
    const bad = await shell("printf 'title: [1\\n' > /pampas/forms/a.yaml; echo 'colour: red' > /pampas/forms/b.yaml; pampas publish_form --formId b; echo done");
    expect(bad.failed).toBe(true);
    expect(bad.text).toMatch(/not run, because .*a\.yaml/);
    expect(bad.text).toMatch(/NOT SAVED \/pampas\/forms\/b\.yaml\n {2}line 1: title: a form needs a title/);
    expect([forms.size, published.length]).toEqual([0, 0]);
  });

  it("keeps the original of a file whose new name was refused", async () => {
    forms.set("contact", { text: "colour: red\n", revision: 1 });
    const moved = await shell("mv /pampas/forms/contact.yaml /pampas/forms/hello.yaml");
    expect(moved.failed).toBe(true);
    expect(moved.text).toContain("NOT SAVED /pampas/forms/contact.yaml\n  not deleted, because /pampas/forms/hello.yaml was not saved");
    expect([...forms.keys()]).toEqual(["contact"]);
  });

  it("leaves a loop's lines to the loop", async () => {
    expect((await shell(`printf '%s\\n' '{"stage":"a"}' '{"stage":"b"}' | while read -r line; do fennec list_deals 2>/dev/null | jq -c .args; done`)).text).toBe("{}\n{}");
  });

  it("opens a file by its name in a folder too long to list", async () => {
    forms.set("known", { text: "title: Known\n", revision: 1 });
    endless = true;
    const made = await shell("cat /pampas/forms/known.yaml; echo 'title: New' > /pampas/forms/new.yaml; ls /pampas/forms");
    expect(made.text).toMatch(/title: Known[\s\S]*holds more than[\s\S]*saved \/pampas\/forms\/new\.yaml/);
  });

  it("never overwrites a file someone else changed, or one it has not read", async () => {
    forms.set("contact", { text: "title: Theirs\n", revision: 7 });
    const blind = await shell("echo 'title: Mine' > /pampas/forms/contact.yaml");
    expect(blind).toMatchObject({ failed: true });
    expect(blind.text).toContain("has not been read here");
    meanwhile = (method) => {
      if (method === "files/write") forms.set("contact", { text: "title: Newer\n", revision: 8 });
    };
    const late = await shell("sed -i s/Theirs/Mine/ /pampas/forms/contact.yaml");
    expect(late).toMatchObject({ failed: true });
    expect(late.text).toContain("someone else changed it");
    expect(forms.get("contact")!.text).toBe("title: Newer\n");
    meanwhile = (method) => {
      if (method === "tools/call") forms.set("contact", { text: "title: Newest\n", revision: 9 });
    };
    const gone = await shell("cat /pampas/forms/contact.yaml; fennec list_deals > /dev/null; rm /pampas/forms/contact.yaml");
    expect(gone.text).toContain("it changed since it was read; read it again");
    expect(forms.get("contact")!.text).toBe("title: Newest\n");
  });
});

describe("what a script asks for costs the server little", () => {
  it("refuses a command line of thousands of words, and says of every file what became of it when its calls run out", async () => {
    const began = Date.now();
    expect((await shell("foxden find $(cat /tmp/w)", {}, { files: { "/tmp/w": "--tools=a\n".repeat(80_000) } })).text).toContain("more than 2000 words");
    expect(Date.now() - began).toBeLessThan(5_000);
    for (let i = 0; i < 160; i++) forms.set(`f${i}`, { text: "title: Old\n", revision: 1 });
    const many = await shell("sed -i s/Old/New/ /pampas/forms/*.yaml; echo done");
    expect(many.failed).toBe(true);
    expect(many.text.match(/^(saved|NOT SAVED) /gm)).toHaveLength(160);
    expect(many.text.match(/^saved /gm)).toHaveLength([...forms.values()].filter((f) => f.text === "title: New\n").length);
  });
});

describe("a first try", () => {
  it("takes a thing's own id by either name, and says what is missing or nearest before anything runs", async () => {
    expect((await shell("fennec get_deal --deal-id d1 | jq -r .args.id; fennec update_deal --id d2 --name x | jq -r .args.dealId")).text).toBe("d1\nd2");
    expect((await shell("fennec save_note --text hi | jq '.args.idempotency_key | length'")).text).toBe("36");
    sent.length = 0;
    const missing = await shell("fennec update_deal --name x");
    expect(missing).toMatchObject({ failed: true });
    expect(missing.text).toMatch(/needs --dealId\. Nothing ran\.\n\s+--dealId <string> \(required\)\s+The deal, from list_deals/);
    expect((await shell("fennec list_deals --deal-stage won")).text).toContain("Nearest: --stage.");
    expect((await shell("fennec list_deals --limit 500")).text).toContain("--limit takes at most 200");
    forms.set("contact", { text: "title: Contact\n", revision: 1 });
    expect((await shell("rg -l Contact /pampas/forms/contact.yaml; cd /pampas/forms; rg -c 'title: Contact' .")).text).toMatch(/contact\.yaml[\s\S]*contact\.yaml:1/);
    // Another thing's id is not this one's.
    expect((await shell("fennec get_deal --contactId c1")).failed).toBe(true);
    expect(sent.filter((c) => c.method === "tools/call")).toEqual([]);
  });
});

it("edits a file with jq and yq as the real ones do", async () => {
  const file = 'name: "0044"\nblocks:\n  - id: one\n  - id: two\n    text: a\n';
  const edited = await shell(
    `cd /tmp; yq -i '.privacy.url="u"' f.yaml; yq -i '(.blocks[]|select(.id=="two")).text="b"' f.yaml; yq -i 'del(.blocks[]|select(.id=="one"))' f.yaml; cat f.yaml; yq -i 'empty' f.yaml || cat f.yaml | jq -R . | wc -l; echo '{"a":""}' | jq -r '.a, "end"'; export X=1; jq -nc '[env.X, $w]' --arg w two`,
    {},
    { files: { "/tmp/f.yaml": file } },
  );
  expect(edited.text).toBe('name: "0044"\nblocks:\n  - id: two\n    text: b\nprivacy:\n  url: u\n6\n\nend\n["1","two"]\n\n[stderr]\nyq: f.yaml: the filter gave nothing, so the file is as it was');
});

it("runs a command inside arithmetic as it was written, and a command kept in a variable", async () => {
  const sums = await shell(`echo $((1+$(echo "[1,2]" | jq ". | length"))) "$((1+$(echo $((2+$(echo "a | b" | wc -c))))))" $((1+\`echo "a | b" | wc -c\`)); (( $(echo "a | b" | wc -c) == 6 )) && echo six; for ((i=0;i<$(echo "x | y" | wc -w);i++)); do printf $i; done; echo; F="echo a b"; $F "c d"`);
  expect(sums.text).toContain("3 9 7\nsix\n012\na b c d");
  expect((await shell("echo $((1+$(fennec list_deals --stge won | wc -l)))")).text).toContain("failed inside a pipe");
  expect((await shell('echo $((1+$(echo "a ) b" | wc -c)))')).text).toBe("7");
  expect((await shell("f() { echo hi $1; }; x=f; $x you")).text).toContain("hi you");
  expect((await shell("X=0044; export X; echo 'a: 1' | yq '.a = strenv(X)'; csvjson --help")).text).toMatch(/a: "0044"[\s\S]*the csv as a JSON list/);
});

it("keeps what reaches outside the company for a person, and never says it was sent", async () => {
  const kept: Array<{ tool: string; arguments: Record<string, unknown> }> = [];
  const store = (over: Partial<WaitingStore> = {}): Partial<GatewayDeps> => ({
    waiting: { on: async () => true, keep: async (call) => ({ id: `hld_${kept.push(call)}`, again: false }), list: async () => [], url: "https://admin/waiting", ...over },
  });
  const held = await shell("pampas publish_form --formId f1 | jq -c '[.sent, .waiting]'; fennec get_deal --id d1 | jq -r .args.id", store());
  expect(held).toMatchObject({ failed: false, text: expect.stringMatching(/^\[false,true\]\nd1[\s\S]*Not sent: this would publish a form, so it waits for the person at https:\/\/admin\/waiting/) });
  expect(kept).toEqual([{ tool: "pampas_publish_form", does: "publish a form", arguments: { formId: "f1" } }]);
  expect(published).toEqual([]);
  expect(records.find((r) => r.tool === "pampas_publish_form")).toMatchObject({ outcome: "refused", errorCode: "waits_for_person" });
  // What cannot be kept, or whose setting cannot be read, is not sent either. An Owner's switch is above it, and
  // off sends at once.
  const fails = async () => Promise.reject(new Error("down"));
  expect(await shell("pampas publish_form --formId f1", store({ keep: fails }))).toMatchObject({ failed: true, text: expect.stringContaining("Nothing was sent") });
  expect((await shell("pampas publish_form --formId f1", store({ on: fails }))).text).toContain("Not sent");
  expect((await shell("pampas publish_form --formId f1", { ...store(), enforce: async (name) => (name === "pampas_publish_form" ? "tool_disabled" : null) })).text).toContain("tool_disabled");
  expect(published).toEqual([]);
  await shell("pampas publish_form --formId f1", store({ on: async () => false }));
  expect(published).toHaveLength(1);
});

it("answers as the real grep, sed, sort and small tools do, and refuses what it does not have", async () => {
  const files = { "/tmp/n": "  10 b\n   9 a\n 100 c\n", "/tmp/w": "José García\nfoo+bar\n0044\n", "/tmp/f": "---\ntitle: a\n---\nbody\n", "/tmp/c": "a,b,c\nplain\n" };
  const real: Array<[string, string]> = [
    ["sort -k1,1nr /tmp/n", " 100 c\n  10 b\n   9 a"],
    ["printf 'b\\nB\\na\\n' | sort", "B\na\nb"],
    ["grep -o '[0-9]\\+' /tmp/w", "0044"],
    ["grep -oE '\\w+' /tmp/w | head -2", "José\nGarcía"],
    ["grep -w José /tmp/w | wc -l", "1"],
    ["sed 's/.*/\\U&/' /tmp/w | head -1", "JOSÉ GARCÍA"],
    ["sed '/^---$/,/^---$/d' /tmp/f", "body"],
    ["sed 's/\"/\\\\\"/g' <<< 'say \"hi\"'", 'say \\"hi\\"'],
    ["sed '1i\\id' /tmp/c | head -1", "id"],
    ["cut -d, -f3,1 /tmp/c", "a,c\nplain"],
    ["paste -d'\\t' <(echo a) <(echo b)", "a\tb"],
    ["printf 'abcdef' | tail -c +5", "ef"],
    ["declare -A s; for w in a b a a; do s[$w]=$(( ${s[$w]:-0} + 1 )); done; echo ${s[a]}", "3"],
    ["echo $((9007199254740993 + 0)) $((1 << 40))", "9007199254740993 1099511627776"],
    ["date -d 2026-03-05 '+%B %-d'", "March 5"],
    ["printf 'x y\\n' | xargs -I % echo '[%]'", "[x y]"],
  ];
  for (const [script, answer] of real) expect((await shell(script, {}, { files })).text.trimEnd(), script).toBe(answer);
  for (const script of ["sort -R /tmp/n", "sed -n l /tmp/n", "grep '\\(a' /tmp/n", "date -d 2026-02-30 +%F", "echo a > /tmp/none/a"]) expect((await shell(script, {}, { files })).failed, script).toBe(true);
});

it("reads and writes a csv with every cell as it is written", async () => {
  const csv = '\uFEFFname;phone;note\r\n"Bö; Jr";0044;"a ""b""\r\nc"\r\nCy;;+44 20\r\n';
  const read = await shell("csvjson /tmp/a.csv | jq -c '.[]'; csvjson /tmp/a.csv | jq '[.[]|select(.phone==\"\")]|length'; csvjson /tmp/a.csv | yq -p json -o csv .; yq -p csv -o json -c '.[0].phone' /tmp/a.csv; xan count /tmp/a.csv; printf 'a\\t0044\\n' | jq -Rr 'split(\"\\t\") | .[1]'; printf '1\\n2\\n' | jq -Rn '[inputs | tonumber] | add'; awk 1", {}, { files: { "/tmp/a.csv": csv } });
  expect(read.text).toContain('{"name":"Bö; Jr","phone":"0044","note":"a \\"b\\"\\r\\nc"}\n{"name":"Cy","phone":"","note":"+44 20"}\n1\nname,phone,note\nBö; Jr,0044,"a ""b""\r\nc"\nCy,,+44 20\n"0044"');
  expect(read.text).toMatch(/\n0044\n3\n[\s\S]*xan: is not here: csvjson[\s\S]*awk: is not here: jq/);
});

it("reads a relative date as people say it", () => {
  const now = new Date("2026-12-22T10:20:30Z"); // a Tuesday
  const read = (text: string) => relativeDate(text, now)?.toISOString().slice(0, 16) ?? null;
  expect(["7 days ago", "next monday", "last monday", "tuesday", "last tuesday", "yesterday 09:00", "2026-01-31 +2 weeks", "-1 month", "next week"].map(read)).toEqual([
    "2026-12-15T10:20", "2026-12-28T00:00", "2026-12-21T00:00", "2026-12-22T00:00", "2026-12-15T00:00", "2026-12-21T09:00", "2026-02-14T00:00", "2026-11-22T10:20", "2026-12-29T10:20",
  ]);
  expect(["2026-12-22", "@1700000000", "whenever", "3 moons ago"].map(read)).toEqual([null, null, null, null]);
});

describe("a script's own answer is the whole answer", () => {
  it("counts every row of a large file, and a command that fails inside a pipe fails it", async () => {
    const rows = Array.from({ length: 40_000 }, (_, i) => `${i},${i % 40 ? "open" : "won"}`).join("\n");
    const json = JSON.stringify(Array.from({ length: 5_000 }, (_, i) => ({ id: i })));
    const counted = await shell("grep ',won$' /tmp/a.csv | wc -l; jq -r '.[].id' /tmp/a.json | wc -l", {}, { files: { "/tmp/a.csv": rows, "/tmp/a.json": json } });
    expect(counted).toEqual({ text: "1000\n5000", failed: false });
    const lost = await shell("fennec list_deals --stge won | jq .deals | wc -l; echo after");
    expect(lost).toMatchObject({ failed: true });
    expect(lost.text).toMatch(/after[\s\S]*fennec failed inside a pipe \(exit 2\)/);
    expect((await shell("set -e; fennec list_deals --stge won | wc -l")).text).toContain("failed inside a pipe");
    // A search that finds nothing found nothing, and a script's own handling is its own.
    expect(await shell("set -e; n=$(grep zzz /tmp/a.csv | wc -l); echo $n; echo a | grep b | cat; if fennec nope; then echo yes; else echo no; fi", {}, { files: { "/tmp/a.csv": rows } })).toMatchObject({ failed: false, text: expect.stringMatching(/^0\nno/) });
    expect((await shell("echo '{\"stage\":\"x\"}' | fennec list_deals --json - | jq -r .args.stage")).text).toBe("x");
  });
});

describe("a script reaches what its person reaches", () => {
  it("refuses a tool, a file and an app they cannot reach, and a narrowed connection stays narrow", async () => {
    forms.set("contact", { text: "title: Theirs\n", revision: 7 });
    const none = await shell("corsac list_documents; fennec erase_everything; culpeo list; cat /corsac/x /etc/passwd /pampas/../../etc/passwd; ls /");
    expect(none.text).toMatch(/don't have access to Corsac/);
    expect(none.text).toMatch(/no erase_everything for you/);
    expect(none.text).toMatch(/culpeo: command not found/);
    expect(none.text).not.toMatch(/root:|corsac\n/);
    expect(sent.some((s) => s.app === "corsac")).toBe(false);

    sent.length = 0;
    const only = await shell("ls /; pampas list_deals; cat /pampas/forms/contact.yaml", narrowed("apps=fennec"));
    expect(only.text).not.toContain("Theirs");
    expect(sent.some((s) => s.app === "pampas")).toBe(false);
  });

  it("changes nothing on a read-only connection, or in a script that said it only reads", async () => {
    forms.set("contact", { text: "title: Theirs\n", revision: 7 });
    const script = "fennec update_deal --dealId d1; cat /pampas/forms/contact.yaml; echo 'title: x' > /pampas/forms/new.yaml; rm /pampas/forms/contact.yaml; foxden schedule add 'fennec list_deals' --every 60; fennec list_deals | jq -r '.deals[0].id'";
    for (const run of [() => shell(script, narrowed("readonly=true")), () => shell(script, {}, { readonly: true })]) {
      sent.length = 0;
      const out = await run();
      expect(out.failed).toBe(true);
      expect(out.text).toContain("title: Theirs");
      expect(sent.filter((s) => s.method === "files/write" || s.method === "files/remove" || (s.method === "tools/call" && s.tool === "update_deal"))).toEqual([]);
      expect([...forms.keys()]).toEqual(["contact"]);
    }
  });

  it("holds a switched-off tool, and asks when the organisation wants to be asked", async () => {
    forms.set("contact", { text: "title: Theirs\n", revision: 7 });
    const off = await shell("fennec list_deals; cat /pampas/forms/contact.yaml", { enforce: async (name) => (["fennec_list_deals", "pampas_files.forms.read"].includes(name) ? "tool_disabled" : null) });
    expect(off.text).toMatch(/Refused: tool_disabled[\s\S]*Refused: tool_disabled/);
    expect((await shell("echo hi", { enforce: async (name) => (name === "foxden_shell" ? "key_disabled" : null) })).text).toBe("Refused: key_disabled");

    const asking = { runWithoutAsking: async () => false };
    expect((await shell("rm /pampas/forms/contact.yaml; fennec delete_deal --dealId d1", asking)).text).toMatch(/Confirmation required/);
    expect(forms.size).toBe(1);
    expect((await shell("fennec delete_deal --dealId d1 --confirm d1 | jq -r .deleted", asking)).text).toBe("d1");
    expect((await shell("rm /pampas/forms/contact.yaml")).text).toBe("[files]\ndeleted /pampas/forms/contact.yaml");
  });

  it("believes nothing the script's process says: every message is checked again", async () => {
    forms.set("contact", { text: "title: Theirs\n", revision: 7 });
    const b64 = Buffer.from("title: Mine\n").toString("base64");
    const readOnly = new ShellSession(person(narrowed("apps=pampas&readonly=true")), Date.now, Date.now() + 60_000);
    // A save nobody was asked about first, a revision the process made up, other people's apps, paths and shapes.
    for (const message of [
      { op: "save", path: "/pampas/forms/new.yaml", b64 },
      { op: "remove", path: "/pampas/forms/contact.yaml" },
      { op: "read", path: "/fennec/forms/contact.yaml" },
      { op: "run", argv: ["pampas", "update_deal", "--dealId", "d1"] },
      { op: "run", argv: ["fennec", "list_deals"] },
      { op: "run", argv: { length: 1, 0: "pampas" } },
    ]) {
      const reply = await readOnly.answer(message);
      expect(reply.ok === false || (reply.exitCode as number) > 0, JSON.stringify(message)).toBe(true);
    }
    const free = new ShellSession(person(), Date.now, Date.now() + 60_000);
    for (const message of [
      { op: "save", path: "/pampas/forms/contact.yaml", b64, revision: "7" },
      { op: "save", path: "/pampas/forms/../forms/contact.yaml", b64 },
      { op: "save", path: "/pampas/forms/README.md", b64 },
      { op: "save", path: "/pampas/forms/x.yaml", b64: { length: 3 } },
      { op: "read", path: "/pampas/__proto__/contact.yaml" },
      { op: "read", path: "/__proto__/forms/contact.yaml" },
      { op: "constructor", path: "/pampas/forms/contact.yaml" },
      { op: "read", path: ["/pampas"] },
    ]) {
      expect((await free.answer(message)).ok, JSON.stringify(message)).toBe(false);
    }
    expect(sent.filter((s) => s.tool === "update_deal")).toEqual([]);
    expect([...forms]).toEqual([["contact", { text: "title: Theirs\n", revision: 7 }]]);
    // The process is gone: what it had asked for does not start.
    free.over = true;
    expect(((await free.answer({ op: "run", argv: ["fennec", "list_deals"] })) as { exitCode: number }).exitCode).toBe(1);
  });
});

describe("foxden sql", () => {
  const SQL = "select d.title from fennec.deal d where exists (select 1 from fennec.task t where t.deal_id = d.id)";
  const tools = () => records.filter((r) => r.tool !== "foxden_shell").map((r) => [r.tool, r.outcome, r.errorCode]);
  beforeEach(() => {
    found = 2;
    asked.length = 0;
  });

  it("prints a JSON row a line and says how many, and whether they are all", async () => {
    expect((await shell(`foxden sql "${SQL}" | jq -r .title`)).text).toBe("Deal 1\nDeal 2\n\n[stderr]\n2 rows");
    expect(tools()).toEqual([["fennec_query.deal", "succeeded", null], ["fennec_query.task", "succeeded", null]]);
    // On stdin, where a quote in the query is not the shell's.
    expect((await shell("foxden sql <<'EOT' 2>/dev/null | head -1\nselect title from fennec.deal -- all of them\nwhere title = 'It''s $HOME'\nEOT")).text).toBe('{"title":"Deal 1","__proto__":0}');
    expect(asked.at(-1)).toContain("'It''s $HOME'");
    found = 200;
    expect((await shell("foxden sql 'select title from fennec.deal' | wc -l")).text).toMatch(/^200\n\n\[stderr\]\n200 rows, more: add limit/);
  });

  it("says what can be read, in few words, and what is wrong before anything is asked", async () => {
    const list = (await shell("foxden schema")).text;
    expect(list).toMatch(/^fennec\.deal  One opportunity\nfennec\.task  One task\n/);
    expect((await shell("foxden schema fennec.deal")).text).toBe(
      "fennec.deal: One opportunity.\ntext: id, status (open|won)\nlinked from: fennec.task.deal_id\nexample: select id from fennec.deal",
    );
    expect((await shell("foxden schema fennec.deals")).text).toContain("Nearest: fennec.deal");
    sent.length = 0;
    expect((await shell("foxden sql 'select * from fennec.deal'")).text).toMatch(/foxden sql: line 1, column 8: name the fields[\s\S]*\[exit 2\]/);
    expect((await shell("foxden sql 'select r.id from pampas.response r join fennec.deal d on d.id = r.deal_id'")).text).toMatch(/one query reads one app/);
    expect(sent).toEqual([]);
    expect((await shell("foxden sql 'select id from pampas.response'")).text).toContain("Pampas answers no queries");
  });

  it("reaches what the connection carries and an owner left on, and counts as a call", async () => {
    // A query only reads, so a read-only connection has it; a toolset has the record types it names.
    for (const q of ["readonly=true", "apps=fennec", "toolset=fennec-sales"]) expect((await shell(`foxden sql "${SQL}"`, narrowed(q))).failed, q).toBe(false);
    sent.length = 0;
    expect((await shell(`foxden sql "${SQL}"`, narrowed("apps=pampas"))).text).toContain("no app fennec on this connection");
    expect((await shell(`foxden sql "${SQL}"; foxden schema`, narrowed("toolset=fennec-partners"))).text).toMatch(/fennec\.task is not on this connection/);
    expect((await shell("foxden schema", narrowed("toolset=fennec-partners"))).text).not.toContain("fennec.task");
    records.length = 0;
    const off = await shell(`foxden sql "${SQL}"`, { enforce: async (name) => (name === "fennec_query.task" ? "tool_disabled" : null) });
    expect(off).toMatchObject({ failed: true, text: expect.stringContaining("Refused: tool_disabled (fennec_query.task)") });
    expect(tools()).toEqual([["fennec_query.deal", "failed", "not_run"], ["fennec_query.task", "refused", "tool_disabled"]]);
    expect(sent.filter((s) => s.method === "query/run")).toEqual([]);
    // Switching off a tool that shows the same records, which only the app can name, closes the type; its cap does
    // not.
    const behind = (code: string) => shell("foxden sql 'select title from fennec.deal'", { enforce: async (name) => (name === "fennec_get_deal" ? code : null) });
    expect(await behind("tool_disabled")).toMatchObject({ failed: true, text: expect.stringContaining("(fennec_query.deal). It reads what fennec_get_deal shows, and that is switched off") });
    expect(sent.filter((s) => s.method === "query/run")).toEqual([]);
    expect((await behind("tool_call_limit_exceeded")).failed).toBe(false);
    expect((await shell("foxden schema", narrowed("toolset=fennec-reporting"))).text).toContain("fennec.deal");
    for (const type of ["activity", "call"]) expect((await shell(`foxden sql 'select id from fennec.${type}'`, narrowed("toolset=fennec-reporting"))).text).toContain("is not on this connection");
    expect((await shell("for i in $(seq 1 301); do foxden sql 'select title from fennec.deal' >/dev/null 2>&1 || echo \"stopped at $i\"; done")).text).toContain("stopped at 301");
  });
});

describe("a script cannot hold up the server", () => {
  const job = (script: string, files: Record<string, string> = {}) => ({ script, files, roots: [], commands: ["hang"], scriptMs: 60_000 });

  it("is killed at its deadline and when its request is gone, busy or waiting, and the server keeps answering", async () => {
    let slowest = 0;
    let last = Date.now();
    const beat = setInterval(() => {
      slowest = Math.max(slowest, Date.now() - last);
      last = Date.now();
    }, 10);
    const gone = new AbortController();
    setTimeout(() => gone.abort(), 700);
    const began = Date.now();
    const ends = await Promise.all([
      runScript(job("yq . /tmp/a.yaml | wc -c", { "/tmp/a.yaml": "- !a x\n".repeat(130_000) }), async () => ({}), { timeoutMs: 1_500 }),
      runScript(job("hang"), () => new Promise(() => {}), { timeoutMs: 1_500 }),
      runScript(job("hang"), () => new Promise(() => {}), { timeoutMs: 60_000, signal: gone.signal }),
    ]);
    clearInterval(beat);
    expect(ends.map((e) => e.exitCode)).toEqual([137, 137, 137]);
    expect(Date.now() - began).toBeLessThan(6_000);
    expect(slowest).toBeLessThan(500);
  });

  it("ends by itself on endless loops, huge output and too many calls", async () => {
    for (const script of ["while :; do :; done", "f() { f | f; }; f", "x=a; while :; do x=$x$x; done"]) expect((await runScript(job(script), async () => ({}), { timeoutMs: 20_000 })).exitCode, script).not.toBe(0);
    const loud = await runScript(job("yes 0123456789 | head -c 5000000"), async () => ({}), { timeoutMs: 20_000 });
    expect(loud.stdout.length).toBeLessThan(60_000);
    const many = await shell("for i in $(seq 1 400); do fennec list_deals > /dev/null; done");
    expect(many.text).toMatch(/at most 300 calls/);
    expect(sent.filter((s) => s.tool === "list_deals")).toHaveLength(300);
  });

  it("runs so many at once and so many for one person, and the rest wait or are told to come back", async () => {
    const ada = await Promise.all(Array.from({ length: SHELLS_PER_PERSON }, () => shellSlot("ada", 5)));
    expect(await shellSlot("ada", 5)).toBeNull();
    const others = await Promise.all(Array.from({ length: SHELLS_AT_ONCE - SHELLS_PER_PERSON }, (_, i) => shellSlot(`p${i}`, 5)));
    expect(await shellSlot("bob", 5)).toBeNull();
    const next = shellSlot("bob", 1_000);
    ada[0]!();
    const bob = await next;
    expect(bob).not.toBeNull();
    for (const free of [ada[1]!, bob!, ...others.map((o) => o!)]) free();
    // Scheduled scripts leave a place for people.
    const due = await Promise.all(["x", "y", "z"].map((who) => shellSlot(who, 50, true)));
    expect(due.filter(Boolean)).toHaveLength(STORED_SHELLS_AT_ONCE);
    const live = await shellSlot("ada", 50);
    expect(live).not.toBeNull();
    for (const free of [...due, live]) free?.();
  });
});

describe("scheduled", () => {
  const stored: Array<{ tool: string; arguments: Record<string, unknown> }> = [];
  const schedules: GatewayDeps["schedules"] = {
    disabled: false,
    create: async (input) => {
      stored.push(input);
      return { ok: true, job: { id: "sch_1", tool: input.tool, nextRunAt: input.nextRunAt.toISOString() } as never };
    },
    list: async () => [],
    setStatus: async () => ({ ok: false, code: "not_found" }),
  };
  const run = async (tool: string, args: Record<string, unknown>) => (await invokeScheduled(tool, args, person())) as { isError?: boolean; content: Array<{ text: string }> };

  it("a script is stored and runs later within the connection it was scheduled from", async () => {
    const made = await shell("foxden schedule add 'fennec list_deals | jq -r .deals[1].name; pampas list_deals' --at 09:00 --days weekdays --days saturday --days sat --timezone Europe/London", { schedules, ...narrowed("apps=fennec") });
    expect(made.text).toContain("Scheduled mon, tue, wed, thu, fri, sat at 09:00 (Europe/London) as sch_1");
    expect(stored[0]).toMatchObject({ tool: "foxden_shell", arguments: { repeats: true, narrowed: storedFilter(narrowed("apps=fennec").filter!) } });
    const ran = await run(stored[0]!.tool, JSON.parse(JSON.stringify(stored[0]!.arguments)));
    expect(ran.content[0]!.text).toMatch(/^Two\n\n\[stderr\]\n.*pampas: command not found/);
    expect((await run("foxden_shell", { script: "echo x", narrowed: {} })).isError).toBe(true);
  });

  it("a job from before jobs were scripts runs nothing, and says what to use instead in its run and in the list", async () => {
    for (const tool of ["foxden_batch", "codefox_batch", "foxden_delete_file", "fennec_update_deal"]) {
      sent.length = 0;
      const ran = await run(tool, { calls: [{ tool: "fennec_list_deals" }], dealId: "d1" });
      expect(ran.isError).toBe(true);
      expect(ran.content[0]!.text).toContain("foxden schedule add");
      expect(sent).toEqual([]);
    }
    expect((await run("codefox_batch", {})).content[0]!.text).toMatch(/^codefox_batch is gone\. Run several calls as one foxden_shell script/);
    const old = { id: "sch_2", tool: "foxden_batch", label: null, schedule: "every 60 minutes", status: "active", lastOutcome: "failed", lastErrorCode: "tool_error" } as never;
    expect((await shell("foxden schedule", { schedules: { ...schedules, list: async () => [old] } })).text).toMatch(/last run failed \(tool_error\)\. foxden_batch is gone\..*cancel this one/);
  });

  it("a name that went answers with what to use instead", async () => {
    for (const name of ["foxden_batch", "codefox_schedule", "foxden_read_file"]) {
      const res = (await handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }, person())) as { result: { isError: boolean; content: Array<{ text: string }> } };
      expect(res.result.isError).toBe(true);
      expect(res.result.content[0]!.text).toMatch(/is gone\. .*foxden_shell/);
    }
  });
});

