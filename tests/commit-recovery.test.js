import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {catalogueWithExtra,createCatalogue,featured,startingLots} from '../market/catalog.js';
import {fingerprint} from '../market/allocation.js';
import {openLedger} from '../market/ledger.js';
import {dispatchSheet,packingGroups} from '../market/manifest.js';

const corn = quantity => ({destination:'expo',day:1,lines:[{sku:'corn',quantity}]});
const command = (ledger, requestId, pickup) => ({requestId,pickup,proof:ledger.price(pickup).proof});

async function work(t) {
  const folder = await mkdtemp(join(tmpdir(),'harvest-tests-'));
  t.after(() => rm(folder,{recursive:true,force:true}));
  return join(folder,'stock','orders.json');
}

test('两份旧报价竞争时只有一笔承诺，重核后需明确接受新的批次',async () => {
  const store = await openLedger(catalogueWithExtra(0));
  const left = command(store,'first',corn(6));
  const right = command(store,'second',corn(6));
  const both = await Promise.allSettled([store.confirm(left),store.confirm(right)]);
  const issued = both.filter(item => item.status==='fulfilled');
  const missed = both.filter(item => item.status==='rejected');
  assert.equal(issued.length,1);
  assert.equal(missed.length,1);
  assert.equal(issued[0].value.number,'order-1');
  assert.equal(issued[0].value.lines[0].lots[0].id,'corn-early');
  assert.equal(missed[0].reason.code,'QUOTE_CHANGED');
  assert.equal(missed[0].reason.detail.ready,true);
  assert.equal(missed[0].reason.detail.lines[0].lots[0].id,'corn-late');
  assert.equal(store.inspect('corn').lots[0].quantity,0);
  const next = command(store,right.requestId,right.pickup);
  assert.notEqual(next.proof,right.proof);
  const recovered = await store.confirm(next);
  assert.equal(recovered.number,'order-2');
  assert.equal(recovered.lines[0].lots[0].id,'corn-late');
  assert.deepEqual(store.state(),{orders:2});
});

test('两个买手同时请求，耗尽时旧报价返回新库存不可用',async () => {
  const store = await openLedger(catalogueWithExtra(0));
  const left = command(store,'larger',corn(14));
  const right = command(store,'small',corn(2));
  const success = await store.confirm(left);
  assert.equal(success.lines[0].lots.length,2);
  await assert.rejects(store.confirm(right),error => {
    assert.equal(error.status,409);
    assert.equal(error.detail.ready,false);
    assert.equal(error.detail.lines[0].available,0);
    return true;
  });
  assert.deepEqual(store.inspect('corn').lots.map(row => row.quantity),[0,0]);
  assert.equal(store.state().orders,1);
});

test('同一个确认重试两次只占用一次，改数量重用编号返回冲突',async () => {
  const store = await openLedger(catalogueWithExtra(0));
  const input = command(store,'same',corn(2));
  const [first,repeat] = await Promise.all([store.confirm(input),store.confirm(input)]);
  assert.equal(first.repeated,false);
  assert.equal(repeat.repeated,true);
  assert.equal(first.number,repeat.number);
  assert.equal(first.proof,repeat.proof);
  assert.notEqual(first.lines,repeat.lines);
  first.lines[0].lots[0].quantity = 90;
  assert.equal(store.lookup('same').lines[0].lots[0].quantity,2);
  await assert.rejects(store.confirm(command(store,'same',corn(3))),{code:'REQUEST_REUSED'});
  assert.equal(store.inspect('corn').lots[0].quantity,4);
  assert.equal(store.state().orders,1);
});

test('一次多展品提交同时耗用，非法校验绝不部分扣减',async () => {
  const store = await openLedger(catalogueWithExtra(0));
  const goods = {destination:'hangzhou',day:2,
    lines:[{sku:'corn',quantity:5},{sku:'oat',quantity:7}]};
  const prepared = store.price(goods);
  assert.equal(prepared.ready,true);
  const incoming = {requestId:'forked',pickup:goods,proof:prepared.proof};
  await store.confirm(command(store,'other',{...goods,lines:[{sku:'corn',quantity:8}]}));
  await assert.rejects(store.confirm(incoming),error => {
    assert.equal(error.detail.lines[0].issue,'UNAVAILABLE');
    assert.equal(error.detail.lines[1].lots[0].quantity,5);
    return error.code === 'QUOTE_CHANGED';
  });
  assert.deepEqual(store.inspect('oat').lots.map(row => row.quantity),[5,30]);
  assert.throws(() => store.lookup('forked'),{code:'ORDER_MISSING'});
  assert.equal(store.state().orders,1);
});

