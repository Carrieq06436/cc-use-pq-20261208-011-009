import {catalogueGroups, demand, identity, integer} from './contract.js';

export const featured = [
  {sku:'oat',name:'石磨莜麦面',group:'grain',band:'ambient',unit:'袋',price:1950,min:2,life:2,
    description:'适合商超家庭装陈列，磨粉后分袋封装。常温线路按批次保质期核验。'},
  {sku:'corn',name:'真空甜糯玉米',group:'fresh',band:'chilled',unit:'盒',price:2600,min:2,life:3,
    description:'合成目录中的真空鲜食玉米，按冷藏线路配送，到货后应保留足够售卖时间。'},
  {sku:'potato',name:'开花土豆',group:'roots',band:'ambient',unit:'箱',price:3400,min:1,life:4,
    description:'本地合成样本使用周转箱计量，适合社区团购和集市供应。'},
  {sku:'millet',name:'谷香小米',group:'grain',band:'ambient',unit:'袋',price:1800,min:2,life:5,
    description:'小包装杂粮，按实际获批的批次和袋数出货。'},
  {sku:'buckwheat',name:'山地荞麦面',group:'grain',band:'ambient',unit:'袋',price:2250,min:2,life:3,
    description:'常温整袋交货，目录提供售卖单位及分批库存信息。'},
  {sku:'white-corn',name:'鲜食白糯玉米',group:'fresh',band:'chilled',unit:'盒',price:3000,min:3,life:3,
    description:'冷藏商品，报价会显示到货日、可用数量与分批明细。'},
];

export const startingLots = [
  {id:'oat-early',sku:'oat',expiry:5,quantity:5,ready:0},
  {id:'oat-late',sku:'oat',expiry:12,quantity:30,ready:0},
  {id:'corn-early',sku:'corn',expiry:4,quantity:6,ready:0},
  {id:'corn-late',sku:'corn',expiry:9,quantity:8,ready:1},
  {id:'potato-new',sku:'potato',expiry:15,quantity:25,ready:0},
  {id:'millet-new',sku:'millet',expiry:17,quantity:5,ready:0},
  {id:'buckwheat-new',sku:'buckwheat',expiry:16,quantity:10,ready:0},
  {id:'white-new',sku:'white-corn',expiry:10,quantity:9,ready:2},
];

function normalizeQuery(raw) {
  demand(typeof raw === 'string' && raw.length <= 100, 400, 'INVALID_QUERY','关键词不可超过一百字');
  return raw.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
}

export function catalogueWithExtra(count) {
  integer(count,0,300,'样本商品数量');
  const products = [...featured];
  const lots = [...startingLots];
  for (let index = 1; index <= count; index++) {
    const base = featured[(index-1) % featured.length];
    const sku = 'sample-' + index;
    products.push({...base,sku,name:base.name+' · 展品 '+index,price:base.price+index,
      description:base.description+' 此样本用于观察较大目录。'});
    lots.push({id:sku+'-new',sku,expiry:14+(index%5),quantity:5+(index%15),ready:index%3});
  }
  return createCatalogue(products,lots);
}

export function createCatalogue(products, lots) {
  const bySku = new Map();
  const byLot = new Map();
  const grouped = new Map();
  const search = [];
  for (const source of products) {
    const value = structuredClone(source);
    identity(value.sku,'商品编号');
    demand(!bySku.has(value.sku),400,'CATALOGUE','商品编号重复');
    demand(catalogueGroups.some(item => item.id === value.group),400,'CATALOGUE','商品分类无效');
    demand(['ambient','chilled'].includes(value.band),400,'CATALOGUE','温层无效');
    for (const field of ['name','unit','description']) {
      demand(typeof value[field] === 'string' && value[field].trim(),
        400,'CATALOGUE','商品展示字段为空');
    }
    integer(value.min,1,300,'最小数量');
    integer(value.price,1,100000,'价格');
    integer(value.life,1,30,'最少售卖天数');
    const item = Object.freeze(value);
    bySku.set(item.sku,item);
    grouped.set(item.sku,[]);
    search.push({sku:item.sku,query:normalizeQuery((item.name+' '+item.sku).slice(0,100))});
  }
  for (const value of lots) {
    const item = structuredClone(value);
    identity(item.id,'批次编号');
    demand(!byLot.has(item.id) && bySku.has(item.sku),400,'CATALOGUE','批次身份无效');
    integer(item.quantity,0,10000,'批次数量');
    integer(item.ready,0,30,'可发货日');
    integer(item.expiry,item.ready+1,120,'到期日');
    Object.freeze(item);
    grouped.get(item.sku).push(item);
    byLot.set(item.id,item);
  }
  for (const records of grouped.values()) Object.freeze(records);
  return {
    get(sku) {
      const item = bySku.get(sku);
      demand(item,404,'UNKNOWN_PRODUCT','找不到该商品');
      return item;
    },
    lot(id) {
      return byLot.get(id);
    },
    lots(sku) {
      return grouped.get(sku) ?? [];
    },
    inventory() {
      return new Map([...byLot].map(([id,lot]) => [id,lot.quantity]));
    },
    browse({group='',query=''} = {}) {
      demand(!group || catalogueGroups.some(item => item.id === group),
        400,'INVALID_QUERY','未知商品分类');
      const key = normalizeQuery(query);
      const records = [];
      for (const item of search) {
        const product = bySku.get(item.sku);
        if (group && product.group !== group || !item.query.includes(key)) continue;
        const {sku,name,band,unit,price,group:category,min} = product;
        records.push({sku,name,band,unit,price,group:category,min});
      }
      return records;
    },
    definition() {
      return {products:[...bySku.values()],lots:[...byLot.values()]};
    },
  };
}
