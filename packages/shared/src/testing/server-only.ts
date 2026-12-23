// A stub for a product's vitest config to point `server-only` at. Next resolves that name through its own alias,
// so it is not installed, and the real package throws on import outside the react-server condition. It must import
// nothing.
export {};
