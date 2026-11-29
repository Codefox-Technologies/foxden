// Types for migrate.mjs, which stays plain JS so it runs under bare `node` in product images.
import type { Sql } from "postgres";

export declare function runMigrations(sql: Sql, migrationsDir: string): Promise<void>;
