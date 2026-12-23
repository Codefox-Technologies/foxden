import type { SyntheticEvent } from "react";

/**
 * React carries a dialog's `close` and `cancel` events up its own tree, so the drawer around it would hear
 * Escape on the inner one and close too. Spread on the inner DialogContent.
 */
export const NESTED = {
  onClose: (e: SyntheticEvent) => e.stopPropagation(),
  onCancel: (e: SyntheticEvent) => e.stopPropagation(),
};