test('存档写失败后不泄露承诺，等待中的第二请求可成功',async () => {
  let release;
  const pause = new Promise(done => {release = done;});
  const written = [];
  const store = await openLedger(catalogueWithExtra(0),{
    async persist(document) {
      written.push(structuredClone(document));
      if (written.length === 1) {
        await pause;
        throw new Error('模拟磁盘只读');
      }
    },
  });
  const first = store.confirm(command(store,'disk-one',corn(6)));
  const second = store.confirm(command(store,'disk-two',corn(6)));
  const firstFailure = assert.rejects(first,/存档写入失败/);
  await new Promise(done => setImmediate(done));
  assert.equal(written.length,1);
  assert.equal(store.state().orders,0);
  assert.equal(store.inspect('corn').lots[0].quantity,6);
  release();
  await firstFailure;
  const passed = await second;
  assert.equal(passed.number,'order-1');
  assert.equal(passed.requestId,'disk-two');
  assert.equal(written[1].entries.length,1);
  assert.equal(store.inspect('corn').lots[0].quantity,0);
});

test('重启回放同一业务账本，库存与供货回执保持一致',async t => {
  const file = await work(t);
  const first = await openLedger(catalogueWithExtra(0),{file});
  const input = command(first,'persistent',corn(7));
  const created = await first.confirm(input);
  const text = await readFile(file,'utf8');
  assert.equal(JSON.parse(text).entries.length,1);
  const restored = await openLedger(catalogueWithExtra(0),{file});
  assert.deepEqual(restored.inspect('corn').lots.map(row => row.quantity),[0,7]);
  assert.deepEqual(restored.lookup('persistent').lines,created.lines);
  assert.equal((await restored.confirm(input)).repeated,true);
  assert.equal(await readFile(file,'utf8'),text);
  const next = await restored.confirm(command(restored,'next-order',corn(3)));
  assert.equal(next.number,'order-2');
  const twice = await openLedger(catalogueWithExtra(0),{file});
  assert.equal(twice.state().orders,2);
  assert.deepEqual(twice.inspect('corn').lots.map(row => row.quantity),[0,4]);
});

test('档案摘要或底座变化时拒绝恢复，业务回放另行防止错误凭据',async t => {
  const file = await work(t);
  const store = await openLedger(catalogueWithExtra(0),{file});
  await store.confirm(command(store,'original',corn(2)));
  await assert.rejects(openLedger(catalogueWithExtra(1),{file}),{code:'ARCHIVE_INTEGRITY'});
  const state = JSON.parse(await readFile(file,'utf8'));
  state.entries[0].receipt.lines[0].lots[0].quantity = 5;
  await writeFile(file,JSON.stringify(state));
  await assert.rejects(openLedger(catalogueWithExtra(0),{file}),{code:'ARCHIVE_INTEGRITY'});
  state.digest = fingerprint(state.entries);
  await writeFile(file,JSON.stringify(state));
  await assert.rejects(openLedger(catalogueWithExtra(0),{file}),{code:'ARCHIVE_INTEGRITY'});
});

test('供货清单按温层输出版次，不依赖后来余量并保护表格公式边界',async () => {
  const seeded = featured.map(row => row.sku === 'oat' ? {...row,name:'=配货, "普通"'} : row);
  const store = await openLedger(createCatalogue(seeded,startingLots));
  const input = {destination:'hangzhou',day:2,
    lines:[{sku:'oat',quantity:6},{sku:'corn',quantity:4}]};
  const confirmed = await store.confirm(command(store,'packing-mixed',input));
  const groups = packingGroups(confirmed);
  assert.deepEqual(groups.map(group => [group.band,group.units]),[['ambient',6],['chilled',4]]);
  assert.deepEqual(groups[0].parcels.map(item => [item.batch,item.quantity]),[['oat-early',5],['oat-late',1]]);
  assert.deepEqual(groups[1].parcels.map(item => [item.batch,item.quantity]),[['corn-late',4]]);
  const original = dispatchSheet(confirmed);
  assert.ok(original.startsWith('\ufeff'));
  assert.match(original,/"展品","计量单位","批次"/);
  assert.match(original,/"'=配货, ""普通"""/);
  await store.confirm(command(store,'after-packing',corn(2)));
  assert.equal(dispatchSheet(store.lookup('packing-mixed')),original);
});
