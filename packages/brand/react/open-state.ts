import { useCallback, useRef, useState } from "react";

/** Controlled-or-not open state; `onClose` fires on every close. */
export function useOpenState({
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  onClose,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onClose?: () => void;
}): [boolean, (open: boolean) => void] {
  const [own, setOwn] = useState(defaultOpen);
  const handlers = useRef({ onOpenChange, onClose });
  handlers.current = { onOpenChange, onClose };
  const setOpen = useCallback((next: boolean) => {
    setOwn(next);
    handlers.current.onOpenChange?.(next);
    if (!next) handlers.current.onClose?.();
  }, []);
  return [controlled ?? own, setOpen];
}
