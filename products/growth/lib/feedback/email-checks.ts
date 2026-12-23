import type { EmailCheck } from "@/lib/design/checks";
import { asksCheck, customerWordsCheck, gatingCheck } from "./check";

export const feedbackEmailChecks: readonly EmailCheck[] = [asksCheck, gatingCheck, customerWordsCheck];
