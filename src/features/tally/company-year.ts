/**
 * Which months the connected Tally company covers (pure; pages and server use the same rule).
 * Production: the approved company, April 2026 to March 2027, and nothing else. It changes only by changing this file.
 * Testing Workspace: the dummy company goes on for ever, so its years follow today's date.
 */
export interface CompanyYear { from: string; to: string }
const APPROVED: CompanyYear = Object.freeze({ from: "2026-04-01", to: "2027-03-31" });
/** NEXT_PUBLIC_TESTING_SITE is set by next.config when the testing site is built, and exists nowhere else. */
const dummyCompany = () => process.env.APP_ENV === "testing" || process.env.NEXT_PUBLIC_TESTING_SITE === "1";

const indiaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const month = (day: string) => +day.slice(5, 7);
/** 1 April on or before a day. */
export const yearFirstDay = (day: string) => `${month(day) >= 4 ? +day.slice(0, 4) : +day.slice(0, 4) - 1}-04-01`;
const yearLastDay = (day: string) => `${+yearFirstDay(day).slice(0, 4) + 1}-03-31`;

/** The months Sales and Daybook may be read for. The dummy company's reach back to the year in which its season's history begins. */
export function tallyYear(today = indiaToday()): CompanyYear {
  if (!dummyCompany()) return APPROVED;
  const summer = month(today) >= 4 && month(today) <= 9;
  // From April to September the two months before the season still belong to the year before.
  const from = yearFirstDay(today);
  return { from: summer ? `${+from.slice(0, 4) - 1}-04-01` : from, to: yearLastDay(today) };
}
/** The books whose opening and closing balances are read: one financial year at a time. */
export const booksYear = (today = indiaToday()): CompanyYear => (dummyCompany() ? { from: yearFirstDay(today), to: yearLastDay(today) } : APPROVED);

const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthText = (day: string) => `${NAMES[month(day) - 1]} ${day.slice(0, 4)}`;
/** The newest month that may be read. */
export const lastTallyMonth = (today = indiaToday()) => { const now = today.slice(0, 7), last = tallyYear(today).to.slice(0, 7); return now < last ? now : last; };
export const firstTallyMonth = (today = indiaToday()) => tallyYear(today).from.slice(0, 7);
