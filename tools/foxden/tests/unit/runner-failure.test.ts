/**
 * A file only root may open is a sentence with its fix, not a bug report (soft-launch test: `foxden
 * config` run as an ordinary user said "something went wrong that this command did not expect").
 */
import { describe, expect, test } from "bun:test";
import { explainRunnerError } from "../../src/commands/runner-failure.ts";

function fsError(code: string, path?: string): Error {
  return Object.assign(new Error(`${code}: permission denied, open '${path ?? ""}'`), { code, ...(path ? { path } : {}) });
}

describe("explainRunnerError", () => {
  test("a refused file names the file and says to run it as root", () => {
    const said = explainRunnerError("foxden config", fsError("EACCES", "/opt/codefox-crm/.env"));
    expect(said).toBe("foxden config: /opt/codefox-crm/.env can be opened only by root.\n  → run it again as root, with the same arguments: sudo foxden config …");
  });

  test("EPERM reads the same, and a refusal with no path still says what to do", () => {
    expect(explainRunnerError("foxden backup", fsError("EPERM"))).toContain("a file it needs can be opened only by root");
  });

  test("any other error is still unexpected", () => {
    expect(explainRunnerError("foxden config", new Error("boom"))).toBeNull();
    expect(explainRunnerError("foxden config", fsError("ENOENT", "/x"))).toBeNull();
  });
});
