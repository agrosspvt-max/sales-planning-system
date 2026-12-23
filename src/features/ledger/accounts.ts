/**
 * Which Tally ledgers a dealer's statement must contain (pure).
 *
 * Decided from the dealer's links alone, never from what a statement query happened to find: a linked
 * name that leads nowhere, or to more than one ledger, is a problem to report and not one to skip.
 * A ledger is identified by its permanent Tally GUID, so two names for one GUID are one account.
 */
import { tight } from "@/features/tally/billwise";

export interface LedgerIdentity {
  guid: string;
  name: string;
}

export interface LinkedNames {
  dealerName: string;
  /** Tally names linked to this dealer under Ledger Aliases. */
  aliases: readonly string[];
  /** Every name each candidate GUID has been captured under, oldest names included. */
  names: readonly LedgerIdentity[];
  /** Name-to-GUID pairs already verified by the Aging channel. */
  bindings: readonly { aliasKey: string; guid: string }[];
  /** Name keys linked to some other dealer. */
  taken: ReadonlySet<string>;
  /** Another dealer in the system has this dealer's exact name. */
  sharesName: boolean;
}

export function resolveAccounts(input: LinkedNames): { accounts: LedgerIdentity[]; problems: string[] } {
  const accounts = new Map<string, LedgerIdentity>();
  const problems: string[] = [];

  /** Verified GUIDs for a name: spelled exactly so if any are, otherwise ignoring spaces and punctuation. */
  const candidates = (name: string): string[] => {
    const key = tight(name);
    const same = input.names.filter((n) => key && tight(n.name) === key);
    const exact = same.filter((n) => n.name.trim().toLowerCase() === name.trim().toLowerCase());
    const bound = input.bindings.filter((b) => b.aliasKey === key).map((b) => b.guid);
    return [...new Set([...(exact.length ? exact : same).map((n) => n.guid), ...bound])];
  };
  /** The ledger, under any of its names, is linked to another dealer. */
  const elsewhere = (guid: string) =>
    input.names.some((n) => n.guid === guid && input.taken.has(tight(n.name))) ||
    input.bindings.some((b) => b.guid === guid && input.taken.has(b.aliasKey));
  const add = (guid: string, name: string) => {
    if (elsewhere(guid)) return problems.push(conflict(name));
    if (!accounts.has(guid)) accounts.set(guid, { guid, name });
  };

  const linked = input.aliases.length ? input.aliases : input.dealerName.trim() ? [input.dealerName] : [];
  for (const name of linked) {
    if (input.taken.has(tight(name))) problems.push(conflict(name));
    else if (!input.aliases.length && input.sharesName) problems.push(shared(name));
    else {
      const found = candidates(name);
      if (found.length === 1) add(found[0], name);
      else if (found.length) problems.push(several(name));
      else problems.push(`No Tally ledger named "${name}" has been found for this dealer. Check it under Ledger Aliases.`);
    }
  }

  // A ledger in the dealer's own name counts as well, unless the links already cover it or give it to someone else.
  const own = tight(input.dealerName);
  if (input.aliases.length && own && !input.taken.has(own) && !input.aliases.some((a) => tight(a) === own)) {
    const found = candidates(input.dealerName).filter((guid) => !accounts.has(guid) && !elsewhere(guid));
    if (found.length && input.sharesName) problems.push(shared(input.dealerName));
    else if (found.length > 1) problems.push(several(input.dealerName));
    else if (found.length) add(found[0], input.dealerName);
  }
  return { accounts: [...accounts.values()], problems: [...new Set(problems)] };
}

const conflict = (name: string) =>
  `Ledger "${name}" is also linked to another dealer, so it is left out. Fix it under Ledger Aliases.`;
const several = (name: string) =>
  `More than one Tally ledger has been named "${name}", so it is not clear which belongs to this dealer. Fix it under Ledger Aliases.`;
const shared = (name: string) =>
  `Another dealer is also named "${name}", so its Tally ledger is not certain. Link it under Ledger Aliases.`;
