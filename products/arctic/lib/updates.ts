/**
 * Checks the image this install pulls: the `RECALL_REGISTRY` docker-compose.yml uses, with the same default.
 * `ARCTIC_UPDATE_CHECK=off` sends nothing out.
 */

import { createRegistryCheck, registryFor as registryForConfig, type RegistryConfig } from "@codefox/shared/updates/registry-check";

export type { UpdateCheck } from "@codefox/shared/updates/registry-check";

const ARCTIC_REGISTRY: RegistryConfig = {
  image: "codefox-recall-app",
  registryVar: "RECALL_REGISTRY",
  usernameVar: "RECALL_REGISTRY_USERNAME",
  tokenVar: "RECALL_REGISTRY_TOKEN",
  offVar: "ARCTIC_UPDATE_CHECK",
};

const registryCheck = createRegistryCheck(ARCTIC_REGISTRY);

export const registryFor = (env: Record<string, string | undefined>) => registryForConfig(ARCTIC_REGISTRY, env);
export const checkForUpdate = registryCheck;
