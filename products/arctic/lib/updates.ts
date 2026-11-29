/**
 * Is a newer Arctic image available than the one this container runs? The ladder is the suite's
 * (`@codefox/shared/updates/registry-check`); this file only says which image and which variables.
 *
 * The image is the one this install actually pulls: the same `RECALL_REGISTRY` docker-compose.yml interpolates into
 * every `image:`, with the same default, so an open-source or forked install serving its own images is checked where
 * it pulls from. `ARCTIC_UPDATE_CHECK=off` keeps the promise that nothing leaves the box unless an
 * operator opts in.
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
export const __resetUpdateCheckMemoForTests = () => registryCheck.reset();
