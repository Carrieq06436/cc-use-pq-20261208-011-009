import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {strict as assert} from 'node:assert';
import {build} from './build.js';
import {openChromium} from './browser.js';
import {startMarket} from '../market/http.js';

async function seedOrder(server, requestId, pickup) {
  const quote = await fetch(server.url + '/api/quote', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(pickup),
  }).then(r => r.json());
  assert.equal(quote.ready, true);
  const receipt = await fetch(server.url + '/api/orders', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({requestId, pickup, proof: quote.proof}),
  }).then(r => r.json());
  return receipt;
}

function watch(page) {
  const calls = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/assets/')) return;
    request._harvestStartedAt = performance.now();
  });
  page.on('response', async response => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/assets/')) return;
    let bytes = 0;
    try { bytes = (await response.body()).length; } catch { /* 无响应体 */ }
    calls.push({
      method: response.request().method(), path: url.pathname, status: response.status(), bytes,
      waitedMs: performance.now() - (response.request()._harvestStartedAt ?? performance.now()),
    });
  });
  return calls;
}

async function openOrder(page, key) {
  await page.locator('#cart-open').click();
  await page.locator('#order-key').fill(key);
  await page.locator('#recover').click();
  await page.locator('#receipt').waitFor();
}

async function markSpan(page) {
  const marks = await page.evaluate(() =>
    Object.fromEntries(performance.getEntriesByType('mark').map(m => [m.name, m.startTime])));
  const start = marks['rearrange-preview-submit'];
  const finish = marks['rearrange-preview-result'];
  return Number.isFinite(start) && Number.isFinite(finish) ?
    Number((finish - start).toFixed(1)) : null;
}

async function runScenario(browser, mode, scenario) {
  const root = await mkdtemp(join(tmpdir(), 'harvest-rearrange-'));
  const directory = join(root, mode);
  const manifest = await build(directory, mode);
  const server = await startMarket(directory, {extra: 0});
  const context = await browser.newContext({
    viewport: {width: 1280, height: 900}, serviceWorkers: 'block', acceptDownloads: true,
  });
  const errors = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    const calls = watch(page);
    await page.goto(server.url);
    await page.locator('body[data-ready="true"] [data-sku="corn"]').waitFor();

    // 只查商品：补办功能块与原订单数据都不应传输
    await page.locator('[data-detail="corn"]').click();
    await page.locator('#batch-detail[data-ready="true"]').waitFor();
    await page.locator('#close-panel').click();
    const browseTraffic = calls.map(c => c.path);
    assert.ok(!browseTraffic.some(path => path.includes('rearrange')),
      '查商品阶段传输了补办功能块');
    assert.ok(!browseTraffic.some(path => path.startsWith('/api/order')),
      '查商品阶段传输了原订单数据');
    assert.ok(!browseTraffic.some(path => path.startsWith('/api/rearrange')),
      '查商品阶段传输了补办接口');
    const browseOnly = {calls: calls.length, rearrangeChunk: false, orderData: false};

    const receipt = await seedOrder(server, scenario.orderId, scenario.pickup);
    const t0 = performance.now();
    await openOrder(page, scenario.orderId);
    const openedAt = performance.now() - t0;

    // 打开原单之后才改变线路
    const changedAt = performance.now();
    server.board.add(scenario.notice);
    await page.locator('#recover').click();
    await page.locator('.suspension-alert[data-band="chilled"]').waitFor();
    const learnedAt = performance.now() - changedAt;
    assert.match(await page.locator('#route-alerts').textContent(), new RegExp(scenario.notice.reason));

    // 进入补办面板（按需加载独立功能块）
    await page.locator('.rearrange-entry[data-band="chilled"]').click();
    await page.locator('#rearrange-workspace').waitFor();
    await page.locator('#rearrange-destination').selectOption(scenario.candidate.destination);
    await page.locator('#rearrange-day').selectOption(String(scenario.candidate.day));

    const previewStart = performance.now();
    await page.locator('#rearrange-preview').click();
    if (scenario.expect === 'same') {
      await page.locator('#rearrange-same-batch').waitFor();
    } else if (scenario.expect === 'swap') {
      await page.locator('#rearrange-swap').waitFor();
    } else {
      await page.locator('#rearrange-blocked').waitFor();
    }
    const previewWaited = performance.now() - previewStart;
    assert.equal(await page.locator('#rearrange-confirm').isDisabled(),
      scenario.expect === 'blocked', '不可补办时确认按钮必须禁用');

    let confirmWaited = null;
    if (scenario.expect !== 'blocked') {
      const confirmStart = performance.now();
      await page.locator('#rearrange-confirm').click();
      await page.locator('#rearrange-history').waitFor();
      confirmWaited = performance.now() - confirmStart;
      const updated = await page.locator('#receipt').textContent();
      assert.match(updated, /已补办（新安排）/);
      if (scenario.expect === 'same') assert.match(updated, /仍用原单/);
      // 重复确认不能产生第二份生效单
      const orderCount = server.ledger.state().orders;
      await page.locator('#recover').click();
      await page.locator('#receipt').waitFor();
      assert.equal(server.ledger.state().orders, orderCount);
    } else {
      const stockBefore = JSON.stringify(
        server.ledger.inspect(scenario.blockedSku).lots.map(l => [l.id, l.quantity]));
      assert.equal(await page.locator('#rearrange-confirm').isDisabled(), true,
        '不可补办时确认按钮仍可点击');
      const stockAfter = JSON.stringify(
        server.ledger.inspect(scenario.blockedSku).lots.map(l => [l.id, l.quantity]));
      assert.equal(stockBefore, stockAfter, '补办失败后旧占用被改变');
      assert.equal(receipt.rearrangements.length, 0);
    }

    // 服务恢复后清单核验
    server.board.clear();
    await page.locator('#recover').click();
    await page.locator('#receipt').waitFor();
    await page.locator('.suspension-alert').waitFor({state: 'detached', timeout: 3000})
      .catch(() => {});
    const alertCount = await page.locator('.suspension-alert').count();
    assert.equal(alertCount, 0, '服务恢复后仍显示停运告警');
    const download = page.waitForEvent('download');
    await page.locator('#packing-download').click();
    const file = await download;
    const {readFile} = await import('node:fs/promises');
    const csv = await readFile(await file.path(), 'utf8');
    if (scenario.expect !== 'blocked') {
      assert.match(csv, /已补办（新安排）/);
      assert.match(csv, /补办记录/);
      if (scenario.expect === 'same') assert.match(csv, /仍用原单/);
    }

    const api = calls.filter(c => c.path.startsWith('/api/'));
    assert.deepEqual(errors, []);
    return {
      mode, scenario: scenario.name, expect: scenario.expect, manifest: manifest.id,
      browseOnly, openedAtMs: Number(openedAt.toFixed(1)),
      learnedMs: Number(learnedAt.toFixed(1)),
      previewWaitedMs: Number(previewWaited.toFixed(1)),
      confirmWaitedMs: confirmWaited === null ? null : Number(confirmWaited.toFixed(1)),
      previewMarkMs: await markSpan(page),
      rearrangeChunk: calls.filter(c => c.path.includes('rearrange')).map(c => ({
        path: c.path, status: c.status, bytes: c.bytes,
      })),
      api: api.map(c => ({method: c.method, path: c.path.replace(/req-[\w-]+/, '<key>'),
        status: c.status, bytes: c.bytes, waitedMs: Number(c.waitedMs.toFixed(1))})),
      observed: scenario.expect === 'blocked' ?
        '候选暂不能补办，页面阻止确认，旧占用保持有效' :
        scenario.expect === 'same' ? '原批次沿用，补办生效且可追溯' :
          '换批差异明确展示，补办生效且可追溯',
    };
  } finally {
    await context.close();
    await server.close();
    await rm(root, {recursive: true, force: true});
  }
}

