import { route } from "@/lib/api/rest";
import { getPreferencesOp, setPreferenceOp } from "@/lib/core/preferences/api";

export const dynamic = "force-dynamic";

export const GET = route(getPreferencesOp, { input: () => ({}) });
/** Null forgets one. */
export const POST = route(setPreferenceOp, { body: true });
