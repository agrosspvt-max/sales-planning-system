import { encodeGroupReport, decodeGroupReport } from "./group-report-transport";
import assert from "node:assert/strict";
import * as picker from "./report-period-picker-values";
import { calendarReportRange, configuredSeasonMonths, financialYearMonths, selectedReportMonths } from "./group-report-period";
import { mergeGroupReports } from "./group-report-merge";
import { durationValues } from "./dealer-duration-values";
import type { GroupProductPlan } from "./group-plan.server";

const year = financialYearMonths(2025);
assert.equal(year.length,12); assert.equal(year[0].id,"2025-04"); assert.equal(year[11].id,"2026-03");
assert.deepEqual(selectedReportMonths(year,{buckets:["approved"],view:"range",monthIds:[],fromMonthId:"2026-02",toMonthId:"2025-12"}).map(m=>m.id),["2025-12","2026-01","2026-02"]);
assert.deepEqual(selectedReportMonths(year,{buckets:["approved"],view:"month",monthIds:[],fromMonthId:"2026-01"}).map(m=>m.id),["2026-01"]);
const kharif = {startMonth:4,startYear:2026,endMonth:10,endYear:2026,months:financialYearMonths(2026)};
assert.deepEqual(configuredSeasonMonths(kharif).map(m=>m.id),["2026-04","2026-05","2026-06","2026-07","2026-08","2026-09","2026-10"]);
assert.equal(kharif.months.length,12,"historical month rows are preserved");
const createReport = (seasonQty:number,planAmount:number,period:boolean):GroupProductPlan => ({
  groupName:"MP",seasonName:"Season",monthlyMode:"PACK_SIZE",seasonalMode:"PACK_SIZE",months:[],packSizes:[],filter:{buckets:["approved"],view:"range",monthIds:[]},
  officers:{total:1,includedCount:1,byBucket:{approved:[{id:"officer",name:"Officer"}],submitted:[],draft:[]},excluded:[]},
  products:[],dealerProducts:[{dealerId:"dealer",name:"Dealer",productId:"product",productName:"Product",nbvPercent:.5,seasonQty,seasonAmount:seasonQty*100,plannedAllMonths:10,plannedAllMonthsAmount:1000,planQty:planAmount/100,planAmount,planNbv:planAmount*.5,actualQty:5,actualAmount:500,actualNbv:250}],
  calendarActuals:[{monthKey:"2026-11",dealerId:"dealer",productId:"product",qty:5,amount:500,nbv:250,season:true,period,units:[{unit:"kg",quantity:5}]}],
  dealerCredits:[{dealerId:"dealer",name:"Dealer",unavailable:false,notes:[{id:"note",guid:"GUID",monthKey:"2026-11",date:"2026-11-01",number:"CN",type:"Credit Note",amount:-10}]}],
});
const sources=[createReport(100,1000,false),createReport(200,2000,true)];const before=JSON.stringify(sources);
const result=mergeGroupReports(sources),row=result.dealerProducts![0];
assert.deepEqual(durationValues(row),[300,20,280,5,295,30,5,25,3000,1500,500]);
assert.equal(row.actualNbv,250);assert.equal(result.dealerCredits![0].notes.length,1);
assert.equal(result.officers.total,1);assert.equal(result.officers.includedCount,1);
assert.equal(JSON.stringify(sources),before,"merging cannot modify stored/source report figures");
const scopedBill = { snapshotId: "november-bills", monthKey: "2026-11" };
const combinedBills = mergeGroupReports([
  sources[0],
  { ...sources[1], dealerBillScope: [scopedBill], dealerBillHistoryIncomplete: false },
  { ...sources[1], dealerBillScope: [scopedBill], dealerBillHistoryIncomplete: true },
]);
assert.deepEqual(combinedBills.dealerBillScope, [scopedBill], "keep a later state's bill scope and deduplicate overlapping snapshots");
assert.equal(combinedBills.dealerBillHistoryIncomplete, true, "a later scope can contain sales with no bill evidence");
assert.equal(result.dealerBillScope, undefined, "ordinary reports do not carry bill scopes");
const financialRow = {dealerId:"dealer",name:"Dealer",productId:"product",productName:"Product",nbvPercent:.5,planAmount:3000,planNbv:1500,actualQty:5,actualAmount:-500.25,actualNbv:-250.125,actualUnits:[{unit:"kg",quantity:5}]};
const wire = encodeGroupReport({...result,dealerProducts:[financialRow],filter:{...result.filter,groupBy:"dealer"}});
assert.equal(wire.dealerProducts,undefined);
assert.deepEqual(decodeGroupReport(JSON.parse(JSON.stringify(wire))).dealerProducts,[financialRow]);
const newerCancellation = createReport(0,0,false);
newerCancellation.calendarCredits = [{guid:"GUID",observedAt:"2026-11-30T00:00:00.000Z",snapshotId:"new",noteId:null}];
assert.equal(mergeGroupReports([sources[0],newerCancellation]).dealerCredits![0].notes.length,0,"latest cancellation in another season suppresses the old financial credit");
console.log("Report calendar/FY, authoritative season boundaries, duration calculations, overlapping sales/credit deduplication and immutable sources: PASS");

