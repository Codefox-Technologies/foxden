/**
 * Type declarations for the non-`.ts` files `src/stack/files.ts` embeds with
 * Bun's `with { type: "text" }` import. Bun's own types already cover `.yml`
 * and `.yaml` (which is why `manifest/load.ts` needs nothing); shell scripts,
 * `.env` examples, a product's box Postgres facts (`deploy/box-facts.env`) and
 * the extensionless Caddyfile are not in that set.
 * `string` is the honest type: a text import is the file's contents.
 */

declare module "*.sh" {
  const content: string;
  export default content;
}

declare module "*.example" {
  const content: string;
  export default content;
}

declare module "*.env" {
  const content: string;
  export default content;
}

declare module "*/Caddyfile" {
  const content: string;
  export default content;
}

declare module "*.conf" {
  const content: string;
  export default content;
}
