import "server-only";
import { Role } from "@prisma/client";
import { ZodError } from "zod";
import { ApiError } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/lib/http";
import { Backdate, reached } from "../clock.server";
import { OWNER_ID } from "../access.server";
import { at, timeline, type Timeline } from "./calendar";
import { buildCompany, type Company } from "./company";

/** One generation of the dummy company: its people as the services see them, its dates and its clock. */
export interface World { company: Company; t: Timeline; time: Backdate; admin: AuthContext; people: string[]; officers: string[]; ctx: (id: string) => AuthContext; managerOf: (id: string) => string | null; months: Map<string, string>; seasons: Map<string, string> }
export const groupId = (state: string) => `tg-${state}`;
export const productId = (index: number) => `tp-${String(index + 1).padStart(2, "0")}`;
export const marketId = (index: number) => `tm-${String(index + 1).padStart(3, "0")}`;

export async function loadWorld(seed: string, today: string): Promise<World> {
  const company = buildCompany(seed), t = timeline(today);
  const everyone = [...company.officers, ...company.managers];
  const ctx = (id: string): AuthContext => {
    const user = everyone.find((u) => u.id === id)!;
    return { userId: id, username: user.username, role: id.startsWith("rm") ? Role.REGIONAL_MANAGER : Role.SALES_OFFICER, groupId: groupId(user.state) };
  };
  const seasonRows = await prisma.season.findMany({ select: { id: true, startMonth: true, startYear: true, months: { select: { id: true, calendarYear: true, calendarMonth: true } } } });
  const key = (y: number | null, m: number | null) => `${y}-${String(m).padStart(2, "0")}`;
  return {
    company, t, time: new Backdate(), ctx, people: everyone.map((u) => u.id), officers: company.officers.map((o) => o.id),
    admin: { userId: OWNER_ID, username: "workspace_owner", role: Role.SUPER_ADMIN, groupId: null },
    managerOf: (id) => company.states.find((s) => s.key === company.officers.find((o) => o.id === id)?.state)?.rm ?? null,
    seasons: new Map(seasonRows.map((s) => [key(s.startYear, s.startMonth), s.id])),
    months: new Map(seasonRows.flatMap((s) => s.months.map((m) => [key(m.calendarYear, m.calendarMonth), m.id]))),
  };
}
/** Whether that moment has already passed: nothing is ever done in the future. */
export const passed = (day: string, time: string) => reached(at(day, time));
/**
 * Whether the app itself refused something, which happens in daily life and concerns one person only. Everything else,
 * such as a dropped connection, means the whole step has to be taken back and done again.
 */
export const refused = (error: unknown): error is Error => error instanceof ApiError || error instanceof ZodError;
/** A few at a time, so a small database is not flooded. */
export async function each<T>(list: readonly T[], work: (item: T, index: number) => Promise<unknown>, together = 3) {
  for (let i = 0; i < list.length; i += together) {
    const results = await Promise.allSettled(list.slice(i, i + together).map((item, k) => work(item, i + k)));
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
  }
}
