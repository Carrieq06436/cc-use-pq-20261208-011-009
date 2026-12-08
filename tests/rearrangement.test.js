import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {catalogueWithExtra} from '../market/catalog.js';
import {createNoticeBoard} from '../market/notices.js';
import {openLedger} from '../market/ledger.js';
import {dispatchSheet} from '../market/manifest.js';

async function archive(t) {
  const folder = await mkdtemp(join(tmpdir(), 'harvest-rr-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  return join(folder, 'orders.json');
}

const order = (requestId, pickup) => async ledger => {
  const quote = ledger.price(pickup);
  assert.equal(quote.ready, true);
  return ledger.confirm({requestId, pickup, proof: quote.proof});
};

test('停运通知按配送点、温层和发运时段精确生效，其他温层同日可走', () => {
  const board = createNoticeBoard();
  assert.throws(() => board.add({destination: 'hangzhou', band: 'frozen',
    dispatchDays: [1], reason: '停运'}), {code: 'INVALID_INPUT'});
  assert.throws(() => board.add({destination: 'datong', band: 'chilled',
    dispatchDays: [1], reason: '停运'}), {code: 'BAND_UNAVAILABLE'});
  assert.throws(() => board.add({destination: 'hangzhou', band: 'chilled',
    dispatchDays: [1], reason: '短'}), {code: 'INVALID_INPUT'});
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏线路临时停运'});
  const again = board.add({destination: 'hangzhou', band: 'chilled',
    dispatchDays: [1], reason: '冷藏线路临时停运'});
  assert.equal(again.repeated, true);
  assert.equal(board.list().length, 1);
  assert.equal(board.activeFor('hangzhou', 'chilled', 1)?.reason, '冷藏线路临时停运');
  assert.equal(board.activeFor('hangzhou', 'chilled', 2), null);
  assert.equal(board.activeFor('hangzhou', 'ambient', 1), null);
  assert.deepEqual(board.clear(), {cleared: 1});
});

test('停运时段的冷藏报价被拒，常温同日仍可承诺', async () => {
  const board = createNoticeBoard();
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏停运'});
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  const mixed = ledger.price({destination: 'hangzhou', day: 2,
    lines: [{sku: 'corn', quantity: 2}, {sku: 'potato', quantity: 1}]});
  assert.equal(mixed.ready, false);
  assert.equal(mixed.lines.find(l => l.sku === 'corn').issue, 'ROUTE_SUSPENDED');
  assert.equal(mixed.lines.find(l => l.sku === 'potato').issue, undefined);
  const ambient = ledger.price({destination: 'hangzhou', day: 2,
    lines: [{sku: 'potato', quantity: 1}]});
  assert.equal(ambient.ready, true);
});

test('可沿用批次的停运：补办沿用原批，无交货差异，原安排可追溯', async () => {
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  const pickup = {destination: 'hangzhou', day: 2,
    lines: [{sku: 'corn', quantity: 6}, {sku: 'potato', quantity: 1}]};
  const receipt = await order('same-order', pickup)(ledger);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏停运'});

  const preview = await ledger.preview({requestId: 'rr-1', orderId: 'same-order',
    band: 'chilled', destination: 'hangzhou', day: 3});
  assert.equal(preview.feasible, true);
  assert.equal(preview.sameBatch, true);
  assert.deepEqual(preview.changes, []);
  assert.equal(preview.suspended, true);
  assert.equal(preview.notice.reason, '冷藏停运');

  const done = await ledger.rearrange({requestId: 'rr-1', orderId: 'same-order',
    band: 'chilled', destination: 'hangzhou', day: 3});
  assert.equal(done.rearrangeId, 'rr-1');
  assert.equal(done.consignments.find(c => c.band === 'chilled').arrangement, 'rearranged');
  assert.equal(done.consignments.find(c => c.band === 'ambient').arrangement, 'original');
  const trace = done.rearrangements[0];
  assert.equal(trace.sameBatch, true);
  assert.deepEqual(trace.from.lots, [{id: 'corn-late', quantity: 6}]);
  assert.deepEqual(trace.to.lots, [{id: 'corn-late', quantity: 6}]);
  assert.equal(trace.from.arrival, 2);
  assert.equal(trace.to.arrival, 3);
  // 库存未因沿用批次而变化
  assert.equal(ledger.inspect('corn').lots.find(l => l.id === 'corn-late').quantity, 2);
  assert.equal(receipt.number, done.number);
});

test('必须换批的停运：明确交货差异，旧批释放新批占用', async () => {
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  const receipt = await order('swap-order',
    {destination: 'hangzhou', day: 1, lines: [{sku: 'corn', quantity: 2}]})(ledger);
  assert.deepEqual(receipt.lines[0].lots.map(l => l.id), ['corn-early']);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [0], reason: '早班停运'});

  const preview = await ledger.preview({requestId: 'rr-2', orderId: 'swap-order',
    band: 'chilled', destination: 'hangzhou', day: 3});
  assert.equal(preview.feasible, true);
  assert.equal(preview.sameBatch, false);
  assert.deepEqual(preview.changes, [
    {lot: 'corn-early', from: 2, to: 0, expiry: 4},
    {lot: 'corn-late', from: 0, to: 2, expiry: 9},
  ]);
  const done = await ledger.rearrange({requestId: 'rr-2', orderId: 'swap-order',
    band: 'chilled', destination: 'hangzhou', day: 3});
  assert.deepEqual(done.lines[0].lots.map(l => [l.id, l.quantity]), [['corn-late', 2]]);
  assert.equal(ledger.inspect('corn').lots.find(l => l.id === 'corn-early').quantity, 6);
  assert.equal(ledger.inspect('corn').lots.find(l => l.id === 'corn-late').quantity, 6);
});

