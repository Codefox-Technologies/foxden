import * as me from "@/app/api/me/route";
import { PHONE } from "@/lib/place-names";
import { READ, tool } from "./define";

/** You: who the key acts as. The bell and the bug report are Admin's tools, one set for every app (`./gone.ts`). */
export const meTools = [
  tool({ name: "whoami", title: "Who am I", screen: "/console", route: me, method: "GET", path: "/api/me", hints: READ,
    description: `The person this key acts as in ${PHONE}: id, email, name and role (agent, team lead or manager). Every other tool acts as this person, with exactly what their own screens allow. Call it first.` }),
];
