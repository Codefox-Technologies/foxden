/** What one app of the suite asks another, or tells it, through the one door every app has (`./door.ts`). */
import { z } from "zod";
import type { AppId } from "../contracts/events.ts";

/** Where every app answers the others. */
export const SUITE_CALL_PATH = "/api/suite/call";
/** On every answer a door gives, refusals included: without it, what answered was no door (an older build, a sign-in page). */
export const SUITE_DOOR_HEADER = "x-foxden-door";

/** Anything with zod's `safeParse`. */
interface Shape<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

export interface SuiteMessage<Ask, Answer> {
  /** `<what>.<verb>`. It is wire format: a message is replaced by a new name, never renamed. */
  name: string;
  /** The apps that may send it. Any other is refused, whatever secret it holds. */
  from: readonly AppId[];
  /** How many one app may send in a minute; left out, no limit of its own. */
  perMinute?: number;
  /** It changes something: a captured call is then never taken twice. */
  changes?: true;
  ask: Shape<Ask>;
  /**
   * The door sends nothing it does not name, and the caller reads it by the same. Left out where the caller has a
   * reader of its own: the JSON then goes as it is.
   */
  answer?: Shape<Answer>;
}

export const suiteEnvelopeSchema = z.object({
  v: z.literal(1),
  from: z.string().min(1).max(40),
  to: z.string().min(1).max(40),
  /** Made for one request. */
  id: z.string().min(16).max(64),
  message: z.string().min(1).max(100),
  data: z.unknown(),
});
export type SuiteEnvelope = z.infer<typeof suiteEnvelopeSchema>;
