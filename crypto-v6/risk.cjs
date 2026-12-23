'use strict';
const limits=Object.freeze({startingBalance:1000,perToken:0.02,total:0.10,maxAgeMs:30000,liveOrders:false});
function evaluate(x,now=Date.now()){
 if(!x || x.killSwitch!==false || x.mode!=='paper') return {status:'REJECTED',reason:'Mode or kill switch'};
 const keys=['timestamp','equity','grossExposure','tokenExposure','orderNotional','estimatedCosts'];
 if(!keys.every(k=>Number.isFinite(x[k])&&x[k]>=0)||x.equity<=0||x.orderNotional<=0) return {status:'WAIT',reason:'Invalid inputs'};
 if(x.timestamp>now||now-x.timestamp>limits.maxAgeMs) return {status:'WAIT',reason:'Stale evidence'};
 const checks=['mintSafe','freezeSafe','sellable','liquiditySafe','concentrationSafe','sourcesAgree'];
 if(checks.some(k=>x[k]===false)) return {status:'REJECTED',reason:'Risk check failed'};
 if(!checks.every(k=>x[k]===true)) return {status:'WAIT',reason:'Missing risk evidence'};
 const cost=x.orderNotional+x.estimatedCosts;
 if(x.tokenExposure+cost>x.equity*limits.perToken||x.grossExposure+cost>x.equity*limits.total) return {status:'REJECTED',reason:'Exposure limit'};
 return {status:'PAPER_ELIGIBLE',reason:'Risk gate passed; not a trade signal'};
}
module.exports={limits,evaluate};
