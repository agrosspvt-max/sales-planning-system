"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { Role } from "@prisma/client";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export interface TestingWorkspace { productionUrl: string | null; userId: string; ownerId: string; building: boolean }
interface Person { id: string; name: string; role: Role; designation: string | null; state: string | null }

const GROUPS: [string, Role][] = [["Regional Managers", Role.REGIONAL_MANAGER], ["Sales Officers", Role.SALES_OFFICER], ["Custom Admins", Role.CUSTOM_ADMIN]];
const link = "shrink-0 rounded px-2 py-0.5 font-medium underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-black";

/** Instead of the office connector: while a page is open and visible, it asks four times a minute whether anything is waiting. */
function useConnectorTurns() {
  useEffect(() => {
    let stopped = false, asking = false;
    const ask = async () => {
      if (stopped || asking || document.hidden) return;
      asking = true;
      try { await fetch("/api/testing/connector", { method: "POST" }); } catch { /* the next turn tries again */ }
      asking = false;
    };
    const first = setTimeout(ask, 4000), timer = setInterval(ask, 15_000);
    return () => { stopped = true; clearTimeout(first); clearInterval(timer); };
  }, []);
}
/** What every page shows while the dummy company is only half there. */
export function TestingContent({ building, children }: { building: boolean; children: React.ReactNode }) {
  const settings = usePathname() === "/testing-settings";
  if (!building || settings) return children;
  return (
    <div className="mx-auto max-w-md space-y-3 py-16 text-center" role="status">
      <h1 className="text-lg font-semibold">The dummy company is being built</h1>
      <p className="text-sm text-muted-foreground">Pages open again when it is complete.</p>
      <a href="/testing-settings" className="inline-block rounded-md border px-4 py-2 text-sm font-medium hover:bg-muted">See how far it is</a>
    </div>
  );
}

/** Always on screen in the Testing Workspace: says where you are, who you are testing as, and the way back. */
export function TestingBanner({ workspace }: { workspace: TestingWorkspace }) {
  useConnectorTurns();
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = useQuery({ queryKey: ["testing-people"], queryFn: () => api.get<{ people: Person[] }>("/api/testing/session"), staleTime: 60_000 });
  async function testAs(userId: string) {
    setSwitching(true); setError(null);
    try {
      await api.post("/api/testing/session", { userId: userId === workspace.ownerId ? null : userId });
      // A full load, so nothing read for the previous person stays on screen.
      window.location.assign("/dashboard");
    } catch (e) { setError((e as Error).message); setSwitching(false); }
  }
  return (
    <div role="region" aria-label="Test mode" className="flex h-9 shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap bg-orange-500 px-3 text-xs text-black">
      <FlaskConical className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden />
      <strong className="shrink-0 tracking-wide">TEST MODE</strong>
      <span className="hidden shrink-0 xl:inline">Dummy data only</span>
      <label className="ml-auto flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none sm:shrink-0">
        <span className="hidden font-medium sm:inline">Test as</span>
        <select
          aria-label="Test as"
          className={cn("h-7 w-full min-w-[4.5rem] rounded sm:w-auto sm:max-w-[13rem] border border-black/30 bg-white px-1.5 text-xs text-black", switching && "opacity-60")}
          value={workspace.userId}
          disabled={switching || workspace.building || !people.data}
          onChange={(event) => void testAs(event.target.value)}
        >
          <option value={workspace.ownerId}>Super Admin (you)</option>
          {GROUPS.map(([title, role]) => {
            const list = people.data?.people.filter((person) => person.role === role) ?? [];
            return list.length > 0 && (
              <optgroup key={role} label={title}>
                {list.map((person) => <option key={person.id} value={person.id}>{[person.name, person.state ?? person.designation].filter(Boolean).join(" · ")}</option>)}
              </optgroup>
            );
          })}
        </select>
      </label>
      {error && <span role="alert" className="shrink-0 font-medium">{error}</span>}
      {workspace.userId !== workspace.ownerId && <button type="button" className={link} disabled={switching} onClick={() => void testAs(workspace.ownerId)}><span className="sm:hidden">Back</span><span className="hidden sm:inline">Back to Super Admin</span></button>}
      <Link href="/testing-settings" className={cn(link, workspace.userId !== workspace.ownerId && "hidden sm:inline")}>Settings</Link>
      {workspace.productionUrl && <a href={workspace.productionUrl} className="sticky right-0 shrink-0 rounded bg-black px-2.5 py-1 font-medium text-white hover:bg-neutral-800"><span className="sm:hidden">Production</span><span className="hidden sm:inline">Return to Production</span></a>}
    </div>
  );
}