const scenarios = [
  {
    name: 'same-batch', orderId: 'hz-same', expect: 'same',
    pickup: {destination: 'hangzhou', day: 2,
      lines: [{sku: 'corn', quantity: 6}, {sku: 'potato', quantity: 1}]},
    notice: {destination: 'hangzhou', band: 'chilled', dispatchDays: [1], reason: '冷藏线路临时停运'},
    candidate: {destination: 'hangzhou', day: 3},
  },
  {
    name: 'must-swap', orderId: 'hz-swap', expect: 'swap',
    pickup: {destination: 'hangzhou', day: 1, lines: [{sku: 'corn', quantity: 2}]},
    notice: {destination: 'hangzhou', band: 'chilled', dispatchDays: [0], reason: '早班冷藏暂停'},
    candidate: {destination: 'hangzhou', day: 3},
  },
  {
    name: 'cannot-arrange', orderId: 'hz-blocked', expect: 'blocked', blockedSku: 'white-corn',
    pickup: {destination: 'hangzhou', day: 3, lines: [{sku: 'white-corn', quantity: 3}]},
    notice: {destination: 'hangzhou', band: 'chilled', dispatchDays: [2], reason: '白糯玉米线路停运'},
    candidate: {destination: 'hangzhou', day: 5},
  },
];

export async function runRearrangementAcceptance(output) {
  const browser = await openChromium();
  const results = [];
  try {
    for (const mode of ['split', 'full']) {
      for (const scenario of scenarios) {
        results.push(await runScenario(browser, mode, scenario));
      }
    }
  } finally {
    await browser.close();
  }
  if (output) await writeFile(output, JSON.stringify(results, null, 2) + '\n');
  return results;
}
