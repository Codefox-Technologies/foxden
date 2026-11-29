/**
 * The one place that says which compose binary to invoke on this host. Three
 * shapes in the wild: Docker's plugin (`docker compose`), Docker's standalone
 * binary (`docker-compose`, still what apt on Debian 11 ships) and
 * `podman-compose`. Subcommand argv is identical across all three, so this
 * returns only the leading argv and callers append the rest.
 * argv arrays only, never a shell string: the house rule that keeps every
 * side effect side-channel-free.
 */
import type { ContainerRuntime, HostFacts } from "./host-facts.ts";

/** The leading argv for a compose invocation on this host, or a reason it
 * cannot run one at all. */
export type ComposeResolution =
  | { ok: true; argv: readonly string[]; kind: "plugin" | "standalone" | "podman-compose" }
  | { ok: false; reason: string };

export function resolveCompose(runtime: ContainerRuntime): ComposeResolution {
  if (runtime.engine === "none") {
    return { ok: false, reason: "no container runtime is installed (docker or podman)" };
  }
  if (!runtime.compose.present) {
    const install =
      runtime.engine === "docker"
        ? "install the docker compose plugin (Docker Engine ≥ 20.10.13) or the standalone `docker-compose` binary"
        : "install `podman-compose` (or the podman compose plugin)";
    return { ok: false, reason: `${runtime.engine} is present but has no compose; ${install}` };
  }
  switch (runtime.compose.kind) {
    case "plugin":
      return { ok: true, argv: [runtime.engine, "compose"], kind: "plugin" };
    case "standalone":
      return { ok: true, argv: ["docker-compose"], kind: "standalone" };
    case "podman-compose":
      return { ok: true, argv: ["podman-compose"], kind: "podman-compose" };
    case "none":
      return { ok: false, reason: "compose detected as absent" };
  }
}

/** Convenience: resolve straight from a full HostFacts. */
export function composeArgv(facts: HostFacts): ComposeResolution {
  return resolveCompose(facts.containerRuntime);
}
