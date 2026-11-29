import { useEffect, useId, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { EditorBubble, EditorFrame, EditorSuggestions, EditorToolbar, EDITOR_CONTENT_CLASS, type EditorCommands, type EditorCommand, type EditorAttrs, type SelectionRect } from '@brand/react/Editor';
import { VersionDiff } from '@brand/react/VersionDiff';
import { suggestionAria, suggestionKey, type EditorTool } from '@brand/react/editor-state';
import { Person } from '@brand/react/Avatar';
import { FieldError } from '@brand/react/controls';
import { Segmented } from '@brand/react/Filter';
import { Switch } from '@brand/react/Choice';
import type { IconName } from '@brand/react/icons';
import { Force, InUse, Page, Section, Specimen } from '../kit';

/* A contenteditable stand-in for the engine. Fennec and Vulpes wire the same
 * three answers to Tiptap; here document.execCommand does the editing, which is
 * enough to show the chrome working. None of this belongs to the library. */
const TAGS: Partial<Record<EditorCommand, string>> = { bold: 'B,STRONG', italic: 'I,EM', underline: 'U', strike: 'S,STRIKE,DEL', code: 'CODE', bulletList: 'UL', orderedList: 'OL', blockquote: 'BLOCKQUOTE', link: 'A', paragraph: 'P' };
const EXEC: Partial<Record<EditorCommand, string>> = { bold: 'bold', italic: 'italic', underline: 'underline', strike: 'strikeThrough', bulletList: 'insertUnorderedList', orderedList: 'insertOrderedList', undo: 'undo', redo: 'redo' };
function ancestors(node: Node | null, root: HTMLElement | null): string[] {
  const names: string[] = [];
  for (let at: Node | null = node; at && at !== root; at = at.parentNode) if (at instanceof HTMLElement) names.push(at.tagName);
  return names;
}
type Suggest = { kind: 'slash' | 'mention'; query: string; caret: { left: number; bottom: number } };
function useStandIn(initial: string) {
  const ref = useRef<HTMLDivElement>(null);
  const saved = useRef<Range | null>(null);
  const edits = useRef({ done: 0, undone: 0 });
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [text, setText] = useState('');
  const [rect, setRect] = useState<SelectionRect | null>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  useEffect(() => {
    if (ref.current && !ref.current.innerHTML) ref.current.innerHTML = initial;
    setText(ref.current?.innerText ?? '');
    const onSelection = () => {
      const selection = document.getSelection();
      if (!selection?.rangeCount || !ref.current?.contains(selection.anchorNode)) return;
      const range = selection.getRangeAt(0);
      saved.current = range.cloneRange();
      const box = range.getBoundingClientRect();
      setRect(range.collapsed ? null : { top: box.top, left: box.left, bottom: box.bottom, right: box.right, width: box.width, height: box.height });
      // A slash at the start of a block, or an @ after a space, opens a suggestion list at the caret.
      const before = range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE ? (range.startContainer.textContent ?? '').slice(0, range.startOffset) : '';
      const slash = /^\/(\w*)$/.exec(before), mention = /(?:^|\s)@(\w*)$/.exec(before);
      const caret = range.getClientRects()[0] ?? box;
      setSuggest(slash ? { kind: 'slash', query: slash[1]!, caret: { left: caret.left, bottom: caret.bottom } } : mention ? { kind: 'mention', query: mention[1]!, caret: { left: caret.left, bottom: caret.bottom } } : null);
      redraw();
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, [initial]);
  const restore = () => {
    ref.current?.focus({ preventScroll: true });
    if (saved.current) { const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(saved.current); }
  };
  const at = () => ancestors(saved.current?.startContainer ?? null, ref.current);
  const commands: EditorCommands = {
    isActive(command: EditorCommand, attrs?: EditorAttrs) {
      if (command === 'heading') return at().includes(`H${attrs?.level}`);
      const tags = TAGS[command]?.split(',');
      return !!tags && at().some(tag => tags.includes(tag));
    },
    can(command: EditorCommand) {
      if (command === 'undo') return edits.current.done > 0;
      if (command === 'redo') return edits.current.undone > 0;
      if (command === 'link') return !!saved.current && !saved.current.collapsed;
      return true;
    },
    run(command: EditorCommand, attrs?: EditorAttrs) {
      restore();
      const selection = document.getSelection()!;
      if (command === 'heading') document.execCommand('formatBlock', false, `h${attrs?.level ?? 2}`);
      else if (command === 'paragraph') document.execCommand('formatBlock', false, 'p');
      else if (command === 'blockquote') document.execCommand('formatBlock', false, commands.isActive('blockquote') ? 'p' : 'blockquote');
      else if (command === 'link') document.execCommand('createLink', false, attrs?.href ?? '');
      else if (command === 'unlink') {
        const link = (selection.anchorNode?.parentElement)?.closest('a');
        if (link) { const range = document.createRange(); range.selectNodeContents(link); selection.removeAllRanges(); selection.addRange(range); }
        document.execCommand('unlink');
      } else if (command === 'code') {
        const code = (selection.anchorNode?.parentElement)?.closest('code');
        if (code) code.replaceWith(...code.childNodes);
        else if (!selection.isCollapsed) { const range = selection.getRangeAt(0); const wrap = document.createElement('code'); wrap.append(range.extractContents()); range.insertNode(wrap); }
      } else if (EXEC[command]) document.execCommand(EXEC[command]!);
      if (command === 'undo') { edits.current.done--; edits.current.undone++; } else if (command === 'redo') { edits.current.done++; edits.current.undone--; } else { edits.current.done++; edits.current.undone = 0; }
      setText(ref.current?.innerText ?? '');
      redraw();
    },
    linkAt() { return (saved.current?.startContainer.parentElement)?.closest('a')?.getAttribute('href') ?? undefined; },
  };
  const onInput = () => { edits.current.done++; edits.current.undone = 0; setText(ref.current?.innerText ?? ''); redraw(); };
  return { ref, commands, text, rect, suggest, setSuggest, onInput, restore };
}

const SLASH: { value: string; label: string; detail: string; icon: IconName; command: EditorCommand; attrs?: EditorAttrs }[] = [
  { value: 'text', label: 'Text', detail: 'A plain paragraph', icon: 'pilcrow', command: 'paragraph' },
  { value: 'h1', label: 'Heading 1', detail: 'The page’s main sections', icon: 'heading-1', command: 'heading', attrs: { level: 1 } },
  { value: 'h2', label: 'Heading 2', detail: 'A section within a section', icon: 'heading-2', command: 'heading', attrs: { level: 2 } },
  { value: 'h3', label: 'Heading 3', detail: 'A small heading', icon: 'heading-3', command: 'heading', attrs: { level: 3 } },
  { value: 'bullets', label: 'Bulleted list', detail: 'Points in no order', icon: 'list', command: 'bulletList' },
  { value: 'numbers', label: 'Numbered list', detail: 'Steps in order', icon: 'list-ordered', command: 'orderedList' },
  { value: 'quote', label: 'Quote', detail: 'Someone’s own words', icon: 'text-quote', command: 'blockquote' },
];
const PEOPLE = [
  { value: 'priya', label: 'Priya Raman', detail: 'Account director, Lumenworks' },
  { value: 'marcus', label: 'Marcus Ellery', detail: 'Delivery lead' },
  { value: 'dana', label: 'Dana Whitfield', detail: 'Northwind, procurement' },
  { value: 'raj', label: 'Raj Mehta', detail: 'Clinical lead' },
];

const PAGE_V4 = `Running objections

What prospects push back on, and what they keep asking for.

Happy with what we have. This answer grew by one, to 4 companies. Most were short cold calls.

Not now. Four companies said the timing was wrong, usually because a budget had closed.

We build in-house. Still the largest theme overall, at 9 companies.`;
const PAGE_HTML = `<h2>Running objections</h2><p>What prospects push back on, and what they keep asking for, from meetings, calls and lead notes.</p><p><strong>Happy with what we have.</strong> This answer grew by three, to 7 companies. Most were short cold calls.</p><p>We build in-house. Still the largest theme overall, at 9 companies.</p><p>Type / for a block, or @ to mention someone.</p>`;

function StandInEditor({ tools, label = 'Page text', bubble = false, placeholder, onText, html = PAGE_HTML, footer, invalid, disabled }: { tools?: readonly EditorTool[]; label?: string; bubble?: boolean; placeholder?: string; onText?: (text: string) => void; html?: string; footer?: (text: string) => ReactNode; invalid?: string; disabled?: boolean }) {
  const editor = useStandIn(html);
  const id = useId(), listId = `${id}-suggest`, errorId = `${id}-error`;
  const [active, setActive] = useState(0);
  const options = editor.suggest ? (editor.suggest.kind === 'slash' ? SLASH : PEOPLE).filter(option => option.label.toLowerCase().includes(editor.suggest!.query.toLowerCase())) : [];
  const open = !!editor.suggest && !disabled;
  useEffect(() => { onText?.(editor.text); }, [editor.text, onText]);
  useEffect(() => setActive(0), [editor.suggest?.kind, editor.suggest?.query]);
  const pick = (value: string) => {
    const suggest = editor.suggest!;
    editor.restore();
    const selection = document.getSelection()!;
    // Remove what was typed to open the list, then act.
    for (let i = 0; i <= suggest.query.length; i++) selection.modify('extend', 'backward', 'character');
    document.execCommand('delete');
    editor.setSuggest(null);
    if (suggest.kind === 'mention') document.execCommand('insertText', false, `@${PEOPLE.find(p => p.value === value)!.label} `);
    else { const item = SLASH.find(s => s.value === value)!; editor.commands.run(item.command, item.attrs); }
    editor.onInput();
  };
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    const action = suggestionKey(event.key, active, options.length);
    if (!action) return;
    event.preventDefault();
    if (action === 'close') editor.setSuggest(null);
    else if (action === 'pick') { if (options[active]) pick(options[active]!.value); }
    else setActive(action.move);
  };
  const empty = !editor.text.trim();
  return <EditorFrame invalid={!!invalid} disabled={disabled} toolbar={<EditorToolbar commands={editor.commands} tools={tools} disabled={disabled} label={`${label} formatting`} />} footer={footer?.(editor.text)}>
    <div ref={editor.ref} className={EDITOR_CONTENT_CLASS} contentEditable={!disabled} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label}
      aria-invalid={!!invalid || undefined} aria-describedby={invalid ? errorId : undefined} aria-readonly={disabled || undefined} data-placeholder={placeholder} data-empty={(empty && placeholder) ? '' : undefined}
      {...suggestionAria(listId, open, active, options.length)} onInput={editor.onInput} onKeyDown={keyDown} onBlur={() => editor.setSuggest(null)} />
    {bubble && !disabled && <EditorBubble commands={editor.commands} rect={editor.rect} />}
    {open && <EditorSuggestions id={listId} label={editor.suggest!.kind === 'slash' ? 'Blocks' : 'People to mention'} anchor={editor.ref} caret={editor.suggest!.caret} options={options} active={active} onActive={setActive} onPick={option => pick(option.value)}
      emptyText={editor.suggest!.kind === 'slash' ? 'No block has that name.' : 'No one by that name.'}
      renderOption={editor.suggest!.kind === 'mention' ? option => <Person name={option.label} detail={option.detail} size="xs" /> : undefined} />}
    {invalid && <FieldError id={errorId}>{invalid}</FieldError>}
  </EditorFrame>;
}

const words = (text: string) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).length;
function PageInProgress() {
  const [text, setText] = useState('');
  const [view, setView] = useState<'inline' | 'split'>('inline');
  return <div style={{ display: 'grid', gap: 20 }}>
    <StandInEditor bubble onText={setText} footer={current => <><span>Draft, saved a moment ago</span><span>{words(current).toLocaleString('en-GB')} words</span></>} />
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <strong>Your draft against version 4</strong>
        <Segmented label="Comparison layout" size="sm" value={view} onValueChange={next => setView(next as 'inline' | 'split')} options={[{ value: 'inline', label: 'Inline' }, { value: 'split', label: 'Side by side' }]} />
      </div>
      <VersionDiff before={PAGE_V4} after={text} beforeLabel="Version 4" afterLabel="Your draft" view={view} />
    </div>
  </div>;
}

