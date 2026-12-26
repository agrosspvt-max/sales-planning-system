"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatDMY } from "@/lib/date-format";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/layout/page-header";
import type { Generation, workspaceStatus } from "./workspace.server";

type Status = Awaited<ReturnType<typeof workspaceStatus>>;
type Kind = "DEFAULT" | "FRESH";
const URL_ = "/api/testing/workspace";
const RESET_TEXT: Record<Kind, { title: string; text: string }> = {
  DEFAULT: { title: "Reset to Default", text: "Everything in this testing copy is deleted and the original dummy company is built again, with its dates moved to today." },
  FRESH: { title: "Generate Fresh Data", text: "Everything in this testing copy is deleted and a different dummy company is built: new names, plans and transactions." },
};

/** Testing Workspace Settings: keep testing, start over, or let the dummy company work another day. */
export function TestingSettings({ owner }: { owner: boolean }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["testing-workspace"], queryFn: () => api.get<Status>(URL_), enabled: owner, staleTime: 0 });
  const [building, setBuilding] = useState<Generation | null>(null);
  const [work, setWork] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [asking, setAsking] = useState<Kind | null>(null);
  const [word, setWord] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [count, setCount] = useState("12");
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  if (!owner) return (
    <div className="space-y-4">
      <PageHeader title="Testing Workspace Settings" />
      <p className="text-sm text-muted-foreground">These controls belong to your own account. Choose Super Admin in “Test as” above to open them.</p>
    </div>
  );
  if (error) return <p role="alert" className="text-sm text-destructive">{(error as Error).message}</p>;
  if (!data) return <Skeleton className="h-64 w-full" />;

  /** Runs the steps one after another. Leaving the page only pauses it. */
  async function build(from: Generation) {
    let now: Generation | null = from;
    setNote(null);
    try {
      while (now?.status === "RUNNING" && here.current) { setBuilding(now); now = await api.post<Generation | null>(URL_, { action: "step", step: now.step }); }
      if (!here.current) return;
      if (now?.status === "DONE") setNote({ text: "The dummy company is ready." });
      if (now?.status === "FAILED") setNote({ text: `Stopped at “${now.name}”: ${now.error}`, bad: true });
    } catch (e) { setNote({ text: `${(e as Error).message} You can continue the build below.`, bad: true }); }
    setBuilding(null);
    void qc.resetQueries(); // nothing of the previous company stays, and the Test as list is read again
  }
  async function reset(kind: Kind) {
    setAsking(null); setWord("");
    try { await build(await api.post<Generation>(URL_, { action: "reset", kind, confirm: "RESET" })); } catch (e) { setNote({ text: (e as Error).message, bad: true }); }
  }
  async function run(name: string, body: unknown, say: (result: never) => string) {
    setWork(name); setNote(null);
    try { setNote({ text: say((await api.post(URL_, body)) as never) }); void qc.invalidateQueries(); } catch (e) { setNote({ text: (e as Error).message, bad: true }); }
    setWork(null);
  }
  const saidDaily = (r: { days: number; full: number; other: number; skipped: string[]; remaining: number }) => r.days === 0
    ? "Every day up to today is already there. Choose officers to submit their work for today."
    : [`${r.days === 1 ? "One day" : `${r.days} days`} simulated: ${r.full} officer days submitted in full${r.other ? `, ${r.other} left unfinished` : ""}.`, r.remaining ? `${r.remaining} more days are waiting; press the button again.` : "", r.skipped.length ? `Left out: ${r.skipped.join("; ")}.` : ""].filter(Boolean).join(" ");
  const saidTally = (r: { added: number; edited: number; cancelled: number; deleted: number; note: string }) => `${r.added} new entries. ${r.note ? `Earlier entries changed: ${r.note}.` : ""} Sales, Recovery and ledger figures are up to date.`;

  const made = data.generation, ready = made?.status === "DONE", locked = !!work || !!building;
  const spinner = (name: string) => work === name && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />;
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Testing Workspace Settings" />
      {note && <p role={note.bad ? "alert" : "status"} className={note.bad ? "rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" : "rounded-md border bg-muted/50 px-3 py-2 text-sm"}>{note.text}</p>}

      <Card>
        <CardHeader><CardTitle>Dummy company</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {building ? <div className="space-y-2" aria-live="polite">
            <p className="font-medium">Building the dummy company. Keep this page open.</p>
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Build progress" aria-valuemin={0} aria-valuemax={building.total} aria-valuenow={building.step}><div className="h-full bg-orange-500 transition-[width]" style={{ width: `${(building.step / building.total) * 100}%` }} /></div>
            <p className="text-muted-foreground">Step {Math.min(building.step + 1, building.total)} of {building.total}{building.name && ` · finished: ${building.name}`}</p>
          </div> : ready ? <>
            <p>{data.dealers} dealers and {data.officers} Sales Officers, built on {formatDMY(made.today)}{made.seed === "default" ? " from the original dataset" : " as fresh data"}. Activity runs to {formatDMY(data.lastDay ?? made.today)}.</p>
            <p className="text-muted-foreground">Everything you change here stays: across accounts, browsers and new versions of the site.</p>
            <Button asChild variant="outline"><a href="/dashboard">Continue Testing</a></Button>
          </> : made?.status === "RUNNING" ? <>
            <p>The build stopped at step {made.step + 1} of {made.total}.</p>
            <Button onClick={() => void build(made)} disabled={data.busy || locked}>Continue the build</Button>
          </> : <>
            <p>{made ? "The last build did not finish, so the dummy company is incomplete." : "This testing copy is still empty."}</p>
            <Button onClick={() => void reset("DEFAULT")} disabled={locked}>{made ? "Start the build again" : "Build the dummy company"}</Button>
          </>}
        </CardContent>
      </Card>

      {ready && !building && <>
        <Card>
          <CardHeader><CardTitle>Simulate Daily Activity</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">About half of the Sales Officers submit their plan and report each working day; the others leave theirs unfinished. Entries you made yourself are never changed.</p>
            <Button disabled={locked} onClick={() => void run("daily", { action: "daily", officerIds: null }, saidDaily)}>{spinner("daily")}Simulate up to today</Button>
            <fieldset className="space-y-2 border-t pt-3">
              <legend className="sr-only">Submit today’s work for chosen officers</legend>
              <p className="font-medium">Submit today’s plan and report for</p>
              <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">{data.people.map((p) => <label key={p.id} className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={chosen.includes(p.id)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, p.id] : c.filter((x) => x !== p.id)))} />{p.name}<span className="text-muted-foreground">{p.state}</span></label>)}</div>
              <Button variant="outline" disabled={locked || !chosen.length} onClick={() => void run("chosen", { action: "daily", officerIds: chosen }, saidDaily)}>{spinner("chosen")}Submit for chosen officers</Button>
            </fieldset>
            <label className="flex items-center gap-2 border-t pt-3"><input type="checkbox" className="h-4 w-4" checked={data.automatic} disabled={locked} onChange={(e) => void run("auto", { action: "automatic", on: e.target.checked }, () => "Saved.")} />Do this by itself every morning for the day before</label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Simulate Tally Activity</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">Adds bills, payments and returns dated today, changes a few earlier ones, and reads them in the way the office connector does. The real Tally is never contacted.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="space-y-1"><span className="block font-medium">New entries</span><Input type="number" min={1} max={60} value={count} onChange={(e) => setCount(e.target.value)} className="w-28" /></label>
              <Button disabled={locked || !(+count >= 1 && +count <= 60)} onClick={() => void run("tally", { action: "tally", count: Math.floor(+count) }, saidTally)}>{spinner("tally")}Add entries and refresh</Button>
              <Button variant="outline" disabled={locked} onClick={() => void run("failure", { action: "tally-failure" }, () => "The first attempt failed on purpose and the next one succeeded. Both are in Tally Connection.")}>{spinner("failure")}Simulate a failed refresh</Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Start over</CardTitle></CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
            {(["DEFAULT", "FRESH"] as const).map((kind) => <div key={kind} className="flex flex-col items-start gap-2"><p className="grow text-muted-foreground">{RESET_TEXT[kind].text}</p><Button variant="outline" disabled={locked} onClick={() => { setWord(""); setAsking(kind); }}>{RESET_TEXT[kind].title}</Button></div>)}
          </CardContent>
        </Card>
      </>}

      <Dialog open={!!asking} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{asking && RESET_TEXT[asking].title}</DialogTitle>
            <DialogDescription>{asking && RESET_TEXT[asking].text} Your own access stays. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <label className="space-y-1 text-sm"><span>Type RESET to confirm</span><Input autoFocus value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" /></label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>Cancel</Button>
            <Button variant="destructive" disabled={word !== "RESET"} onClick={() => asking && void reset(asking)}>Delete and build again</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
