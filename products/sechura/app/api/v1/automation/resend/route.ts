import type { Actor } from "@/lib/access/actor";
import { requestResend } from "@/lib/automations/adapters/email";
import { route } from "@/lib/api/rest";
import { withCommandTx } from "@/lib/db/tx";

export const dynamic = "force-dynamic";

export const POST = route(
  (actor: Actor, input: unknown) => withCommandTx((tx) => requestResend(tx, actor, String((input as { effect_id?: unknown }).effect_id ?? ""))),
  { body: true, status: 202 },
);