// Compact period picker: calendar years stay explicit and do not depend on an active season.
assert.deepEqual(picker.shiftReportMonth({kind:"month",year:2025,month:12},1),{kind:"month",year:2026,month:1});
assert.deepEqual(picker.shiftReportMonth({kind:"month",year:2026,month:1},-1),{kind:"month",year:2025,month:12});
const january = picker.reportPeriodQuery({kind:"month",year:2025,month:1},"seed");
assert.equal(january.financialYear,"2024"); assert.equal(january.fromMonth,"2025-01");
assert.equal(picker.reportPeriodLabel({kind:"month",year:2025,month:1},[]),"January 2025");
assert.equal(picker.reportPeriodLabel({kind:"financial-year",year:2025},[]),"FY 2025–26");
const reversed = picker.reportPeriodQuery({kind:"range",from:"2026-02",to:"2025-11"},"seed");
assert.equal(reversed.financialYear,"2025"); assert.equal(reversed.fromMonth,"2025-11"); assert.equal(reversed.toMonth,"2026-02");
const crossing = picker.reportPeriodQuery({kind:"range",from:"2026-03",to:"2026-05"},"seed");
assert.equal(crossing.financialYear,""); assert.equal(crossing.calendarFrom,"2026-03"); assert.equal(crossing.calendarTo,"2026-05");
const span = calendarReportRange(crossing.calendarTo,crossing.calendarFrom);
assert.deepEqual(span.selected.map(m=>m.id),["2026-03","2026-04","2026-05"]);
assert.equal(span.months[0].id,"2025-04");assert.equal(span.months.at(-1)!.id,"2027-03");
assert.throws(()=>calendarReportRange("2026-13","2026-12"),RangeError);
assert.throws(()=>calendarReportRange("","2026-12"),RangeError);
assert.throws(()=>calendarReportRange("2020-01","2030-01"),RangeError);
assert.equal(calendarReportRange("2020-01","2029-12").selected.length,120);
assert.equal(picker.reportPeriodQuery({kind:"season",seasonId:"chosen"},"seed").seasonId,"chosen");
console.log("Compact period picker: explicit month years, fiscal-year rollover, cross-year ranges, validation and full fiscal baselines: PASS");

