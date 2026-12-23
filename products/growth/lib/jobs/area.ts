import type { Db } from "@/lib/db/client";
import type { JobKind, JobRow } from "./service";

export interface AreaJob {
  kind: JobKind;
  run(payload: Record<string, unknown>, job: JobRow): Promise<void>;
  boot?(db: Db): Promise<void>;
}
