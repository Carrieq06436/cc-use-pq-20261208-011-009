function money(minor) {
  return '¥' + (minor / 100).toFixed(2);
}

function businessDay(day) {
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai', month:'long', day:'numeric',
  }).format(new Date(Date.UTC(2026, 10, 15 + day)));
}function element(tag,text='',attrs={}) {
  const item = document.createElement(tag);
  item.textContent = text;
  for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
  return item;
}

function action(text,handler,attrs={}) {
  const button = element('button',text,{type:'button',...attrs});
  button.addEventListener('click',handler);
  return button;
}

function labelled(label,input) {
  const wrap = element('label',label);
  wrap.append(input);
  return wrap;
}

async function request(path, {data,signal} = {}) {
  const response = await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message),result,{status:response.status});
  return result;
}

function table(headings,rows) {
  const output = element('table');
  const head = element('thead');
  const fields = element('tr');
  for (const title of headings) fields.append(element('th',title,{scope:'col'}));
  head.append(fields);
  const body = element('tbody');
  for (const row of rows) {
    const record = element('tr');
    for (const value of row) record.append(value instanceof HTMLElement ? value : element('td',String(value)));
    body.append(record);
  }
  output.append(head,body);
  return output;
}

function totals(goods,freight,total) {
  const detail = element('dl','',{class:'totals'});
  for (const [title,value] of [['商品小计',goods],['发运费用',freight],['合计',total]]) {
    detail.append(element('dt',title),element('dd',money(value)));
  }
  return detail;
}const storageKey = 'harvest-cart-v1';

function restore(storage) {
  try {
    const list = JSON.parse(storage.getItem(storageKey));
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.name === 'string' && typeof row.unit === 'string' &&
      typeof row.sku === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(row.sku) &&
      Number.isInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 300).slice(0,12);
  } catch {
    return [];
  }
}

function createCart(storage) {
  let rows = new Map(restore(storage).map(row => [row.sku,row]));
  const listeners = new Set();
  function write(next) {
    rows = next;
    const result = [...next.values()];
    try {
      storage.setItem(storageKey,JSON.stringify(result));
    } catch {
      // The open tab can still edit the cart when storage is unavailable.
    }
    for (const listener of listeners) listener(result.length);
  }
  return {
    selection() {
      return structuredClone([...rows.values()]);
    },
    count() {
      return rows.size;
    },
    quantity(sku) {
      return rows.get(sku)?.quantity ?? 0;
    },
    add(item) {
      if (rows.size === 12 && !rows.has(item.sku)) return false;
      const {sku,name,unit,min} = item;
      const quantity = Math.min(300,rows.has(sku) ? rows.get(sku).quantity+1 : min);
      write(new Map(rows).set(sku,{sku,name,unit,quantity}));
      return true;
    },
    set(sku,quantity) {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 300 || !rows.has(sku)) return false;
      const next = new Map(rows);
      if (quantity === 0) next.delete(sku);
      else next.set(sku,{...next.get(sku),quantity});
      write(next);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}function sessionStore() {
  try {
    return sessionStorage;
  } catch {
    return {getItem:() => null,setItem:() => {}};
  }
}

const cart = createCart(sessionStore());
const list = document.querySelector('#products');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');
const cartCount = document.querySelector('#count');
const cartOpen = document.querySelector('#cart-open');
const form = document.querySelector('#search-form');
let controller;
let panelVersion = 0;
let release = () => {};

function handleAdd(product) {
  const accepted = cart.add(product);
  status.textContent = accepted ? product.name+'已加入采购单' : '采购单最多选择十二种展品';
}

function render(records) {
  const cards = document.createDocumentFragment();
  for (const product of records) {
    const currency = money(product.price) + ' / ' + product.unit;
    const card = element('article','',{'data-sku':product.sku});
    const grade = element('p',product.band==='chilled' ? '冷藏' : '常温',{class:'band'});
    const detail = action('查看批次',event => openPanel('detail',event.currentTarget,product),{'data-detail':product.sku});
    const add = action('加入采购单',() => handleAdd(product),{'data-add':product.sku});
    add.setAttribute('aria-label','加入采购单：'+product.name);
    const controls = element('div','',{class:'row'});
    controls.append(detail,add);
    card.append(grade,element('h2',product.name),element('p',currency,{class:'price'}),controls);
    cards.append(card);
  }
  list.replaceChildren(cards);
  list.dataset.total = records.length;
  status.textContent = records.length ? '找到 '+records.length+' 件展品' : '未找到符合条件的展品';
}

async function browse() {
  controller?.abort();
  const current = controller = new AbortController();
  const args = new URLSearchParams({
    q:document.querySelector('#keyword').value,
    group:document.querySelector('#group').value,
  });
  status.textContent = '正在查询展品';
  try {
    const found = await request('/api/catalog?'+args,{signal:current.signal});
    if (controller !== current) return;
    render(found.records);
    if (document.body.dataset.ready !== 'true') {
      document.body.dataset.ready = 'true';
      performance.mark('list-ready');
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    status.textContent = error.message;
    if (!document.body.dataset.ready) document.body.dataset.ready = 'error';
  }
}

function closePanel(origin) {
  panelVersion++;
  release();
  release = () => {};
  panel.hidden = true;
  panel.replaceChildren();
  delete panel.dataset.view;
  if (origin?.isConnected) origin.focus();
  else if (origin) cartOpen.focus();
}

async function openPanel(view,origin,product) {
  closePanel();
  const version = panelVersion;
  const close = action('关闭',() => closePanel(origin),{id:'close-panel'});
  const content = element('div');
  content.replaceChildren(element('p','正在加载',{role:'status'}));
  panel.replaceChildren(close,content);
  panel.hidden = false;
  panel.dataset.view = 'loading';
  close.focus();
  performance.mark(view+'-start');
  try {
    const feature = view === 'detail' ? await import('./batches-e9d9d8d5.js') : await import('./purchase-965f84f8.js');
    if (version !== panelVersion) return;
    release = feature.mount(content,cart,product,() => handleAdd(product));
    panel.dataset.view = view;
    performance.mark(view+'-ready');
  } catch (error) {
    if (version === panelVersion) {
      content.replaceChildren(element('p',error.message,{role:'alert'}));
      panel.dataset.view = 'error';
    }
  }
}

form.addEventListener('submit',event => {
  event.preventDefault();
  void browse();
});
cartOpen.addEventListener('click',() => openPanel('purchase',cartOpen));
panel.addEventListener('keydown',event => {
  if (event.key === 'Escape') panel.querySelector('#close-panel')?.click();
});
cartCount.textContent = cart.count();
cart.subscribe(count => {cartCount.textContent = count;});
void browse();export{action as a,businessDay as b,totals as c,element as e,labelled as l,money as m,request as r,table as t};