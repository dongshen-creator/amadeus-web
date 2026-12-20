// 离线显式推进的小 DAG。无 Amadeus 实际调度/时钟/外部副作用。
export function runDemoDag(plan, executors) {
  const {nodes,edges=[]} = plan;
  if (!Array.isArray(nodes) || nodes.length>8 || new Set(nodes.map(n=>n.id)).size!==nodes.length) throw new RangeError('nodes');
  const ids = new Set(nodes.map(n=>n.id));
  const counts = new Map(nodes.map(n=>[n.id,0]));
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from===e.to || !Number.isInteger(e.window) || e.window<1 || e.window>32) throw new RangeError('edge');
    if (counts.set(e.from,counts.get(e.from)+1).get(e.from)>8) throw new RangeError('fanout');
  }
  const states = new Map(nodes.map(n=>[n.id,{state:'pending',attempts:0}]));
  const outputs = new Map(), events = [];
  let active = 0;
  function complete(id,state) {
    states.get(id).state=state;
    active-=1;
    dispatch();
  }
  function dispatch() {
    for (const n of nodes) {
      if (active>=4) break;
      if (states.get(n.id).state!=='pending') continue;
      if (!edges.filter(e=>e.to===n.id).every(e=>states.get(e.from).state==='succeeded')) continue;
      if (!Object.hasOwn(executors,n.id)) { states.get(n.id).state='failed'; states.get(n.id).code='unsupported'; continue; }
      active+=1;
      states.set(n.id,{state:'running',attempts:1});
      events.push({type:'dispatch',node:n.id,active});
      if (!Boolean(n.available??true)) { complete(n.id,'failed'); states.get(n.id).code='unsupported'; }
      else if (n.mode==='waiting') { states.get(n.id).state='waiting-external'; active-=1; events.push({type:'waiting',node:n.id,active}); }
      else if (n.mode==='retry') {
        let succeeded=false;
        for(let attempt=1;attempt<=2;attempt+=1){
          states.get(n.id).attempts=attempt;
          try { executors[n.id]({}); succeeded=true; break; } catch {}
        }
        if(succeeded){outputs.set(n.id,{version:2,value:Object.freeze({delivered:true})});}
        complete(n.id,succeeded?'succeeded':'failed');
      } else {
        try { const value=Object.freeze(executors[n.id]({})); outputs.set(n.id,{version:1,value}); complete(n.id,'succeeded'); }
        catch { complete(n.id,'failed'); }
      }
    }
  }
  dispatch();
  return Promise.resolve({states:Object.fromEntries(states),outputs:Object.fromEntries(outputs),events,active});
}
