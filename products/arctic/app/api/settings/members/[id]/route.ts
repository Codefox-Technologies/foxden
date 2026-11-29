import { NextResponse } from "next/server";
import { isRole, MEMBERSHIP_COPY } from "@codefox/shared/access";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { externalDirectoryRefusal } from "@/lib/directory";
import { currentExternalDirectory } from "@/lib/directory-server";
import { peopleFromAdminRefusal } from "@/lib/people-from-admin";
import { MembershipError, setMemberActive, setMemberRole } from "@/lib/members";

export const dynamic = "force-dynamic";

/**
 * Change one person's role or account status.
 *
 * Both live on one endpoint because both are refused for the same reason — an
 * org with no active admin — and a caller that had to know which of two URLs
 * carried that refusal would inevitably handle it in only one of them.
 *
 * The refusal message is `MEMBERSHIP_COPY.lastAdmin`, the same sentence Corsac
 * and Fennec show. A guard whose *wording* is per-product is a guard users
 * learn three times.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  // Codefox Admin manages people here (`lib/people-from-admin.ts`): role and
  // account status are both Admin's, so both refuse.
  const fromAdmin = peopleFromAdminRefusal();
  if (fromAdmin) return NextResponse.json({ error: fromAdmin }, { status: 403 });
  const { id } = await params;

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* falls through */
  }

  try {
    if (body.role !== undefined) {
      if (!isRole(body.role)) {
        return NextResponse.json({ error: "Unknown role" }, { status: 400 });
      }
      const member = await setMemberRole(ctx.orgId, id, body.role);
      await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "member.role_changed", subjectType: "user", subjectId: id });
      return NextResponse.json({ member });
    }
    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") {
        return NextResponse.json({ error: "active must be true or false" }, { status: 400 });
      }
      // Role stays local (Arctic admin is a fact about this product); whether
      // the person is in at all is the directory's — `lib/directory.ts`.
      const directory = currentExternalDirectory();
      if (directory) {
        return NextResponse.json({ error: externalDirectoryRefusal(directory) }, { status: 403 });
      }
      const member = await setMemberActive(ctx.orgId, id, body.active);
      await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: body.active ? "member.reactivated" : "member.deactivated", subjectType: "user", subjectId: id });
      return NextResponse.json({ member });
    }
    return NextResponse.json({ error: "Send role or active" }, { status: 400 });
  } catch (e) {
    if (e instanceof MembershipError) {
      const status = e.reason === "not-found" ? 404 : 409;
      // agent-admin: the shared sentence (an agent is always a member).
      const error =
        e.reason === "last-admin"
          ? MEMBERSHIP_COPY.lastAdmin
          : e.reason === "agent-admin"
            ? e.message
            : "Member not found";
      return NextResponse.json({ error }, { status });
    }
    throw e;
  }
}
