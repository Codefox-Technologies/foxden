/** A client's link to Fennec, as the builders need it (`./settings.ts` reads it). Client-safe: no server imports. */
export interface FennecLink { clientId: string; tenantId: string; enabled: boolean; orgId: string; enabledAt: Date | null }
