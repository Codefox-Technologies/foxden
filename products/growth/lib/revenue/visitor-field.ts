import type { DbOrTx } from "@/lib/db/client";
import { originHost, rememberingSiteOn } from "./module";

/**
 * A post without script carries no field: the cookie stands in, only while the browser has said no neither on the
 * card nor in Privacy choices (`_gc` 0 or 2). A browser that sends Global Privacy Control joins no visits while the
 * company treats it as a no (`gpcIsNo`), and only a live site that remembers and covers the address the post came
 * from counts: a leftover `_gv` joins nothing. `values` is changed in place.
 */
export async function keepVisitorField(req: Request, values: FormData, gpcIsNo: boolean, dbx: DbOrTx): Promise<void> {
  const cookie = req.headers.get("cookie") ?? "";
  const gv = /(?:^|;\s*)_gv=([A-Za-z0-9]{22})(?:;|$)/.exec(cookie);
  const from = originHost(req.headers.get("origin")) ?? new URL(req.url).hostname;
  const remembered = (values.has("_gv") || gv !== null) && !gpcIsNo && (await rememberingSiteOn(from, dbx)) !== null;
  if (!remembered) values.delete("_gv");
  if (remembered && gv && !values.has("_gv") && !/(?:^|;\s*)_gc=[02](?:;|$)/.test(cookie)) values.append("_gv", gv[1]!);
}
