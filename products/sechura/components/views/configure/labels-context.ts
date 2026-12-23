"use client";

import { createContext, useContext } from "react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import type { Label } from "@/lib/ui/inplace";
import type { ChangeOutcome } from "./useConfigure";

export interface LabelsApi {
  defs: ObjectTypeDef;
  /** Adds `label` to the field; resolves to the value to set on the cell (a stage key, a dropdown label) once applied, else null. */
  create: (f: FieldDef, label: string) => Promise<string | null>;
  save: (f: FieldDef, before: Label[], after: Label[]) => Promise<ChangeOutcome>;
  instant: boolean;
}
const LabelsContext = createContext<LabelsApi | null>(null);
export const LabelsProvider = LabelsContext.Provider;
export const useLabels = () => useContext(LabelsContext);
