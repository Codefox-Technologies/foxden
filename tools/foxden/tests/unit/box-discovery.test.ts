import { describe, expect, test } from "bun:test";
import { discoverBoxes, parseSshCommand } from "../../src/box-discovery.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

describe("parseSshCommand", () => {
  test("reads the user, port and key of an ssh line, glued or apart", () => {
    expect(parseSshCommand("sudo ssh -p2222 -i ~/.ssh/vps deploy@203.0.113.7")).toEqual({
      destination: "203.0.113.7", user: "deploy", port: 2222, identity: "~/.ssh/vps", jumped: false,
    });
    expect(parseSshCommand("ssh -o Port=2200 -l ops ssh://box.example.com")?.port).toBe(2200);
    expect(parseSshCommand("ssh -J bastion box.example.com")?.jumped).toBe(true);
  });

  test("is nothing for a line that is not an ssh to a box", () => {
    expect(parseSshCommand("git push")).toBeNull();
    expect(parseSshCommand("ssh -p 99999 box.example.com")).toBeNull();
    expect(parseSshCommand("ssh -v")).toBeNull();
  });
});

describe("discoverBoxes", () => {
  test("offers history's boxes newest first, one row per machine, with a key that still exists", async () => {
    const fs = new FakeFs();
    fs.seed("/home/u/.zsh_history", [
      ": 1700000000:0;ssh root@198.51.100.4",
      ": 1700000001:0;ssh git@github.com",
      ": 1700000002:0;ssh myalias",
      ": 1700000003:0;ssh -i ~/.ssh/vps -p 2222 deploy@203.0.113.7",
      ": 1700000004:0;ssh -i ~/.ssh/gone root@198.51.100.4",
    ].join("\n"));
    fs.seed("/home/u/.ssh/vps", "key", 0o600);
    const boxes = await discoverBoxes({ fs, env: { HOME: "/home/u" }, runner: new FakeRunner([]), offline: true });
    expect(boxes).toEqual([
      { spec: "root@198.51.100.4", address: "198.51.100.4", where: "you ssh'd here (~/.zsh_history)" },
      { spec: "deploy@203.0.113.7:2222", address: "203.0.113.7", identity: "/home/u/.ssh/vps", where: "you ssh'd here (~/.zsh_history)" },
    ]);
  });

  test("is no rows without a home or any history", async () => {
    const boxes = await discoverBoxes({ fs: new FakeFs(), env: {}, runner: new FakeRunner([]), offline: true });
    expect(boxes).toEqual([]);
  });
});
