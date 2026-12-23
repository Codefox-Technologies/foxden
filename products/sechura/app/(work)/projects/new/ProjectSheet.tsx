"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { Plus, X } from "lucide-react";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { Alert } from "@/packages/brand/react/Notice";
import { SearchSelect } from "@/packages/brand/react/SearchSelect";
import { formatDay, parseDay } from "@/components/ui/DatePicker";
import { ICON_SM } from "@/components/ui/icons";
import { usePeopleInAdmin } from "@/components/shell/WorkspaceContext";
import { notListed } from "@/lib/people/copy";
import { attempt } from "@/lib/ui/attempt";
import { pastedTasks, personNamed, plainDay } from "@/lib/ui/project-start";
import { counted } from "@/lib/ui/project-words";
import { startProjectAction } from "./actions";

/** `who` is a member's id; `name` is a pasted name that matched nobody, kept until someone is picked or it is let go. */
interface Line { id: number; what: string; who: string; name: string; when: string }
interface Draft { title: string; lines: Line[]; visibility: "org" | "private"; client: string }
interface Person { id: string; name: string; email: string }

const MAX = 200;
const blank = (id: number): Line => ({ id, what: "", who: "", name: "", when: "" });
const empty = (): Draft => ({ title: "", lines: [blank(1)], visibility: "org", client: "" });
const used = (l: Line) => !!(l.what.trim() || l.who || l.name || l.when.trim());
const dayOf = (text: string) => parseDay(plainDay(text));
/** A UUID for one start: every press of the same sheet sends it, so two presses make one project. */
const newOnce = () => crypto.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0]! & (15 >> (+c / 4)))).toString(16));

