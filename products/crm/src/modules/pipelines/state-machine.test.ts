import { describe, expect, it } from "vitest";
import { canTransition, type Stage } from "./service";

const stage = (overrides: Partial<Stage>): Stage => ({
  id: "stg_x",
  pipelineId: "pip_1",
  name: "Stage",
  slug: "stage",
  position: 0,
  isWon: false,
  isLost: false,
  probability: null,
  pulseHandoffTrigger: false,
  color: null,
  rottingDays: null,
  needsCompany: false,
  role: null,
  showsOwnName: true,
  archivedAt: null,
  createdAt: new Date(),
  ...overrides,
});

describe("deal stage state machine", () => {
  const newStage = stage({ id: "s1", slug: "new", position: 0 });
  const contacted = stage({ id: "s2", slug: "contacted", position: 1 });
  const won = stage({ id: "s6", slug: "won", position: 5, isWon: true });
  const lost = stage({ id: "s7", slug: "lost", position: 6, isLost: true });

  it("allows forward and backward moves between open stages", () => {
    expect(canTransition(newStage, contacted).ok).toBe(true);
    expect(canTransition(contacted, newStage).ok).toBe(true);
  });
  it("allows closing to won or lost", () => {
    expect(canTransition(contacted, won).ok).toBe(true);
    expect(canTransition(contacted, lost).ok).toBe(true);
  });
  it("allows reopening a closed deal into an active stage", () => {
    expect(canTransition(won, contacted).ok).toBe(true);
    expect(canTransition(lost, newStage).ok).toBe(true);
  });
  it("blocks terminal → terminal moves", () => {
    const verdict = canTransition(won, lost);
    expect(verdict.ok).toBe(false);
  });
  it("blocks no-op moves", () => {
    expect(canTransition(newStage, newStage).ok).toBe(false);
  });
  it("blocks cross-pipeline moves", () => {
    const other = stage({ id: "s9", pipelineId: "pip_2" });
    expect(canTransition(newStage, other).ok).toBe(false);
  });
});
