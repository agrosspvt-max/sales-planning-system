/**
 * Leaving a planning editor right after an edit and opening it again without a page refresh must show the SAVED number — Sales Monthly, Sales Seasonal, Recovery
 * Month and Recovery Week. Real providers, real React Query cache, real autosave; only the network is a small in-memory server whose replies can be held back.
 */
import assert from "node:assert/strict";
import { mount, props, settle, type Mounted } from "./test-mount";
import React from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Role } from "@prisma/client";
import { api } from "@/lib/api-client";
import type { MonthlyData, PlanDetail } from "./types";

(globalThis as { React?: typeof React }).React = React;

/** The stored number of the one cell each editor shows, and what the network does with it. */
interface Editor {
  name: string;
  key: readonly string[];
  get: (stored: number) => unknown;
  /** The number a PATCH body asks to store, and the reply for it. */
  sent: (body: never) => number;
  reply: (n: number) => unknown;
  screen: React.ReactNode;
  type: (m: Mounted, n: number) => void;
  shown: (m: Mounted) => number | null; // null: the grid is not on screen
}

async function main() {
  const { MonthlyEditProvider, useMonthlyEdit, applySavedMonthly } = await import("./monthly-edit-context");
  const { PlanEditProvider, usePlanEdit } = await import("./plan-edit-context");
  const { RecoveryWorkspace } = await import("@/features/recovery/recovery-workspace");

  const probe = (m: Mounted) => m.find((e) => e.tagName === "INPUT" && e.attributes["data-cell"] !== undefined || props(e)?.["data-cell"] === true)[0];
  const probeShown = (m: Mounted) => { const e = probe(m); return e ? Number(props(e).value) : null; };
  const probeType = (m: Mounted, n: number) => (props(probe(m)!).onChange as (e: object) => void)({ target: { value: String(n) } });
  const Cell = ({ value, set }: { value: number; set: (n: number) => void }) => <input data-cell value={value} onChange={(e) => set(Number(e.target.value))} />;

  const MonthlyCell = () => { const c = useMonthlyEdit(); return <Cell value={c.cellFor("line", "nov").plan} set={(n) => c.setCell("line", "nov", "plan", n)} />; };
  const MonthlyScreen = () => {
    const { data } = useQuery<MonthlyData>({ queryKey: ["monthly-plan", "mp"], queryFn: () => api.get("/monthly-plan") });
    return data ? <MonthlyEditProvider planId="sp" monthlyPlanId="mp" data={data} saveUrl="/monthly-plan" invalidateKey={["monthly-plan", "mp"]}><MonthlyCell /></MonthlyEditProvider> : null;
  };
  const SeasonalCell = () => { const c = usePlanEdit(); return <Cell value={c.cellInput("d", "p")} set={(n) => c.setPack("d", "p", "pack", n)} />; };
  const SeasonalScreen = () => {
    const { data } = useQuery<PlanDetail>({ queryKey: ["plan", "sp"], queryFn: () => api.get("/plan") });
    return data ? <PlanEditProvider detail={data}><SeasonalCell /></PlanEditProvider> : null;
  };

  const recoveryDetail = (month: number, week: number) => ({
    id: "rp", status: "DRAFT", officerId: "so", officerName: "SO", seasonId: "s", seasonName: "Rabi 2026", seasonMonthId: "nov", monthName: "November", cutoffDate: "2026-11-20",
    monthEditable: true, weekEditable: true, weeklyEditEnabled: true, weekCount: 1, currentWeek: 1, businessWeek: 1, weekLocks: [], lastRefresh: null, dueValidation: false,
    dealers: [{
      dealerId: "d", dealerName: "Dealer", inactive: false, tags: [], monthRecoveryPlan: month, monthRunningRecovery: 0, noPlan: false, completed: month + week > 0,
      weeks: week ? { 1: { weekRecoveryPlan: week, weekRunningRecovery: 0 } } : {}, noPlanReason: null, noPlanReasonDetail: null, outstanding: 1000, overdue: 1000, due: 0, running: 0,
      outstandingTillDate: 1000, runningTillDate: 0, srCr: 0, liveRecovery: 0, actualRunningRecovery: 0, dueByWeek: {}, prevAging: null, lastPaymentDate: null, lastPaymentAmount: null, cnRequestStatus: null,
    }],
  });
  const router = { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
  const recoveryScreen = (view: "month" | "week") => (
    <AppRouterContext.Provider value={router as never}><RecoveryWorkspace id="rp" role={"SALES_OFFICER" as Role} userId="so" initialView={view} /></AppRouterContext.Provider>
  );
  const planInput = (m: Mounted) => m.find((e) => e.tagName === "INPUT" && props(e).type === "number")[0];
  const recovery = { type: (m: Mounted, n: number) => (props(planInput(m)!).onChange as (e: object) => void)({ target: { value: String(n) } }), shown: (m: Mounted) => { const e = planInput(m); return e ? Number(props(e).value) : null; } };

  const editors: Editor[] = [
    {
      name: "Sales Monthly", key: ["monthly-plan", "mp"], screen: <MonthlyScreen />, type: probeType, shown: probeShown,
      get: (n) => ({ planId: "sp", canEdit: true, monthlyMode: "PACK_SIZE", months: [{ id: "nov", name: "November", order: 1, status: "OPEN", editable: true }],
        dealers: [{ dealerId: "d", dealerName: "Dealer", completed: n > 0, products: [{ planLineId: "line", productId: "p", productName: "P", monthly: { nov: { plan: n, sale: 3, saleAmount: 30 } } }] }] }),
      sent: (b: { entries: { planQty: number }[] }) => b.entries[0]!.planQty,
      reply: (n) => ({ saved: true, lastSavedAt: "2026-11-02", entries: [{ planLineId: "line", seasonMonthId: "nov", planQty: n, planValue: null }], dealers: [{ dealerId: "d", completed: n > 0 }] }),
    },
    {
      name: "Sales Seasonal", key: ["plan", "sp"], screen: <SeasonalScreen />, type: probeType, shown: probeShown,
      get: (n) => ({ id: "sp", status: "DRAFT", canEdit: true, seasonalMode: "PACK_SIZE", packSizes: [{ id: "pack", name: "1 KG" }], lastSavedAt: "2026-11-01",
        dealers: [{ dealerId: "d", dealerName: "Dealer", lines: [{ productId: "p", productName: "P", rate: 10, nbvPercent: 10, inputMode: null, inputValue: null, packs: { pack: n } }] }] }),
      sent: (b: { lines: { packs: { quantity: number }[] }[] }) => b.lines[0]!.packs[0]!.quantity,
      reply: (n) => ({ lastSavedAt: "2026-11-02", lines: [{ dealerId: "d", productId: "p", inputMode: null, inputValue: null, packs: { pack: n } }] }),
    },
    {
      name: "Recovery Month", key: ["recovery-plan", "rp"], screen: recoveryScreen("month"), ...recovery,
      get: (n) => recoveryDetail(n, 0),
      sent: (b: { entries: { monthRecoveryPlan: number }[] }) => b.entries[0]!.monthRecoveryPlan,
      reply: (n) => ({ dealers: [{ dealerId: "d", monthRecoveryPlan: n, monthRunningRecovery: 0 }] }),
    },
    {
      name: "Recovery Week", key: ["recovery-plan", "rp"], screen: recoveryScreen("week"), ...recovery,
      get: (n) => recoveryDetail(0, n),
      sent: (b: { entries: { weekRecoveryPlan: number }[] }) => b.entries[0]!.weekRecoveryPlan,
      reply: (n) => ({ dealers: [{ dealerId: "d", weekRecoveryPlan: n, weekRunningRecovery: 0, noPlan: false }] }),
    },
  ];

  const failures: string[] = [];
  for (const editor of editors) {
    /** A fresh app session (cache) and server for each case. `holdSave` / `holdRead` keep the reply back until `release…` is called. */
    const start = () => {
      const s = { stored: 5, saves: [] as number[], reads: 0, holdSave: false, holdRead: false, refuse: false, releaseSave: () => {}, releaseRead: () => {} };
      api.get = (async (url: string) => {
        if (url === "/api/recovery/plans") return [];
        if (!/^\/(monthly-plan|plan)$|^\/api\/recovery\/plans\/rp$/.test(url)) return {};
        s.reads++;
        const body = editor.get(s.stored); // what the database held when the read ran
        if (s.holdRead) await new Promise<void>((r) => { s.releaseRead = r; });
        return body;
      }) as typeof api.get;
      api.patch = (async (_url: string, body: never) => {
        const n = editor.sent(body);
        s.saves.push(n);
        if (s.holdSave) await new Promise<void>((r) => { s.releaseSave = r; });
        if (s.refuse) throw Object.assign(new Error("Plan is submitted"), { status: 409 });
        s.stored = n;
        return editor.reply(n);
      }) as typeof api.patch;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } });
      return { s, client, open: () => mount(<QueryClientProvider client={client}>{editor.screen}</QueryClientProvider>) };
    };
    const check = async (what: string, run: () => Promise<void>) => {
      try { await run(); console.log(`ok   ${editor.name}: ${what}`); } catch (e) { failures.push(`${editor.name}: ${what}`); console.log(`FAIL ${editor.name}: ${what} — ${(e as Error).message.split("\n").slice(0, 6).join(" ")}`); }
    };

    await check("reopened after the leaving save finished", async () => {
      const { s, client, open } = start();
      let m = await open(); assert.equal(editor.shown(m), 5);
      editor.type(m, 8); await settle(); assert.equal(editor.shown(m), 8);
      await m.unmount(); assert.deepEqual(s.saves, [8], "leaving saves the edit once");
      m = await open(); assert.equal(editor.shown(m), 8, "the saved number is shown");
      editor.type(m, 5); await settle(); await m.unmount();
      assert.deepEqual(s.saves, [8, 5], "going back to the first number is a real change and is saved");
      client.clear();
    });

    await check("reopened while the leaving save is still running", async () => {
      const { s, client, open } = start();
      let m = await open();
      editor.type(m, 8); await settle(); s.holdSave = true;
      await m.unmount(); assert.deepEqual(s.saves, [8]);
      m = await open(); assert.notEqual(editor.shown(m), 5, "the old number is never offered for editing");
      s.holdSave = false; s.releaseSave(); await settle();
      assert.equal(editor.shown(m), 8, "the saved number is shown");
      await m.unmount(); assert.deepEqual(s.saves, [8], "nothing is sent twice"); client.clear();
    });

    await check("left with a save running and a newer edit waiting", async () => {
      const { s, client, open } = start();
      let m = await open(); s.holdSave = true;
      editor.type(m, 8); await new Promise((r) => setTimeout(r, 1300)); assert.deepEqual(s.saves, [8], "autosave is running");
      editor.type(m, 9); await settle();
      await m.unmount(); m = await open();
      s.releaseSave(); await settle();
      assert.deepEqual(s.saves, [8, 9], "the newer edit follows, in order"); assert.equal(editor.shown(m), null, "the grid waits for that save too");
      s.releaseSave(); await settle(); assert.equal(editor.shown(m), 9);
      await m.unmount(); client.clear();
    });

    await check("reopened after the leaving save was refused", async () => {
      const { s, client, open } = start();
      let m = await open();
      editor.type(m, 8); await settle(); s.holdSave = true; s.refuse = true;
      await m.unmount(); m = await open();
      s.releaseSave(); await settle();
      assert.equal(editor.shown(m), 5, "the grid opens with what the database holds");
      await m.unmount(); client.clear();
    });

    await check("a read that started before the save cannot bring the old number back", async () => {
      const { s, client, open } = start();
      let m = await open();
      editor.type(m, 8); await settle();
      s.holdRead = true; void client.invalidateQueries({ queryKey: editor.key }); await settle(); s.holdRead = false; // a poll / refresh reads 5 …
      await m.unmount(); assert.deepEqual(s.saves, [8]); // … then the save lands …
      s.releaseRead(); await settle(); // … then the old read arrives
      m = await open(); assert.equal(editor.shown(m), 8);
      await m.unmount(); client.clear();
    });

    await check("a refetch never overwrites an edit in progress", async () => {
      const { client, open, s } = start();
      const m = await open();
      editor.type(m, 8); await settle();
      s.stored = 6; await client.invalidateQueries({ queryKey: editor.key }); await settle();
      assert.equal(editor.shown(m), 8);
      await m.unmount(); client.clear();
    });
  }
  // The cached monthly plan after a save: only the saved cells and their dealers change; actual sales stay; a value-mode plan takes the stored value.
  {
    const row = (planLineId: string) => ({ planLineId, monthly: { nov: { plan: 1, sale: 3, saleAmount: 30 } } });
    const data = { monthlyMode: "AMOUNT", months: [{ id: "nov" }], dealers: [{ dealerId: "a", completed: false, products: [row("l1"), row("l2")] }, { dealerId: "b", completed: true, products: [row("l3")] }] } as unknown as MonthlyData;
    const next = applySavedMonthly(data, { entries: [{ planLineId: "l1", seasonMonthId: "nov", planQty: 0, planValue: 12.5 }], dealers: [{ dealerId: "a", completed: true }] });
    assert.deepEqual(next.dealers.map((d) => [d.completed, d.products.map((p) => p.monthly.nov)]), [
      [true, [{ plan: 12.5, sale: 3, saleAmount: 30 }, { plan: 1, sale: 3, saleAmount: 30 }]], [true, [{ plan: 1, sale: 3, saleAmount: 30 }]],
    ]);
    assert.equal(data.dealers[0]!.products[0]!.monthly.nov!.plan, 1, "the previous cache object is not changed");
    assert.deepEqual(applySavedMonthly(data, {}), data, "a server that returns no entries changes nothing");
  }
  assert.deepEqual(failures, []);
  console.log("editor-reopen: all assertions passed");
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
