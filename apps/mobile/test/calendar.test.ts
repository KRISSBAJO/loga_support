import assert from "node:assert/strict";
import test from "node:test";
import {addDays,atMinute,dayOf,dayStart,effectiveTurns,itemName,pressure,type CalendarOnCall,type CalendarItem} from "../src/calendarData";

test("a Chicago calendar day follows DST and can belong to yesterday in UTC",()=>{
  assert.equal(dayOf(Date.parse("2026-12-01T03:00:00Z"),"America/Chicago"),"2026-11-30");
  assert.equal(dayStart("2026-03-09","America/Chicago")-dayStart("2026-03-08","America/Chicago"),23*3600000);
  assert.equal(new Date(atMinute("2026-12-07",540,"America/Chicago")).toISOString(),"2026-12-07T15:00:00.000Z");
  assert.equal(addDays("2026-12-31",1),"2027-01-01");
});
test("partial cover replaces only the covered interval on the same rota",()=>{
  const stamp=(hour:number)=>new Date(Date.UTC(2026,11,1,hour)).toISOString();
  const base:CalendarOnCall={schedule_id:"primary",schedule_name:"Primary",membership_id:"a",name:"A",from:stamp(8),to:stamp(17),cover:false};
  const relief={...base,cover:true,membership_id:"b",from:stamp(10),to:stamp(13)};
  assert.deepEqual(effectiveTurns([base,relief]).map(t=>[t.membership_id,t.from,t.to]),[["a",stamp(8),stamp(10)],["b",stamp(10),stamp(13)],["a",stamp(13),stamp(17)]]);
});
test("pressure counts reply deadlines and a restricted reminder uses its public title",()=>{
  const items=[{kind:"reply_due",at:"2026-11-30T15:26:00Z"},{kind:"resolution_due",at:"2026-11-30T15:26:00Z"},{kind:"reply_due",at:"2026-12-07T15:26:00Z"}] as CalendarItem[];
  assert.deepEqual(pressure(items,"2026-11-30","America/Chicago"),[["2026-11-30 09",1]]);
  assert.equal(itemName({kind:"reminder",accessible:false,title:"Unavailable",note:"private"} as CalendarItem),"Unavailable");
});
