import { random, type Random } from "./random";

/**
 * Who and what the dummy company is made of (pure). Every name is invented. The same seed gives the same company;
 * figures and dates come later, from the plans and the simulated Tally book built on it.
 */
export type Coverage = "PLANNED" | "NO_MONTHLY" | "RECOVERY_ONLY" | "UNPLANNED" | "UNASSIGNED";
export type Payer = "REGULAR" | "PARTIAL" | "LATE" | "NEVER" | "ADVANCE";
export interface StateSpec { key: string; name: string; rm: string | null; districts: string[] }
export interface OfficerSpec { id: string; name: string; username: string; state: string; phone: string }
export interface MarketSpec { name: string; state: string; officer: string; district: string; potential: "A" | "B" | "C"; source: "EXISTING" | "NEW"; parties: number }
export interface ProductSpec { name: string; technical: string; rate: number; nbv: number; unit: "LTR" | "KG"; states: string[]; clearance: string[] }
export interface DealerSpec {
  id: string; name: string; town: string; mobile: string;
  /** Who looks after the dealer now (null: nobody), and who did before a transfer. */
  owner: string | null; previousOwner: string | null;
  coverage: Coverage; status: "ACTIVE" | "PENDING" | "INACTIVE" | "DEFAULTER"; tag: "Legal" | "Defaulter" | "Key Account" | null;
  market: string | null; state: string;
  /** Moved to its Regional Manager in the middle of this season, from the officer who had already planned it. */
  movedFrom: string | null;
  /** Names in Tally. The first is in use; a second is an older account of the same dealer. */
  ledgers: string[]; linked: boolean;
  payer: Payer;
  /** Yearly turnover class: how much is planned and sold. */
  size: number;
  /** Sold against planned: under, on or over target. */
  pace: number;
  products: string[];
}
export interface Company { seed: string; states: StateSpec[]; managers: OfficerSpec[]; officers: OfficerSpec[]; markets: MarketSpec[]; products: ProductSpec[]; dealers: DealerSpec[] }

