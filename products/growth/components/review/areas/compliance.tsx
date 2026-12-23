import { canManage } from "@/lib/auth/require";
import { sendBackEraseAction } from "@/app/(app)/settings/privacy/person-actions";
import { InLink } from "@/components/results/revenue/InLink";
import { ERASE_COPY } from "@/lib/compliance/people/copy";
import { askPage, waitingEraseAsks } from "@/lib/compliance/people/erase-asks";
import { ReviewBody } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";

const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

export const complianceReviews: AreaReviews = {
  // The drawer names no one; Erase is pressed on the person's page, which says who.
  async person_erase(db, user, item) {
    const ask = (await waitingEraseAsks(db)).find((a) => a.id === item.id);
    if (!ask) return null;
    const decide = user.kind !== "agent" && canManage(user);
    const page = decide ? askPage(ask) : null;
    return {
      body: (
        <ReviewBody item={item} thing={<><p>{ERASE_COPY.askWaits}</p>
          {page ? <InLink href={page}>{ERASE_COPY.askOpen}</InLink> : null}</>} />
      ),
      decision: decide
        ? {
            confirm: ERASE_COPY.askWaits,
            blocked: ERASE_COPY.askWaits,
            release: form(sendBackEraseAction.bind(null, ask.id)),
            done: { words: ERASE_COPY.sentBack },
            sendBack: form(sendBackEraseAction.bind(null, ask.id)),
            sendBackDone: ERASE_COPY.sentBack,
            reason: true,
            reasonMax: 300,
          }
        : null,
      readOnly: null,
    };
  },
};