test('候选暂不能补办时确认失败，不释放旧占用且不产生生效补办', async () => {
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  await order('blocked-order',
    {destination: 'hangzhou', day: 3, lines: [{sku: 'white-corn', quantity: 3}]})(ledger);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [2], reason: '白糯线路停运'});

  const preview = await ledger.preview({requestId: 'rr-3', orderId: 'blocked-order',
    band: 'chilled', destination: 'hangzhou', day: 5});
  assert.equal(preview.feasible, false);
  assert.equal(preview.reason, 'DAY_UNAVAILABLE');
  const before = JSON.stringify(ledger.inspect('white-corn').lots);
  await assert.rejects(ledger.rearrange({requestId: 'rr-3', orderId: 'blocked-order',
    band: 'chilled', destination: 'hangzhou', day: 5}), error => {
    assert.equal(error.status, 409);
    assert.equal(error.detail.reason, 'DAY_UNAVAILABLE');
    return true;
  });
  assert.equal(JSON.stringify(ledger.inspect('white-corn').lots), before);
  const receipt = ledger.lookup('blocked-order');
  assert.equal(receipt.rearrangements.length, 0);
  assert.equal(receipt.consignments[0].arrangement, 'original');
});

test('未受停运影响的包裹不能补办，重复与编号重用不会产生第二份生效单', async () => {
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  await order('guard-order',
    {destination: 'hangzhou', day: 2, lines: [
      {sku: 'corn', quantity: 2}, {sku: 'potato', quantity: 1}]})(ledger);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏停运'});

  await assert.rejects(ledger.preview({requestId: 'x', orderId: 'guard-order',
    band: 'ambient', destination: 'hangzhou', day: 3}), {code: 'PARCEL_NOT_AFFECTED'});
  const command = {requestId: 'rr-4', orderId: 'guard-order', band: 'chilled',
    destination: 'hangzhou', day: 3};
  const first = await ledger.rearrange(command);
  assert.equal(first.repeated, false);
  const second = await ledger.rearrange(command);
  assert.equal(second.repeated, true);
  assert.equal(second.rearrangements.length, 1);
  await assert.rejects(ledger.rearrange({...command, day: 4}), {code: 'REQUEST_REUSED'});
  await assert.rejects(ledger.rearrange({requestId: 'rr-5', orderId: 'guard-order',
    band: 'chilled', destination: 'hangzhou', day: 4}), {code: 'PARCEL_NOT_AFFECTED'});
  await assert.rejects(ledger.preview({requestId: 'rr-6', orderId: 'guard-order',
    band: 'chilled', destination: 'hangzhou', day: 4}), {code: 'PARCEL_NOT_AFFECTED'});
});

