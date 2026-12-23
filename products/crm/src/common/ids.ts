import { createIdFactory } from "@codefox/shared/ids";

export const newId: (prefix: string) => string = createIdFactory({ kind: "time-sortable" });
