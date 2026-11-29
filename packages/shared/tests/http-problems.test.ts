import { describe, expect, it } from "vitest";
import { z } from "zod/v3";
import { problem, zodProblem } from "../src/http/problems.ts";

describe("problem", () => {
  it("renders an RFC 9457 problem response", async () => {
    const res = problem(404, "Not found");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({ type: "about:blank", title: "Not found", status: 404 });
  });

  it("carries extra headers, and never lets them displace the content type", async () => {
    const res = problem(401, "Unauthorized", undefined, {
      "www-authenticate": 'Bearer realm="api"',
      "content-type": "text/plain",
    });
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="api"');
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });
});

describe("zodProblem", () => {
  it("422 with field paths in detail", async () => {
    const parsed = z.object({ label: z.string() }).safeParse({});
    if (parsed.success) throw new Error("expected a failed parse");
    const res = zodProblem(parsed.error);
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const body = (await res.json()) as { status: number; detail?: string };
    expect(body.status).toBe(422);
    expect(body.detail).toContain("label");
  });
});
