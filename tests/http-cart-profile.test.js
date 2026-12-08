import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build,initialChunks} from '../ops/build.js';
import {boundStage,checkBudget,interactiveEvidence} from '../ops/trace.js';
import {compareProfiles} from '../ops/compare.js';
import {createCart} from '../web/cart.js';
import {startMarket} from '../market/http.js';

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(),'harvest-http-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}

async function project(t,options) {
  const root = await directory(t);
  const manifest = await build(root);
  const server = await startMarket(root,options);
  t.after(() => server.close());
  return {server,manifest};
}
function post(server,path,data) {
  return fetch(server.url+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
}

test('查询与批次详情分别访问，量测端收到真实 MIME 和缓存合同',async t => {
  const {server,manifest} = await project(t,{extra:100});
  const home = await fetch(server.url);
  assert.equal(home.status,200);
  assert.equal(home.headers.get('x-release'),manifest.id);
  assert.match(home.headers.get('content-security-policy'),/default-src 'self'/);
  const html = await home.text();
  assert.match(html,/<h1>农品订货台/);
  assert.ok(html.includes(manifest.entry));
  assert.ok(!html.includes('purchase-'));
  const records = await (await fetch(server.url+'/api/catalog')).json();
  assert.equal(records.records.length,106);
  assert.ok(records.records.every(row => !('lots' in row)));
  const filter = await (await fetch(server.url+'/api/catalog?group=fresh&q=white')).json();
  assert.deepEqual(filter.records.map(item => item.sku),['white-corn']);
  const detail = await fetch(server.url+'/api/product/corn');
  const body = await detail.json();
  assert.equal(detail.headers.get('cache-control'),'no-store');
  assert.equal(body.name,'真空甜糯玉米');
  assert.deepEqual(body.lots.map(lot => lot.id),['corn-early','corn-late']);
  const asset = await fetch(server.url+'/assets/'+manifest.entry,{headers:{'accept-encoding':'br, gzip;q=0.5'}});
  assert.equal(asset.headers.get('content-encoding'),'br');
  assert.match(asset.headers.get('cache-control'),/immutable/);
  assert.equal((await asset.text()).length>0,true);
  assert.equal((await fetch(server.url+'/api/product/fake')).status,404);
});

test('义务承诺通过网络提交；状态、批次和可下载清单一致',async t => {
  const {server} = await project(t);
  const pickup = {destination:'hangzhou',day:2,lines:[{sku:'corn',quantity:6},{sku:'potato',quantity:1}]};
  const preview = await post(server,'/api/quote',pickup);
  assert.equal(preview.status,200);
  const quote = await preview.json();
  assert.ok(quote.ready);
  const command = {requestId:'network-receipt',pickup,proof:quote.proof};
  const applied = await post(server,'/api/orders',command);
  assert.equal(applied.status,201);
  const receipt = await applied.json();
  assert.equal(receipt.number,'order-1');
  assert.equal(receipt.total,quote.total);
  assert.equal(receipt.lines[0].lots[0].id,'corn-late');
  const second = await post(server,'/api/orders',command);
  assert.equal(second.status,200);
  assert.equal((await second.json()).repeated,true);
  const lookup = await fetch(server.url+'/api/order/'+command.requestId);
  assert.deepEqual((await lookup.json()).lines,receipt.lines);
  const packing = await fetch(server.url+'/api/packing/'+command.requestId);
  assert.equal(packing.headers.get('content-disposition'),'attachment; filename="order-1.csv"');
  const packageFile = await packing.text();
  assert.match(packageFile,/corn-late/);
  assert.match(packageFile,/potato-new/);
  assert.doesNotMatch(packageFile,/corn-early/);
  assert.equal((await fetch(server.url+'/api/packing/missing')).status,404);
});

test('网络输入错误仍有可区分状态，失败请求无需改变账本',async t => {
  const {server} = await project(t);
  const invalid = [
    {body:'{}',type:'text/plain',status:415,code:'CONTENT_TYPE'},
    {body:'x'.repeat(11000),type:'application/json',status:413,code:'BODY_SIZE'},
    {body:'{',type:'application/json',status:400,code:'INVALID_JSON'},
    {body:'{}',type:'application/json',status:400,code:'INVALID_INPUT'},
  ];
  for (const sample of invalid) {
    const result = await fetch(server.url+'/api/quote',{
      method:'POST',body:sample.body,headers:{'content-type':sample.type},
    });
    assert.equal(result.status,sample.status);
    assert.equal((await result.json()).code,sample.code);
  }
  const badDestination = await post(server,'/api/quote',{
    destination:'unknown-place',day:2,lines:[{sku:'corn',quantity:2}],
  });
  assert.equal(badDestination.status,422);
  assert.equal((await badDestination.json()).code,'UNKNOWN_DESTINATION');
  assert.equal((await fetch(server.url+'/api/delivery',{method:'PUT'})).status,405);
  assert.deepEqual(server.ledger.state(),{orders:0});
});

test('采购单恢复最小单位与上限，页面关闭时可独立解除监听',() => {
  const calls = [];
  let value = JSON.stringify([
    {sku:'corn',name:'玉米',quantity:5,unit:'盒'},
    {sku:'invalid',name:'错误',quantity:0,unit:'盒'},
    {sku:'null',name:'错误',quantity:1,unit:false},
  ]);
  const storage = {getItem:() => value,setItem(key,newValue) {value = newValue;}};
  const cart = createCart(storage);
  const detach = cart.subscribe(count => calls.push(count));
  assert.equal(cart.count(),1);
  assert.equal(cart.quantity('corn'),5);
  assert.equal(cart.add({sku:'millet',name:'小米',unit:'袋',min:2}),true);
  assert.equal(cart.quantity('millet'),2);
  assert.equal(cart.set('millet',301),false);
  assert.equal(cart.set('corn',0),true);
  assert.deepEqual(calls,[2,1]);
  detach();
  assert.equal(cart.set('millet',300),true);
  assert.equal(cart.add({sku:'millet',name:'小米',unit:'袋',min:2}),true);
  assert.equal(cart.quantity('millet'),300);
  assert.deepEqual(calls,[2,1]);
  assert.equal(createCart(storage).quantity('millet'),300);
  const snapshot = cart.selection();
  snapshot[0].quantity = 2;
  assert.equal(cart.quantity('millet'),300);
});

test('会话存储不可读或不可写时，本页仍可编辑与限制容量',() => {
  const cart = createCart({getItem() {throw Error('denied');},setItem() {throw Error('denied');}});
  assert.equal(cart.count(),0);
  for (let i=0;i<12;i++) assert.ok(cart.add({sku:'sku-'+i,name:'展品',unit:'箱',min:1}));
  assert.equal(cart.add({sku:'extra',name:'展品',unit:'箱',min:1}),false);
  assert.equal(cart.add({sku:'sku-1',name:'展品',unit:'箱',min:1}),true);
  assert.equal(cart.quantity('sku-1'),2);
  assert.equal(cart.set('sku-4',0),true);
  assert.equal(cart.add({sku:'extra',name:'展品',unit:'箱',min:1}),true);
  assert.equal(cart.selection().length,12);
});

test('真实 Rollup 输出具有不同入口闭包，保留两项异步入口',async t => {
  const root = await directory(t);
  const full = await build(join(root,'full'),'full');
  const split = await build(join(root,'split'),'split');
  assert.notEqual(full.id,split.id);
  assert.equal(initialChunks(full).length,1);
  assert.deepEqual(initialChunks(split),split.initial);
  assert.ok(full.assets[full.entry].feature.includes('purchase.js'));
  assert.ok(!split.initial.some(key => split.assets[key].feature.includes('purchase.js')));
  assert.ok(split.assets[split.entry].dynamic.some(name => split.assets[name].feature.includes('batches.js')));
  assert.ok(split.assets[split.entry].dynamic.some(name => split.assets[name].feature.includes('purchase.js')));
  for (const [file,value] of Object.entries(split.assets)) {
    const bytes = await readFile(join(root,'split',file));
    assert.equal(bytes.length,value.bytes);
  }
  assert.ok(split.initialGzip<full.initialGzip);
  assert.throws(() => checkBudget([split],[]),/体积预算/);
});

test('浏览证据检查实际资源、内容校对与阶段次序',() => {
  const entry = 'start.js';
  const manifest = {entry,assets:{[entry]:{bytes:100}}};
  const marks = {'list-ready':100,'detail-start':150,'batch-data-ready':200,
    'purchase-start':250,'purchase-ready':300,'quote-submit':360,
    'quote-result':420,'confirm-submit':460,'purchase-result':500};
  const assets = [
    {path:'/assets/start.js',start:20,duration:20,network:65,decoded:100},
    {path:'/api/catalog',start:43,duration:20,network:75,decoded:200},
    {path:'/api/quote',start:362,duration:20,network:95,decoded:300},
    {path:'/api/orders',start:462,duration:20,network:110,decoded:300},
  ];
  const raw = {marks,assets,longTasks:[{start:21,duration:62}],navigation:600};
  const first = boundStage(raw,manifest);
  assert.equal(first.firstViewBytes,740);
  assert.equal(first.blocking,12);
  assert.deepEqual(first.startupJavaScript,[entry]);
  const measures = interactiveEvidence(raw,manifest);
  assert.equal(measures[3].label,'quotation');
  assert.equal(measures[3].transferred,95);
  assert.equal(measures[4].ms,40);
  const backwards = {...raw,marks:{...marks,'purchase-result':400}};
  assert.throws(() => interactiveEvidence(backwards,manifest),/有序交互/);
  assert.throws(() => boundStage(raw,{entry,assets:{[entry]:{bytes:99}}}),/清单长度/);
});

test('发布比较拒绝功能看似正常但请求不同的版本',() => {
  const manifests = [
    {id:'full',mode:'full',initial:['full.js'],assets:{'full.js':{feature:['batches.js','purchase.js']}}},
    {id:'split',mode:'split',initial:['open.js'],assets:{'open.js':{feature:['storefront.js']}}},
  ];
  const all = [];
  for (const workload of ['desk','slow-mobile']) {
    for (const mode of ['full','split']) {
      all.push({workload,mode,browser:'pinned',cards:6,commitMs:90,
        api:[{path:'/api/catalog',status:200,method:'GET',bytes:400}],
        metrics:{firstViewBytes:mode==='full' ? 1600 : 900,firstViewMs:102,
          detailLatency:30,quoteReady:30,blocking:0}});
    }
  }
  assert.deepEqual(compareProfiles(manifests,all).map(item => item.savedBytes),[700,700]);
  all[1].api[0].bytes++;
  assert.throws(() => compareProfiles(manifests,all),/真实业务请求/);
  all[1].api[0].bytes--;
  all[1].metrics.firstViewBytes = 1700;
  assert.throws(() => compareProfiles(manifests,all),/实际首屏传输/);
});
