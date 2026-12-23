import { blogW } from "@/lib/blog/w";
import { revenueW } from "@/lib/revenue/w";

/**
 * `/w/`, the script a company puts on its own website: one door, two areas. The blog's are the loader, `/w/<n>.js`,
 * and its pinned modules, `/w/m/<name>.<hash>.js`; revenue's is the collector, `POST /w/<site id>`. Each area answers
 * its own addresses and null for the rest; an address nobody answers is a 404 with no body.
 */
export type WAnswer = (req: Request, rest: readonly string[]) => Promise<Response | null>;

const AREAS: readonly WAnswer[] = [blogW, revenueW];

export async function answerW(req: Request, rest: readonly string[]): Promise<Response> {
  for (const answer of AREAS) {
    const res = await answer(req, rest);
    if (res) return res;
  }
  return new Response(null, { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
