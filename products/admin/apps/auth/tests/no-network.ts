/**
 * No unit test may reach the network.
 *
 * Every provider call in `modules/llm` takes an injected `fetch` and the tests
 * pass a stub — but nothing enforced that. A test that forgot its stub (or a
 * future code path that constructs an AI SDK provider without passing `fetch`)
 * would fall through to the real global and call the vendor for real, with
 * whatever key happens to be in the shell's environment: a silent charge on a
 * production key, an assertion that passes for the wrong reason, and a suite
 * whose result depends on whether the machine is online.
 *
 * Replacing the global with a throw makes that a loud failure at the call
 * instead. Nothing here stubs a response: a test that needs one injects it,
 * which is the contract the module already has.
 */
globalThis.fetch = (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return Promise.reject(
    new Error(
      `network access from a unit test (${url}) — inject a fetch stub instead of using the global`,
    ),
  );
};
