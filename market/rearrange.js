import {createHash} from 'node:crypto';
import {demand, exactKeys, identity, integer} from './contract.js';
import {endpoint, evaluateDelivery} from './delivery.js';
import {pricePickup} from './allocation.js';

export function rearrangementFingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function cleanRearrangement(input) {
  demand(input && typeof input === 'object' && !Array.isArray(input),
    400, 'INVALID_INPUT', '补办请求必须为对象');
  exactKeys(input, ['requestId', 'orderId', 'band', 'destination', 'day'], '补办');
  const requestId = identity(input.requestId, '补办编号');
  const orderId = identity(input.orderId, '确认编号');
  const band = input.band === 'chilled' || input.band === 'ambient' ? input.band : null;
  demand(band, 400, 'INVALID_INPUT', '温层格式错误');
  const destination = identity(input.destination, '配送地');
  const day = integer(input.day, 0, 6, '到货日');
  const site = endpoint(destination);
  demand(site.bands.includes(band), 422, 'BAND_UNAVAILABLE', '该配送点无法承运此温层');
  return {requestId, orderId, band, destination, day};
}

function stripIssueFields(line) {
  const {available, issue, excluded, ...rest} = line;
  return rest;
}

export function locateParcel(receipt, band) {
  const consignment = receipt.consignments.find(item => item.band === band);
  demand(consignment, 404, 'PARCEL_MISSING', '原确认单中没有该温层的包裹');
  const lines = receipt.lines.filter(line => line.band === band);
  return {consignment, lines};
}

// 纯规划：不改动调用方库存，不碰档案；失败时返回原因，旧占用保持原样。
export function planRearrangement(catalog, inventory, receipt, request, {board = null, enforceNotice = true} = {}) {
  const {consignment, lines: affected} = locateParcel(receipt, request.band);
  const original = {
    destination: consignment.destination, day: consignment.arrival,
    dispatch: consignment.dispatch, lots: collectLots(affected),
  };
  const slot = evaluateDelivery(request.destination, request.day, request.band, board);
  if (slot.reason) {
    return {feasible: false, reason: slot.reason, ...(slot.notice ? {notice: slot.notice} : {}),
      original, candidate: {destination: request.destination, day: request.day,
        dispatch: request.day - endpoint(request.destination).days}};
  }
  if (enforceNotice && board?.suspends(request.destination, request.band, slot.dispatch)) {
    return {feasible: false, reason: 'ROUTE_SUSPENDED', original,
      candidate: {destination: request.destination, day: request.day, dispatch: slot.dispatch}};
  }
  const working = new Map(inventory);
  for (const line of affected) {
    for (const lot of line.lots) {
      const current = working.get(lot.id) ?? 0;
      working.set(lot.id, current + lot.quantity);
    }
  }
  const candidateInput = {
    destination: request.destination, day: request.day,
    lines: affected.map(line => ({sku: line.sku, quantity: line.quantity})),
  };
  const quote = pricePickup(catalog, working, candidateInput);
  if (!quote.ready) {
    const blocker = quote.lines.find(line => line.issue);
    return {feasible: false, reason: blocker.issue,
      ...(blocker.excluded ? {excluded: blocker.excluded, available: blocker.available} : {}),
      ...(blocker.notice ? {notice: blocker.notice} : {}),
      original, candidate: {destination: request.destination, day: request.day, dispatch: slot.dispatch},
      quote};
  }
  const oldTotals = new Map(original.lots.map(lot => [lot.id, lot.quantity]));
  const newLots = collectLots(quote.lines);
  const newTotals = new Map(newLots.map(lot => [lot.id, lot.quantity]));
  const sameBatch = newLots.length === oldTotals.size &&
    newLots.every(lot => oldTotals.get(lot.id) === lot.quantity);
  const changes = [];
  const lotIds = new Set([...oldTotals.keys(), ...newTotals.keys()]);
  for (const id of [...lotIds].sort()) {
    const before = oldTotals.get(id) ?? 0;
    const after = newTotals.get(id) ?? 0;
    if (before !== after) {
      changes.push({lot: id, from: before, to: after,
        expiry: catalog.lot(id)?.expiry ?? null});
    }
  }
  const next = new Map(inventory);
  if (changes.length) {
    for (const change of changes) {
      const current = next.get(change.lot) ?? 0;
      const remaining = current - change.to + change.from;
      demand(remaining >= 0, 409, 'STOCK_INTEGRITY', '换批后的批次余量不足');
      next.set(change.lot, remaining);
    }
  }
  const nextConsignment = quote.consignments.find(item => item.band === request.band);
  return {
    feasible: true, sameBatch, changes, original,
    candidate: {destination: request.destination, day: request.day, dispatch: slot.dispatch,
      label: endpoint(request.destination).label},
    lines: quote.lines.map(stripIssueFields),
    consignment: nextConsignment,
    freightDelta: nextConsignment.charge - consignment.charge,
    nextInventory: next,
  };
}

function collectLots(lines) {
  const totals = new Map();
  for (const line of lines) {
    for (const lot of line.lots) {
      totals.set(lot.id, (totals.get(lot.id) ?? 0) + lot.quantity);
    }
  }
  return [...totals.entries()].map(([id, quantity]) => ({id, quantity}));
}

export function applyPlanToReceipt(receipt, request, plan, sequence) {
  const replaced = new Map(plan.lines.map(line => [line.sku, line]));
  const lines = receipt.lines.map(line =>
    line.band === request.band ? replaced.get(line.sku) : line);
  const consignments = receipt.consignments.map(item =>
    item.band === request.band ? plan.consignment : item);
  const freight = consignments.reduce((sum, item) => sum + item.charge, 0);
  const subtotal = lines.reduce((sum, line) => sum + line.value, 0);
  const historyEntry = {
    sequence, requestId: request.requestId, band: request.band,
    from: {destination: plan.original.destination, arrival: plan.original.day,
      dispatch: plan.original.dispatch, lots: plan.original.lots},
    to: {destination: plan.candidate.destination, arrival: plan.candidate.day,
      dispatch: plan.candidate.dispatch, lots: collectLots(plan.lines)},
    sameBatch: plan.sameBatch, changes: plan.changes, freightDelta: plan.freightDelta,
  };
  const rearrangements = [...(receipt.rearrangements ?? []), historyEntry];
  const movedBands = new Set(rearrangements.map(item => item.band));
  for (const item of consignments) {
    if (movedBands.has(item.band)) {
      item.arrangement = 'rearranged';
      item.rearrangeId = rearrangements.filter(entry => entry.band === item.band).at(-1).requestId;
    }
  }
  return {
    ...receipt, lines, consignments, freight, total: subtotal + freight, subtotal,
    destination: plan.candidate.label, day: plan.candidate.day,
    rearrangements,
  };
}
