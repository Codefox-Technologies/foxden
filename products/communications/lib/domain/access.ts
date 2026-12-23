import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { StaffUser } from "@/lib/auth/types";

type LiveActor = StaffUser;

export async function requireLiveActor(db: Database, actor: StaffUser): Promise<LiveActor> {
  const rows = await db.execute(sql`
    select id, email, name, role, status from users
    where id = ${actor.id} and status = 'active'
    limit 1
  `);
  const row = rows[0] as { id: string; email: string; name: string; role: "admin" | "member"; status: "active" } | undefined;
  if (!row) throw new AppError("resource_not_found", 404, "Resource not found.");
  return row;
}

export async function requireLiveAdmin(db: Database, actor: StaffUser): Promise<LiveActor> {
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("auth.forbidden", 403, "Only managers can change staff.");
  return live;
}

export async function canAccessInbox(db: Database, actor: LiveActor, inboxId: string): Promise<boolean> {
  if (actor.role === "admin") return true;
  const rows = await db.execute(sql`select 1 from inbox_grants where inbox_id = ${inboxId} and user_id = ${actor.id} limit 1`);
  return rows.length > 0;
}

export function validateBody(body: string): string {
  const trimmed = body.trim();
  if (trimmed.length < 1 || trimmed.length > 10_000) {
    throw new AppError("invalid_message", 400, "Messages must contain between 1 and 10,000 characters.");
  }
  return trimmed;
}

export function notFound(): AppError {
  return new AppError("resource_not_found", 404, "Resource not found.");
}
