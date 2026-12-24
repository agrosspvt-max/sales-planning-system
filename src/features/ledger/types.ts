/** Shapes shared by the server, the screen and the PDF. Money travels as decimal strings, debit positive. */

export interface LedgerDealer {
  id: string;
  name: string;
  address: string;
  mobile: string;
  status: string;
  officer: string;
  manager: string;
  team: string;
  ledgerNames: string[];
  combined: boolean;
}

export interface LedgerDealerOption {
  id: string;
  name: string;
  place: string;
  mobile: string;
  /** The current owner and their state; ids are "" when there is none. */
  officerId: string;
  officer: string;
  stateId: string;
  state: string;
  /** Names the dealer has in Tally, for searching. */
  tallyNames: string[];
  inactive: boolean;
}

export interface LedgerRow {
  key: string;
  date: string;
  particulars: string;
  voucherType: string;
  voucherNumber: string;
  ledgerName: string;
  debit: string | null;
  credit: string | null;
  balance: string | null;
}

export interface LedgerResponse {
  dealer: LedgerDealer;
  from: string;
  to: string;
  page: number;
  pageCount: number;
  rowCount: number;
  rows: LedgerRow[];
  /** Balance before the first row of this page. */
  broughtForward: string | null;
  opening: string | null;
  closing: string | null;
  totalDebit: string;
  totalCredit: string;
  issues: string[];
  reconciled: boolean;
  through: string | null;
  /** The last date up to which the balance agrees with Tally's own closing balance. */
  checkedThrough: string | null;
  syncedAt: string | null;
  syncPending: boolean;
  /** Which months could not be read, in words. */
  syncError: string | null;
  canShare: boolean;
  /** Whether this website accepts the Daybook, and with it the ledger, from Tally at all. */
  syncEnabled: boolean;
  /** Whether Refresh may ask the office computer for a new read; otherwise it only reloads the page's data. */
  canSync: boolean;
  /** Whether this person may have every month read again. */
  canSyncAll: boolean;
}

export interface VoucherDetail {
  key: string;
  voucherGuid: string;
  masterId: string;
  voucherNumber: string;
  voucherType: string;
  ledgerName: string;
  narration: string;
  complete: boolean;
  /** Whether the statement this row belongs to is reconciled with Tally. */
  statementReconciled: boolean;
  items: { name: string; actualQty: string; billedQty: string; rate: string; amount: string; discount: string }[];
  /** amount: paise as a string, debit positive. */
  entries: {
    ledger: string;
    amount: string;
    bills: { name: string; type: string; amount: string }[];
    bank: { type: string; instrumentNumber: string; instrumentDate: string; bankName: string }[];
  }[];
}
