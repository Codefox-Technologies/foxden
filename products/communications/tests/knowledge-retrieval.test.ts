import { describe, expect, it, vi } from "vitest";
import { retrieveKnowledgeForAgent, searchLexemes } from "@/lib/knowledge/retrieval";

describe("retrieval lexemes", () => {
  it("escapes quotes and backslashes inside an operand", () => {
    expect(searchLexemes(['a"b', "a\\b"])).toEqual(['"a\\"b":*', '"a\\\\b":*']);
  });
});

describe("retrieval robustness", () => {
  // The driver wraps a rejected statement; the SQLSTATE sits on the cause.
  const rejected = (code: string) => Object.assign(new Error('Failed query: select ... "secret visitor text"'), { cause: Object.assign(new Error("driver detail"), { code }) });
  const fakeDatabase = (failure: Error) => {
    const inner = { execute: vi.fn().mockRejectedValue(failure) };
    const tx = { execute: vi.fn().mockResolvedValueOnce([{ knowledge_revision: 4 }]), transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(inner)) };
    return { db: { transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as never, inner };
  };
  const input = { inboxId: "00000000-0000-4000-8000-000000000001", query: "library hours" };
  it("offers no evidence, instead of failing the run, when the tsquery is rejected, and logs only the code", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const code of ["42601", "54000"]) {
        const { db, inner } = fakeDatabase(rejected(code));
        await expect(retrieveKnowledgeForAgent(db, input)).resolves.toEqual({ evidence: [], knowledgeRevision: 4 });
        expect(inner.execute).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenLastCalledWith("knowledge_search_failed", code);
      }
      expect(warn).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("secret visitor text");
      expect(JSON.stringify(warn.mock.calls)).not.toContain("library hours");
    } finally {
      warn.mockRestore();
    }
  });
  it("fails the run on any other search failure, so an outage never passes as missing evidence", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // 57014 is a cancelled statement (a timeout); a failure with no code is unknown.
      await expect(retrieveKnowledgeForAgent(fakeDatabase(rejected("57014")).db, input)).rejects.toThrow("Failed query");
      await expect(retrieveKnowledgeForAgent(fakeDatabase(new Error("connection lost")).db, input)).rejects.toThrow("connection lost");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
