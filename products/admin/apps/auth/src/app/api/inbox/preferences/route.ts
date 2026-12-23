import { GET as inbox } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where the bells of apps built earlier read and change the choices; `/api/inbox` answers both now. */
export const GET = (request: Request) => {
  const url = new URL(request.url);
  url.search = "?preferences=1";
  return inbox(new Request(url, request));
};
export { OPTIONS, PATCH } from "../route";
