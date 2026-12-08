import {createHash} from 'node:crypto';
import {cleanPickup} from './contract.js';
import {decorateConsignment, endpoint, evaluateDelivery, summarizeDelivery} from './delivery.js';

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function eligible(lots, slot, life, inventory) {
  const available = [];
  const excluded = {notReady:0, shelfLife:0, depleted:0};
  for (const lot of lots) {
    const quantity = inventory.get(lot.id) ?? 0;
    if (quantity === 0) {
      excluded.depleted++;
    } else if (lot.ready > slot.dispatch) {
      excluded.notReady += quantity;
    } else if (lot.expiry - slot.day < life) {
      excluded.shelfLife += quantity;
    } else {
      available.push({...lot,quantity});
    }
  }
  available.sort((a,b) => a.expiry-b.expiry || a.ready-b.ready || a.id.localeCompare(b.id));
  return {available,excluded};
}

function allocateLots(available,wanted) {
  const picked = [];
  let outstanding = wanted;
  for (const lot of available) {
    const take = Math.min(outstanding,lot.quantity);
    picked.push({id:lot.id,quantity:take,expiry:lot.expiry});
    outstanding -= take;
    if (!outstanding) break;
  }
  return picked;
}

function quoteLine(catalog, inventory, pickup, request, board) {
  const product = catalog.get(request.sku);
  const {sku,name,band,unit,price,min,life} = product;
  const row = {sku,name,band,unit,price,min,life,quantity:request.quantity};
  if (request.quantity < min) return {...row,issue:'MINIMUM'};
  const slot = evaluateDelivery(pickup.destination,pickup.day,band,board);
  if (slot.reason) return {...row,issue:slot.reason,...(slot.notice ? {notice:slot.notice} : {})};
  const {available,excluded} = eligible(catalog.lots(sku),slot,life,inventory);
  const amount = available.reduce((sum,lot) => sum + lot.quantity,0);
  if (amount < request.quantity) {
    return {...row,issue:'UNAVAILABLE',available:amount,excluded,dispatch:slot.dispatch,arrival:slot.day};
  }
  return {...row,available:amount,dispatch:slot.dispatch,arrival:slot.day,
    lots:allocateLots(available,request.quantity),value:price * request.quantity};
}

export function pricePickup(catalog, inventory, input, board = null) {
  const pickup = cleanPickup(input);
  const site = endpoint(pickup.destination);
  const lines = pickup.lines.map(row => quoteLine(catalog,inventory,pickup,row,board));
  const ready = lines.every(row => !row.issue);
  const viable = lines.filter(row => !row.issue);
  const consignments = summarizeDelivery(pickup.destination,viable)
    .map(group => decorateConsignment(group,site));
  const subtotal = viable.reduce((sum,row) => sum+row.value,0);
  const freight = consignments.reduce((sum,item) => sum+item.charge,0);
  const quote = {
    pickup, destination:site.label, lines, consignments, subtotal, freight,
    total:subtotal+freight, ready,
  };
  if (!ready) return {...quote,proof:null};
  // Remaining stock may change without changing any promise made by this quote.
  const promised = lines.map(({available,...line}) => line);
  return {...quote,proof:fingerprint({pickup,lines:promised,consignments,subtotal,freight})};
}