const NDA_V2 = `1. Purpose

Lumenworks and Northwind will share the information needed to prepare the proposed delivery programme.

2. Confidentiality

Each party will keep the other party’s information confidential and use it only for the work described in this agreement.

3. Term

This agreement ends two years after the date it is signed.

4. Return of information

At the end of the term each party returns or destroys the other’s information within 30 days.

5. Governing law

This agreement is governed by the law of England and Wales.

6. Notices

Notices are sent by email to the addresses on the signature page.

7. Signatures

Both parties sign electronically.`;
const NDA_V3 = `1. Purpose

Lumenworks and Northwind will share the information needed to prepare and deliver the proposed programme.

2. Confidentiality

Each party will keep the other party’s information strictly confidential and use it only for the work described in this agreement.

4. Return of information

At the end of the term each party returns or destroys the other’s information within 14 days, and confirms it in writing.

5. Governing law

This agreement is governed by the law of England and Wales.

6. Notices

Notices are sent by email to the addresses on the signature page.

7. Signatures

Both parties sign electronically.

3. Term

This agreement ends three years after the date it is signed.`;

export function WritingKitPage() {
  const [whitespace, setWhitespace] = useState(false);
  return <Page title="Writing and versions" lede="The chrome around a rich-text editor, wired to whichever engine the product runs, and what changed between two versions of a page or a document.">
    <InUse>
      <PageInProgress />
    </InUse>
    <Section title="EditorToolbar" lede="Marks, text styles, lists, quote, link, undo and redo. One tab stop, arrows between tools, pressed states read from the engine, Escape back to the text and Alt+F10 back to the tools.">
      <Specimen caption="The full set, on a page in Vulpes" wide><StandInEditor /></Specimen>
      <div className="sr-grid-2">
        <Specimen caption="Fennec's template set: what its sanitiser keeps"><StandInEditor label="Template body" tools={['bold', 'italic', 'underline', '|', 'bulletList', 'orderedList', '|', 'link']} html="<p>Hi {{first_name}}, thanks for your time today.</p>" /></Specimen>
        <Specimen caption="Read only: every tool unavailable, still findable"><StandInEditor label="Signed agreement" disabled html="<p>This version is signed and can no longer change.</p>" /></Specimen>
      </div>
      <div className="sr-grid-3">{['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`A tool, ${state}`}><Force state={state} target='[aria-label="Italic"]'><StandInEditor label={`Tools ${state}`} tools={['bold', 'italic', 'underline']} html="<p>Italic is forced to this state; a tool that is on at the selection shows pressed.</p>" /></Force></Specimen>)}</div>
      <Specimen caption="Bold and a bulleted list on at the selection, undo unavailable"><EditorToolbar label="Pressed states" commands={{ isActive: command => command === 'bold' || command === 'bulletList', can: command => command !== 'undo', run: () => {} }} /></Specimen>
      <Specimen caption="Narrow frame, 320px: the tools wrap"><div style={{ width: '100%', maxWidth: 320 }}><StandInEditor label="Narrow page" html="<p>The toolbar wraps onto a second line rather than scrolling sideways.</p>" /></div></Specimen>
    </Section>
    <Section title="EditorBubble" lede="Select text and the marks appear beside it. It never takes focus and keeps the selection when pressed; keyboard users have the toolbar, or Alt+F10 when the bubble is the only one.">
      <Specimen caption="Select a few words" wide><StandInEditor bubble tools={['text-style', '|', 'undo', 'redo']} html="<p>Select any of these words to format them from the bubble: bold, italic, a link or code.</p>" /></Specimen>
    </Section>
    <Section title="EditorSuggestions" lede="Type / at the start of a line for a block, or @ for a person. The list is the suite's ChoosingList: the text keeps focus, arrows move the highlight, Enter or Tab picks and Escape closes.">
      <Specimen caption="Slash commands and mentions" wide><StandInEditor tools={['bold', 'italic', '|', 'undo', 'redo']} html="<p>Start a new line with / or type @ after a space.</p>" /></Specimen>
    </Section>
    <Section title="EditorFrame" lede="The field around the editor: its edge, the focus ring round the whole field, an error, a read-only state and a footer for the save state or a count.">
      <div className="sr-grid-2">
        <Specimen caption="Empty, with a placeholder"><StandInEditor label="Meeting notes" placeholder="Write what was agreed…" html="" tools={['bold', 'italic', 'bulletList']} /></Specimen>
        <Specimen caption="Invalid, with its words"><StandInEditor label="Handover summary" invalid="Write at least a sentence for the next agent." html="" tools={['bold', 'italic', 'bulletList']} /></Specimen>
      </div>
    </Section>
    <Section title="VersionDiff" lede="What changed between two versions, word by word. A moved clause is shown honestly as removed where it was and added where it is; unchanged stretches fold away.">
      <Specimen caption="Mutual NDA, version 2 to version 3, side by side" wide><VersionDiff before={NDA_V2} after={NDA_V3} beforeLabel="Version 2" afterLabel="Version 3" view="split" /></Specimen>
      <Specimen caption="The same, inline, with every paragraph shown" wide><VersionDiff before={NDA_V2} after={NDA_V3} beforeLabel="Version 2" afterLabel="Version 3" context={Infinity} /></Specimen>
      <div className="sr-grid-2">
        <Specimen caption="Spacing: ignored, or every character"><div style={{ display: 'grid', gap: 12 }}><Switch label="Mark spacing changes" checked={whitespace} onCheckedChange={setWhitespace} /><VersionDiff before={'Payment is due  within 30 days.'} after={'Payment is due within 14 days.'} whitespace={whitespace ? 'exact' : 'ignore'} summary={false} /></div></Specimen>
        <Specimen caption="Side by side at 360px stacks, each side named"><div style={{ width: '100%', maxWidth: 360 }}><VersionDiff before={NDA_V2.split('\n\n').slice(0, 4).join('\n\n')} after={NDA_V3.split('\n\n').slice(0, 4).join('\n\n')} beforeLabel="Version 2" afterLabel="Version 3" view="split" /></div></Specimen>
      </div>
      <div className="sr-grid-2">
        <Specimen caption="No changes"><VersionDiff before={'Both parties sign electronically.'} after={'Both parties sign electronically.'} beforeLabel="Version 6" afterLabel="Version 7" /></Specimen>
        <Specimen caption="A page written from nothing"><VersionDiff before="" after={'Onboarding\n\nNew sites start on a Monday.'} beforeLabel="Empty page" afterLabel="Version 1" /></Specimen>
      </div>
    </Section>
  </Page>;
}
