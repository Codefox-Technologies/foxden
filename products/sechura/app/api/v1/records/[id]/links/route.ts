import { linkRecordsOp, unlinkRecordsOp } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const POST = route(linkRecordsOp, { body: true, input: ({ params, body }) => ({ ...body, record: params.id }) });

export const DELETE = route(unlinkRecordsOp, {
  input: ({ req, params }) => {
    const u = new URL(req.url);
    return { record: params.id, field: u.searchParams.get("field") ?? undefined, target: u.searchParams.get("target") ?? undefined };
  },
});
