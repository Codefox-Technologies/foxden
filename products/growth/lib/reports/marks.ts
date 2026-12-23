import { marksBetween, type Mark } from "@/lib/analytics/notes";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { Answer, Question } from "./query";

export async function reportMarks(dbx: DbOrTx, q: Pick<Question, "groupBy">, a: Pick<Answer, "range">, viewer: User): Promise<Mark[]> {
  if (!["day", "week", "month"].includes(q.groupBy[0] ?? "")) return [];
  return marksBetween(dbx, a.range, null, viewer);
}
