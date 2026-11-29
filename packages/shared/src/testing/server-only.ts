// `server-only` is never installed: Next resolves it through its own compiled
// alias, so nothing in the tree declares it as a dependency. Vitest has no such
// alias, and the real package throws on import outside the react-server
// condition, so it could not be installed either. Modules that guard themselves
// with it (a product's lib/mcp/directives.ts, say) are legitimate integration
// targets, so the product's vitest config points the specifier here instead.
//
// Cape, Corsac and Pampas each carried a byte-identical copy of this stub until
// The alias line stays in each product's config (what __dirname is
// varies); the file it points at is this one, reached through the committed
// packages/shared symlink like every other shared import. The stub imports
// nothing, so a symlink's real-path resolution cannot bite it.
export {};
