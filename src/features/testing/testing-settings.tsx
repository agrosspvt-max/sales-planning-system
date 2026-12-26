"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api, ApiRequestError } from "@/lib/api-client";
import { formatDMY, formatDateTimeDMY } from "@/lib/date-format";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/layout/page-header";
import type { Condition, Served } from "./company/connector.server";
import type { Scenario } from "./company/book";
import type { Generation, workspaceStatus } from "./workspace.server";

type Status = Awaited<ReturnType<typeof workspaceStatus>>;
type Kind = "DEFAULT" | "FRESH";
const URL_ = "/api/testing/workspace";
const RESET_TEXT: Record<Kind, { title: string; text: string }> = {
  DEFAULT: { title: "Reset to Default", text: "Everything in this testing copy is deleted and the original dummy company is built again, with its dates moved to today." },
  FRESH: { title: "Generate Fresh Data", text: "Everything in this testing copy is deleted and a different dummy company is built: new names, plans and transactions." },
};

const OFFICE: Record<Condition, string> = {
  WORKING: "Working normally", CLOSED: "Tally is closed", SLOW: "Tally answers too slowly", WRONG_COMPANY: "Another company is open in Tally",
  REFUSED: "Tally sends figures of another company", CUT_OFF: "The connection breaks while sending", OFFLINE: "The office computer is switched off",
};
const SCENARIOS: [Scenario, string, string][] = [
  ["RETURNS", "Sales returns", "Four dealers return part of a bill, with credit notes against it."],
  ["CHANGES", "Edit, cancel and delete entries", "Up to three of each, among this month’s entries."],
  ["RENAMED", "Rename a dealer’s ledger", "The same account under another name."],
  ["NEW_LEDGER", "Bill for an unknown dealer", "A party the app has never seen."],
  ["WRONG_PRODUCT", "Wrong product name in a bill", "A name that is not in the product list."],
  ["MISMATCH", "Balance does not agree with bills", "Outstanding and ledger differ for one dealer."],
  ["UNCLEAR_RECEIPT", "Receipt that names two parties", "The app refuses the Daybook of the month until it is put right."],
];
const CHANNEL: Record<Served["channel"], string> = { outstanding: "Outstanding", daybook: "Daybook", sales: "Sales", ledgers: "Ledger balances", dealers: "Dealer list" };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Testing Workspace Settings: keep testing, start over, or let the dummy company work another day. */
export function TestingSettings({ owner }: { owner: boolean }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["testing-workspace"], queryFn: () => api.get<Status>(URL_), enabled: owner, staleTime: 0, refetchInterval: (query) => (query.state.data?.running || query.state.data?.generation?.status === "RUNNING" ? 4000 : false) });
  const [building, setBuilding] = useState<Generation | null>(null);
  const [work, setWork] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [asking, setAsking] = useState<Kind | null>(null);
  const [word, setWord] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [count, setCount] = useState("12");
  const [scenario, setScenario] = useState<Scenario>("RETURNS");
  const active = useRef(false);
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

  /**
   * Runs the steps one after another. Leaving the page only pauses it. A step that fails leaves nothing behind, so it
   * is tried again; a lost connection or another tab doing the same work is waited for.
   */
  async function build(from: Generation) {
    if (active.current) return;
    active.current = true;
    let now: Generation | null = from, trouble = 0;
    setNote(null);
    while (now?.status === "RUNNING" && here.current) {
      setBuilding(now);
      try {
        const next: Generation | null = await api.post<Generation | null>(URL_, { action: "step", step: now.step });
        if (next?.error && (next.tries ?? 0) >= 3) { now = next; break; }
        trouble = next?.error ? trouble : 0; now = next;
      } catch (e) {
        const busy = e instanceof ApiRequestError && [409, 423].includes(e.status);
        if (!busy && ++trouble >= 5) { setNote({ text: `${(e as Error).message} You can continue the build below.`, bad: true }); break; }
        await wait(busy ? 3000 : 2000 * trouble);
        now = (await api.get<Status>(URL_).catch(() => null))?.generation ?? now;
      }
    }
    active.current = false;
    if (!here.current) return;
    if (now?.status === "DONE") setNote({ text: "The dummy company is ready." });
    else if (now?.error) setNote({ text: `The build stopped at ${now.error}. Nothing of that step was kept.`, bad: true });
    setBuilding(null);
    void qc.resetQueries(); // nothing of the previous company stays, and the Test as list is read again
  }
  async function reset(kind: Kind, confirmed = true) {
    setAsking(null); setWord(""); setNote(null); setWork("reset");
    try { const next = await api.post<Generation>(URL_, { action: "reset", kind, ...(confirmed ? { confirm: "RESET" } : {}) }); setWork(null); await build(next); } catch (e) { setNote({ text: (e as Error).message, bad: true }); }
    setWork(null);
  }
  async function run(name: string, body: unknown, say: (result: never) => string) {
    setWork(name); setNote(null);
    try { setNote({ text: say((await api.post(URL_, body)) as never) }); void qc.invalidateQueries(); } catch (e) { setNote({ text: (e as Error).message, bad: true }); }
    setWork(null);
  }
  type Daily = { days: number; full: number; other: number; skipped: string[]; remaining: number };
  /** Many missed days take several requests; each one saves what it finished. */
  async function daily(name: string, officerIds: string[] | null) {
    setWork(name); setNote(null);
    const sum: Daily = { days: 0, full: 0, other: 0, skipped: [], remaining: 0 };
    try {
      do {
        const r: Daily = await api.post<Daily>(URL_, { action: "daily", officerIds });
        sum.days += r.days; sum.full += r.full; sum.other += r.other; sum.skipped.push(...r.skipped); sum.remaining = r.remaining;
        if (r.remaining && here.current) setNote({ text: `${sum.days} days are finished, ${r.remaining} are left.` });
      } while (sum.remaining > 0 && here.current);
      setNote({ text: sum.days === 0 ? "Every day up to today is already there. Choose officers to submit their work for today."
        : [`${sum.days === 1 ? "One day" : `${sum.days} days`} simulated: ${sum.full} officer days submitted in full${sum.other ? `, ${sum.other} left unfinished` : ""}.`, sum.skipped.length ? `Left out: ${sum.skipped.join("; ")}.` : ""].filter(Boolean).join(" ") });
      void qc.invalidateQueries();
    } catch (e) { setNote({ text: `${(e as Error).message}${sum.days ? ` ${sum.days} days were finished and stay.` : ""}`, bad: true }); }
    setWork(null);
  }
  const saidRead = (served: Served[], condition: Condition) => {
    const bad = served.filter((s) => !s.ok);
    if (condition === "OFFLINE") return "The office computer is off, so nothing is read until it is on again.";
    if (bad.length) return `Reading failed for ${[...new Set(bad.map((s) => CHANNEL[s.channel]))].join(", ")}. The figures from before stay in place.`;
    return served.length ? "Sales, Recovery and ledger figures are up to date." : "Nothing was waiting to be read.";
  };
  const saidTally = (r: { added: number; note: string; served: Served[]; condition: Condition }) => [r.added ? `${r.added} new ${r.added === 1 ? "entry" : "entries"}.` : "", r.note ? `${r.note[0]!.toUpperCase()}${r.note.slice(1)}.` : "", saidRead(r.served, r.condition)].filter(Boolean).join(" ");

  const made = data.generation, ready = made?.status === "DONE", locked = !!work || !!building || (!!data.running && data.running !== "CONNECTOR");
  const spinner = (name: string) => work === name && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />;
  const progress = building ?? (made?.status === "RUNNING" && data.running === "BUILD" ? made : null);
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Testing Workspace Settings" />
      {note && <p role={note.bad ? "alert" : "status"} className={note.bad ? "rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" : "rounded-md border bg-muted/50 px-3 py-2 text-sm"}>{note.text}</p>}

      <Card>
        <CardHeader><CardTitle>Dummy company</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {progress ? <div className="space-y-2" aria-live="polite">
            <p className="font-medium">Building the dummy company. {building ? "Keep this page open." : "Another page is doing it. If that page was closed, you can continue here in a minute or two."}</p>
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Build progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.step}><div className="h-full bg-orange-500 transition-[width]" style={{ width: `${(progress.step / progress.total) * 100}%` }} /></div>
            <p className="text-muted-foreground">Step {Math.min(progress.step + 1, progress.total)} of {progress.total}{progress.name && ` · finished: ${progress.name}`}</p>
            {progress.error && <p>That step did not work and is being tried again.</p>}
          </div> : ready ? <>
            <p>{data.dealers} dealers and {data.officers} Sales Officers, built on {formatDMY(made.today)}{made.seed === "default" ? " from the original dataset" : " as fresh data"}. Activity runs to {formatDMY(data.lastDay ?? made.today)}.</p>
            <p className="text-muted-foreground">Everything you change here stays: across accounts, browsers and new versions of the site.</p>
            <Button asChild variant="outline"><a href="/dashboard">Continue Testing</a></Button>
          </> : made?.status === "RUNNING" ? <>
            <p>The build stopped at step {made.step + 1} of {made.total}. {made.error ? `${made.error}.` : "Everything up to there is kept."}</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void build(made)} disabled={locked}>Continue the build</Button>
              <Button variant="outline" onClick={() => { setWord(""); setAsking(made.seed === "default" ? "DEFAULT" : "FRESH"); }} disabled={locked}>Start again</Button>
            </div>
          </> : <>
            <p>This testing copy is still empty.</p>
            <Button onClick={() => void reset("DEFAULT", false)} disabled={locked}>{spinner("reset")}Build the dummy company</Button>
          </>}
        </CardContent>
      </Card>

      {ready && !progress && <>
        <Card>
          <CardHeader><CardTitle>Simulate Daily Activity</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">About half of the Sales Officers submit their plan and report each working day; the others leave theirs unfinished. New months and seasons get their plans as well. Entries you made yourself are never changed.</p>
            <Button disabled={locked} onClick={() => void daily("daily", null)}>{spinner("daily")}Simulate up to today</Button>
            <fieldset className="space-y-2 border-t pt-3">
              <legend className="sr-only">Submit today’s work for chosen officers</legend>
              <p className="font-medium">Submit today’s plan and report for</p>
              <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">{data.people.map((p) => <label key={p.id} className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={chosen.includes(p.id)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, p.id] : c.filter((x) => x !== p.id)))} />{p.name}<span className="text-muted-foreground">{p.state}</span></label>)}</div>
              <Button variant="outline" disabled={locked || !chosen.length} onClick={() => void daily("chosen", chosen)}>{spinner("chosen")}Submit for chosen officers</Button>
            </fieldset>
            <label className="flex items-center gap-2 border-t pt-3"><input type="checkbox" className="h-4 w-4" checked={data.automatic} disabled={locked} onChange={(e) => void run("auto", { action: "automatic", on: e.target.checked }, () => "Saved.")} />Do this by itself every morning for the day before</label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Simulate Tally Activity</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-sm">
            <p className="text-muted-foreground">A dummy Tally stands in for the office. It is read about every 15 minutes while this site is open, and whenever you press Refresh in Tally Connection. The real Tally is never contacted.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="space-y-1"><span className="block font-medium">New entries</span><Input type="number" min={1} max={60} value={count} onChange={(e) => setCount(e.target.value)} className="w-28" /></label>
              <Button disabled={locked || !(+count >= 1 && +count <= 60)} onClick={() => void run("tally", { action: "tally", count: Math.floor(+count), request: crypto.randomUUID() }, saidTally)}>{spinner("tally")}Add entries and refresh</Button>
            </div>
            <div className="space-y-2 border-t pt-3">
              <label className="block space-y-1"><span className="block font-medium">Something particular</span>
                <select className="h-9 w-full max-w-sm rounded-md border bg-background px-2" value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>{SCENARIOS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>
              </label>
              <p className="text-muted-foreground">{SCENARIOS.find(([key]) => key === scenario)![2]}</p>
              <Button variant="outline" disabled={locked} onClick={() => void run("scenario", { action: "scenario", scenario, request: crypto.randomUUID() }, saidTally)}>{spinner("scenario")}Do this in Tally</Button>
              {data.troubles.length > 0 && <ul className="divide-y rounded-md border" aria-label="Still wrong in Tally">{data.troubles.map((x) => <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2"><span className="min-w-0 grow break-words">{x.text}</span><Button size="sm" variant="ghost" disabled={locked} onClick={() => void run(x.id, { action: "correct", id: x.id, request: crypto.randomUUID() }, saidTally)}>{spinner(x.id)}{x.kind === "NEW_LEDGER" ? "Remove from this list" : "Put right in Tally"}</Button></li>)}</ul>}
            </div>
            <div className="space-y-2 border-t pt-3">
              <label className="block space-y-1"><span className="block font-medium">The office at the moment</span>
                <select className="h-9 w-full max-w-sm rounded-md border bg-background px-2" value={data.condition} disabled={locked} onChange={(e) => { const condition = e.target.value as Condition; void run("office", { action: "office", condition }, (r: { served: Served[]; condition: Condition }) => saidRead(r.served, r.condition)); }}>{(Object.keys(OFFICE) as Condition[]).map((key) => <option key={key} value={key}>{OFFICE[key]}</option>)}</select>
              </label>
              <p className="text-muted-foreground">{spinner("office")}A failure stays until you choose “{OFFICE.WORKING}” again. Until then Tally Connection shows it and the last good figures remain.</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Start over</CardTitle></CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
            {(["DEFAULT", "FRESH"] as const).map((kind) => <div key={kind} className="flex flex-col items-start gap-2"><p className="grow text-muted-foreground">{RESET_TEXT[kind].text}</p><Button variant="outline" disabled={locked} onClick={() => { setWord(""); setAsking(kind); }}>{RESET_TEXT[kind].title}</Button></div>)}
          </CardContent>
        </Card>
        {data.history.length > 0 && <Card>
          <CardHeader><CardTitle>Who you tested as</CardTitle></CardHeader>
          <CardContent className="text-sm"><ul className="max-h-72 divide-y overflow-y-auto">{data.history.map((h) => <li key={h.id} className="flex flex-wrap justify-between gap-x-4 py-1.5"><span className="min-w-0 break-words">{h.summary}</span><time className="text-muted-foreground" dateTime={String(h.createdAt)}>{formatDateTimeDMY(h.createdAt)}</time></li>)}</ul></CardContent>
        </Card>}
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
