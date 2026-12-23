import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markOf } from "@/packages/brand/react/suite-head";

export const GROWTH_MARK = markOf(readFileSync(join(process.cwd(), "packages/brand/assets/den/v9/swift.svg"), "utf8"));
