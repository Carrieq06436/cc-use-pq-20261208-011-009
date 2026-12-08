import {demand} from './contract.js';

export const destinations = Object.freeze([
  Object.freeze({id:'expo',label:'展馆自提',bands:Object.freeze(['ambient','chilled']),days:0,skip:[],base:0,each:0,cold:0}),
  Object.freeze({id:'hangzhou',label:'杭州城区',bands:Object.freeze(['ambient','chilled']),days:1,skip:[5],base:1200,each:85,cold:850}),
  Object.freeze({id:'datong',label:'大同集散点',bands:Object.freeze(['ambient']),days:2,skip:[1],base:2100,each:105,cold:0}),
]);

export function endpoint(id) {
  const site = destinations.find(item => item.id === id);
  demand(site,422,'UNKNOWN_DESTINATION','该配送点暂无服务');
  return site;
}

export function options() {
  return destinations.map(({id,label,bands,days,skip}) => ({
    id,label,bands:[...bands],days,skip:[...skip],
  }));
}

export function evaluateDelivery(destination, day, band, board = null) {
  const site = endpoint(destination);
  const dispatch = day - site.days;
  if (dispatch < 0 || site.skip.includes(day)) {
    return {reason:'DAY_UNAVAILABLE',day,dispatch};
  }
  if (!site.bands.includes(band)) {
    return {reason:'BAND_UNAVAILABLE',day,dispatch};
  }
  const notice = board?.activeFor(destination, band, dispatch) ?? null;
  if (notice) {
    return {reason:'ROUTE_SUSPENDED',day,dispatch,notice};
  }
  return {destination,day,dispatch,band,label:site.label};
}

export function decorateConsignment(consignment, site) {
  return {...consignment, destination:site.id, site:site.label};
}

export function summarizeDelivery(destination, allocations) {
  const site = endpoint(destination);
  const groups = new Map();
  for (const row of allocations) {
    const key = row.band;
    const current = groups.get(key) ?? {band:key,units:0,dispatch:row.dispatch,arrival:row.arrival};
    current.units += row.quantity;
    groups.set(key,current);
  }
  return [...groups.values()].sort((a,b) => a.band.localeCompare(b.band)).map(group => ({
    ...group,
    charge:site.base + site.each * group.units + (group.band === 'chilled' ? site.cold : 0),
  }));
}
