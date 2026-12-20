"""在全新临时目录检查静态编译器副本；不加载插件宿主，不提交、联网或安装。
运行：python ./工具/probe_compile.py。需要 Python 3.10+、Node 22.18+ 的可擦除 TS；JSON 仅供形参/配置骨架。
"""
from pathlib import Path
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
JS = r'''
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const source = process.env.COMPILE_SOURCE;
const {compile} = await import(pathToFileURL(source).href);
const budget = {maxSteps:4,maxWallMs:500,maxTokens:0};
const base = {name:'io',eventType:'demo.text',transport:'structured-envelope',
  schema:{type:'object',additionalProperties:false,required:['text'],properties:{text:{type:'string',maxLength:128}}},
  classification:'demo-public',maxPayloadBytes:1024};
const input = () => ({...structuredClone(base),direction:'in',required:true,purpose:'consume'});
const output = () => ({...structuredClone(base),direction:'out'});
const node = () => ({kind:'atomic',nodeId:'base',capabilityId:'cap.pure.sample',capabilityVersion:'v1',
  activation:'finite',sourceBinding:null,budget,retry:null,revision:1,inputs:[input()],outputs:[output()]});
const sample = () => {
  const portsIn=[input()], portsOut=[output()];
  return {kind:'pipeline',id:'sample.pure-compile',version:'v1',revision:1,createdBy:'model',runMode:'run-once',
    expiresAt:2000,nodes:[node()],edges:[],portsIn,portsOut,
    exports:[{direction:'in',nodeId:'base',nodePort:'io',port:'io'},{direction:'out',nodeId:'base',nodePort:'io',port:'io'}],
    workspaceRelations:[],sessionRelations:[],budget};
};
const fixtureContext = async () => {
  const sockets=[input(),output()];
  return {nowMs:1000,expectedGrantRevision:4,
    grants:{principalId:'test-principal',revision:4,expiresAt:2000,capabilityRefs:[{id:'cap.pure.sample',version:'v1'}],
      sourceIds:[],networkIds:[],pipelineIds:['sample.pure-compile'],outputScopes:[]},
    baseline:{kind:'pipeline',id:'sample.pure-compile',version:null,revision:0},
    catalog:{pipelines:[],sources:[],components:[{category:'processing',execution:'native',capabilityId:'cap.pure.sample',version:'v1',
      expiresAt:2000,activations:['finite'],classifications:['demo-public'],inputs:sockets,outputs:sockets,budget,
      control:{context:true,receipt:true,cancel:true,quiescent:true}}]},
    classificationIds:['demo-public'],limits:{maxAtomicNodes:8,maxCompositeDepth:2,maxFanOut:8,maxInputQueue:32,maxForegroundPending:8,maxConcurrent:4,maxCandidates:64,maxFocusItems:4,maxFocusBytes:4096,maxFrameBytes:16384,maxPeripheralItems:8,maxEnvelopeBytes:16384,maxControlPending:8,maxLineageDepth:8,maxRunsPerLineage:32,maxActiveRuns:32,maxActiveLineages:32,maxNetworkInstances:16,maxNetworkBindings:64,maxDedupKeysPerBinding:1024,maxExternalJobs:4},
    budgetCaps:{run:{maxSteps:8,maxWallMs:500,maxTokens:0},lineage:{maxSteps:16,maxWallMs:500,maxTokens:0,maxDepth:4,maxRuns:4,maxExternalJobs:0},
      network:{maxSteps:16,maxWallMs:500,maxTokens:0,maxActiveRuns:4,maxActiveLineages:4,maxExternalJobs:0}},
  };
};
const first=compile(sample(),await fixtureContext());
if(!first.ok){ console.error(JSON.stringify(first,null,2));process.exit(1); }
assert.deepEqual(first.checksRun,['existence','topology','typing','bounds','budget','grant','secret','freshness']);
assert.equal(first.grantRevision,4);
assert.ok(Object.isFrozen(first.input)&&Object.isFrozen(first.input.nodes[0].inputs[0].schema.properties.text));
assert.equal(compile(sample(),await fixtureContext()).ok,true);
const rows=[{case:'local catalog/IR wiring matches',check:first.checksRun}];
async function negative(name, expected, change, declarationSync=false){
  const p=sample(),c=await fixtureContext();
  // 只修改一个测试维度，其它维度仍满足本样例前提。
  if(declarationSync){
    const nodeIo = [p.nodes[0].outputs[0],p.portsOut[0],c.catalog.components[0].outputs[0]];
    if(name==='schema rejects missing required field definition') nodeIo[0].schema.required=[];
    else nodeIo[0].schema.additionalProperties=true;
    nodeIo[1].schema=structuredClone(nodeIo[0].schema);
    nodeIo[2].schema=structuredClone(nodeIo[0].schema);
  }
  change(p,c);
  const res=compile(p,c);
  assert.equal(res.ok,false,name);
  assert.ok(res.reasons.some(r=>r.code===expected),name+' '+JSON.stringify(res));
  const reason=res.reasons.find(r=>r.code===expected);
  rows.push({case:name,check:reason.check,code:reason.code,path:reason.path});
}
await negative('missing capability','missing-reference',p=>p.nodes[0].capabilityId='missing');
await negative('reference unpermitted in catalog','denied',(p,c)=>c.grants.capabilityRefs=[]);
await negative('expired grant','grant-expired',(p,c)=>c.grants.expiresAt=c.nowMs);
await negative('conditional grant revision','grant-revision-mismatch',(p,c)=>c.expectedGrantRevision=5);
await negative('mirror rejects missing required field definition','invalid-schema',()=>{},true);
await negative('mirror rejects additionalProperties on this node example','invalid-schema',()=>{},true);
await negative('expired output selection','expired',(p,c)=>p.expiresAt=c.nowMs);
await negative('CAS stale revision','revision-mismatch',p=>p.revision=3);
await negative('unsupported nested pipeline','unsupported-feature',p=>p.nodes[0].kind='pipeline');
await negative('wall budget beyond caps','budget-exceeded',p=>p.nodes[0].budget.maxWallMs=800);
await negative('secret in output schema','secret-crossing',p=>{p.nodes[0].outputs[0].schema.properties.text.secret=true;});
await negative('secret in input schema','secret-crossing',p=>{p.nodes[0].inputs[0].schema.properties.text.secret=true;});
await negative('classification mismatch','classification-mismatch',(p,c)=>{c.classificationIds.push('different');p.nodes[0].inputs[0].classification='different';});
await negative('tight frame budget','limit-exceeded',(p,c)=>c.limits.maxEnvelopeBytes=512);
await negative('stale reused version','version-reused',(p,c)=>{p.version='v2';p.revision=2;c.baseline={kind:'pipeline',id:p.id,version:'v2',revision:1};});
await negative('no fresh approval','grant-revision-mismatch',(p,c)=>c.grants.revision=5);
console.log(JSON.stringify({sourceOnly:true, checksExecuted:first.checksRun, rows, note:'合成测试目录；未加载动态控制面/模型/连接器。此清单非所有检查路径的完整覆盖。'},null,2));
'''

def main():
    env = {'SystemRoot': os.environ.get('SystemRoot', '')} if sys.platform == 'win32' else {}
    with tempfile.TemporaryDirectory(prefix='amadeus-sample-check-') as folder:
        d = Path(folder)
        for source in (ROOT/'参考'/'编译器').glob('*.ts'):
            shutil.copyfile(source, d / source.name)
        (d/'package.json').write_text('{"private":true,"type":"module"}\n', encoding='utf-8')
        env.update(COMPILE_SOURCE=str(d/'compile.ts'))
        cp = subprocess.run(['node','--input-type=module','--eval',JS],cwd=folder,env=env,capture_output=True,text=True,encoding='utf-8',timeout=15)
        if cp.returncode:
            print(cp.stderr,file=sys.stderr)
            return cp.returncode
        print(cp.stdout,end='')
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
