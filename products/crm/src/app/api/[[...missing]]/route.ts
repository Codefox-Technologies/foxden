/**
 * Any `/api` address no handler serves, so the CRM's own catch-all never draws a sign-in redirect or HTML
 * for a machine. `/.well-known/*` is rewritten here too (`next.config.ts`).
 */
const missing = () => Response.json({ error: "not found" }, { status: 404 });

export { missing as GET, missing as HEAD, missing as POST, missing as PUT, missing as PATCH, missing as DELETE, missing as OPTIONS };
