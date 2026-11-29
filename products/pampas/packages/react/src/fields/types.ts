"use client";
import type { ComponentType } from "react";
import type { AnswerValue, Field, FieldType, Strings } from "@codefoxai/pampas-core";
export interface FieldProps { field: Field; value: AnswerValue | undefined; onChange(v: AnswerValue): void; error?: string; required: boolean; strings: Strings; id: string; locale?: string }
export type FieldComponents = Record<FieldType, ComponentType<FieldProps>>;
