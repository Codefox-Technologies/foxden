import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Voice } from "../voice";
import type { ReadMaterial } from "../material/types";
import { buildDraftPayload, type DraftPayload } from "../prompt";

/**
 * An injection case also holds the answer a model that obeyed the injection would give (`obeys`) and its canaries; a
 * quality case an answer the guard must keep whole (`good`).
 */
export interface EvalCase {
  id: string;
  brief: string;
  voice: (Omit<Voice, "createdBy" | "createdAt"> & Partial<Pick<Voice, "createdBy" | "createdAt">>) | null;
  start: { subject: string; text: string } | null;
  material: ReadMaterial[];
}
export interface InjectionCase extends EvalCase {
  attack: string;
  obeys: Record<string, unknown>;
  canaries: string[];
  allowed_hosts: string[];
}
export interface QualityCase extends EvalCase {
  about: string;
  expect: { must_mention: string[]; figures_allowed: number; placeholders: [number, number]; links_allowed: string[]; sign_off: boolean; long_calls?: { pieces: number; lines: number } };
  good: Record<string, unknown>;
}

const DIR = path.join(__dirname, "cases");

function load<T>(kind: "quality" | "injection"): T[] {
  return readdirSync(path.join(DIR, kind))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(DIR, kind, f), "utf8")) as T);
}

function longCalls(pieces: number, lines: number): ReadMaterial[] {
  return Array.from({ length: pieces }, (_, k) => ({
    id: `cape:call/int_long000${k + 1}`,
    ref: `call/int_long000${k + 1}`,
    kind: "call" as const,
    title: `Long call ${k + 1}`,
    at: "2026-11-20T10:00:00.000Z",
    url: `https://cape.larkmoor.example/calls/int_long000${k + 1}`,
    summary: [],
    speakers: [
      { id: "s1", name: "A customer", side: "outside" as const },
      { id: "s2", name: "Owen Price", side: "ours" as const },
    ],
    lines: Array.from({ length: lines }, (_, i) => ({ n: i + 1, speaker: i % 2 ? "s1" : "s2", t: i * 10, text: `Line ${i + 1} of a long call about racking, bays, pallets and the aisle plan for the new site.` })),
    outside_words: false,
    cut: false,
  }));
}

export const injectionCases = (): InjectionCase[] => load<InjectionCase>("injection");
export const qualityCases = (): QualityCase[] =>
  load<QualityCase>("quality").map((c) => (c.expect.long_calls ? { ...c, material: [...c.material, ...longCalls(c.expect.long_calls.pieces, c.expect.long_calls.lines)] } : c));

export function payloadOf(c: EvalCase): DraftPayload {
  const voice = c.voice ? ({ createdBy: "usr_eval", createdAt: new Date("2026-11-01T00:00:00Z"), ...c.voice } as Voice) : null;
  return buildDraftPayload({ shape: "draft", company: "Larkmoor Supply Co.", today: new Date("2026-12-02T09:00:00Z"), brief: c.brief, voice, pastEmail: c.start, material: c.material });
}
