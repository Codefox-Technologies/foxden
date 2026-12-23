"use server";

import { requirePageUser } from "@/lib/auth/require-page-user";
import { bookingChoices, type BookingChoice } from "@/lib/destinations/booking";
import { fennecDestination } from "@/lib/destinations/service";

export interface BookingEnd {
  choices: BookingChoice[];
  /** Each response becomes a lead by itself, so whoever books has nothing to type again. */
  known: boolean;
}

/** The booking links the person editing can end this form on. */
export async function bookingEndAction(formId: string): Promise<BookingEnd> {
  const user = await requirePageUser(`/forms/${formId}/build`);
  const [choices, fennec] = await Promise.all([bookingChoices(user.email), fennecDestination(formId)]);
  return { choices, known: Boolean(fennec?.destination.enabled && !fennec.config.onlyWhenAsked) };
}
