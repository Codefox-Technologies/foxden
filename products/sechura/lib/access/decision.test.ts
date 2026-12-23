import { describe, expect, it } from "vitest";
import type { BoardRow, EditPreset, PrincipalRow } from "@/lib/core/types";
import { actorFromPrincipal, type Actor } from "./actor";
import { boardGrant, type AccessScope } from "./boards";
import { NO_RULES } from "./rules/load";
import { assertCanWrite, canReadRecord, presetAllows, type RecordAccessView } from "./decision";

const WS = "01900000-0000-7000-8000-000000000000";
let n = 0;
const uid = () => `01900000-0000-7000-8000-${String(++n).padStart(12, "0")}`;
function person(kind: PrincipalRow["kind"], role: PrincipalRow["role"] = null, extra: Partial<PrincipalRow> = {}): Actor {
  return actorFromPrincipal({ id: uid(), workspaceId: WS, kind, role, email: "x@y.z", name: "x", capabilities: [], deactivatedAt: null, ...extra }, []);
}
const board = (owner: Actor, visibility: BoardRow["visibility"], editPreset: EditPreset = "edit_all"): BoardRow => ({
  id: uid(), workspaceId: WS, objectTypeId: uid(), key: "b", name: "b", ownerId: owner.principal.id, visibility, editPreset, isReference: false, archivedAt: null,
});

describe("boardGrant (§10.2 step 2)", () => {
  const owner = person("member", "member");
  const admin = person("member", "admin");
  const member = person("member", "member");
  const guest = person("guest");
  const agent = person("agent", null, { capabilities: ["records.read", "records.write"] });

  it.each([
    ["org", member, true], ["org", admin, true], ["org", guest, false], ["org", agent, false],
    ["admins", member, false], ["admins", admin, true], ["admins", guest, false],
    ["private", member, false], ["private", admin, false], ["private", guest, false],
  ] as const)("%s board, not named: %# → read %s", (vis, who, read) => {
    expect(boardGrant(who, board(owner, vis), null).read).toBe(read);
  });

  it("owner and named members always read, at their preset", () => {
    const b = board(owner, "private", "view_comment");
    expect(boardGrant(owner, b, null)).toMatchObject({ read: true, preset: "edit_all", via: "owner" });
    expect(boardGrant(guest, b, "edit_content")).toMatchObject({ read: true, preset: "edit_content", via: "member" });
  });

  it("a read-scoped credential keeps read, loses write", () => {
    const ro = { ...member, scope: "read" as const };
    expect(boardGrant(ro, board(owner, "org"), null)).toMatchObject({ read: true, preset: null });
  });

  it("deactivated principals and clients get nothing", () => {
    expect(boardGrant(person("member", "member", { deactivatedAt: new Date() }), board(owner, "org"), null).read).toBe(false);
    expect(boardGrant(person("client"), board(owner, "org"), "edit_all").read).toBe(false);
  });
});

describe("presets", () => {
  it.each([
    ["edit_all", "archive", false, true], ["edit_content", "archive", false, false], ["edit_content", "update", false, true],
    ["edit_assigned", "update", false, false], ["edit_assigned", "update", true, true], ["edit_assigned", "comment", false, true],
    ["view_comment", "update", true, false], ["view_comment", "comment", false, true],
  ] as const)("%s %s (assignee %s) → %s", (preset, action, assignee, ok) => expect(presetAllows(preset, action, assignee)).toBe(ok));
});

describe("read and write decisions", () => {
  const owner = person("member", "member");
  const me = person("member", "member");
  const pub = board(owner, "org", "edit_content");
  const priv = board(owner, "private");
  const scopeFor = (a: Actor): AccessScope => ({
    actor: a, boards: new Map([[pub.id, pub], [priv.id, priv]]),
    grants: new Map([pub, priv].map((b) => [b.id, boardGrant(a, b, null)] as const).filter(([, g]) => g.read)),
    approvalRecords: new Map(), rules: NO_RULES,
  });
  const rec = (boardId: string, participants: string[] = []): RecordAccessView => ({
    id: uid(), boardId, objectTypeId: uid(), clientAccountId: null, archivedAt: null, participantIds: participants, assigneeIds: participants,
  });

  it("a named participant reads a record on a board they can't see, but can't write it", () => {
    const s = scopeFor(me);
    const r = rec(priv.id, [me.principal.id]);
    expect(canReadRecord(s, r)).toBe(true);
    expect(() => assertCanWrite(s, "update", r, r)).toThrow(/can't make that change/);
  });

  it("unreadable before → not_found; unwritable after → forbidden", () => {
    const s = scopeFor(me);
    expect(() => assertCanWrite(s, "update", rec(priv.id), rec(pub.id))).toThrow(expect.objectContaining({ code: "not_found" }));
    const before = rec(pub.id);
    expect(() => assertCanWrite(s, "update", before, { ...before, boardId: priv.id })).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() => assertCanWrite(s, "update", before, before)).not.toThrow();
    expect(() => assertCanWrite(s, "archive", before, before)).toThrow(expect.objectContaining({ code: "forbidden" }));
  });
});
