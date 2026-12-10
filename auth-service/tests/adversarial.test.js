import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceSummary, csv, validatePolicy } from '../src/academic-policy.js';
import { validateSubscriptionConfig } from '../src/modules.js';

const policy={minimumAttendance:75,basis:'session',lateCredit:.5,excused:'exclude',editHours:24,lecture:{quiz:20,final:80},lab:{task:100}};
const random=(seed=>()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32))(9897);

test('500 randomized attendance histories preserve numeric invariants',()=>{
 const statuses=['present','absent','late','excused'];
 for(let run=0;run<500;run+=1){
  const records=Array.from({length:1+Math.floor(random()*100)},()=>({state:'finalized',status:statuses[Math.floor(random()*statuses.length)],hours:.1+random()*8}));
  const rules={...policy,basis:random()>.5?'session':'hours',lateCredit:random(),excused:['exclude','present','absent'][Math.floor(random()*3)]};
  const result=attendanceSummary(records,rules);
  assert.ok(result.percentage===null||(result.percentage>=0&&result.percentage<=100));
  assert.ok(result.earned>=0&&result.earned<=result.possible);
 }
});

test('non-finite and structural adversarial values fail closed',()=>{
 for(const value of [NaN,Infinity,-Infinity,'75',null,undefined]) assert.throws(()=>validatePolicy({...policy,minimumAttendance:value}));
 for(const limits of [{maxUsers:0},{maxUsers:1.2},{maxUsers:'2'},Object.fromEntries([['__proto__',1]]),{unknown:1}]) assert.throws(()=>validateSubscriptionConfig({limits}));
});

test('CSV neutralizes every spreadsheet formula prefix after whitespace',()=>{
 const output=csv([['=1+1',' +cmd','\t@SUM(A1)','-2','safe']]);
 for(const dangerous of ['"\'=1+1"','"\' +cmd"','"\'\t@SUM(A1)"','"\'-2"']) assert.ok(output.includes(dangerous));
});
