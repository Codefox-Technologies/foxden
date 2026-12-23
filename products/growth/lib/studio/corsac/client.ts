/**
 * Corsac's `/api/v1`, as the studio reaches it for a customer's signed release: with the key of Corsac's Foxden Growth
 * agent (`CORSAC_API_KEY`, the `growth->corsac` link's `csk_` key), never a person's. That key reaches the templates the
 * organisation shares in Corsac and the documents it made itself, nothing else.
 *
 * The client is the suite's (`@codefox/shared/contracts/corsac-api.ts`): every call Growth makes is one row of its
 * `CORSAC_CALLS`, each a route Corsac serves (products/corsac/app/api/v1). What is
 * Growth's own is here: the connection its environment names, and the practice Corsac (`./practice.ts`), which answers
 * in this process and is never asked about a real document, nor a real Corsac about one of its own.
 */
import { originFor } from "@codefox/shared/apps/registry.ts";
import { corsacClient, CorsacError, type CorsacAsk, type CorsacConnection as Linked, type CorsacDocument, type CorsacInstantiate } from "@codefox/shared/contracts/corsac-api.ts";
import { env, type Env } from "@/lib/config/env";
import { isPracticeCorsacId, practiceCorsacDir, practiceCorsacFetch, PRACTICE_CORSAC_ORIGIN, PRACTICE_CORSAC_WORDS } from "./practice";

export { CorsacError, type CorsacDocument };

export interface CorsacConnection extends Linked {
  /** The practice Corsac's folder (`./practice.ts`), answered in this process; absent for a real Corsac. */
  practice?: string;
}

/**
 * The connection the link set up (Corsac's origin and Growth's key for it), the practice Corsac's while `CORSAC_FAKE_DIR`
 * is set, or null: then nothing of Corsac shows.
 */
export function corsacConnection(e: Pick<Env, "CORSAC_API_KEY" | "CORSAC_FAKE_DIR"> = env(), raw: Record<string, string | undefined> = process.env): CorsacConnection | null {
  const dir = practiceCorsacDir(e);
  if (dir) return { origin: PRACTICE_CORSAC_ORIGIN, apiKey: "practice-corsac-signs-nothing-that-leaves", practice: dir };
  const origin = originFor("corsac", raw);
  if (!origin || !e.CORSAC_API_KEY) return null;
  return { origin: origin.replace(/\/+$/, ""), apiKey: e.CORSAC_API_KEY };
}

const api = corsacClient("growth");

/** The practice Corsac answers through its own fetch; a real one through the caller's, or the network. */
const through = (conn: CorsacConnection, a: CorsacAsk): CorsacAsk => (conn.practice ? { ...a, fetchImpl: practiceCorsacFetch(conn.practice) } : a);

/** A practice id is never asked of a real Corsac, nor a real one of the practice Corsac: unanswered, so nothing moves. */
function about(conn: CorsacConnection, id: string, a: CorsacAsk): CorsacAsk {
  if (id && isPracticeCorsacId(id) !== Boolean(conn.practice)) throw new CorsacError(0, PRACTICE_CORSAC_WORDS.crossTitle, conn.practice ? PRACTICE_CORSAC_WORDS.crossOn : PRACTICE_CORSAC_WORDS.crossOff);
  return through(conn, a);
}

/** The templates the key may see (the ones the organisation shares), test ones included, at most 200. */
export async function listTemplates(conn: CorsacConnection, a: CorsacAsk = {}): Promise<CorsacDocument[]> {
  const out: CorsacDocument[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: CorsacDocument[]; nextCursor: string | null } = await api.templatePage(conn, cursor, through(conn, a));
    out.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor && out.length < 200);
  return out;
}

/** A template with its roles and fields. */
export const getTemplate = async (conn: CorsacConnection, id: string, a: CorsacAsk = {}): Promise<CorsacDocument> => api.getTemplate(conn, id, about(conn, id, a));

export type Instantiate = CorsacInstantiate & { source?: { app: "growth"; kind: "testimonial"; id: string } };

/** A draft made from a template, its role bound and its fields prefilled; the draft is the key's own. */
export const instantiate = async (conn: CorsacConnection, templateId: string, body: Instantiate, a: CorsacAsk = {}): Promise<CorsacDocument> =>
  api.instantiate(conn, templateId, body, about(conn, templateId, a));

/** Sends a draft: Corsac mails the signer their link. */
export const send = async (conn: CorsacConnection, documentId: string, a: CorsacAsk = {}): Promise<CorsacDocument> =>
  api.send(conn, documentId, { signersMayDelegate: false }, about(conn, documentId, a));

/** A document the key made, with its recipients. Another's answers 404. */
export const getDocument = async (conn: CorsacConnection, documentId: string, a: CorsacAsk = {}): Promise<CorsacDocument> => api.getDocument(conn, documentId, about(conn, documentId, a));

/** Voids a draft or a document out for signature; Corsac tells its signer. */
export const voidDocument = async (conn: CorsacConnection, documentId: string, reason: string, a: CorsacAsk = {}): Promise<void> =>
  api.voidDocument(conn, documentId, reason, about(conn, documentId, a));

/** Deletes a draft the key made (one never sent). */
export const deleteDraft = async (conn: CorsacConnection, documentId: string, a: CorsacAsk = {}): Promise<void> => api.deleteDraft(conn, documentId, about(conn, documentId, a));
