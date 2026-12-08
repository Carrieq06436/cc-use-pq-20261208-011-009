import {chromium} from 'playwright-core';
import {access,readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
import {boundStage,collectPage,interactiveEvidence,observePage} from './trace.js';
import {startMarket} from '../market/http.js';

export async function openChromium() {
  const executablePath = process.env.HARVEST_CHROMIUM ?? '/ms-playwright/chromium-1194/chrome-linux/chrome';
  await access(executablePath);
  return chromium.launch({headless:true,executablePath,timeout:15000,
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
}

export async function view(browser, url, performanceClass, errors = []) {
  const narrow = performanceClass === 'slow-mobile';
  const context = await browser.newContext({
    viewport:narrow ? {width:390,height:844} : {width:1280,height:900},
    serviceWorkers:'block',acceptDownloads:true,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error => errors.push(error.message));
    await page.addInitScript(observePage);
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled',{cacheDisabled:true});
    await session.send('Network.emulateNetworkConditions',{
      offline:false,latency:narrow ? 120 : 20,
      downloadThroughput:narrow ? 100000 : 625000,uploadThroughput:narrow ? 45000 : 400000,
    });
    await session.send('Emulation.setCPUThrottlingRate',{rate:narrow ? 4 : 1});
    const navigation = await page.goto(url);
    assert.equal(navigation.status(),200);
    await page.locator('body[data-ready="true"] [data-sku="corn"]').waitFor();
    return {page,context,release:await navigation.headerValue('x-release')};
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function detail(page) {
  await page.locator('[data-detail="corn"]').click();
  await page.locator('#batch-detail[data-ready="true"]').waitFor();
  assert.match(await page.locator('#batch-detail').textContent(),/corn-early.*corn-late/);
  await page.locator('#close-panel').click();
}

async function fill(page,qty,location) {
  await page.locator('[data-add="corn"]').click();
  await page.locator('#cart-open').click();
  await page.locator('#quote:not([disabled])').waitFor();
  const quantity = page.locator('[data-quantity="corn"]');
  await quantity.fill(String(qty));
  await quantity.press('Tab');
  await page.locator('#destination').selectOption(location);
  await page.locator('#delivery-day').selectOption('1');
  await page.locator('#quote').click();
}

async function waitProposal(page, ready) {
  const item = page.locator('#quote-result[data-feasible="'+ready+'"]');
  await item.waitFor();
  return item.textContent();
}

export async function exercise(browser,directory,workload) {
  const extra = workload === 'slow-mobile' ? 100 : 0;
  const server = await startMarket(directory,{extra});
  const contexts = [];
  const errors = [];
  try {
    const buyer = await view(browser,server.url,workload,errors);
    contexts.push(buyer.context);
    assert.equal(buyer.release,server.manifest.id);
    const {page} = buyer;
    const cards = await page.locator('[data-sku]').count();
    assert.equal(cards,extra+6);
    await page.locator('#group').selectOption('fresh');
    await page.locator('#search-form button').click();
    await page.locator('[data-sku="oat"]').waitFor({state:'hidden'});
    await detail(page);
    await fill(page,6,'expo');
    assert.match(await waitProposal(page,true),/corn-early × 6/);
    const second = await view(browser,server.url,workload,errors);
    contexts.push(second.context);
    await detail(second.page);
    await fill(second.page,6,'expo');
    assert.match(await waitProposal(second.page,true),/corn-early × 6/);
    const started = performance.now();
    await second.page.locator('#confirm').click();
    await second.page.locator('#receipt[data-number="order-1"]').waitFor();
    await page.locator('#confirm').click();
    await page.getByText('报价已变化，请核算后再次确认').waitFor();
    assert.match(await waitProposal(page,true),/corn-late × 6/);
    assert.equal(await page.locator('#confirm').isDisabled(),true);
    await page.locator('#quote').click();
    await page.locator('#confirm:not([disabled])').waitFor();
    await page.locator('#confirm').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const commitMs = performance.now()-started;
    const key = await page.locator('#order-key').inputValue();
    await page.locator('#close-panel').click();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    await page.locator('#cart-open').click();
    await page.locator('#order-key').fill(key);
    await page.locator('#recover').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const attachment = page.waitForEvent('download');
    await page.locator('#packing-download').click();
    const file = await attachment;
    assert.equal(file.suggestedFilename(),'order-2.csv');
    const downloaded = await readFile(await file.path(),'utf8');
    assert.match(downloaded,/corn-late/);
    assert.doesNotMatch(downloaded,/corn-early/);
    const activeTrace = await second.page.evaluate(collectPage);
    const metrics = boundStage(activeTrace,server.manifest);
    const phases = interactiveEvidence(activeTrace,server.manifest);
    const previewMetrics = await page.evaluate(collectPage);
    const original = await second.page.locator('#receipt').textContent();
    const recovered = await page.locator('#receipt').textContent();
    const api = server.requests.filter(item => item.path.startsWith('/api/'));
    const recovery = api.find(item => item.path.startsWith('/api/order/'));
    assert.equal(recovery?.status,200);
    assert.equal(api.filter(item => item.path === '/api/orders' && item.status === 409).length,1);
    assert.deepEqual(errors,[]);
    return {workload,cards,mode:server.manifest.mode,browser:browser.version(),commitMs,metrics,phases,
      recovery:{path:recovery.path,modal:previewMetrics.marks['purchase-ready'],original,recovered},
      api,observed:'公开目录、旧报价409、晚批次重新确认与找回单据均正确'};
  } finally {
    for (const context of contexts) await context.close();
    await server.close();
  }
}
