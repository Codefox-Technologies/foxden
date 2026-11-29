import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { SHAPE_HINT, shapeProblem, shapeRefusal, type ValueShape } from "../../src/env/shape.ts";
import { editorWords } from "../../src/adapters/editor.ts";

describe("env/shape — a value the product will refuse is refused at the write", () => {
  test("sha40-or-latest: the updater's own gate, applied where the value lands", () => {
    // update.ts's TAG_PATTERN. `TAG=not a sha at all` used to be accepted here
    // and discovered at the next `restart`, from a pull failure, having already
    // overwritten the tag that was working.
    expect(shapeProblem("sha40-or-latest", "a".repeat(40))).toBeNull();
    expect(shapeProblem("sha40-or-latest", "latest")).toBeNull();
    expect(shapeProblem("sha40-or-latest", "not a sha at all")).toBe("it is not a commit sha");
    expect(shapeProblem("sha40-or-latest", "v1.2.3")).toBe("it is not a commit sha");
    expect(shapeProblem("sha40-or-latest", "A".repeat(40))).not.toBeNull(); // hex is lowercase
    expect(shapeProblem("sha40-or-latest", "LATEST")).not.toBeNull();
    // The near miss: a sha truncated to a short ref, named as such.
    expect(shapeProblem("sha40-or-latest", "a".repeat(7))).toBe("it is 7 hex characters, not 40");
    expect(shapeProblem("sha40-or-latest", "a".repeat(39))).toBe("it is 39 hex characters, not 40");
  });

  test("twilio-region: Cape's CAPE_TWILIO_REGION, Twilio's processing regions only", () => {
    for (const region of ["us1", "ie1", "au1"]) expect(shapeProblem("twilio-region", region)).toBeNull();
    // de1 and jp1 process in US1 (Twilio's legacy regions); an edge is not a region; Cape's schema is lower case.
    for (const region of ["de1", "jp1", "dublin", "IE1"]) expect(shapeProblem("twilio-region", region)).toBe("it is not us1, ie1 or au1");
    expect(shapeRefusal("CAPE_TWILIO_REGION", "twilio-region", "de1")).toContain("`us1`, `ie1` or `au1`");
  });

  test("domain: a bare host, because every peer origin is built by prefixing it", () => {
    expect(shapeProblem("domain", "codefox.ai")).toBeNull();
    expect(shapeProblem("domain", "crm.example.co.uk")).toBeNull();
    // `https://crm.` + `https://codefox.ai` is the failure this stops.
    expect(shapeProblem("domain", "https://codefox.ai")).toBe("it carries a scheme");
    expect(shapeProblem("domain", "codefox.ai/app")).toBe("it carries a path");
    expect(shapeProblem("domain", "codefox.ai:8443")).toBe("it carries a port");
    expect(shapeProblem("domain", "localhost")).toBe("it is a single label, not a domain");
    expect(shapeProblem("domain", "not a host.com")).toBe("it is not a hostname");
    expect(shapeProblem("domain", "-lead.example.com")).toBe("it is not a hostname");
  });

  test("https-url, email and port", () => {
    expect(shapeProblem("https-url", "https://crm.example.com")).toBeNull();
    expect(shapeProblem("https-url", "http://crm.example.com")).toBe("its scheme is http, not https");
    expect(shapeProblem("https-url", "crm.example.com")).toBe("it is not a URL");

    expect(shapeProblem("email", "ops@example.com")).toBeNull();
    expect(shapeProblem("email", "ops@localhost")).toBe("its domain is not a hostname");
    expect(shapeProblem("email", "ops")).toBe("it is not one local@domain pair");
    expect(shapeProblem("email", "a@b@c.com")).toBe("it is not one local@domain pair");
    expect(shapeProblem("email", "@example.com")).toBe("it is not one local@domain pair");

    expect(shapeProblem("port", "3010")).toBeNull();
    expect(shapeProblem("port", "0")).toBe("it is outside 1-65535");
    expect(shapeProblem("port", "70000")).toBe("it is outside 1-65535");
    expect(shapeProblem("port", "80a")).toBe("it is not a number");
  });

  test("a blank value is never a shape failure — that is `unset`'s question", () => {
    for (const shape of Object.keys(SHAPE_HINT) as ValueShape[]) {
      expect(shapeProblem(shape, "")).toBeNull();
      expect(shapeProblem(shape, "   ")).toBeNull();
    }
  });

  test("the refusal names the key and the expectation, and never the value", () => {
    // A shaped key can be a secret; echoing what was typed would put it on a
    // screen the operator may be sharing.
    const line = shapeRefusal("TAG", "sha40-or-latest", "s3cr3t-looking-value")!;
    expect(line).toContain("TAG wants");
    expect(line).toContain(SHAPE_HINT["sha40-or-latest"]);
    expect(line).not.toContain("s3cr3t-looking-value");
    expect(shapeRefusal("TAG", "sha40-or-latest", "latest")).toBeNull();
  });

  test("every shape has a hint, so no refusal can end without saying what it wanted", () => {
    for (const [shape, hint] of Object.entries(SHAPE_HINT)) {
      expect(hint.length).toBeGreaterThan(10);
      // `presence` never refuses: any value at all is ON (a kill switch fails
      // safe), so there is no refusal to carry the hint.
      if (shape === "presence") {
        expect(shapeRefusal("K", "presence", "  definitely not this")).toBeNull();
        continue;
      }
      expect(shapeRefusal("K", shape as ValueShape, "  definitely not this")).toContain(hint);
    }
  });
});

describe("adapters/editor — which editor, and how its words are read", () => {
  test("$VISUAL beats $EDITOR, and vi is the named floor", () => {
    expect(editorWords({ VISUAL: "nvim", EDITOR: "nano" })).toEqual({ words: ["nvim"], fromEnv: true });
    expect(editorWords({ EDITOR: "nano" })).toEqual({ words: ["nano"], fromEnv: true });
    // `fromEnv: false` is what makes the caller say "this is vi, :wq saves"
    // rather than dropping someone into a modal editor unannounced.
    expect(editorWords({})).toEqual({ words: ["vi"], fromEnv: false });
    expect(editorWords({ EDITOR: "   " })).toEqual({ words: ["vi"], fromEnv: false });
  });

  test("an editor with flags becomes WORDS, never a shell line", () => {
    expect(editorWords({ EDITOR: "code --wait" }).words).toEqual(["code", "--wait"]);
    // The point of splitting rather than shelling out: this is a bad editor
    // name, not a command line.
    expect(editorWords({ EDITOR: "x; rm -rf ~" }).words).toEqual(["x;", "rm", "-rf", "~"]);
  });
});

describe("env/shape — the updater's own numbers", () => {
  // `true`, `5GB` and a padded ` 1` are what motivated the two shapes:
  // entrypoint.sh reads a literal 1 only, and config.sh refuses a non-digit.
  test.each([
    ["flag01", ["0", "1"], ["true", "yes", "on", "01", "2", " 1"], "it is not 0 or 1"],
    ["whole-number", ["0", "20"], ["5GB", "-1", "1.5", "1e3"], "it is not a whole number"],
    // Fennec's env schema refuses anything else at boot, so `config set` does too.
    ["admin-or-fennec", ["admin", "fennec"], ["Admin", "codefox", "admin ", "true"], "it is neither admin nor fennec"],
  ] as const)("%s", (shape, good, bad, problem) => {
    for (const v of good) expect(shapeProblem(shape, v)).toBeNull();
    for (const v of bad) expect(shapeProblem(shape, v)).toBe(problem);
  });
});
