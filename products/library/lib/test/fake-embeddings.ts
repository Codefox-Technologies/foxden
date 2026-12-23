/**
 * A text's vector counts its words, so two texts are alike by the words they share; `synonyms` folds words
 * together, which is how a page is found by meaning that keywords miss. It can answer in fewer dimensions
 * than Library stores, to prove the padding.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { AiError, toStoredLength, type LibraryEmbedder } from "@/lib/ai/embedder";

const FAKE_EMBED_MODEL = "fake-embed-1";
/** The fake answers in fewer dimensions than Library stores, so every test also proves the padding. */
const FAKE_DIMS = 384;

/** Words that mean the same to the fake model, and the fixtures' own: a car is an automobile, a bill an invoice. */
const FAKE_SYNONYMS: Record<string, string> = { automobile: "car", automobiles: "car", cars: "car", vehicle: "car", invoice: "bill", invoices: "bill", bills: "bill" };

function fakeVector(text: string, synonyms: Record<string, string> = FAKE_SYNONYMS, dims = FAKE_DIMS): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    const word = synonyms[raw] ?? raw;
    v[createHash("sha256").update(word).digest().readUInt32BE(0) % dims] += 1;
  }
  return v;
}

export interface FakeEmbedder extends LibraryEmbedder {
  calls: Array<{ texts: string[]; inputType: string }>;
  failWith: AiError | null;
  answerAs: string;
}

/** `model` null is the real embedder's case: the box names none, and the answer says which. */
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

/** It checks only that Library is the caller, not the signature. */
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

export const fakeEmbeddingEnv = (url: string) => ({
  CODEFOX_AUTH_ORIGIN: url,
  CODEFOX_AUTH_FEED_SECRET: "fake-embed-feed-secret-of-at-least-32-characters",
});
