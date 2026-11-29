import { createCipheriv, randomBytes } from "node:crypto";
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { describe, expect, it } from "vitest";
import {
  openTranscriptText,
  PLAIN_KEY_ID,
  sealTranscriptText,
  targetKeyId,
  TranscriptKeyError,
  transcriptIndexTermSets,
  transcriptIndexTerms,
  transcriptWords,
} from "./transcript-crypto";

// Every function takes env explicitly, so nothing here touches process.env.
const A = { AUTH_SECRET: "alpha-0000000000000000000000000000000000" } as unknown as NodeJS.ProcessEnv;
const B = { AUTH_SECRET: "bravo-1111111111111111111111111111111111" } as unknown as NodeJS.ProcessEnv;
const B_WITH_A = { ...B, CALENDAR_TOKEN_KEY_PREVIOUS: A.AUTH_SECRET } as NodeJS.ProcessEnv;
const NONE = {} as NodeJS.ProcessEnv;
const WHERE = { meetingId: "m_1", segId: "s_1" };
const LINE = "The acquisition closes on Friday, don't tell anyone.";

describe("sealTranscriptText / openTranscriptText", () => {
  it("round-trips, and the stored form does not contain the words", () => {
    const sealed = sealTranscriptText(LINE, WHERE, A);
    expect(sealed.keyId).toBe(targetKeyId(A));
    expect(sealed.keyId).not.toBe(PLAIN_KEY_ID);
    expect(sealed.text).not.toContain("acquisition");
    expect(openTranscriptText(sealed.text, sealed.keyId, WHERE, A)).toBe(LINE);
  });

  it("uses a fresh IV per line, so the same words never seal the same way twice", () => {
    expect(sealTranscriptText(LINE, WHERE, A).text).not.toBe(sealTranscriptText(LINE, WHERE, A).text);
  });

  it("passes plaintext rows through: NULL (pre-encryption) and 'plain' (no key configured)", () => {
    expect(openTranscriptText(LINE, null, WHERE, A)).toBe(LINE);
    expect(openTranscriptText(LINE, PLAIN_KEY_ID, WHERE, A)).toBe(LINE);
    expect(openTranscriptText(LINE, null, WHERE, NONE)).toBe(LINE);
  });

  it("stores plaintext, marked 'plain', when no key is configured", () => {
    expect(sealTranscriptText(LINE, WHERE, NONE)).toEqual({ text: LINE, keyId: PLAIN_KEY_ID });
    expect(targetKeyId(NONE)).toBe(PLAIN_KEY_ID);
  });

  it("refuses with the wrong key rather than returning anything", () => {
    const sealed = sealTranscriptText(LINE, WHERE, A);
    expect(() => openTranscriptText(sealed.text, sealed.keyId, WHERE, B)).toThrow(TranscriptKeyError);
    expect(() => openTranscriptText(sealed.text, sealed.keyId, WHERE, NONE)).toThrow(TranscriptKeyError);
  });

  it("opens rows sealed with the previous key during a rotation", () => {
    const old = sealTranscriptText(LINE, WHERE, A);
    expect(openTranscriptText(old.text, old.keyId, WHERE, B_WITH_A)).toBe(LINE);
    expect(sealTranscriptText(LINE, WHERE, B_WITH_A).keyId).toBe(targetKeyId(B));
  });

  it("CALENDAR_TOKEN_KEY wins over AUTH_SECRET, as for calendar tokens", () => {
    const both = { ...A, CALENDAR_TOKEN_KEY: B.AUTH_SECRET } as NodeJS.ProcessEnv;
    expect(targetKeyId(both)).toBe(targetKeyId(B));
  });

  it("binds a sealed line to its row: moved to another segment, it fails authentication", () => {
    const sealed = sealTranscriptText(LINE, WHERE, A);
    expect(() =>
      openTranscriptText(sealed.text, sealed.keyId, { meetingId: "m_2", segId: "s_1" }, A),
    ).toThrow(TranscriptKeyError);
    expect(() =>
      openTranscriptText(sealed.text, sealed.keyId, { meetingId: "m_1", segId: "s_2" }, A),
    ).toThrow(TranscriptKeyError);
  });

  it("detects a tampered ciphertext", () => {
    const sealed = sealTranscriptText(LINE, WHERE, A);
    const [v, iv, tag, ct] = sealed.text.split(":");
    const bytes = Buffer.from(ct!, "base64");
    bytes[bytes.length - 1]! ^= 1;
    const flipped = [v, iv, tag, bytes.toString("base64")].join(":");
    expect(() => openTranscriptText(flipped, sealed.keyId, WHERE, A)).toThrow(TranscriptKeyError);
  });

  it("writes the shared secretbox's v1 form", () => {
    expect(sealTranscriptText(LINE, WHERE, A).text.startsWith("v1:")).toBe(true);
  });

  it("still opens a row sealed before the secretbox (base64url iv | tag | ciphertext, AAD = meeting + segment)", () => {
    const seal = createPurposeKeys<"transcript">({ secret: () => A.AUTH_SECRET!, servicePrefix: "codefox-arctic", keyVersion: 1 }).purposeKey("transcript");
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", seal, iv);
    c.setAAD(Buffer.from(`${WHERE.meetingId}\0${WHERE.segId}`, "utf8"));
    const ct = Buffer.concat([c.update(LINE, "utf8"), c.final()]);
    const old = Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
    expect(openTranscriptText(old, targetKeyId(A), WHERE, A)).toBe(LINE);
    expect(() => openTranscriptText(old, targetKeyId(A), { meetingId: "m_2", segId: "s_1" }, A)).toThrow(TranscriptKeyError);
  });
});

describe("blind index", () => {
  it("tokenises like unicode61 remove_diacritics: case-folded, accents gone", () => {
    expect(transcriptWords("Café RÉSUMÉ, don't")).toEqual(["cafe", "resume", "don", "t"]);
  });

  it("stores sorted, unique hashes that spell nothing", () => {
    const terms = transcriptIndexTerms("Friday friday FRIDAY acquisition", targetKeyId(A), A).split(" ");
    expect(terms).toHaveLength(2);
    expect([...terms].sort()).toEqual(terms);
    expect(terms.join(" ")).not.toMatch(/friday|acquisition/i);
    for (const t of terms) expect(t).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is keyed: the same word hashes differently under another key", () => {
    expect(transcriptIndexTerms("friday", targetKeyId(A), A)).not.toBe(
      transcriptIndexTerms("friday", targetKeyId(B), B),
    );
  });

  it("queries every key a row may be indexed under, and every word must match", () => {
    const sets = transcriptIndexTermSets("Friday acquisition", B_WITH_A)!;
    expect(sets).toHaveLength(3); // current, previous, unkeyed
    const underA = transcriptIndexTerms("friday acquisition", targetKeyId(A), A).split(" ");
    expect(sets.some((set) => set.length === underA.length && underA.every((t) => set.includes(t)))).toBe(true);
    const underB = transcriptIndexTerms("acquisition friday", targetKeyId(B), B).split(" ");
    expect(sets[0]).toEqual(underB);
    expect(transcriptIndexTermSets("  ,, ", A)).toBeNull();
  });

  it("refuses to index under a key that is not configured", () => {
    expect(() => transcriptIndexTerms("x", targetKeyId(A), B)).toThrow(TranscriptKeyError);
  });
});
