import { expect, test } from "bun:test";
import { buildMultiPlan, buildPlan } from "../../src/commands/init/plan.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { planInput, planOptions, BOX_FACTS } from "../support/plan-inputs.ts";
import { ANSWERS } from "../support/seed-ops.ts";

function dockerBox(keyAlreadyExists = false) {
  const fake = fakeCtx({ "/etc/os-release": "ID=ubuntu\nVERSION_CODENAME=noble\n" });
  let installed = false;
  let keyExists = keyAlreadyExists;
  const record = fake.ctx.mutate;
  fake.ctx.probe = async (argv) => ({
    code: argv[0] === "docker" && !installed ? 127 : 0,
    stdout: argv[0] === "dpkg" ? "amd64\n" : "",
    stderr: "",
  });
  fake.ctx.mutate = async (argv, opts) => {
    await record(argv, opts);
    if (argv[0] === "gpg") {
      if (keyExists && !(argv.includes("--batch") && argv.includes("--yes"))) {
        return { code: 2, stdout: "", stderr: "gpg: cannot open '/dev/tty': No such device or address" };
      }
      keyExists = true;
    }
    if (argv[0] === "apt-get" && argv.includes("docker-ce")) installed = true;
    return { code: 0, stdout: argv[0] === "curl" ? "docker-signing-key" : "", stderr: "" };
  };
  return fake;
}

test("fresh combined install sets up Docker once despite all products being planned before apply", async () => {
  const products = ["recall", "fennec", "management", "pampas", "corsac", "communications"];
  const plan = buildMultiPlan(products.map((id) => planInput(id, { dockerPresent: false })), ANSWERS, {
    box: { vcpu: 12, ramGb: 24, freeDiskGb: 480 },
  });
  const { ctx, mutations } = dockerBox();
  const outcomes = [];
  for (const product of plan.products) {
    outcomes.push(await product.plan.steps.find((step) => step.id.endsWith(":docker-install"))!.execute(ctx));
  }
  expect(outcomes.map((result) => result.changed)).toEqual([true, false, false, false, false, false]);
  expect(mutations.filter(({ argv }) => argv[0] === "gpg")).toHaveLength(1);
  expect(mutations.filter(({ argv }) => argv[0] === "apt-get" && argv.includes("docker-ce"))).toHaveLength(1);
});

test("retry after key creation but before Docker installation needs no terminal", async () => {
  const manifest = loadManifest("fennec");
  const plan = buildPlan(manifest, ANSWERS, { ...BOX_FACTS, dockerPresent: false }, planOptions(manifest));
  const { ctx, mutations } = dockerBox(true);
  expect((await plan.steps.find((step) => step.id === "docker-install")!.execute(ctx)).changed).toBe(true);
  expect(mutations.some(({ argv }) => argv[0] === "apt-get" && argv.includes("docker-ce"))).toBe(true);
});
