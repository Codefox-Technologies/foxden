import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';

/** Inline edits keep the saved value until accepted, and retain refused drafts. */
export interface InlineEditState {
  phase: 'read' | 'edit' | 'saving';
  value: string;
  draft: string;
  error?: string;
  focus: 'read' | 'field' | null;
}
export type InlineEditEvent =
  | { type: 'open'; value: string }
  | { type: 'change'; value: string }
  | { type: 'save' | 'saved' | 'cancel' }
  | { type: 'refused'; error: string };
export const inlineEditState = (value: string): InlineEditState => ({ phase: 'read', value, draft: value, focus: null });
export function inlineEditTransition(state: InlineEditState, event: InlineEditEvent): InlineEditState {
  switch (event.type) {
    case 'open': return state.phase === 'read' ? { phase: 'edit', value: event.value, draft: event.value, focus: 'field' } : state;
    case 'change': return state.phase === 'edit' ? { ...state, draft: event.value, error: undefined, focus: null } : state;
    case 'save': return state.phase === 'edit' ? { ...state, phase: 'saving', error: undefined, focus: null } : state;
    case 'saved': return state.phase === 'saving' ? { phase: 'read', value: state.draft, draft: state.draft, focus: 'read' } : state;
    case 'refused': return state.phase !== 'read' ? { ...state, phase: 'edit', error: event.error, focus: 'field' } : state;
    case 'cancel': return state.phase === 'edit' ? { ...inlineEditState(state.value), focus: 'read' } : state;
  }
}
export function inlineNumberError(value: string, words: Pick<FormsMessages, 'completeNumber'> = FORMS_MESSAGES): string | undefined {
  return value.trim() && (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) || !Number.isFinite(Number(value)))
    ? words.completeNumber : undefined;
}
