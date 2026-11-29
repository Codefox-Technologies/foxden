/**
 * Any `/api` address no handler serves. It answers here, as the API answers a
 * missing record elsewhere, so the CRM's own catch-all (`(crm)/[...missing]`)
 * never draws a sign-in redirect or a page of HTML for a machine (Corwin).
 * `/.well-known/*` is rewritten here too (`next.config.ts`).
 */
const missing = () => Response.json({ error: "not found" }, { status: 404 });

export { missing as GET, missing as HEAD, missing as POST, missing as PUT, missing as PATCH, missing as DELETE, missing as OPTIONS };
