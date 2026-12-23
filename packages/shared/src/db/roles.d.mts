// Types for roles.mjs, which stays plain JS so it runs under bare `node` in product images.
import type { Sql } from "postgres";

export declare const FORBIDDEN_ROLES: readonly string[];

export interface RoleOptions {
  product: string;
  role?: string;
  passwordName?: string;
  connectionLimit?: number;
  temporary?: boolean;
  revokes?: { tables: string[]; privileges: string[] }[];
  truncateLike?: string;
  columnGrants?: { table: string; columns: string[]; privileges: string[] }[];
}

export interface ResolvedRoleOptions {
  product: string;
  role: string;
  passwordName: string;
  connectionLimit: number | undefined;
  temporary: boolean;
  revokes: { tables: string[]; privileges: string[] }[];
  columnGrants: { table: string; columns: string[]; privileges: string[] }[];
  truncateLike: string | undefined;
  lock: string;
}

export declare function quoteIdent(name: string): string;
export declare function roleOptions(opts: RoleOptions): ResolvedRoleOptions;
export declare const PRIVILEGED_ATTRIBUTES: readonly string[];
export declare function roleStatements(
  o: ResolvedRoleOptions,
  state: { exists: boolean; memberOf: string[]; superuser?: boolean; held?: string[] },
): string[];
export declare function grantStatements(
  o: ResolvedRoleOptions,
  state: { database: string; existingTables: string[]; truncateTables: string[] },
): string[];
export declare function ensureRoles(sql: Sql, opts: RoleOptions & { password: string }): Promise<void>;
export declare function ensureGrants(sql: Sql, opts: RoleOptions): Promise<void>;