export function ProjectSheet({ me, applies, people, clients, workspace }: {
  me: string; applies: boolean; people: Person[]; clients: Array<{ key: string; name: string }>; workspace: string;
}) {
  const router = useRouter();
  const inAdmin = usePeopleInAdmin();
  const [draft, setDraft] = useState<Draft>(empty);
  const [kept, setKept] = useState(false);
  const [error, setError] = useState<{ text: string; reauth?: boolean }>();
  const [checked, setChecked] = useState(false);
  const [sent, setSent] = useState<{ title: string; tasks: number }>();
  const [pending, start] = useTransition();
  const once = useRef("");
  const next = useRef(2);
  const boxes = useRef(new Map<number, HTMLInputElement>());
  const focus = useRef<number | null>(null);
  const titleBox = useRef<HTMLInputElement>(null);
  const loaded = useRef(false);
  const store = `sechura:new-project:${me}`;
  const { title, lines, visibility, client } = draft;
  const dirty = !!title.trim() || lines.some(used);

  // What was typed is kept in this tab: going back, or signing in again, loses nothing.
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(store) ?? "null") as (Draft & { once: string }) | null;
      if (saved?.lines?.length) {
        once.current = saved.once;
        next.current = Math.max(...saved.lines.map((l) => l.id)) + 1;
        setDraft({ title: saved.title, lines: saved.lines, visibility: saved.visibility, client: saved.client });
        setKept(true);
      }
    } catch { /* a browser that keeps nothing starts empty */ }
    once.current ||= newOnce();
    loaded.current = true;
  }, [store]);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      if (dirty && !sent) sessionStorage.setItem(store, JSON.stringify({ ...draft, once: once.current }));
      else sessionStorage.removeItem(store);
    } catch { /* kept only while the page is open */ }
  }, [draft, dirty, sent, store]);
  useEffect(() => {
    if (!dirty || sent) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, sent]);
  useEffect(() => {
    if (focus.current === null) return;
    boxes.current.get(focus.current)?.focus();
    focus.current = null;
  });

  const patch = (p: Partial<Draft>) => { setDraft((d) => ({ ...d, ...p })); setError(undefined); };
  const edit = (id: number, p: Partial<Line>) => { setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.id === id ? { ...l, ...p } : l)) })); setError(undefined); };
  const addAfter = (at: number) => {
    if (lines.length >= MAX) return;
    const line = blank(next.current++);
    focus.current = line.id;
    patch({ lines: [...lines.slice(0, at + 1), line, ...lines.slice(at + 1)] });
  };
  const remove = (at: number) => {
    const rest = lines.filter((_, i) => i !== at);
    const left = rest.length ? rest : [blank(next.current++)];
    focus.current = left[Math.max(0, at - 1)]!.id;
    patch({ lines: left });
  };
  const paste = (at: number, e: ClipboardEvent<HTMLInputElement>) => {
    const tasks = pastedTasks(e.clipboardData.getData("text/plain"));
    if (!tasks?.length) return;
    e.preventDefault();
    const made = tasks.map((t): Line => {
      const hit = personNamed(people, t.who);
      const day = dayOf(t.when);
      return { id: next.current++, what: t.what, who: hit?.id ?? "", name: hit ? "" : t.who, when: day ? formatDay(day) : t.when };
    });
    // An empty line takes the paste's first task; a line with something on it keeps it, and they go below.
    const from = used(lines[at]!) ? at + 1 : at;
    const all = [...lines.slice(0, from), ...made, ...lines.slice(at + 1)];
    if (all.length > MAX) setError({ text: `A new project takes at most ${MAX} tasks, so ${counted(all.length - MAX, "pasted line")} didn't fit. Import a longer list from a file once the project exists.` });
    setDraft((d) => ({ ...d, lines: all.slice(0, MAX) }));
    if (all.length <= MAX) setError(undefined);
    focus.current = made[Math.min(made.length, MAX - from) - 1]?.id ?? null;
  };
  const keys = (at: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); addAfter(at); }
    else if (e.key === "Backspace" && !used(lines[at]!) && lines.length > 1) { e.preventDefault(); remove(at); }
  };

  const unnamed = lines.filter((l) => used(l) && !l.what.trim());
  const strangers = lines.filter((l) => l.name);
  const undated = lines.filter((l) => l.when.trim() && !dayOf(l.when));
  const tasks = lines.filter(used);
  const blocked = [
    unnamed.length && `${counted(unnamed.length, "line")} ${unnamed.length === 1 ? "has" : "have"} no task written`,
    strangers.length && `${counted(strangers.length, "name")} ${strangers.length === 1 ? "isn't" : "aren't"} anyone here`,
    undated.length && `${counted(undated.length, "date")} can't be read`,
  ].filter(Boolean).join(", ");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setChecked(true);
    if (!title.trim()) { titleBox.current?.focus(); return; }
    if (blocked) {
      const first = lines.find((l) => unnamed.includes(l) || strangers.includes(l) || undated.includes(l))!;
      boxes.current.get(first.id)?.focus();
      return;
    }
    setError(undefined);
    start(async () => {
      const res = await attempt(startProjectAction({
        once: once.current, title, visibility, client: client || null,
        tasks: tasks.map((l) => ({ title: l.what, who: l.who || null, due: l.when.trim() ? dayOf(l.when) : null })),
      }));
      if (!res.ok || !res.data) {
        // The server's own refusal made nothing, so the next press is a new start. With no answer at all the project may
        // exist: the same id finds it instead of making a second.
        if (res.code) once.current = newOnce();
        setError({ text: res.error ?? "That didn't work. Please try again.", reauth: res.code === "reauth_required" });
        return;
      }
      try { sessionStorage.removeItem(store); } catch { /* nothing was kept */ }
      setSent({ title: title.trim(), tasks: tasks.length });
      if (!res.data.waiting) router.push(`/b/${res.data.board}`);
    });
  };
  const startOver = () => { once.current = newOnce(); next.current = 2; setDraft(empty()); setKept(false); setError(undefined); setChecked(false); titleBox.current?.focus(); };

  if (sent && !applies) {
    return (
      <div className="sx-ps" role="status">
        <h2 className="sx-ps-done">“{sent.title}” is waiting for a manager</h2>
        <p>{sent.tasks ? `The project and its ${counted(sent.tasks, "task")} appear` : "The project appears"} once a manager approves it. Nothing has been made yet. It is under the managers' bell and on their Home.</p>
        <p className="sx-ps-after"><Link className="fx-btn fx-btn-primary" href="/settings/changes">See it waiting</Link><Link className="fx-btn fx-btn-ghost" href="/projects">Back to Projects</Link></p>
      </div>
    );
  }

  const clientName = clients.find((c) => c.key === client)?.name;
  const who = visibility === "org" ? `Everyone in ${workspace}`
    : applies ? "Only you and the people given a task" : "Only you, the people given a task and the manager who approves it";
  const sentence: LinkSentencePart[] = [
    {
      name: "Who can see it", words: who,
      picker: (close) => (
        <RadioGroup aria-label="Who can see it" value={visibility} onValueChange={(v) => { patch({ visibility: v as Draft["visibility"] }); close(); }}
          options={[{ value: "org", label: `Everyone in ${workspace}` }, { value: "private", label: "Only people added" }]} />
      ),
    },
    " can see it.",
    ...(clients.length ? [" It is for ", {
      name: "Which client it is for", words: clientName ?? "our own work",
      picker: (close: () => void) => (
        <RadioGroup aria-label="Which client it is for" value={client} onValueChange={(v) => { patch({ client: v }); close(); }}
          options={[{ value: "", label: "Our own work" }, ...clients.map((c) => ({ value: c.key, label: c.name }))]} />
      ),
    }, client ? ". The client is not told or shown anything." : "."] : []),
  ];

  return (
    <form className="sx-ps" onSubmit={submit} noValidate aria-label="New project">
      {kept && dirty && (
        <p className="sx-ps-kept" role="status">What you typed before is still here. <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={startOver}>Start over</button></p>
      )}
      <input ref={titleBox} className="sx-ps-title" aria-label="Project title" placeholder="Name the project" maxLength={200} autoFocus aria-required="true"
        aria-invalid={(checked && !title.trim()) || undefined} aria-describedby={checked && !title.trim() ? "ps-title-missing" : undefined}
        value={title} onChange={(e) => patch({ title: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); boxes.current.get(lines[0]!.id)?.focus(); } }} />
      {checked && !title.trim() && <p id="ps-title-missing" role="alert" className="fx-error sx-ps-note">Name the project first.</p>}

      <div className="sx-ps-head" aria-hidden="true"><span>Task</span><span>Who</span><span>By when</span></div>
      <ol className="sx-ps-lines" aria-label="Tasks">
        {lines.map((l, i) => {
          const day = l.when.trim() ? dayOf(l.when) : null;
          const badDay = !!l.when.trim() && !day;
          const noWhat = checked && used(l) && !l.what.trim();
          const n = i + 1;
          return (
            <li key={l.id} className="sx-ps-line">
              <input ref={(el) => { if (el) boxes.current.set(l.id, el); else boxes.current.delete(l.id); }} className="fx-input sx-ps-what"
                aria-label={`Task ${n}`} aria-invalid={noWhat || undefined} maxLength={500} enterKeyHint="next"
                placeholder={i === 0 ? "What needs doing? Paste a list to add many" : "Next task"}
                value={l.what} onChange={(e) => edit(l.id, { what: e.target.value })} onKeyDown={(e) => keys(i, e)} onPaste={(e) => paste(i, e)} />
              <SearchSelect className={l.who ? "fx-select sx-ps-who" : "fx-select sx-ps-who sx-ps-nobody"} aria-label={`Who does task ${n}`} aria-invalid={!!l.name || undefined}
                value={l.who} onChange={(e) => edit(l.id, { who: e.target.value, name: "" })}>
                <option value="">Who</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </SearchSelect>
              <input className="fx-input sx-ps-when" aria-label={`By when, task ${n}`} placeholder="By when" title="A date, like 3 Oct or 2026-10-03" enterKeyHint="next"
                aria-invalid={badDay || undefined} value={l.when} onChange={(e) => edit(l.id, { when: e.target.value })} onKeyDown={(e) => keys(i, e)}
                onBlur={() => { if (day) edit(l.id, { when: formatDay(day) }); }} />
              <button type="button" className="sx-icon-btn sx-ps-remove" aria-label={`Remove task ${n}`} title="Remove" disabled={lines.length === 1 && !used(l)} onClick={() => remove(i)}>
                <X {...ICON_SM} aria-hidden />
              </button>
              {(noWhat || l.name || badDay) && (
                <p className="fx-error sx-ps-note"><span>
                  {noWhat && <span>Write what the task is. </span>}
                  {l.name && <span>No one here is called “{l.name}”. Pick someone, or <button type="button" className="sx-ps-link" onClick={() => edit(l.id, { name: "" })}>leave it unassigned</button>. </span>}
                  {badDay && <span>“{l.when}” isn&apos;t a date. Try 3 Oct, or <button type="button" className="sx-ps-link" onClick={() => edit(l.id, { when: "" })}>leave it without one</button>.</span>}
                </span></p>
              )}
            </li>
          );
        })}
      </ol>
      <div className="sx-ps-more">
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={lines.length >= MAX} onClick={() => addAfter(lines.length - 1)}><Plus {...ICON_SM} aria-hidden />Add a task</button>
        {tasks.length > 1 && <span>{counted(tasks.length, "task")}</span>}
      </div>

      <div className="sx-ps-foot">
        <LinkSentence size="body" parts={sentence} />
        {!applies && <p className="sx-ps-wait">A manager approves new projects. This one and its tasks appear once they do, and the manager will own it.</p>}
        {(strangers.length > 0 || people.length === 1) && <p>{people.length === 1 && "Only you are here so far. "}{notListed(inAdmin)}</p>}
        {(strangers.length > 1 || undated.length > 1) && (
          <p className="sx-ps-fix">
            {blocked}.{" "}
            <button type="button" className="sx-ps-link" onClick={() => patch({ lines: lines.map((l) => ({ ...l, name: "", when: l.when.trim() && !dayOf(l.when) ? "" : l.when })) })}>Leave those blank</button>
          </p>
        )}
        {error && <Alert tone="danger" live="assertive">{error.text}{error.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
        <button type="submit" className="fx-btn fx-btn-primary sx-ps-go" disabled={pending || !!sent}>
          {pending || sent ? (applies ? "Starting…" : "Sending…") : applies ? "Start project" : "Propose project"}
        </button>
      </div>
    </form>
  );
}
