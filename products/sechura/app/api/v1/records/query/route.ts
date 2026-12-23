import { findRecords } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const POST = route(findRecords, { body: true, reads: true });
