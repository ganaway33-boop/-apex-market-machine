const assert=require('node:assert/strict');
const {evaluate}=require('./risk.cjs');
const now=100000;
const x={mode:'paper',killSwitch:false,timestamp:now,equity:1000,grossExposure:0,tokenExposure:0,orderNotional:10,estimatedCosts:1,mintSafe:true,freezeSafe:true,sellable:true,liquiditySafe:true,concentrationSafe:true,sourcesAgree:true};
for(const [patch,status] of [[{},'PAPER_ELIGIBLE'],[{mode:'live'},'REJECTED'],[{killSwitch:true},'REJECTED'],[{sellable:false},'REJECTED'],[{mintSafe:undefined},'WAIT'],[{timestamp:0},'WAIT'],[{timestamp:now+1},'WAIT'],[{orderNotional:20},'REJECTED'],[{grossExposure:95},'REJECTED'],[{equity:NaN},'WAIT']]) assert.equal(evaluate({...x,...patch},now).status,status);
console.log('10 risk gate cases passed');
