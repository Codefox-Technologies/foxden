import { customType } from "drizzle-orm/pg-core";

/** postgres-js hands bytea back as a Buffer (a Uint8Array), and takes one. */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
