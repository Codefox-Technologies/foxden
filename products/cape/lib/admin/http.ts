import { z } from "zod/v3";
import { consoleUser } from "@/lib/agent/api";
import type { User } from "@/lib/auth/bootstrap";
import { canLead } from "@/lib/auth/roles";
import { soleTenantId } from "@/lib/worklist/query";

/** 401 signed out, 403 wrong role or a cross-origin write. The user comes from the session, never the body. */
export type Need = "admin" | "lead";
export async function requireRole(req: Request, need: Need, write = false): Promise<User | Response> {
  const user = await consoleUser(req, write);
  if (user instanceof Response) return user;
  const allowed = need === "admin" ? user.role === "admin" : canLead(user);
  return allowed ? user : Response.json({ code: "forbidden" }, { status: 403 });
}

export interface Issue { path: string; message: string }
export const invalid = (issues?: Issue[]) =>
  Response.json(issues?.length ? { code: "invalid_request", issues } : { code: "invalid_request" }, { status: 400 });
export const issuesOf = (error: z.ZodError, prefix: (string | number)[] = []): Issue[] =>
  error.issues.map(i => ({ path: [...prefix, ...i.path].join("."), message: i.message }));

export async function readBody<T>(req: Request, schema: z.ZodType<T>): Promise<T | Response> {
  let raw: unknown;
  try { raw = await req.json(); } catch { return invalid([{ path: "", message: "body_not_json" }]); }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : invalid(issuesOf(parsed.error));
}

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Shape only: not every id is `newId`-minted. The lookup decides. */
export const PATH_ID = /^[A-Za-z0-9_]{1,64}$/;

/** Users carry no tenant: refuse to guess past one (`soleTenantId`). */
export async function theTenant(): Promise<string | Response> {
  const id = await soleTenantId();
  return id ?? json({ code: "tenant_ambiguous" }, 409);
}
