import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { EventEmitter } from "node:events";
import type { ClientRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOCUMENT_MAX_BYTES,
  OutboundBlockedError,
  pinnedGet,
  type LookupFn,
} from "./outbound";

const fake = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock("@/lib/config/env", () => ({ env: () => fake }));

const localLookup: LookupFn = async () => [{ address: "127.0.0.1", family: 4 }];

describe("pinnedGet", () => {
  let servers: Server[] = [];

  function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
    return new Promise((resolve) => {
      const server = createServer(handler);
      servers.push(server);
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    });
  }

  beforeEach(() => {
    for (const key of Object.keys(fake)) delete fake[key];
  });

  afterEach(async () => {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    })));
    servers = [];
  });

  it("refuses a private address before opening a request", async () => {
    await expect(pinnedGet({ url: "http://127.0.0.1/document" })).rejects.toThrow(
      OutboundBlockedError,
    );
  });

  it("dials the vetted IP while preserving the hostname in Host", async () => {
    fake.OUTBOUND_ALLOW_PRIVATE = "1";
    let seenHost: string | undefined;
    const port = await serve((req, res) => {
      seenHost = req.headers.host;
      res.end("document");
    });

    const response = await pinnedGet({
      url: `http://documents.example:${port}/brief?version=2`,
      lookup: localLookup,
    });

    expect(response.status).toBe(200);
    expect(response.body.toString("utf8")).toBe("document");
    expect(seenHost).toBe(`documents.example:${port}`);
  });

  it("refuses a redirect instead of following it", async () => {
    fake.OUTBOUND_ALLOW_PRIVATE = "1";
    let requests = 0;
    const port = await serve((_req, res) => {
      requests += 1;
      res.writeHead(302, { location: "http://127.0.0.1:1/private" });
      res.end();
    });

    await expect(pinnedGet({
      url: `http://documents.example:${port}/brief`,
      lookup: localLookup,
    })).rejects.toThrow(OutboundBlockedError);
    expect(requests).toBe(1);
  });

  it("caps the response at exactly DOCUMENT_MAX_BYTES and closes early", async () => {
    fake.OUTBOUND_ALLOW_PRIVATE = "1";
    let closed = false;
    const port = await serve((_req, res) => {
      res.on("close", () => { closed = true; });
      res.writeHead(200);
      res.write(Buffer.alloc(DOCUMENT_MAX_BYTES + 1024, 0x61));
    });

    const response = await pinnedGet({
      url: `http://documents.example:${port}/large`,
      lookup: localLookup,
    });
    expect(response.body).toHaveLength(DOCUMENT_MAX_BYTES);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("uses the vetted IP for HTTPS while preserving hostname Host and SNI", async () => {
    fake.OUTBOUND_ALLOW_PRIVATE = "1";
    const request = vi.fn((options: Record<string, unknown>, callback: (res: IncomingMessage) => void) => {
      const req = new EventEmitter() as ClientRequest;
      req.end = vi.fn(() => {
        const response = new PassThrough();
        Object.assign(response, { statusCode: 200, headers: {} });
        callback(response as unknown as IncomingMessage);
        response.end("secure document");
        return req;
      });
      req.destroy = vi.fn((error?: Error) => {
        if (error) req.emit("error", error);
        return req;
      });
      return req;
    });
    vi.resetModules();
    vi.doMock("node:https", () => ({ request }));

    try {
      const isolated = await import("./outbound");
      const response = await isolated.pinnedGet({
        url: "https://documents.example/brief",
        lookup: async () => [{ address: "203.0.113.25", family: 4 }],
      });

      expect(response.body.toString("utf8")).toBe("secure document");
      expect(request).toHaveBeenCalledWith(expect.objectContaining({
        host: "203.0.113.25",
        headers: { host: "documents.example" },
        servername: "documents.example",
      }), expect.any(Function));
    } finally {
      vi.doUnmock("node:https");
    }
  });
});
