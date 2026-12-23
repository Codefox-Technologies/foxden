/**
 * A row is written in the same transaction as the thing it reports (`lib/suite-events/emit.ts`). The worker
 * posts unposted rows to Admin in a batch (`lib/suite-events/producer.ts`); posted rows are pruned after a
 * day.
 */
export { suiteEventOutbox } from "@codefox/shared/db/chassis-schema.ts";
