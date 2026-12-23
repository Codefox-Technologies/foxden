"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { AppAction } from "@/packages/brand/react/OtherApp";
import { FENNEC_CONTACT_WINDOW, type ContactView } from "@/lib/fennec/contact-view";
import { request, toastFailure } from "../admin/ui";
import { madeInApp } from "@/packages/brand/react/made-in-app";
import styles from "./FennecContact.module.css";

/**
 * Who Fennec has on one call, for the card that draws it. A ringing or live call arrives with Fennec's answer on its
 * offer (`given`); a card with none of its own (the wrap-up of a call she dialled, or after a reload: `undefined`)
 * asks once for the call (`GET /api/agent/fennec-lead`). `added` replaces either with the lead just added, so the card
 * names the caller at once and never waits on the next poll.
 */
export function useCallFennec(callId: string | undefined, given: ContactView | null | undefined): [ContactView | null | undefined, (contact: ContactView) => void] {
  const [own, setOwn] = useState<{ callId: string; contact: ContactView | null } | null>(null);
  const asks = !!callId && given === undefined;
  useEffect(() => {
    if (!asks || !callId) return;
    const controller = new AbortController();
    request<{ contact: ContactView | null }>(`/api/agent/fennec-lead?interactionId=${encodeURIComponent(callId)}`, "GET", undefined, controller.signal)
      .then(answer => { if (!controller.signal.aborted) setOwn(now => now?.callId === callId && now.contact?.people.length ? now : { callId, contact: answer.contact }); })
      .catch(() => { /* no answer: the card shows the number alone, as with no link */ });
    return () => controller.abort();
  }, [asks, callId]);
  const mine = callId && own?.callId === callId ? own.contact : undefined;
  return [mine?.people.length || given === undefined ? mine ?? given : given, contact => { if (callId) setOwn({ callId, contact }); }];
}

/** A ring, then the call it becomes, are one ask. The last few calls' answers only. */
const asked = new Map<string, Promise<string[]>>();
function worthKnowing(callId: string): Promise<string[]> {
  let answer = asked.get(callId);
  if (!answer) {
    answer = request<{ know: string[] }>(`/api/agent/fennec-lead?about=know&interactionId=${encodeURIComponent(callId)}`, "GET").then(a => a.know);
    asked.set(callId, answer);
    // No answer is not kept: the call may ask again where the ring could not.
    answer.catch(() => asked.delete(callId));
    for (const old of asked.keys()) { if (asked.size <= 10) break; asked.delete(old); }
  }
  return answer;
}

/**
 * What is worth knowing before talking to the one person on a call, in Fennec's words: what they have not answered,
 * what is still to do for them, what was last said. It arrives after the card, and nothing is drawn until then or when
 * there is nothing to say.
 */
export function WorthKnowing({ callId }: { callId: string }) {
  const [know, setKnow] = useState<{ callId: string; lines: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    worthKnowing(callId).then(lines => { if (live) setKnow({ callId, lines }); }).catch(() => { /* the card stands without it */ });
    return () => { live = false; };
  }, [callId]);
  if (know?.callId !== callId || !know.lines.length) return null;
  return <ul className={styles.know} aria-label="Worth knowing, from Customers" data-worth-knowing>{know.lines.map(line => <li key={line}>{line}</li>)}</ul>;
}

/**
 * "Add as a lead", beside "Not in Fennec": the caller of this call becomes a lead in Fennec, with the call's number,
 * the name typed here when she asked for it, and a link back to the call (`POST /api/agent/fennec-lead`). Fennec's
 * answer is the card to draw (`onAdded`): the lead, with "Open in Customers".
 */
export function AddLeadButton({ callId, onAdded }: { callId: string; onAdded: (contact: ContactView) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (open) setName(""); }, [open]);

  async function add(event: FormEvent) {
    event.preventDefault();
    setAdding(true);
    try {
      const answer = await request<{ contact: ContactView; created: boolean }>("/api/agent/fennec-lead", "POST", { interactionId: callId, ...(name.trim() ? { name: name.trim() } : {}) });
      const made = answer.contact.people[0];
      madeInApp({ app: "fennec", says: answer.created ? "Lead added" : "Already a lead", name: made?.name, href: made?.url, target: FENNEC_CONTACT_WINDOW });
      setOpen(false);
      onAdded(answer.contact);
    } catch (error) { toastFailure("Not added to Customers", error); }
    finally { setAdding(false); }
  }

  return <>
    <AppAction app="fennec" size="xs" variant="ghost" onClick={() => setOpen(true)} data-fennec-add-lead>Add as a lead</AppAction>
    <Dialog open={open} onOpenChange={next => { if (!adding) setOpen(next); }}>
      <DialogContent size="sm" closeLabel="Close" dismissible={!adding}>
        <form onSubmit={add} noValidate>
          <DialogTitle>Add as a lead in Customers</DialogTitle>
          <DialogDescription>The caller becomes a lead in Customers, with this call’s number and a link back to the call.</DialogDescription>
          <Field label="Their name" optional hint="Leave it empty if you did not get a name. The lead is then named by the number.">
            <Input name="name" autoComplete="off" maxLength={200} value={name} onValueChange={setName} autoFocus />
          </Field>
          <DialogFooter>
            <Button type="button" disabled={adding} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={adding}>Add as a lead</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
