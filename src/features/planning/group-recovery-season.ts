import type { RecoveryOfficerRow, TerritoryRecoveryDealer } from "./group-recovery.server";

interface MonthRows {
  key: string;
  rows: RecoveryOfficerRow[];
}

/** Plans and collections accrue over the season. Balances are point-in-time values. */
export function mergeRecoverySeason(months: readonly MonthRows[]): RecoveryOfficerRow[] {
  const openingMonth = months[0]?.key;
  const officers = new Map<string, { row: RecoveryOfficerRow; dealers: Map<string, TerritoryRecoveryDealer> }>();
  const seen = new Set<string>();
  for (const { key, rows } of months) {
    for (const row of rows) {
      let officer = officers.get(row.officerId);
      if (!officer) {
        officer = { row: { ...row, bucket: "season", recoveryPlanId: "", dealers: [] }, dealers: new Map() };
        officers.set(row.officerId, officer);
      }
      for (const dealer of row.dealers) {
        const identity = JSON.stringify([key, row.officerId, dealer.dealerId]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const previous = officer.dealers.get(dealer.dealerId);
        const balance = previous?.balanceDate && (!dealer.balanceDate || previous.balanceDate > dealer.balanceDate)
          ? previous : dealer;
        officer.dealers.set(dealer.dealerId, {
          ...balance,
          dealerName: dealer.dealerName,
          outstandingTillDate: previous?.outstandingTillDate ?? (key === openingMonth ? dealer.outstandingTillDate : 0),
          hasOpeningBalance: previous?.hasOpeningBalance ?? (key === openingMonth && !!dealer.hasOpeningBalance),
          runningTillDate: previous?.runningTillDate ?? (key === openingMonth ? dealer.runningTillDate : 0),
          monthRecoveryPlan: (previous?.monthRecoveryPlan ?? 0) + dealer.monthRecoveryPlan,
          monthRunningRecovery: (previous?.monthRunningRecovery ?? 0) + dealer.monthRunningRecovery,
          liveRecovery: (previous?.liveRecovery ?? 0) + dealer.liveRecovery,
          srCr: (previous?.srCr ?? 0) + dealer.srCr,
          actualRunningRecovery: (previous?.actualRunningRecovery ?? 0) + dealer.actualRunningRecovery,
          monthNoPlan: false,
          weeks: {},
          dueByWeek: {},
        });
      }
    }
  }
  return [...officers.values()]
    .map(({ row, dealers }) => ({ ...row, dealers: [...dealers.values()].sort((a, b) => a.dealerName.localeCompare(b.dealerName)) }))
    .sort((a, b) => a.officerName.localeCompare(b.officerName));
}
