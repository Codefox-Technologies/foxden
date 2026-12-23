import { createRecordOp, findRecords } from "@/lib/api/operations";
import { findInputFromQuery, route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const GET = route(findRecords, { input: ({ req }) => findInputFromQuery(req) });

export const POST = route(createRecordOp, { body: true, status: 201 });
