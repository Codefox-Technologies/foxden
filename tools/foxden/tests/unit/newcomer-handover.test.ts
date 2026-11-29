// What a newcomer read at the end of `foxden init`, and what stopped them, on fresh boxes
// (FL-44, FL-45, FL-55): each line here was wrong, missing or impossible to follow.
import { describe, expect, test } from "bun:test";
import { refuseSizingMessage } from "../../src/commands/init/apply.ts";
import { gatherHandover, renderHandover } from "../../src/commands/init/handover.ts";
import { parseEnvFile } from "../../src/commands/init/steps.ts";
import { assessSelection } from "../../src/sizing/engine.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { plainLines as plain } from "../support/ansi.ts";

const caps = resolveCapabilities({ argv: [], env: { NO_COLOR: "1" }, isTTY: true });
const box = (diskGb: number) => ({ vcpu: 16, ramGb: 32, freeDiskGb: diskGb });

describe("the too-small refusal names products the way people type them", () => {
  test("it never offers Admin alone, and says `admin`-free words for what fits", () => {
    const fennecFits = assessSelection([loadManifest("fennec"), loadManifest("communications"), loadManifest("management")], box(70));
    const text = refuseSizingMessage(fennecFits, box(70));
    expect(text).not.toContain("management");
    if (fennecFits.products.some((p) => p.id === "fennec" && p.verdict !== "refuse")) expect(text).toContain("--products fennec");
  });

  test("with only Admin left that fits, the advice is the box, not `--products management`", () => {
    const sizing = assessSelection([loadManifest("management"), loadManifest("communications")], box(52));
    expect(sizing.products.find((p) => p.id === "communications")?.verdict).toBe("refuse");
    const text = refuseSizingMessage(sizing, box(52));
    expect(text).not.toContain("--products management");
    expect(text).toContain("→ resize the box and run this again");
  });
});

describe("the hand-over", () => {
  const product = (id: string, name: string, url: string) => ({
    id, name, url, installDir: `/opt/${id}`, generatedKeys: [], backupPassphraseFile: `/etc/foxden/${id}-backup.pass`,
  });
  const offline = (async () => ({ ok: true }) as Response) as unknown as typeof fetch;
  const render = async (extra: Record<string, unknown> = {}) => {
    const handover = await gatherHandover({
      products: [product("management", "Admin", "https://admin.example.com"), product("communications", "Culpeo", "https://agent.example.com"), product("fennec", "Fennec", "https://crm.example.com")],
      fs: new FakeFs(),
      fetchImpl: offline,
      elapsedMs: 1,
    });
    return plain(renderHandover(caps, Object.assign(handover, extra), "box"));
  };

  test("the backup check works on a fresh box: one backup first, then the proof", async () => {
    expect(await render()).toContain("prove one restores: foxden backup --now, then foxden backup --verify");
  });

  test("Claude is connected where it runs, with Admin's address named", async () => {
    const text = await render();
    expect(text).toContain("foxden mcp install --origin https://admin.example.com --client claude-code");
    expect(text).not.toContain("run on the box");
  });

  test("products added beside an Admin that was already there are given out in People", async () => {
    const text = await render({ joinedLater: ["Fennec"] });
    expect(text).toContain("Fennec joined an Admin installed before them");
    expect(text).toContain("Give Owners every product");
    expect(text).toContain("https://admin.example.com/people");
    expect(await render({ joinedLater: [] })).not.toContain("Give Owners every product");
  });

  test("on a private CA it says where the apps' trust of the root is kept, whatever the probe saw", async () => {
    const text = await render({ tlsMode: "internal" });
    expect(text).toContain("The apps trust that root certificate: each app's compose.override.yaml mounts /etc/foxden/internal-root.crt");
    expect(await render({ tlsMode: "public" })).not.toContain("trust that root certificate");
  });

  test("email set at install names the address it sends as, and no internal tool's key is listed to keep safe", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/fennec/.env", "RESEND_API_KEY=re_x\nEMAIL_FROM=Acme <hello@acme.example>\n", 0o600);
    const handover = await gatherHandover({
      products: [
        { ...product("management", "Admin", "https://admin.example.com"), generatedKeys: ["AUTH_SECRET", "FEED_SECRET_FENNEC", "FEED_SECRET_PULSE"] },
        product("fennec", "Fennec", "https://crm.example.com"),
      ],
      fs,
      fetchImpl: offline,
      elapsedMs: 1,
    });
    handover.settings = { on: ["Email"], off: [] };
    const text = plain(renderHandover(caps, handover, "box"));
    expect(text).toContain("Set: Email, sent as Acme <hello@acme.example>");
    expect(text).toContain("AUTH_SECRET, FEED_SECRET_FENNEC");
    expect(text).not.toMatch(/pulse/i);
  });
});