// Exercise the shared server parser and Recovery's real calendar/source mapping without database writes.
async function recoveryPeriodChecks() {
  const {testLoader,TestApiError} = await import("../dealer-tags/test-loader");
  const calls: {state:string;season:string;month:string}[] = [];
  const months = financialYearMonths(2026).map(month=>({...month,id:`stored-${month.id}`}));
  const seasons = [
    {id:"kharif",name:"Kharif",year:2026,status:"OPEN",months:months.slice(0,7)},
    {id:"rabi",name:"Rabi",year:2026,status:"OPEN",months:months.slice(7,11)},
  ];
  const load = testLoader({
    "@/lib/http":{ApiError:TestApiError},
    "./group-plan.server":{ALL_BUCKETS:["approved","submitted","draft"]},
    "./group-report.server":{groupReportOptions:async()=>({states:[{id:"mp",name:"MP"},{id:"cg",name:"CG"}],seasons})},
    "./group-recovery.server":{getGroupRecovery:async(_ctx:unknown,state:string,season:string,month:string)=>{
      calls.push({state,season,month});
      return {groupName:state,seasonName:season,monthName:month,seasonMonthId:month,weekCount:4,months:[],filter:{buckets:["approved"],seasonMonthId:month,includeUnplanned:false},rows:[],officers:{total:1,includedCount:0,byBucket:{approved:[],submitted:[],draft:[]},excluded:[]}};
    }},
  });
  const {readGroupPlanFilter} = load<typeof import("./group-plan-query.server")>("src/features/planning/group-plan-query.server.ts");
  const parsed=readGroupPlanFilter(new URLSearchParams("financialYear=&calendarFrom=2026-03&calendarTo=2026-05&view=range"));
  assert.equal(parsed.financialYear,undefined);assert.equal(parsed.calendarFrom,"2026-03");assert.equal(parsed.calendarTo,"2026-05");
  const {getGroupRecoveryReport} = load<typeof import("./group-recovery-report.server")>("src/features/planning/group-recovery-report.server.ts");
  const actor={userId:"admin",username:"admin",role:"SUPER_ADMIN" as const,groupId:null};
  const read=(month:string,range?:{from:string;to:string})=>getGroupRecoveryReport(actor,"mp","kharif",month,["approved"],undefined,false,["mp","cg"],2026,range);
  const november=await read("2026-11");
  assert.equal(november.seasonMonthId,"2026-11");assert.equal(november.monthName,"Nov 2026");
  assert.equal(calls.map(call=>`${call.state}/${call.season}/${call.month}`).join(","),"mp/rabi/stored-2026-11,cg/rabi/stored-2026-11","exact calendar month resolves to configured Rabi once per state");
  calls.length=0;
  const range=await read("2026-05",{from:"2026-03",to:"2026-05"});
  assert.equal(range.months.map(month=>month.id).join(","),"2026-03,2026-04,2026-05");
  assert.equal(calls.map(call=>call.month).join(","),"stored-2026-05,stored-2026-05","range selector reads one chosen month, never cumulative outstanding");
  const invalid=(error:unknown)=>error instanceof TestApiError&&error.status===422;
  await assert.rejects(()=>read("",{from:"2026-03",to:""}),invalid);
  const configured=await getGroupRecoveryReport(actor,"mp","kharif","",["approved"],undefined,false,["mp"]);
  assert.equal(configured.months.some(month=>month.calendarMonth===11),false);
  console.log("Shared period parsing and Recovery: explicit year/month, configured source season, bounded range choices and single-month balances: PASS");
}
void recoveryPeriodChecks().catch(error=>{console.error(error);process.exitCode=1;});

