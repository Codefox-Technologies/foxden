/**
 * A test that forgot its `fetch` stub would call a vendor for real with whatever key is in the shell: a charge
 * on a production key, or a pass for the wrong reason. The throw makes that loud. Nothing here stubs a
 * response: a test that needs one injects it.
 */
globalThis.fetch = (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return Promise.reject(
    new Error(
      `network access from a unit test (${url}) — inject a fetch stub instead of using the global`,
    ),
  );
};