test('补办事件写入档案，重启后按相同规则重放且保留追溯', async t => {
  const file = await archive(t);
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {file, board});
  await order('persist-rr',
    {destination: 'hangzhou', day: 2, lines: [{sku: 'corn', quantity: 4}]})(ledger);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏停运'});
  await ledger.rearrange({requestId: 'rr-persist', orderId: 'persist-rr',
    band: 'chilled', destination: 'hangzhou', day: 3});
  const document = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(document.entries.length, 2);
  assert.equal(document.entries[1].type, 'rearrangement');

  const reopened = await openLedger(catalogueWithExtra(0), {file, board});
  const receipt = reopened.lookup('persist-rr');
  assert.equal(receipt.rearrangements.length, 1);
  assert.equal(receipt.consignments.find(c => c.band === 'chilled').arrangement, 'rearranged');
  assert.deepEqual(receipt.lines[0].lots.map(l => [l.id, l.quantity]), [['corn-late', 4]]);
  assert.equal(receipt.rearrangements[0].sameBatch, true);
  assert.equal(receipt.rearrangements[0].to.arrival, 3);
  assert.deepEqual(receipt.rearrangements[0].changes, []);
  assert.deepEqual(receipt.rearrangements[0].from.lots, [{id: 'corn-late', quantity: 4}]);
  assert.deepEqual(receipt.rearrangements[0].to.lots, [{id: 'corn-late', quantity: 4}]);
  // 幂等重试在重启后仍返回同一补办
  const repeat = await reopened.rearrange({requestId: 'rr-persist', orderId: 'persist-rr',
    band: 'chilled', destination: 'hangzhou', day: 3});
  assert.equal(repeat.repeated, true);
});

test('改收货点补办：顶部摘要指向新点，常温包裹保留原点安排', async () => {
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  await order('cross-order',
    {destination: 'hangzhou', day: 2, lines: [
      {sku: 'corn', quantity: 4}, {sku: 'potato', quantity: 1}]})(ledger);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏停运'});
  // 展馆自提到货2：dispatch 2，corn-late ready1、到期9，合格
  const preview = await ledger.preview({requestId: 'rr-cross', orderId: 'cross-order',
    band: 'chilled', destination: 'expo', day: 2});
  assert.equal(preview.feasible, true);
  const done = await ledger.rearrange({requestId: 'rr-cross', orderId: 'cross-order',
    band: 'chilled', destination: 'expo', day: 2});
  assert.equal(done.destination, '展馆自提');
  assert.equal(done.day, 2);
  const chilled = done.consignments.find(c => c.band === 'chilled');
  const ambient = done.consignments.find(c => c.band === 'ambient');
  assert.equal(chilled.destination, 'expo');
  assert.equal(ambient.destination, 'hangzhou');
  assert.equal(ambient.arrangement, 'original');
  assert.equal(done.rearrangements[0].from.destination, 'hangzhou');
  assert.equal(done.rearrangements[0].to.destination, 'expo');
});

test('供货清单标注仍用原单与已补办，并列出补办追溯', async () => {
  const board = createNoticeBoard();
  const ledger = await openLedger(catalogueWithExtra(0), {board});
  await order('sheet-order',
    {destination: 'hangzhou', day: 2, lines: [
      {sku: 'corn', quantity: 4}, {sku: 'potato', quantity: 1}]})(ledger);
  board.add({destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏停运'});
  await ledger.rearrange({requestId: 'rr-sheet', orderId: 'sheet-order',
    band: 'chilled', destination: 'hangzhou', day: 3});
  const csv = dispatchSheet(ledger.lookup('sheet-order'));
  assert.match(csv, /仍用原单/);
  assert.match(csv, /已补办（新安排）/);
  assert.match(csv, /补办记录/);
  assert.match(csv, /rr-sheet/);
  assert.match(csv, /沿用原批次/);
});