// Whole Season reads the selected season's closed and open months once, then shows the latest balance.
async function seasonalRecoveryChecks() {
  const { testLoader, TestApiError } = await import("../dealer-tags/test-loader");
  const november = { id: "november", name: "November", order: 1, calendarMonth: 11, calendarYear: 2026, status: "CLOSED" };
  const december = { id: "december", name: "December", order: 3, calendarMonth: 12, calendarYear: 2026, status: "OPEN" };
  const calls: { season: string; month: string; officer?: string; historical?: boolean; weekly?: boolean }[] = [];
  const officer = { id: "so", name: "Officer" };
  const load = testLoader({
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/daily-work": { currentBusinessDate: () => "2026-12-15" },
    "@/lib/last-payment.server": { recoveryPaymentDetailsByDealer: async () => new Map() },
    "./group-report.server": { groupReportOptions: async (_ctx: unknown, _group: string, options: { includeClosedMonths: boolean }) => {
      assert.equal(options.includeClosedMonths, true);
      return { states: [{ id: "mp", name: "MP" }], seasons: [
        { id: "overlap", name: "Other", year: 2026, months: [{ ...november, id: "other-november" }] },
        { id: "rabi", name: "Rabi", year: 2026, months: [november, { ...november, id: "duplicate-november" }, december] },
      ] };
    } },
    "./group-recovery.server": { getGroupRecovery: async (
      _ctx: unknown, _state: string, season: string, month: string, _buckets: string[], id: string | undefined,
      _unplanned: boolean, options: { historical: boolean; weekly: boolean },
    ) => {
      calls.push({ season, month, officer: id, ...options });
      const closed = month === november.id;
      const dealer = {
        dealerId: "dealer", dealerName: "Dealer", balanceDate: closed ? "2026-11-30" : "2026-12-10", hasOpeningBalance: true,
        outstanding: closed ? 100 : 90, outstandingTillDate: closed ? 120 : 100, overdue: 15, due: closed ? 45 : 35,
        running: 40, runningTillDate: 50, srCr: closed ? 5 : 7, liveRecovery: closed ? 30 : 40, actualRunningRecovery: 0,
        monthRecoveryPlan: closed ? 50 : 60, monthRunningRecovery: 10, dueByWeek: { 1: 30 },
        weeks: { 1: { weekRecoveryPlan: 20, weekRunningRecovery: 5 } },
        receiptsByWeek: { 1: 18 }, srCrByWeek: { 1: 5 },
      };
      return {
        weekCount: 4,
        officers: { total: 1, includedCount: 1, byBucket: { approved: [officer], submitted: [], draft: [] }, excluded: [] },
        rows: [
          { officerId: officer.id, officerName: officer.name, bucket: "approved", dealers: [dealer] },
          ...(closed ? [{ officerId: officer.id, officerName: officer.name, bucket: "draft", dealers: [{ ...dealer, monthRecoveryPlan: 900 }] }] : []),
        ],
      };
    } },
  });
  const { getGroupRecoveryReport } = load<typeof import("./group-recovery-report.server")>("src/features/planning/group-recovery-report.server.ts");
  const actor = { userId: "admin", username: "admin", role: "SUPER_ADMIN" as const, groupId: null };
  const read = (month: string, options: { wholeSeason?: boolean; weekly?: boolean } = {}, id?: string) =>
    getGroupRecoveryReport(actor, "mp", "rabi", month, ["approved", "draft"], id, false, ["mp"], undefined, undefined, options);

  const season = await read("", { wholeSeason: true });
  assert.equal(calls.map(call => `${call.season}/${call.month}`).join(","), "rabi/november,rabi/december");
  assert.ok(calls.every(call => call.historical && !call.weekly));
  assert.equal(season.months[0].status, "CLOSED");
  assert.equal(season.rows.length, 1);
  assert.equal(season.officers.includedCount, 1);
  assert.equal(season.rows[0].dealers.length, 1);
  const dealer = season.rows[0].dealers[0];
  assert.equal(dealer.monthRecoveryPlan, 110);
  assert.equal(dealer.monthRunningRecovery, 20);
  assert.equal(dealer.liveRecovery, 70);
  assert.equal(dealer.srCr, 12);
  assert.equal(dealer.outstandingTillDate, 120);
  assert.equal(dealer.outstanding, 90);
  assert.equal(dealer.due, 35);
  assert.equal(dealer.balanceDate, "2026-12-10");
  assert.equal(season.defaultDetailMonthId, "december");

  calls.length = 0;
  const week = await read("november", { weekly: true }, "so");
  assert.equal(week.seasonMonthId, "november");
  assert.deepEqual(calls, [{ season: "rabi", month: "november", officer: "so", historical: true, weekly: true }]);
  assert.equal(week.rows[0].dealers[0].receiptsByWeek?.[1], 18);
  assert.equal(week.rows[0].dealers[0].srCrByWeek?.[1], 5);
  console.log("Territory Recovery: closed months, overlapping-month deduplication, latest balances, season opening, and weekly officer scope: PASS");
}
void seasonalRecoveryChecks().catch(error => { console.error(error); process.exitCode = 1; });

