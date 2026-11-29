// What the wizard says, as a fresh Debian 12 server showed it (the launch test): internal names in the
// step bar, setting keys in a refusal, a plan that claimed "flags/env only" after asking questions, a dev build that
// claimed a signature, a registry user in clear, and a DNS quit that `--resume` forgot.
import { describe, expect, test } from "bun:test";
import { answersFrom } from "../../src/commands/init/apply.ts";
import { dnsGate, RESUME_AFTER_DNS } from "../../src/commands/init/dns-gate.ts";
import { stackSourceLabel } from "../../src/commands/init/plan.ts";
import { prerequisiteRows } from "../../src/commands/init/prerequisites.ts";
import { defaultedLine, questionLabel, STEPS, validateEmail } from "../../src/commands/init/steps.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { catalogRows } from "../../src/commands/init/select-products.ts";

const step = (id: string) => STEPS.find((s) => s.id === id)!;

describe("the wizard's words", () => {
  test("the step bar says what the step asks, never its id", () => {
    expect(questionLabel(step("adminEmail"))).toBe("Your email");
    expect(questionLabel(step("orgName"))).toBe("Organisation name");
    expect(questionLabel(step("domain"))).not.toContain("e.g.");
  });

  test("a free-mail address is refused in words, with no setting key", () => {
    const said = validateEmail("someone@gmail.com")!;
    expect(said).toContain("anyone with an address at gmail.com would be allowed to sign in");
    expect(said).not.toMatch(/BOOTSTRAP_ADMIN_EMAIL|SIGNIN_ALLOWED_DOMAINS|ALLOWED_EMAIL_DOMAINS/);
  });

  test("a suite's web address row offers no free address", () => {
    const rows = prerequisiteRows([loadManifest("fennec"), loadManifest("management")], true);
    expect(rows.join("\n")).not.toContain("free one");
  });

  test("the review says where the answers came from", () => {
    expect(answersFrom({ domain: "prompt", adminEmail: "prompt", registryUsername: "env" }, undefined)).toBe("your answers above, environment variables");
    expect(answersFrom({ domain: "flag" }, "foxden.yaml")).toBe("flags, the config file foxden.yaml");
    expect(answersFrom({}, undefined)).toBe("defaults only");
  });

  test("only a release claims a signature", () => {
    expect(stackSourceLabel("foxden-v0.2.0")).toBe("this signed foxden binary (foxden-v0.2.0); nothing is downloaded");
    expect(stackSourceLabel(undefined)).toBe("this foxden binary (a local build, not a signed release); nothing is downloaded");
    expect(stackSourceLabel("wizfix1")).not.toContain("signed foxden");
  });

  test("a re-run that kept the registry login does not print its user", () => {
    const line = defaultedLine([{ step: { ...step("registryUsername"), plainName: "registry login from /opt/corsac/.env" }, value: "someone-at-ghcr" }]);
    expect(line).toContain("registry login from /opt/corsac/.env ••••••••");
    expect(line).not.toContain("someone-at-ghcr");
  });
});

describe("quitting at the DNS check keeps the answers for --resume", () => {
  const gate = (answers: unknown[]) => {
    const said: string[] = [];
    let kept = 0;
    const ask = scriptedAsk(answers);
    const run = dnsGate(
      {
        names: (d) => [d],
        interfaceAddrs: () => ["203.0.113.9"],
        reachedBy: "203.0.113.9",
        publicIp: async () => "203.0.113.9",
        probe: async () => [],
        ask,
        say: (t) => void said.push(t),
        climb: () => ({ start() {}, done() {}, fail() {}, update() {}, progress() {}, skip() {}, stop() {} }) as never,
        sleep: async () => {},
        onNotReady: async () => void (kept += 1),
      },
      "nowhere.example.com",
    );
    return { run, said, kept: () => kept };
  };

  test("the answers are kept before the question, and quitting says how to come back", async () => {
    const g = gate(["quit"]);
    expect(await g.run).toBe("quit");
    expect(g.kept()).toBe(1);
    expect(g.said.join("\n")).toContain(RESUME_AFTER_DNS);
    expect(RESUME_AFTER_DNS).toContain("foxden init --resume");
  });

  test("the product picker hints say what a product is for, never its id; the wizard says Foxden Admin", () => {
    const rows = catalogRows({ vcpu: 16, ramGb: 64, freeDiskGb: 500 });
    for (const r of rows) expect(r.hint).not.toBe(r.id);
    expect(rows.find((r) => r.id === "recall")!.hint).toBe("Meetings and notes");
    expect(rows.find((r) => r.id === "communications")!.hint).not.toContain("communications");
    const words = JSON.stringify(STEPS.map((s) => ({ title: s.title, choices: s.choices })));
    expect(words).toContain("Foxden Admin");
    expect(words).not.toContain("Codefox Admin");
  });
});