const STATES: StateSpec[] = [
  { key: "MPE", name: "Test MP East", rm: "rm1", districts: ["Jabalpur", "Katni", "Satna", "Rewa"] },
  { key: "MPW", name: "Test MP West", rm: "rm2", districts: ["Indore", "Dewas", "Ujjain", "Ratlam"] },
  { key: "CG", name: "Test CG", rm: "rm3", districts: ["Raipur", "Durg", "Bilaspur", "Korba", "Dhamtari"] },
  { key: "UP", name: "Test UP", rm: null, districts: ["Gorakhpur", "Deoria", "Basti"] },
];
/** How many Sales Officers each state has. */
const TEAM: [string, number][] = [["MPE", 2], ["MPW", 2], ["CG", 3], ["UP", 2]];
const FIRST = ["Rohan", "Kavita", "Manoj", "Sunita", "Deepak", "Neha", "Vikas", "Pooja", "Harish", "Anita", "Sanjay", "Meena", "Arvind", "Rekha", "Nitin", "Shalini", "Gaurav", "Usha", "Prakash", "Jyoti"];
const LAST = ["Verma", "Sahu", "Patel", "Tiwari", "Yadav", "Mishra", "Thakur", "Dubey", "Chouhan", "Sen", "Rathore", "Pandey", "Joshi", "Kurmi", "Nair"];
const PLACE_A = ["Kisan", "Hari", "Ram", "Shiv", "Laxmi", "Gopal", "Sona", "Madhav", "Chand", "Bela", "Neel", "Amar", "Deva", "Khera", "Mana", "Surya", "Ganga", "Pipal", "Naya", "Bhim"];
const PLACE_B = ["pur", "garh", "nagar", "kheda", "wada", "ganj", "gaon", "patan"];
const SHOP_A = ["Shree Balaji", "Jai Kisan", "Annapurna", "Maa Narmada", "New Bharat", "Green Field", "Kisan Seva", "Shri Ram", "Vishwakarma", "Om Sai", "Dhanlaxmi", "Krishna", "Gurukripa", "Ambika", "Sharda", "Navin", "Patidar", "Adarsh", "Mahakal", "Unnati"];
const SHOP_B = ["Krishi Kendra", "Traders", "Beej Bhandar", "Agro Agency", "Fertilizers", "Krishi Seva Kendra", "Pesticides", "Agro Mart"];
const PRODUCTS: [string, string, number, number, "LTR" | "KG"][] = [
  ["TESTOCLEAN 41", "Glyphosate 41% SL", 372, 0.05, "LTR"], ["TESTOCLEAN 71", "Ammonium Salt of Glyphosate 71% SG", 604, 0.05, "KG"], ["WEEDSTOP", "2,4-D Amine Salt 58% SL", 318, 0.05, "LTR"], ["PARAQUICK", "Paraquat Dichloride 24% SL", 355, 0.05, "LTR"],
  ["METRIFREE", "Metribuzin 70% WP", 1240, 0.15, "KG"], ["CLODIFIELD", "Clodinafop Propargyl 15% WP", 1480, 0.15, "KG"], ["PRETILA", "Pretilachlor 50% EC", 512, 0.15, "LTR"], ["BUTAGUARD", "Butachlor 50% EC", 296, 0.15, "LTR"], ["SULFOWEED", "Sulfosulfuron 75% WG", 5200, 0.15, "KG"], ["PENDIMAX", "Pendimethalin 30% EC", 468, 0.15, "LTR"],
  ["SHOOTLINE", "Chlorpyriphos 50% + Cypermethrin 5% EC", 615, 0.25, "LTR"], ["TEJASTRA", "Profenophos 40% + Cypermethrin 4% EC", 596, 0.25, "LTR"], ["EMAGUARD", "Emamectin Benzoate 5% SG", 1890, 0.25, "KG"], ["IMIDASHIELD", "Imidacloprid 17.8% SL", 905, 0.25, "LTR"], ["THIAMAX", "Thiamethoxam 25% WG", 1130, 0.25, "KG"], ["LAMBDACARE", "Lambda Cyhalothrin 5% EC", 540, 0.25, "LTR"], ["FIPROGEL", "Fipronil 5% SC", 780, 0.25, "LTR"], ["CARTAPRO", "Cartap Hydrochloride 50% SP", 690, 0.25, "KG"], ["ACEPHATE GOLD", "Acephate 75% SP", 560, 0.25, "KG"], ["BUPROCARE", "Buprofezin 25% SC", 845, 0.25, "LTR"],
  ["MANCOFIELD", "Mancozeb 75% WP", 430, 0.25, "KG"], ["CARBENDIL", "Carbendazim 50% WP", 720, 0.25, "KG"], ["AZOSHINE", "Azoxystrobin 23% SC", 2350, 0.25, "LTR"], ["TEBUCARE", "Tebuconazole 25.9% EC", 1320, 0.25, "LTR"], ["HEXAMAX", "Hexaconazole 5% SC", 498, 0.25, "LTR"], ["PROPISTAR", "Propiconazole 25% EC", 960, 0.25, "LTR"], ["COPPERCAP", "Copper Oxychloride 50% WP", 640, 0.25, "KG"],
  ["NEEMAMRIT", "Neem Extract 1500 PPM", 780, 0.35, "LTR"], ["SEASHAKTI", "Seaweed Extract", 1150, 0.35, "LTR"], ["HUMIGROW", "Humic Acid 98%", 920, 0.35, "KG"], ["TRICHOBIO", "Trichoderma Viride", 410, 0.35, "KG"], ["ROOTVITA", "Mycorrhiza Mix", 1680, 0.35, "KG"], ["AMINOPLUS", "Amino Acid 40%", 1040, 0.35, "LTR"],
  ["ZINCOFAST", "Chelated Zinc 12% EDTA", 860, 1, "KG"], ["BOROSURE", "Boron 20%", 390, 1, "KG"], ["CALCIBOOST", "Calcium Nitrate Liquid", 445, 1, "LTR"], ["NUTRIMIX", "Micronutrient Mixture", 620, 1, "KG"], ["POTASHINE", "Potassium Schoenite", 350, 1, "KG"], ["FLORAGAIN", "Homobrassinolide 0.04%", 1575, 1, "LTR"], ["FASALKIT", "Crop Growth Kit", 1540, 1, "KG"],
];
/** Dealers per Sales Officer for each kind of planning (100 dealers in all). Three officers hold all the dealers whose month is not planned yet. */
const SPREAD: { planned: number; noMonthly: number; recoveryOnly: number; unplanned: number }[] = [
  { planned: 8, noMonthly: 0, recoveryOnly: 1, unplanned: 2 }, { planned: 5, noMonthly: 5, recoveryOnly: 1, unplanned: 2 }, { planned: 7, noMonthly: 0, recoveryOnly: 1, unplanned: 1 },
  { planned: 7, noMonthly: 0, recoveryOnly: 2, unplanned: 2 }, { planned: 4, noMonthly: 5, recoveryOnly: 1, unplanned: 2 }, { planned: 7, noMonthly: 0, recoveryOnly: 1, unplanned: 1 },
  { planned: 6, noMonthly: 0, recoveryOnly: 1, unplanned: 2 }, { planned: 7, noMonthly: 0, recoveryOnly: 1, unplanned: 1 }, { planned: 4, noMonthly: 5, recoveryOnly: 1, unplanned: 2 },
];
export const NO_MONTHLY_OFFICERS = [1, 4, 8];

