/**
 * Runs `after` once a form's native reset has finished. The reset event and a microtask queued in its listener
 * both run before the browser restores each field, so a value re-applied there is overwritten; a zero-delay
 * timeout runs after.
 */
export function onFormReset(form: HTMLFormElement, after: () => void): () => void {
  const listener = (event: Event) => {
    setTimeout(() => {
      if (!event.defaultPrevented) after();
    }, 0);
  };
  form.addEventListener("reset", listener);
  return () => form.removeEventListener("reset", listener);
}
