import { z } from "zod/v3";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { OTP_CODE_LENGTH } from "@/lib/otp";
import { signedInEmail } from "./account";
import {
  acceptConsent,
  acknowledgeCeremony,
  adoptSavedSignature,
  adoptSignature,
  approveCeremony,
  completeCeremony,
  declineCeremony,
  delegateCeremony,
  recordViewed,
  submitAccessCode,
  submitOtp,
} from "./actions";
import { NotFoundError } from "./errors";
import { CEREMONY_COOKIE, ceremonyCookie, extractMeta, MAX_SIGNATURE_BASE64_CHARS, parseBody, readCookie, toResponse } from "./http";

/** The last word of `POST /api/sign/[token]/<action>`. The token says who they are. */
type Action = (req: Request, token: string) => Promise<unknown>;

const adoptBody = z.object({
  // "saved" is not an adoption mode: it applies the mark this mailbox kept, whose own mode is on the row.
  mode: z.enum(["type", "draw", "upload", "saved"]),
  remember: z.boolean().optional(),
  typedName: z.string().optional(),
  pngBase64: z.string().max(MAX_SIGNATURE_BASE64_CHARS, "Signature image is larger than 200 KB").optional(),
});

const ACTIONS: Record<string, Action> = {
  acknowledge: (req, token) => acknowledgeCeremony(db, token, extractMeta(req)),
  approve: (req, token) => approveCeremony(db, token, extractMeta(req)),
  complete: (req, token) => completeCeremony(db, token, extractMeta(req)),
  consent: (req, token) => acceptConsent(db, token, extractMeta(req)),
  decline: async (req, token) => {
    const { reason } = await parseBody(req, z.object({ reason: z.string() }));
    await declineCeremony(db, token, { reason }, extractMeta(req));
  },
  delegate: async (req, token) => {
    const body = await parseBody(req, z.object({ name: z.string(), email: z.string(), reason: z.string() }));
    await delegateCeremony(db, token, body, extractMeta(req));
  },
  adopt: async (req, token) => {
    const body = await parseBody(req, adoptBody);
    const meta = { ...extractMeta(req), accountEmail: await signedInEmail() };
    if (body.mode === "saved") return adoptSavedSignature(db, token, meta);
    const png = body.pngBase64 ? Buffer.from(body.pngBase64, "base64") : undefined;
    return adoptSignature(db, token, { mode: body.mode, typedName: body.typedName, png, remember: body.remember }, meta);
  },
  /** Sent with sendBeacon, whose body arrives as text/plain, so it is never read. */
  viewed: (req, token) => recordViewed(db, token, extractMeta(req)),
};

/** An action that returns nothing answers `{ ok: true }`. */
export async function signingAction(req: Request, token: string, action: string): Promise<Response> {
  try {
    if (!Object.hasOwn(ACTIONS, action)) throw new NotFoundError("Not found");
    return Response.json((await ACTIONS[action](req, token)) ?? { ok: true });
  } catch (e) {
    return toResponse(e);
  }
}

// Picks the third-party cookie flavour (ceremonyCookie). Asking for it grants nothing.
const embedded = z.boolean().optional();

const PROOFS = {
  /** Its length is checked in the service, so a wrong-length guess counts as a failed attempt. */
  "access-code": { body: z.object({ code: z.string().max(256), embedded }), submit: submitAccessCode },
  otp: {
    body: z.object({ code: z.string().regex(new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`), `The code is ${OTP_CODE_LENGTH} digits`), embedded }),
    submit: submitOtp,
  },
};

/**
 * The proof binds to this browser's ceremony cookie (reused, or minted), so a forwarded link cannot inherit
 * it.
 */
export async function proveWithCode(req: Request, token: string, proof: keyof typeof PROOFS): Promise<Response> {
  try {
    const { body, submit } = PROOFS[proof];
    const input = await parseBody(req, body);
    const existing = readCookie(req, CEREMONY_COOKIE);
    const session = existing ?? `cer_${newToken()}`;
    const result = await submit(db, token, input.code, session);
    const res = Response.json(result);
    if (result.verified && !existing) {
      res.headers.set("set-cookie", ceremonyCookie(session, { secure: env().BASE_URL.startsWith("https"), embedded: input.embedded === true }));
    }
    return res;
  } catch (e) {
    return toResponse(e);
  }
}
