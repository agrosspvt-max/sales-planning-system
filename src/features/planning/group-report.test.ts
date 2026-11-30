import { encodeGroupReport, decodeGroupReport } from "./group-report-transport";
import assert from "node:assert/strict";
import { configuredSeasonMonths, financialYearMonths, selectedReportMonths } from "./group-report-period";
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
const financialRow = {dealerId:"dealer",name:"Dealer",productId:"product",productName:"Product",nbvPercent:.5,planAmount:3000,planNbv:1500,actualQty:5,actualAmount:-500.25,actualNbv:-250.125,actualUnits:[{unit:"kg",quantity:5}]};
const wire = encodeGroupReport({...result,dealerProducts:[financialRow],filter:{...result.filter,groupBy:"dealer"}});
assert.equal(wire.dealerProducts,undefined);
assert.deepEqual(decodeGroupReport(JSON.parse(JSON.stringify(wire))).dealerProducts,[financialRow]);
const newerCancellation = createReport(0,0,false);
newerCancellation.calendarCredits = [{guid:"GUID",observedAt:"2026-11-30T00:00:00.000Z",snapshotId:"new",noteId:null}];
assert.equal(mergeGroupReports([sources[0],newerCancellation]).dealerCredits![0].notes.length,0,"latest cancellation in another season suppresses the old financial credit");
console.log("Report calendar/FY, authoritative season boundaries, duration calculations, overlapping sales/credit deduplication and immutable sources: PASS");
