import { expect, it } from "vitest";
import type { SuiteMessage } from "../src/suite/message.ts";

it("every message in the suite has a name of its own", async () => {
  const groups = await Promise.all([import("../src/suite/admin-messages.ts"), import("../src/suite/app-messages.ts"), import("../src/suite/client-door-messages.ts"), import("../src/suite/fennec-messages.ts"), import("../src/suite/fennec-growth-messages.ts"), import("../src/suite/fennec-sechura-messages.ts"), import("../src/suite/growth-messages.ts"), import("../src/suite/library-messages.ts"), import("../src/suite/sechura-messages.ts"), import("../src/suite/to-admin-messages.ts"), import("../src/suite/work-messages.ts")]);
  const names = groups.flatMap((group) => Object.values(group).flatMap((message) => (message as Partial<SuiteMessage<unknown, unknown>> | null)?.ask ? [(message as SuiteMessage<unknown, unknown>).name] : []));
  expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
});
