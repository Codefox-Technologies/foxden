import { driverConfig } from "@/lib/driver/config";

/**
 * A provider read that finds a joining member in its room proves the join, as the `member.joined` callback does, and
 * also after the join deadline: the agent is in the room, so the call is theirs. So a late read moves the operation
 * `failed` → `effected`, and max wait keeps holding while such a join is `uncertain`, for at most 90 s. Both drivers
 * post a join callback once, so without the read a caller whose callback was lost would never be offered.
 */
const JOIN_READ_EFFECTS_AFTER_DEADLINE = true;

export const JOIN_READ_DRIVERS: readonly string[] = ["telnyx", "twilio"];

export const joinReadEffectsAfterDeadline = () => JOIN_READ_EFFECTS_AFTER_DEADLINE && JOIN_READ_DRIVERS.includes(driverConfig().id);

/** How long past max wait and its grace an unconfirmed agent join may hold the caller's visit. */
export const JOIN_CONFIRM_BOUND_SECONDS = 90;
