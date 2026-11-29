/**
 * A deterministic embedding model for hybrid search's tests and e2e (never used by the app, never a paid model): a
 * text's vector counts its words, each word in one of the stored dimensions by a hash of it, so two texts are alike by
 * the words they share. `synonyms` folds words together ("automobile" to "car"), which is how a test shows a page
 * found by meaning that keywords miss. It answers in fewer dimensions than Library stores when asked, to prove the
 * padding, and records every text it is sent.
 *
 * In process (`fakeEmbedder`, a `LibraryEmbedder`) for lib/ tests, and as a stand-in for Foxden Admin's gateway
 * (`fakeEmbeddingServer`, `POST /api/llm/embed`) for the MCP tests and e2e, which reach it as Admin
 * (`fakeEmbeddingEnv`): embeddings go only through Admin's gateway, so that is the one door a test can use.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { AiError, toStoredLength, type LibraryEmbedder } from "@/lib/ai/embedder";

export const FAKE_EMBED_MODEL = "fake-embed-1";
/** The fake answers in fewer dimensions than Library stores, so every test also proves the padding. */
export const FAKE_DIMS = 384;

/** Words that mean the same to the fake model, and the fixtures' own: a car is an automobile, a bill an invoice. */
export const FAKE_SYNONYMS: Record<string, string> = { automobile: "car", automobiles: "car", cars: "car", vehicle: "car", invoice: "bill", invoices: "bill", bills: "bill" };

export function fakeVector(text: string, synonyms: Record<string, string> = FAKE_SYNONYMS, dims = FAKE_DIMS): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    const word = synonyms[raw] ?? raw;
    v[createHash("sha256").update(word).digest().readUInt32BE(0) % dims] += 1;
  }
  return v;
}

export interface FakeEmbedder extends LibraryEmbedder {
  /** Every call: the texts, exactly as sent, and whether they were documents or a search. */
  calls: Array<{ texts: string[]; inputType: string }>;
  /** Make the next calls fail with this error, or answer as another model. */
  failWith: AiError | null;
  answerAs: string;
}

/**
 * The fake in process. `model` null is the real embedder's case (the box names none, and the answer says which); a
 * named one, the default, pins every answer's label so a test can compare stored vectors.
 */
export function fakeEmbedder(opts: { model?: string | null; dims?: number } = {}): FakeEmbedder {
  const me: FakeEmbedder = {
    mode: "gateway",
    configured: true,
    model: opts.model === undefined ? FAKE_EMBED_MODEL : opts.model,
    calls: [],
    failWith: null,
    answerAs: opts.model ?? FAKE_EMBED_MODEL,
    async embed(texts, inputType) {
      me.calls.push({ texts: [...texts], inputType });
      if (me.failWith) throw me.failWith;
      return { vectors: toStoredLength(texts.map((t) => fakeVector(t, FAKE_SYNONYMS, opts.dims))), model: me.model ?? me.answerAs };
    },
  };
  return me;
}

/**
 * The fake as Admin's gateway embed route on a port of its own, answering exactly as the fake in process does, as
 * `FAKE_EMBED_MODEL`. It checks only that Library is the caller, not the signature: the signing is the shared
 * backend's, tested there.
 */
export async function fakeEmbeddingServer(opts: { dims?: number } = {}): Promise<{ url: string; texts: string[]; close(): Promise<void> }> {
  const texts: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/api/llm/embed" || req.headers["x-codefox-app"] !== "library") {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { input: string[] };
      texts.push(...body.input);
      const vectors = body.input.map((t) => fakeVector(t, FAKE_SYNONYMS, opts.dims));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ vectors, model: FAKE_EMBED_MODEL, provider: "fake", usage: { inputTokens: body.input.length }, latencyMs: 1 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    texts,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The environment that points a box at the fake server as Foxden Admin (its origin and Library's feed secret). */
export const fakeEmbeddingEnv = (url: string) => ({
  CODEFOX_AUTH_ORIGIN: url,
  CODEFOX_AUTH_FEED_SECRET: "fake-embed-feed-secret-of-at-least-32-characters",
});
