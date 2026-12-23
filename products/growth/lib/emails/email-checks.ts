import { bookingLinkCheck } from "@/lib/booking/checks";
import type { EmailCheck } from "@/lib/design/checks";

export const emailsEmailChecks: readonly EmailCheck[] = [bookingLinkCheck];