test("AI wired through Admin is not called set: the vendor key is Admin's, and the line says where it goes", async () => {
  const { gatherHandover: gather, renderHandover: render } = await import("../../src/commands/init/handover.ts");
  const handover = await gather({ products: [], fs: new FakeFs(), fetchImpl: (async () => ({ ok: true })) as unknown as typeof fetch, elapsedMs: 1, probe: false });
  handover.settings = { on: ["AI", "Google"], off: [] };
  const text = plain(render(caps, handover, "box"));
  expect(text).toContain("Set: Google");
  expect(text).not.toContain("Set: AI");
  expect(text).toContain("AI: connected through Admin");
  expect(text).toContain("vendor key is added under AI providers on Admin's AI page");
});

test("--env-file takes FOXDEN_TLS_MODE like the flag", () => {
  expect(parseEnvFile("FOXDEN_TLS_MODE=internal\n", "install.env").FOXDEN_TLS_MODE).toBe("internal");
});

test("a rerun's review does not claim fresh secrets beside \"existing secrets preserved\"", async () => {
  const { renderReview } = await import("../../src/commands/init/apply.ts");
  const { captureConsole } = await import("../support/capture.ts");
  const step = { id: "management:env-seed", title: "Update .env (existing secrets preserved)", mutating: true, preview: [] };
  const cap = captureConsole();
  try {
    renderReview(caps, [step] as never, "/opt/codefox-auth", [], undefined, undefined, "this binary", false);
  } finally {
    cap.restore();
  }
  const text = [...cap.out, ...cap.err].join("\n");
  expect(text).toContain("Secrets: none new; every secret already in .env is kept");
  expect(text).not.toContain("Secrets this run generates");
});

// Launch test: Corsac installed alone was sent to Admin's Server › Connections for Email and AI, and told
// to connect Claude with "--origin <your Admin address>", on a server with no Admin.
describe("a product installed without Admin", () => {
  const alone = async (ids: Array<[string, string]>) => {
    const handover = await gatherHandover({
      products: ids.map(([id, name]) => ({ id, name, url: `https://${id}.example.com`, installDir: `/opt/${id}`, generatedKeys: [], backupPassphraseFile: `/p/${id}` })),
      fs: new FakeFs(),
      fetchImpl: (async () => ({ ok: true })) as unknown as typeof fetch,
      elapsedMs: 1,
    });
    handover.settings = { on: [], off: [{ id: "ai", label: "AI", fix: "on Admin's AI page" }, { id: "email", label: "Email", fix: "on Admin's Server › Connections" }] };
    for (const p of handover.products) p.mailOff = true;
    return plain(renderHandover(caps, handover, "box"));
  };

  test("names what exists on the server, and no Admin page or address", async () => {
    const text = await alone([["corsac", "Corsac"]]);
    expect(text).toContain("Optional, off: Email   foxden email set");
    expect(text).toContain("Optional, off: AI   AI runs only through Foxden Admin's gateway, which is not on this server");
    expect(text).toContain("Connect Claude: agents connect through Foxden Admin's gateway, which is not on this server");
    expect(text).not.toMatch(/Admin's AI page|Server › Connections|<your Admin address>|--origin/);
  });

  test("each product's mail line says what that product mails", async () => {
    expect(await alone([["corsac", "Corsac"]])).toContain("signing requests and invitations are shared as links instead");
    const pampas = await alone([["pampas", "Pampas"]]);
    expect(pampas).toContain("form invitations, reminders and response receipts are shared as links instead");
    expect(pampas).not.toContain("signing requests");
  });
});

describe("a product that rolls only by hand (Cape)", () => {
  test("init never switches its automatic updates on, which could not arm for it", async () => {
    const { startsAutoUpdating } = await import("../../src/commands/init/plan.ts");
    expect(loadManifest("cape").updater?.manualOnly).toBe(true);
    expect(startsAutoUpdating(loadManifest("cape"))).toBe(false);
    expect(startsAutoUpdating(loadManifest("communications"))).toBe(true);
  });

  test("the hand-over says it updates when you run foxden update, and offers it no automatic switch", async () => {
    const handover = await gatherHandover({
      products: [{ id: "cape", name: "Cape", url: "https://calls.example.com", installDir: "/opt/cape", generatedKeys: [], backupPassphraseFile: "/p" }],
      fs: new FakeFs(),
      fetchImpl: (async () => ({ ok: true })) as unknown as typeof fetch,
      elapsedMs: 1,
    });
    const text = plain(renderHandover(caps, handover, "box"));
    expect(text).toContain("Cape only when you run foxden update");
    expect(text).not.toContain("foxden update --auto on");
  });
});
