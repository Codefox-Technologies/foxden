// Dependency-free on purpose: client components (the send panel, the dashboard
// control) import the length rule, and lib/access-code.ts pulls in the database.
export const ACCESS_CODE_MIN_LENGTH = 4;
export const ACCESS_CODE_MAX_LENGTH = 32;
