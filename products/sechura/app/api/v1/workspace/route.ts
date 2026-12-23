import { describeWorkspace } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const GET = route(describeWorkspace, { input: () => ({}) });
