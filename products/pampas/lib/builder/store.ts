import { useReducer } from "react";
import type { FormDefinition, Issue } from "@codefoxai/pampas-core";
import { commandWithKeysLocked } from "./commands";
import type { Command, CssReportEntry, IssuesByPath, Selection } from "./types";

type HistoryEntry = { def: FormDefinition; label: string };
type SaveState = "saved" | "saving" | "conflict" | "error";

type State = {
  def: FormDefinition;
  past: HistoryEntry[];
  future: HistoryEntry[];
  selection: Selection;
  saveState: SaveState;
  revision: number;
  keysLocked: boolean;
  savedDef: FormDefinition;
  issuesByPath: IssuesByPath;
  cssReport: CssReportEntry[];
};

type Action =
  | { type: "select"; selection: Selection }
  | { type: "dispatch"; command: Command | null }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "saved"; revision: number; def: FormDefinition }
  | { type: "conflict"; revision: number }
  | { type: "error" }
  | { type: "keysLocked"; keysLocked: boolean }
  | { type: "issues"; issues: Issue[] }
  | { type: "cssReport"; report: CssReportEntry[] };

const HISTORY_LIMIT = 100;

function validSelection(selection: Selection, def: FormDefinition): Selection {
  if (selection.kind === "page" && !def.pages.some((page) => page.id === selection.pageId)) {
    return { kind: "form" };
  }
  if (selection.kind === "field" && !def.fields.some((field) => field.id === selection.fieldId)) {
    return { kind: "form" };
  }
  if (selection.kind === "screen" && selection.screen === "welcome" && !def.screens.welcome) {
    return { kind: "form" };
  }
  return selection;
}

function saveStateFor(def: FormDefinition, savedDef: FormDefinition): SaveState {
  return def === savedDef ? "saved" : "saving";
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "select":
      return { ...state, selection: action.selection };
    case "dispatch": {
      if (action.command === null) return state;
      const command = commandWithKeysLocked(action.command, state.keysLocked);
      const def = command.apply(state.def);
      if (def === state.def) return state;
      return {
        ...state,
        def,
        past: [...state.past, { def: state.def, label: command.label }].slice(-HISTORY_LIMIT),
        future: [],
        selection: validSelection(state.selection, def),
        saveState: saveStateFor(def, state.savedDef),
      };
    }
    case "undo": {
      const previous = state.past.at(-1);
      if (!previous) return state;
      return {
        ...state,
        def: previous.def,
        past: state.past.slice(0, -1),
        future: [...state.future, { def: state.def, label: previous.label }],
        selection: validSelection(state.selection, previous.def),
        saveState: saveStateFor(previous.def, state.savedDef),
      };
    }
    case "redo": {
      const next = state.future.at(-1);
      if (!next) return state;
      return {
        ...state,
        def: next.def,
        past: [...state.past, { def: state.def, label: next.label }].slice(-HISTORY_LIMIT),
        future: state.future.slice(0, -1),
        selection: validSelection(state.selection, next.def),
        saveState: saveStateFor(next.def, state.savedDef),
      };
    }
    case "saved":
      // the definition the server stored, not state.def: an edit dispatched while the save
      // was in flight stays dirty, so it is still sent
      return {
        ...state,
        savedDef: action.def,
        saveState: saveStateFor(state.def, action.def),
        revision: action.revision,
      };
    case "conflict":
      return { ...state, saveState: "conflict", revision: action.revision };
    case "error":
      return { ...state, saveState: "error" };
    case "keysLocked":
      return { ...state, keysLocked: action.keysLocked };
    case "issues": {
      const issuesByPath: IssuesByPath = {};
      for (const issue of action.issues) {
        (issuesByPath[issue.path] ??= []).push(issue);
      }
      return { ...state, issuesByPath };
    }
    case "cssReport":
      return { ...state, cssReport: action.report };
  }
}

export function useBuilderStore(initial: {
  definition: FormDefinition;
  revision: number;
  keysLocked: boolean;
}) {
  const [state, send] = useReducer(reducer, initial, ({ definition, revision, keysLocked }) => ({
    def: definition,
    past: [],
    future: [],
    selection: { kind: "form" },
    saveState: "saved",
    revision,
    keysLocked,
    savedDef: definition,
    issuesByPath: {},
    cssReport: [],
  } satisfies State));

  return {
    def: state.def,
    selection: state.selection,
    keysLocked: state.keysLocked,
    issuesByPath: state.issuesByPath,
    cssReport: state.cssReport,
    select: (selection: Selection) => send({ type: "select", selection }),
    dispatch: (command: Command | null) => send({ type: "dispatch", command }),
    undo: () => send({ type: "undo" }),
    redo: () => send({ type: "redo" }),
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    dirty: state.def !== state.savedDef,
    saveState: state.saveState,
    markSaved: (revision: number, def: FormDefinition) => send({ type: "saved", revision, def }),
    markConflict: (revision: number) => send({ type: "conflict", revision }),
    markError: () => send({ type: "error" }),
    setKeysLocked: (keysLocked: boolean) => send({ type: "keysLocked", keysLocked }),
    setIssues: (issues: Issue[]) => send({ type: "issues", issues }),
    setCssReport: (report: CssReportEntry[]) => send({ type: "cssReport", report }),
  };
}
