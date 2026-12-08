import {readFile, mkdir, open, rename, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {cleanPurchase,demand} from './contract.js';
import {fingerprint,pricePickup} from './allocation.js';
import {applyPlanToReceipt, cleanRearrangement, locateParcel,
  planRearrangement, rearrangementFingerprint} from './rearrange.js';

async function saveAtomic(filename, value) {
  const temporary = filename+'.'+randomUUID();
  let handle;
  try {
    handle = await open(temporary,'wx',0o600);
    await handle.writeFile(JSON.stringify(value)+'\n','utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary,filename);
  } finally {
    if (handle) await handle.close();
    await rm(temporary,{force:true});
  }
}

function units(row, inventory, catalog) {
  for (const lot of row.lots) {
    const current = inventory.get(lot.id) ?? -1;
    demand(catalog.lot(lot.id)?.sku === row.sku && Number.isSafeInteger(lot.quantity) &&
      lot.quantity > 0 && current >= lot.quantity, 500,'STOCK_INTEGRITY','批次账本与库存不一致');
    inventory.set(lot.id,current-lot.quantity);
  }
}

function receiptFor(number, request, quote) {
  const movedBands = new Set();
  const consignments = quote.consignments.map(consignment => ({
    ...consignment, arrangement:'original',
  }));
  return {
    number, requestId:request.requestId, destination:quote.destination, day:request.pickup.day,
    proof:quote.proof, lines:quote.lines.map(({available,...row}) => row),
    freight:quote.freight, consignments, subtotal:quote.subtotal, total:quote.total,
    rearrangements:[],
  };
}

function replay(catalog, records) {
  let inventory = catalog.inventory();
  const orders = new Map();
  const rearrangements = new Map();
  let counter = 0;
  for (const record of records) {
    if (record.type === 'rearrangement') {
      const request = cleanRearrangement(record.request);
      const holder = orders.get(request.orderId);
      demand(holder && !rearrangements.has(request.requestId),
        500,'ARCHIVE_INTEGRITY','补办存档缺少原确认单或编号重复');
      const plan = planRearrangement(catalog,inventory,holder.receipt,request,
        {enforceNotice:false});
      demand(plan.feasible,500,'ARCHIVE_INTEGRITY','补办存档不能按相同业务规则重放');
      const sequence = holder.receipt.rearrangements.length + 1;
      const receipt = applyPlanToReceipt(holder.receipt,request,plan,sequence);
      demand(rearrangementFingerprint(receipt) === rearrangementFingerprint(record.receipt),
        500,'ARCHIVE_INTEGRITY','补办回执不能按相同业务规则重放');
      inventory = plan.nextInventory;
      holder.receipt = receipt;
      rearrangements.set(request.requestId,record);
      continue;
    }
    const request = cleanPurchase(record.request);
    const quote = pricePickup(catalog,inventory,request.pickup);
    demand(record.receipt.number === 'order-'+(++counter) && !orders.has(request.requestId) &&
      quote.proof === request.proof && quote.ready &&
      fingerprint(receiptFor(record.receipt.number,request,quote)) === fingerprint(record.receipt),
      500,'ARCHIVE_INTEGRITY','承诺存档不能按相同业务规则重放');
    for (const row of quote.lines) units(row,inventory,catalog);
    orders.set(request.requestId,record);
  }
  return {inventory,orders,rearrangements};
}

export async function openLedger(catalog,{file, persist, board} = {}) {
  const filename = file ? resolve(file) : null;
  const foundation = fingerprint(catalog.definition());
  let entries = [];
  if (filename) {
    await mkdir(dirname(filename),{recursive:true});
    try {
      const document = JSON.parse(await readFile(filename,'utf8'));
      demand(document.schema === 1 && document.foundation === foundation && Array.isArray(document.entries) &&
        document.entries.length <= 1000 && fingerprint(document.entries) === document.digest,
        500,'ARCHIVE_INTEGRITY','承诺存档的目录或摘要不匹配');
      entries = document.entries;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  let {inventory,orders,rearrangements} = replay(catalog,entries);
  let queue = Promise.resolve();

  function lookup(id) {
    const current = orders.get(id);
    demand(current,404,'ORDER_MISSING','没有查到这笔订货承诺');
    return structuredClone(current.receipt);
  }

  function confirm(input) {
    const request = cleanPurchase(input);
    const result = queue.then(async () => {
      const claimed = orders.get(request.requestId);
      if (claimed) {
        demand(fingerprint(claimed.request) === fingerprint(request),
          409,'REQUEST_REUSED','确认编号已用于另一份订单');
        return {...structuredClone(claimed.receipt),repeated:true};
      }
      demand(entries.length < 1000,507,'FULL_LEDGER','承诺存档容量已满');
      const quote = pricePickup(catalog,inventory,request.pickup,board);
      demand(quote.ready && request.proof === quote.proof,
        409,'QUOTE_CHANGED','库存或批次已经变化，请检查新的报价',quote);
      const number = 'order-'+(orders.size+1);
      const receipt = receiptFor(number,request,quote);
      const record = {request,receipt};
      const next = [...entries,record];
      const nextInventory = new Map(inventory);
      for (const row of quote.lines) units(row,nextInventory,catalog);
      try {
        const document = {schema:1,foundation,entries:next,digest:fingerprint(next)};
        if (persist) await persist(document);
        else if (filename) await saveAtomic(filename,document);
      } catch (error) {
        throw new Error('承诺存档写入失败', {cause:error});
      }
      inventory = nextInventory;
      entries = next;
      orders.set(request.requestId,record);
      return {...structuredClone(receipt),repeated:false};
    });
    queue = result.then(() => {},() => {});
    return result;
  }

  function previewRearrangement(input, {enforceNotice = true} = {}) {
    const request = cleanRearrangement(input);
    const holder = orders.get(request.orderId);
    demand(holder,404,'ORDER_MISSING','没有查到这笔订货承诺');
    const receipt = holder.receipt;
    const {consignment} = locateParcel(receipt,request.band);
    const notice = board?.activeFor(consignment.destination,
      request.band, consignment.dispatch) ?? null;
    demand(notice,409,'PARCEL_NOT_AFFECTED','该包裹的原线路没有停运，无需补办');
    return {
      ...planRearrangement(catalog,inventory,receipt,request,{board,enforceNotice}),
      orderNumber:receipt.number, suspended:true, notice,
    };
  }

  function rearrange(input) {
    const request = cleanRearrangement(input);
    const result = queue.then(async () => {
      const duplicate = rearrangements.get(request.requestId);
      if (duplicate) {
        demand(rearrangementFingerprint(duplicate.request) === rearrangementFingerprint(request),
          409,'REQUEST_REUSED','补办编号已用于另一份补办');
        return {...structuredClone(duplicate.receipt),repeated:true,
          rearrangeId:duplicate.request.requestId};
      }
      const holder = orders.get(request.orderId);
      demand(holder,404,'ORDER_MISSING','没有查到这笔订货承诺');
      const {consignment} = locateParcel(holder.receipt,request.band);
      const notice = board?.activeFor(consignment.destination,request.band,consignment.dispatch) ?? null;
      demand(notice,409,'PARCEL_NOT_AFFECTED','该包裹的原线路没有停运，无需补办');
      const plan = planRearrangement(catalog,inventory,holder.receipt,request,{board});
      demand(plan.feasible,409,plan.reason,'候选线路暂不能补办，原安排保持有效',
        {feasible:false,reason:plan.reason,...(plan.changes ? {changes:plan.changes} : {}),
          ...(plan.excluded ? {excluded:plan.excluded,available:plan.available} : {}),
          ...(plan.notice ? {notice:plan.notice} : {})});
      const sequence = holder.receipt.rearrangements.length + 1;
      const receipt = applyPlanToReceipt(holder.receipt,request,plan,sequence);
      const record = {type:'rearrangement',request,receipt};
      const next = [...entries,record];
      try {
        const document = {schema:1,foundation,entries:next,digest:fingerprint(next)};
        if (persist) await persist(document);
        else if (filename) await saveAtomic(filename,document);
      } catch (error) {
        throw new Error('承诺存档写入失败', {cause:error});
      }
      inventory = plan.nextInventory;
      entries = next;
      holder.receipt = receipt;
      rearrangements.set(request.requestId,record);
      return {...structuredClone(receipt),repeated:false,rearrangeId:request.requestId};
    });
    queue = result.then(() => {},() => {});
    return result;
  }

  return {
    confirm,lookup,rearrange,
    async preview(input) {
      return previewRearrangement(input);
    },
    price(input) {
      return pricePickup(catalog,inventory,input,board);
    },
    inspect(sku) {
      const {name,unit,description,life,min,sku:key,band} = catalog.get(sku);
      return {sku:key,name,unit,band,description,life,min,lots:catalog.lots(sku).map(lot => ({
        id:lot.id, quantity:inventory.get(lot.id), expiry:lot.expiry, ready:lot.ready,
      }))};
    },
    state() {
      return {orders:orders.size};
    },
  };
}
