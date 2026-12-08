import {businessDay,money} from './contract.js';

function csv(value) {
  let text = String(value);
  if (/^[=+@\-\t\r]/.test(text)) text = "'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}

function separators(sheet) {
  return '﻿'+sheet.map(row => row.map(csv).join(',')).join('\r\n')+'\r\n';
}

function bandName(band) {
  return band === 'chilled' ? '冷藏' : '常温';
}

function arrangementName(value) {
  return value === 'rearranged' ? '已补办（新安排）' : '仍用原单';
}

export function packingGroups(receipt) {
  const groups = new Map(receipt.consignments.map(consignment => [consignment.band,{
    ...consignment,
    parcels:[],
  }]));
  for (const row of receipt.lines) {
    const target = groups.get(row.band);
    for (const lot of row.lots) {
      target.parcels.push({
        batch:lot.id,expiry:lot.expiry,quantity:lot.quantity,sku:row.sku,
        name:row.name,unit:row.unit,
      });
    }
  }
  return [...groups.values()];
}

export function dispatchSheet(receipt) {
  const sheet = [
    ['供货确认',receipt.number],
    ['确认编号',receipt.requestId],
    ['配送地',receipt.destination],
    ['到货日',businessDay(receipt.day)],
    ['商品小计',money(receipt.subtotal)],
    ['发运费用',money(receipt.freight)],
    ['合计',money(receipt.total)],
    [],
    ['温层','发货','到货','数量','运费','安排'],
  ];
  const groups = packingGroups(receipt);
  for (const group of groups) {
    sheet.push([bandName(group.band),businessDay(group.dispatch),businessDay(group.arrival),
      group.units,money(group.charge),arrangementName(group.arrangement)]);
  }
  sheet.push([],['温层','商品编号','展品','计量单位','批次','批次数量','到期','安排']);
  for (const group of groups) {
    for (const row of group.parcels) {
      sheet.push([bandName(group.band),row.sku,row.name,row.unit,row.batch,row.quantity,
        businessDay(row.expiry),arrangementName(group.arrangement)]);
    }
  }
  const history = receipt.rearrangements ?? [];
  if (history.length) {
    sheet.push([],['补办记录','补办编号','温层','原发货','原到货','新发货','新到货','批次变化','运费变化']);
    for (const item of history) {
      const change = item.sameBatch ? '沿用原批次' :
        item.changes.map(change => change.lot+'：'+change.from+'→'+change.to).join('；');
      sheet.push(['第'+item.sequence+'次补办',item.requestId,bandName(item.band),
        businessDay(item.from.dispatch),businessDay(item.from.arrival),
        businessDay(item.to.dispatch),businessDay(item.to.arrival),
        change,money(item.freightDelta)]);
    }
  }
  return separators(sheet);
}
