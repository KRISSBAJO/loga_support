import test from "node:test";
import assert from "node:assert/strict";
import {handoffChoices,presenceLabel} from "../src/ticketHandoff";

test("the directory enriches only eligible owners and prioritizes present queue teammates",()=>{
  const members=["A","B","C","D"].map(id=>({id,display_name:id}));
  const directory=[
    {...members[0],away_until:"2026-12-05",queues:["Events"]},
    {...members[1],queues:["Events"],responsibilities:"Ticketing"},
    {...members[2],queues:["General"]},
    {id:"outside",display_name:"Other desk",queues:["Events"]}
  ];
  const choices=handoffChoices(members,directory,"Events");
  assert.deepEqual(choices.map(p=>p.id),["B","C","D","A"]);
  assert.equal(choices[0].responsibilities,"Ticketing");
  assert.equal(choices[3].away_until,"2026-12-05");
  assert.deepEqual(handoffChoices(members,[]),members);
});
test("presence omits self, prioritizes writers and clears when teammates leave",()=>{
  const self={membership_id:"1",display_name:"Me",state:"typing" as const};
  const other={membership_id:"2",display_name:"Ada",state:"viewing" as const};
  assert.equal(presenceLabel([self],"1"),"");
  assert.equal(presenceLabel([self,other],"1"),"Ada is viewing this request.");
  assert.equal(presenceLabel([self,other,{membership_id:"3",display_name:"Maya",state:"typing"}],"1"),"Maya is writing.");
  assert.equal(presenceLabel([],"1"),"");
});