function names(r: Random, count: number) {
  const first = r.shuffle(FIRST), last = r.shuffle(LAST);
  return Array.from({ length: count }, (_, i) => `${first[i]} ${last[i % last.length]}`);
}

export function buildCompany(seed: string): Company {
  const r = random(`company:${seed}`);
  const people = names(r, 12);
  const phone = () => `9${"0".repeat(4)}${String(r.int(0, 99_999)).padStart(5, "0")}`; // 90000xxxxx: a made-up block
  const person = (id: string, name: string, state: string): OfficerSpec => ({ id, name, username: `${id}.${name.split(" ")[0]!.toLowerCase()}`, state, phone: phone() });
  const managers = STATES.filter((s) => s.rm).map((s, i) => person(s.rm!, people[i]!, s.key));
  const officers = TEAM.flatMap(([state, n]) => Array.from({ length: n }, () => state)).map((state, i) => person(`so${i + 1}`, people[3 + i]!, state));

  // Markets: eight per officer, two of them without any dealer yet. Regional Managers look after two more each.
  const placeNames = r.shuffle(PLACE_A.flatMap((a) => PLACE_B.map((b) => a + b)));
  const markets: MarketSpec[] = [];
  for (const o of [...officers, ...managers]) {
    const districts = STATES.find((s) => s.key === o.state)!.districts, mates = officers.filter((x) => x.state === o.state);
    const mine = o.id.startsWith("rm") ? districts : districts.filter((_, i) => i % mates.length === mates.indexOf(o));
    for (let k = 0; k < (o.id.startsWith("rm") ? 2 : 8); k++) markets.push({
      name: placeNames[markets.length]!, state: o.state, officer: o.id, district: mine[k % mine.length]!,
      potential: r.pick(["A", "B", "B", "C"] as const), source: k >= 6 ? "NEW" : "EXISTING", parties: r.int(1, 5),
    });
  }

  const products: ProductSpec[] = PRODUCTS.map(([name, technical, rate, nbv, unit], i) => {
    // Each state sells about half of the list; every fourth product is sold everywhere.
    const states = i % 4 === 0 ? STATES.map((s) => s.key) : STATES.filter((_, k) => (i + k) % 3 === 0).map((s) => s.key);
    return { name, technical, rate, nbv, unit, states, clearance: i % 9 === 4 ? [states[i % states.length]!] : [] };
  });

  const dealers: DealerSpec[] = [];
  const shops = r.shuffle(SHOP_A.flatMap((a) => SHOP_B.map((b) => `${a} ${b}`)));
  const add = (owner: OfficerSpec | null, state: string, coverage: Coverage, k: number) => {
    const n = dealers.length;
    const near = markets.filter((m) => m.state === state && (!owner || m.officer === owner.id));
    // A few dealers have no market yet: that officer's Territory Mapping is incomplete.
    const market = coverage !== "UNASSIGNED" && n % 13 !== 6 ? near[k % Math.max(1, Math.min(near.length, near.length > 2 ? near.length - 2 : near.length))]! : null;
    const town = market?.name ?? r.pick(near.length ? near : markets).name;
    const name = `${shops[n]} ${town}`;
    const catalogue = products.filter((p) => p.states.includes(state)).map((p) => p.name);
    const size = r.pick([0.5, 0.8, 1, 1, 1.4, 2.2]);
    const mates = officers.filter((o) => o.state === state && o.id !== owner?.id);
    dealers.push({
      id: `td${String(n + 1).padStart(3, "0")}`, name, town, mobile: phone(), owner: owner?.id ?? null, state,
      previousOwner: owner && !owner.id.startsWith("rm") && n % 12 === 3 && mates.length ? r.pick(mates).id : null,
      movedFrom: owner?.id.startsWith("rm") && k === 1 ? officers.find((o) => o.state === state)!.id : null,
      coverage, status: "ACTIVE", tag: null, market: market?.name ?? null,
      ledgers: [name.toUpperCase(), ...(n % 6 === 2 ? [`${name.toUpperCase()} (OLD A/C)`] : [])], linked: true,
      payer: (["REGULAR", "PARTIAL", "REGULAR", "LATE", "REGULAR", "PARTIAL", "NEVER", "REGULAR", "ADVANCE", "LATE"] as const)[n % 10]!,
      size, pace: [0.55, 1, 1.3, 0.85, 1, 0.35, 1.15, 0.7][n % 8]!, products: r.shuffle(catalogue).slice(0, r.int(4, 8)),
    });
  };
  officers.forEach((o, i) => {
    const s = SPREAD[i]!;
    let k = 0;
    for (let j = 0; j < s.planned; j++) add(o, o.state, "PLANNED", k++);
    for (let j = 0; j < s.noMonthly; j++) add(o, o.state, "NO_MONTHLY", k++);
    for (let j = 0; j < s.recoveryOnly; j++) add(o, o.state, "RECOVERY_ONLY", k++);
    for (let j = 0; j < s.unplanned; j++) add(o, o.state, "UNPLANNED", k++);
  });
  for (let i = 0; i < 5; i++) add(null, STATES[i % STATES.length]!.key, "UNASSIGNED", i);
  // Regional Managers plan for two dealers of their own.
  for (const m of managers) for (let j = 0; j < 2; j++) add(m, m.state, "PLANNED", j);

  // Statuses and tags sit on dealers without plans, so the planned ones stay plannable.
  const free = dealers.filter((d) => d.coverage === "UNPLANNED");
  free[1]!.status = "PENDING"; free[4]!.status = "PENDING"; free[7]!.status = "PENDING";
  for (const i of [2, 9]) Object.assign(free[i]!, { status: "DEFAULTER", tag: "Defaulter", payer: "NEVER" });
  for (const i of [5, 11]) Object.assign(free[i]!, { tag: "Legal", payer: "NEVER" });
  for (const d of dealers.filter((d) => d.coverage === "UNASSIGNED").slice(3)) d.status = "INACTIVE";
  for (const d of dealers.filter((d) => d.coverage === "PLANNED" && d.size > 2)) d.tag = "Key Account";
  // Two dealers whose Tally name nobody has linked yet.
  free[3]!.linked = false; free[12]!.linked = false;
  return { seed, states: STATES, managers, officers, markets, products, dealers };
}
