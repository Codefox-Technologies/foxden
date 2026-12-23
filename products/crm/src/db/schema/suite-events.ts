/**
 * One row per event (migration 0219), written in the same transaction as the thing that happened and
 * flushed to Admin by `worker/suite-events-producer.ts`.
 */
export { suiteEventOutbox } from "@codefox/shared/db/chassis-schema.ts";
