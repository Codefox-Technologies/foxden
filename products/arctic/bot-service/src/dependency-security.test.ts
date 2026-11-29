import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import uri from "fast-uri";
import Router from "find-my-way";
import { describe, expect, it } from "vitest";

// Exercise the upstream failure modes against the installed dependency tree.
// These are local fixtures; no requests leave the test process.
describe("runtime dependency security regressions", () => {
  it("does not dispatch malformed public URLs into a private fallback", async () => {
    const app = Fastify();
    app.register(async (routes) => {
      routes.get("/ping", async () => "public");
    }, { prefix: "/public" });
    app.register(async (routes) => {
      routes.setNotFoundHandler({
        preHandler: async (_request: FastifyRequest, reply: FastifyReply) => { reply.code(401).send("refused"); },
      }, async () => "private fixture");
    }, { prefix: "/private" });
    try {
      for (const method of ["GET", "POST", "DELETE"] as const) {
        const response = await app.inject({ method, url: "/public/%c0" });
        expect(response.statusCode).toBe(400);
        expect(response.body).not.toContain("private fixture");
      }
      expect((await app.inject({ method: "GET", url: "/public/ping" })).body).toBe("public");
    } finally {
      await app.close();
    }
  });

  it("refuses a URI port that would replace the trusted authority", () => {
    expect(() => uri.serialize({ scheme: "https", host: "trusted.example", port: "443@attacker.example" }))
      .toThrow(/port/i);
    const valid = new URL(uri.serialize({ scheme: "https", host: "trusted.example", port: 8443 }));
    expect(valid.host).toBe("trusted.example:8443");
  });

  it("does not interpret inherited object keys as HTTP methods", () => {
    const router = Router();
    router.on("GET", "/", () => {});
    for (const method of ["constructor", "toString", "__proto__"]) {
      // HTTP/2 can supply arbitrary method tokens; the router must refuse them.
      expect(router.find(method as "GET", "/")).toBeNull();
    }
    expect(router.find("GET", "/")).not.toBeNull();
  });
});
