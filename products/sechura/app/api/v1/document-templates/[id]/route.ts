import { route } from "@/lib/api/rest";
import { getTemplateOp } from "@/lib/documents/api";

export const dynamic = "force-dynamic";

export const GET = route(getTemplateOp);
