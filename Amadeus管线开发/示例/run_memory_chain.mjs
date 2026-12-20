// 只演示离线记录、校验和排除未授权出口；不是 GW/Language/渠道执行器。
import assert from 'node:assert/strict';
import {createPrivateHandoff, deliverLocalFixtureConnection} from './干净文字入口.mjs';
import {createFixtureEnvelope, inspectEnvelope} from './插件接口/离线宿主/输入守门.mjs';

const [operation='normal',arg='0'] = process.argv.slice(2);
if (!['normal','duplicate','busy','stale-expired','secret','unknown','not-delivered-control'].includes(operation)) {
  throw new RangeError('Offline modes are explicit; unknown modes are not pretended supported.');
}
const demographics={protocolVersion:'1.0.0',publicTextOnly:true};
const report={scope:'离线自编组件；不是生产状态机、发送结果或GW标准值',mode:operation,demographics};
const message = createFixtureEnvelope({messageId:'11111111-1111-4111-8111-111111111111',text:'合成公文本，仅用于离线试验'});
const handoff = createPrivateHandoff();
const checkAt = t => inspectEnvelope(message,t);
assert.equal(checkAt(1999).ok,true,'Public training envelope at example time.');
assert.equal(checkAt(message.expiresAt).ok,false,'Expiry boundary rejects.');
if (operation === 'secret') {
  report.state = checkAt(1999).ok ? inspectEnvelope({...message,payload:{text:'api_key=FAKE_DO_NOT_USE'}},1999).code : 'failed';
  assert.equal(report.state,'invalid-envelope');
} else if (operation === 'stale-expired') {
  const r = await deliverLocalFixtureConnection(handoff,{submit(){throw new Error('Expired sample must not call downstream')}},message,message.expiresAt);
  report.state=r.state; assert.equal(r.state,'not-admitted');
} else if (operation === 'normal' || operation === 'duplicate') {
  if (!/^\d+$/.test(arg)) throw new RangeError('normal fixture uses integer time offset 0..100');
  const now = 1999+Number(arg); assert.ok(now>=1999 && now<=2099);
  const r = await deliverLocalFixtureConnection(handoff,null,message,now);
  report.state=r.state; report.firstResult=r.state; report.liveOutput=false;
  assert.ok(r.state === 'local-handoff' || r.state === 'not-admitted');
  if (operation === 'duplicate') assert.equal(r.state,'local-handoff'); // 独立输入再次校验；同调用方已入表时返回未再登记。
  // 仅合法样本可能登记内部版本；没有实际普通 LLM 或渠道授权，不算 Windows/GW 运行。
  const inventory = handoff.inspect();
  assert.equal(inventory.revision,now<message.expiresAt?1:0);
  if (inventory.revision) assert.deepEqual(inventory.records,[{bytes:Buffer.byteLength(message.payload.text),version:1}]);
  assert.equal(await deliverLocalFixtureConnection(handoff,null,message,now).then(x=>x.state),'not-admitted');
  report.afterRepeat=handoff.inspect();
  assert.deepEqual(report.afterRepeat,inventory); // 同一身份的示例内存去重，不推进版次；非外部 exactly-once。
  if(operation === 'duplicate') { report.state='duplicate-fixture-no-op'; assert.equal(inventory.revision,1); }
} else {
  // 没有外部连接；不是用本程序验证真实 accept/busy/unknown 规定值。
  const r = await deliverLocalFixtureConnection(handoff,null,message,1999);
  assert.equal(r.state,'local-handoff');
  report.state = operation === 'busy' ? 'unsupported-connection' : 'local-only-no-receipt';
  report.externalCall=false;
}
report.records=handoff.inspect();
console.log(JSON.stringify(report,null,2));