// Month Summary when one calendar month belongs to two configured seasons (Kharif Jun–Nov, Rabi Oct–Mar).
async function sharedMonthSummaryChecks() {
  const {testLoader,TestApiError} = await import("../dealer-tags/test-loader");
  const span = (prefix:string,keys:string[]) => keys.map((key,index)=>({id:`${prefix}-${key}`,name:key,order:index+1,calendarYear:+key.slice(0,4),calendarMonth:+key.slice(5)}));
  const seasons = [
    {id:"kharif",name:"Kharif",year:2026,status:"OPEN",startMonth:6,startYear:2026,endMonth:11,endYear:2026,months:span("k",["2026-06","2026-07","2026-08","2026-09","2026-10","2026-11"])},
    {id:"rabi",name:"Rabi",year:2026,status:"OPEN",startMonth:10,startYear:2026,endMonth:3,endYear:2027,months:span("r",["2026-10","2026-11","2026-12","2027-01","2027-02","2027-03"])},
  ];
  let planned: string[] = [];
  const calls: string[] = [];
  const row = (dealerId:string,seasonAmount=0,planAmount=0) => ({dealerId,name:dealerId,productId:"p",productName:"P",nbvPercent:.5,planAmount,planNbv:planAmount/2,actualQty:0,actualAmount:0,actualNbv:0,
    seasonQty:0,seasonAmount,seasonNbv:seasonAmount/2,plannedAllMonths:0,plannedAllMonthsAmount:0,plannedAllMonthsNbv:0,seasonSales:0,seasonSalesAmount:0,planQty:0});
  const fact = (monthKey:string,dealerId:string,amount:number) => ({monthKey,dealerId,productId:"p",qty:1,amount,nbv:amount/2,season:true,period:true,units:[]});
  const report = (rows:ReturnType<typeof row>[],facts:ReturnType<typeof fact>[]):GroupProductPlan => ({groupName:"CG",seasonName:"S",monthlyMode:"PACK_SIZE",seasonalMode:"PACK_SIZE",months:[],packSizes:[],
    filter:{buckets:["approved"],view:"range",monthIds:[]},officers:{total:1,includedCount:1,byBucket:{approved:[],submitted:[],draft:[]},excluded:[]},
    products:[],dealerProducts:rows,calendarActuals:facts,dealerCredits:[]});
  const load = testLoader({
    "@/lib/http":{ApiError:TestApiError},
    "@prisma/client":{Role:{REGIONAL_MANAGER:"REGIONAL_MANAGER"}},
    "@/features/accounts/permissions":{isAdministrativeRole:()=>true},
    "@/lib/prisma":{prisma:{
      userGroup:{findMany:async()=>[{id:"cg",name:"CG"}]},
      season:{findMany:async()=>structuredClone(seasons)},
      seasonPlan:{findMany:async()=>planned.map(seasonId=>({seasonId,officer:{groupId:"cg"}}))},
    }},
    "./group-plan.server":{getGroupProductPlan:async(_ctx:unknown,_state:string,seasonId:string,filter:{monthIds:string[]})=>{
      const opening = !filter.monthIds.some(id=>id.endsWith("2026-11"));
      calls.push(`${seasonId}:${opening?"opening":"month"}`);
      if (seasonId==="rabi") return opening
        ? report([row("d1"),row("d3")],[fact("2026-10","d1",10),fact("2026-10","d3",4)])
        : report([row("d1",100,40),row("d3")],[fact("2026-11","d1",25),fact("2026-11","d3",5)]);
      return opening
        ? report([row("d2"),row("d3")],[fact("2026-09","d2",8),fact("2026-10","d2",3),fact("2026-10","d3",4)])
        : report([row("d2",60,20),row("d3")],[fact("2026-11","d2",7),fact("2026-11","d3",5)]);
    }},
  });
  const {getGroupReport} = load<typeof import("./group-report.server")>("src/features/planning/group-report.server.ts");
  const actor={userId:"admin",username:"admin",role:"SUPER_ADMIN" as const,groupId:null};
  const november={buckets:["approved"] as ("approved")[],view:"month" as const,monthIds:[],fromMonthId:"2026-11",financialYear:2026,dealerSummary:true,groupBy:"dealer" as const};
  const byDealer=(result:GroupProductPlan)=>new Map((result.dealerProducts??[]).map(entry=>[entry.dealerId,entry]));

  planned=["rabi"];
  const rabiOnly=byDealer(await getGroupReport(actor,"cg","kharif",november));
  assert.deepEqual(calls,["rabi:month","rabi:opening"],"a November with only Rabi plans reads Rabi, not the older Kharif season");
  assert.equal(rabiOnly.get("d1")?.seasonAmount,100);assert.equal(rabiOnly.get("d1")?.planAmount,40);assert.equal(rabiOnly.get("d1")?.actualAmount,25);
  assert.equal(rabiOnly.get("d1")?.openingActualAmount,10);

  planned=["kharif","rabi"]; calls.length=0;
  const both=byDealer(await getGroupReport(actor,"cg","kharif",november));
  assert.deepEqual(calls.sort(),["kharif:month","kharif:opening","rabi:month","rabi:opening"]);
  assert.equal(both.get("d1")?.seasonAmount,100);assert.equal(both.get("d1")?.openingActualAmount,10,"Rabi dealer opens with Rabi's October only");
  assert.equal(both.get("d2")?.seasonAmount,60);assert.equal(both.get("d2")?.actualAmount,7);
  assert.equal(both.get("d2")?.openingActualAmount,11,"Kharif dealer opens with Kharif's earlier months only");
  assert.equal(both.get("d3")?.actualAmount,5,"one November sale shared by both seasons counts once");
  assert.equal(both.get("d3")?.openingActualAmount,4,"an unplanned dealer's October sale is deducted once");
  console.log("Month Summary across overlapping seasons: every season holding the month, per-season openings and no double counting: PASS");
}
void sharedMonthSummaryChecks().catch(error=>{console.error(error);process.exitCode=1;});
