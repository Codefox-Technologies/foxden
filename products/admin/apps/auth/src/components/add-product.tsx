"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { Button, buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { Steps } from "@brand/react/Navigation";
import { Alert } from "@brand/react/Notice";
import { Skeleton } from "@brand/react/Skeleton";
import { Spinner } from "@brand/react/Spinner";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { formatDuration } from "@codefox/shared/format/index.ts";
import { listInstallableAction } from "@/app/(console)/server-actions";
import { AppMark } from "@/components/app-mark";
import { useServerJob, type Run } from "@/components/server-op";
import type { Installable } from "@/modules/server-control/readers";

/** The seconds since a job started, counted on screen while it runs. */
function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, Math.round((now - since) / 1000));
}

/**
 * Where an install is, from the one thing the page can see: whether the console answers. Admin restarts in the
 * middle to pick the new product up, so the questions about the job go unanswered for a moment; that is the
 * second step, and what comes after it is the third. Nothing here is a guess at a percentage.
 */
function installSteps(name: string, run: Extract<Run, { state: "running" }>) {
  const at = run.quiet ? 1 : run.restarted ? 2 : 0;
  const status = (step: number) => (step < at ? "done" as const : step === at ? "current" as const : "upcoming" as const);
  return [
    { label: `Installing ${name}`, description: "Its files are fetched and its database is made. Your other products keep running.", status: status(0) },
    { label: "Admin restarts", description: "Admin picks the new product up. This page waits, and carries on by itself.", status: status(1) },
    { label: `Connecting ${name}`, description: "To Admin, for sign-in and people, and to your other products.", status: status(2) },
  ];
}

/**
 * One more product on this server, in one dialog from the list to the end. The list is what the server says it
 * does not have yet and whether each would fit; it is asked for when the dialog opens, because the server works
 * each answer out with a dry install, which takes a few seconds. Choosing one asks once, in the same dialog; while
 * it installs the dialog says which step it is on and for how long; and it ends with the product's name and the
 * way to see it on Products. A product that does not fit says why and has no button.
 */
export function AddProduct() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [products, setProducts] = useState<readonly Installable[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Installable | null>(null);
  const [installed, setInstalled] = useState<Installable | null>(null);
  const { run, start, reset } = useServerJob(chosen ? `${chosen.name} is installed.` : "The product is installed.", () => {
    // It is on the server now: out of the list of what could be added, and named as done.
    setInstalled(chosen);
    setProducts((list) => (list && chosen ? list.filter((row) => row.product !== chosen.product) : list));
  });
  const running = run.state === "running" ? run : null;
  const elapsed = useElapsed(running ? running.since : null);

  const load = async () => {
    setProducts(null); setError(null);
    try {
      const answer = await listInstallableAction();
      if (answer.ok) setProducts(answer.products); else setError(answer.error);
    } catch {
      setError("Admin could not ask the server. Try again in a moment.");
    }
  };
  const back = () => { setChosen(null); setInstalled(null); reset(); };
  const add = () => {
    if (!chosen) return;
    const form = new FormData();
    form.set("op", "product-add");
    form.set("product", chosen.product);
    void start(form);
  };
  const show = () => { setOpen(false); back(); router.refresh(); };

  return (
    <Dialog open={open} onOpenChange={(next) => {
      setOpen(next);
      // An install that is running, or has just ended or failed, is what the dialog shows when it is opened again.
      if (next && run.state === "idle" && installed === null) { back(); void load(); }
    }}>
      <DialogTrigger className={buttonClass({ variant: "secondary" })}><Icon name="package" />Add a product</DialogTrigger>
      <DialogContent closeLabel="Close">
        {installed !== null ? <>
          <DialogTitle>{installed.name} is installed</DialogTitle>
          <DialogDescription>It is running and connected to Admin and your other products.</DialogDescription>
          <div className="mt-4"><Alert tone="success" title={`${installed.name} is ready`}>To let people use it, give them access on People.</Alert></div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => { back(); void load(); }}>Add another</Button>
            <Button type="button" variant="primary" onClick={show}>Show it on Products</Button>
          </DialogFooter>
        </> : running !== null && chosen !== null ? <>
          <DialogTitle>Adding {chosen.name}</DialogTitle>
          <DialogDescription>This takes a few minutes. Close this and carry on: it keeps going and says so when it is done.</DialogDescription>
          <div className="mt-4 grid gap-4">
            <Steps orientation="vertical" aria-label={`Adding ${chosen.name}`} items={installSteps(chosen.name, running)} />
            <p className="fx-hint flex items-center gap-2" role="status"><Spinner size="sm" label="Working" />{running.quiet ? "Admin is restarting, as expected. Nothing is wrong." : "Working."} {formatDuration(elapsed)} so far.</p>
          </div>
        </> : chosen !== null ? <>
          <DialogTitle>Add {chosen.name} to this server?</DialogTitle>
          <DialogDescription>This takes a few minutes. Your other products keep running. Admin restarts once, and this page carries on by itself.</DialogDescription>
          {run.state === "failed" && <div className="mt-4"><Alert tone="danger" title={run.asked ? `${chosen.name} was not installed` : "Not started"}>{run.error}</Alert></div>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={back}>Back</Button>
            <Button type="button" variant="primary" onClick={add}>{run.state === "failed" ? "Try again" : `Add ${chosen.name}`}</Button>
          </DialogFooter>
        </> : <>
          <DialogTitle>Add a product</DialogTitle>
          <DialogDescription>It is installed here and connected to Admin and your other products. This takes a few minutes.</DialogDescription>
          {products === null && error === null && <div className="mt-4 grid gap-3" role="status">
            <p className="fx-hint flex items-center gap-2"><Spinner size="sm" label="Working" />Asking the server what would fit. This takes about ten seconds.</p>
            {[0, 1, 2].map((row) => <span key={row} className="flex items-center gap-3"><Skeleton width={32} height={32} /><Skeleton width="40%" height={16} /></span>)}
          </div>}
          {error !== null && <div className="mt-4"><Alert tone="danger" title="The server did not say" action={<Button type="button" variant="secondary" size="sm" onClick={() => void load()}>Ask again</Button>}>{error}</Alert></div>}
          {products !== null && products.length === 0 && <p className="fx-hint mt-4">Every product is already on this server.</p>}
          {products !== null && products.length > 0 && <ul className="mt-4 grid gap-3" aria-label="Products you can add">
            {products.map((product) => <li key={product.product} className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-3"><AppMark appId={product.product as AppId} className="size-8" /><span className="grid min-w-0"><strong>{product.name}</strong>{!product.fits && <span className="fx-hint">{product.why ?? "This server does not have room for it."}</span>}</span></span>
              {product.fits && <Button type="button" variant="secondary" size="sm" onClick={() => { reset(); setChosen(product); }}>Add</Button>}
            </li>)}
          </ul>}
        </>}
      </DialogContent>
    </Dialog>
  );
}
