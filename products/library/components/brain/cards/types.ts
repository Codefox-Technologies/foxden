import type { ReactNode } from "react";

/**
 * What a part's own card gives Settings, Brain (BrainSettings.tsx): its state, shown at once under its options, the
 * sentences it says about itself, kept word for word under the part's More, and a form of its own that goes there too.
 */
export interface CardParts {
  extra?: ReactNode;
  /** What `extra` is called where it is folded away, with its count where it has one ("6 calls waiting, and past calls"). */
  extraTitle?: string;
  details?: ReactNode;
  moreForm?: ReactNode;
}
