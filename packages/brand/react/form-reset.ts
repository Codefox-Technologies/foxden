/**
 * Run `after` once a form's native reset has finished. The reset event fires
 * before the browser restores each field, and a microtask queued in its
 * listener runs before that restore too (the stack is empty between the
 * listener and the reset), so a controlled control that re-applies its value
 * there is overwritten. A zero-delay timeout runs after the restore.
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
