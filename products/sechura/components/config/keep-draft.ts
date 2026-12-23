import type { FormEvent } from "react";

/** React resets uncontrolled fields even when an action resolves with a validation error. */
export function keepDraftOnError(state: { error?: string }) {
  return (event: FormEvent<HTMLFormElement>) => {
    if (state.error) event.preventDefault();
  };
}
