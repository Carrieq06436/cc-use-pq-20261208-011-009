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
    const feature = view === 'detail' ? await Promise.resolve().then(function(){return batches}) : await Promise.resolve().then(function(){return purchase});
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
void browse();function mount$2(host,cart,product,add) {
  const controller = new AbortController();
  const heading = element('h2',product.name);
  const status = element('p','正在读取批次',{role:'status'});
  const detail = element('div','',{id:'batch-detail'});
  const button = action('加入采购单',add,{class:'primary'});
  const current = element('p','',{id:'batch-selection'});
  const update = () => {current.textContent = '采购单已选 '+cart.quantity(product.sku)+' '+product.unit;};
  const unsubscribe = cart.subscribe(update);
  update();
  host.replaceChildren(heading,status,detail,button,current);
  request('/api/product/'+product.sku,{signal:controller.signal}).then(result => {
    status.textContent = '';
    detail.append(element('p',result.description),
      element('p','起订 '+result.min+' '+result.unit+'，到货后至少保留 '+result.life+' 天售卖期。'),
      table(['批次','可发货','到期','账面余量'],result.lots.map(lot => [
        lot.id,businessDay(lot.ready),businessDay(lot.expiry),lot.quantity+' '+result.unit,
      ])));
    detail.dataset.ready = 'true';
    performance.mark('batch-data-ready');
  }).catch(error => {
    if (error.name !== 'AbortError') status.textContent = error.message;
  });
  return () => {
    unsubscribe();
    controller.abort();
  };
}var batches=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$2});const recoveryKey = 'harvest-receipt-v1';

const issues = {
  MINIMUM:'未到起订数量',DAY_UNAVAILABLE:'所选日无法到货',
  BAND_UNAVAILABLE:'线路无法承运该温层',UNAVAILABLE:'符合发运日及保质期的库存不足',
  ROUTE_SUSPENDED:'该发运时段线路已停运',
};

function shipment(item) {
  return [
    item.band === 'chilled' ? '冷藏' : '常温',businessDay(item.dispatch),
    businessDay(item.arrival),item.units,money(item.charge),
  ];
}

const arrangementText = value => value === 'rearranged' ? '已补办（新安排）' : '仍用原单';
const bandText = band => band === 'chilled' ? '冷藏' : '常温';

function activeNotice(notices, consignment) {
  return notices.find(notice => notice.destination === consignment.destination &&
    notice.band === consignment.band &&
    notice.dispatchDays.includes(consignment.dispatch)) ?? null;
}

function displayQuote(quote) {
  const container = element('div','',{id:'quote-result','data-feasible':quote.ready});
  const rows = quote.lines.map(row => {
    let detail;
    if (row.issue) {
      const amount = row.available !== undefined ? ' · 可用 '+row.available+' '+row.unit : '';
      detail = issues[row.issue]+amount;
    } else {
      detail = row.lots.map(lot => lot.id+' × '+lot.quantity+'（'+businessDay(lot.expiry)+'到期）').join('，');
    }
    return [row.name,row.quantity+' '+row.unit,detail,row.issue ? '不可报' : money(row.value)];
  });
  container.append(element('h3',quote.ready ? '报价明细' : '部分商品暂无法承诺'),
    table(['展品','采购量','批次或原因','商品金额'],rows),
    table(['温层','发货','到货','数量','运费'],quote.consignments.map(shipment)),
    totals(quote.subtotal,quote.freight,quote.total));
  return container;
}

function displayReceipt(receipt, notices, onRearrange) {
  const section = element('section','',{id:'receipt','data-number':receipt.number});
  const liveNotices = notices ?? [];
  section.append(element('h3','已确认 · '+receipt.number),
    element('p',receipt.destination+' · '+businessDay(receipt.day)),
    element('p','确认编号 '+receipt.requestId,{id:'receipt-key'}),
    table(['展品','数量','确认批次'],receipt.lines.map(row => [
      row.name,row.quantity+' '+row.unit,row.lots.map(lot => lot.id+' × '+lot.quantity).join('，'),
    ])),
    table(['温层','发货','到货','数量','运费','安排'],receipt.consignments.map(item => [
      bandText(item.band), businessDay(item.dispatch), businessDay(item.arrival),
      item.units, money(item.charge), arrangementText(item.arrangement),
    ])));
  const alertBox = element('div','',{id:'route-alerts'});
  const tools = element('div','',{id:'rearrange-tools'});
  for (const consignment of receipt.consignments) {
    const notice = activeNotice(liveNotices, consignment);
    if (notice) {
      const line = element('p', bandText(consignment.band)+'包裹原发运时段停运：'+notice.reason,
        {class:'suspension-alert', role:'alert', 'data-band': consignment.band,
          'data-dispatch': consignment.dispatch});
      alertBox.append(line);
      if (consignment.arrangement !== 'rearranged') {
        tools.append(action('补办'+bandText(consignment.band)+'包裹',
          () => onRearrange(consignment.band),
          {class:'primary rearrange-entry', 'data-band': consignment.band}));
      } else {
        alertBox.append(element('p','该包裹已补办，新安排生效中，不能重复补办。',
          {class:'already-moved', 'data-band': consignment.band}));
      }
    }
  }
  section.append(alertBox, tools);
  const history = receipt.rearrangements ?? [];
  if (history.length) {
    const trace = element('div','',{id:'rearrange-history'});
    trace.append(element('h4','补办追溯（原安排 → 新安排）'),
      table(['补办编号','温层','原发货/到货','新发货/到货','批次变化'],history.map(item => [
        item.requestId, bandText(item.band),
        businessDay(item.from.dispatch)+' / '+businessDay(item.from.arrival),
        businessDay(item.to.dispatch)+' / '+businessDay(item.to.arrival),
        item.sameBatch ? '沿用原批次' :
          item.changes.map(change => change.lot+'：'+change.from+'→'+change.to).join('；'),
      ])));
    section.append(trace);
  }
  section.append(totals(receipt.subtotal,receipt.freight,receipt.total),
    element('a','下载供货确认清单',{
      href:'/api/packing/'+encodeURIComponent(receipt.requestId),id:'packing-download',download:'',
    }));
  return section;
}

function mount$1(host, cart) {
  const destination = element('select','',{id:'destination',required:''});
  const day = element('select','',{id:'delivery-day'});
  for (let i=0;i<=6;i++) day.append(element('option',businessDay(i),{value:i}));
  const selection = element('div','',{id:'cart-lines'});
  const status = element('p','正在准备配送选项',{id:'quote-status',role:'status'});
  const result = element('div');
  const place = action('确认承诺',confirm,{id:'confirm',class:'primary'});
  const quote = action('核算报价',refresh,{id:'quote',class:'primary'});
  const restore = element('input','',{id:'order-key',placeholder:'确认编号',maxlength:48});
  try {
    restore.value = sessionStorage.getItem(recoveryKey) ?? '';
  } catch {
    restore.value = '';
  }
  const recover = action('找回单据',lookup,{id:'recover'});
  const controller = new AbortController();
  let dirty = 0;
  let loaded = false;
  let running = false;
  let active = null;
  let disposed = false;
  let recoveryId = 0;
  let destinations = [];
  let notices = [];
  let currentReceipt = null;
  let rearrangeRelease = () => {};

  function controls() {
    if (disposed) return;
    place.disabled = running || !active;
    quote.disabled = running || !loaded || cart.count() === 0;
    destination.disabled = !loaded || running;
    day.disabled = running;
    for (const control of selection.querySelectorAll('input,button')) control.disabled = running;
  }

  function change() {
    dirty++;
    active = null;
    result.replaceChildren();
    if (loaded) status.textContent = '请按当前采购条件重新核算';
    controls();
  }

  function render() {
    const rows = cart.selection();
    const items = rows.map(row => {
      const quantity = element('input','',{type:'number',value:row.quantity,min:1,max:300,
        'aria-label':row.name+'采购量','data-quantity':row.sku});
      quantity.addEventListener('change',() => {
        if (!cart.set(row.sku,quantity.valueAsNumber)) quantity.value = row.quantity;
      });
      const count = element('td');
      count.append(quantity);
      const remove = element('td');
      remove.append(action('移除',() => cart.set(row.sku,0),{'aria-label':'移除'+row.name}));
      return [row.name,row.unit,count,remove];
    });
    selection.replaceChildren(items.length ? table(['展品','单位','采购量','操作'],items) :
      element('p','请先将展品加入采购单。'));
    controls();
  }

  function currentInput() {
    const lines = cart.selection().map(({sku,quantity}) => ({sku,quantity}));
    return {destination:destination.value,day:Number(day.value),lines};
  }

  async function refresh() {
    if (!loaded || running || !cart.count()) return;
    const token = ++dirty;
    active = null;
    running = true;
    controls();
    status.textContent = '正在核算';
    performance.mark('quote-submit');
    try {
      const version = await request('/api/quote',{data:currentInput(),signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayQuote(version));
      if (version.ready) {
        active = {requestId:'req-'+crypto.randomUUID(),pickup:version.pickup,proof:version.proof};
      }
      status.textContent = version.ready ? '可提交本次承诺' : '请调整采购量或配送条件';
      performance.mark('quote-result');
    } catch (error) {
      if (!disposed) status.textContent = error.message;
    } finally {
      running = false;
      controls();
    }
  }

  async function confirm() {
    if (!active || running) return;
    const pending = active;
    const token = ++dirty;
    running = true;
    controls();
    status.textContent = '正在确认库存承诺';
    performance.mark('confirm-submit');
    restore.value = pending.requestId;
    try {
      sessionStorage.setItem(recoveryKey,pending.requestId);
    } catch {
      // The visible receipt key remains available if storage is restricted.
    }
    try {
      const completed = await request('/api/orders',{data:pending,signal:controller.signal});
      if (disposed || token !== dirty) return;
      showReceipt(completed);
      active = null;
      status.textContent = completed.repeated ? '已找回原确认单据' : '已取得库存承诺';
      performance.mark('purchase-result');
    } catch (error) {
      if (disposed || token !== dirty) return;
      status.textContent = error.message;
      if (error.code === 'QUOTE_CHANGED') {
        active = null;
        result.replaceChildren(displayQuote(error.detail));
        status.textContent = '报价已变化，请核算后再次确认';
      }
    } finally {
      running = false;
      controls();
    }
  }

  function showReceipt(receipt) {
    currentReceipt = receipt;
    rearrangeRelease();
    rearrangeRelease = () => {};
    result.replaceChildren(displayReceipt(receipt, notices, openRearrange));
  }

  async function openRearrange(band) {
    if (!currentReceipt || disposed) return;
    const receiptId = currentReceipt.requestId;
    const workspace = element('div','',{id:'rearrange-workspace','data-band':band});
    result.append(workspace);
    performance.mark('rearrange-start');
    try {
      const feature = await Promise.resolve().then(function(){return rearrange});
      if (disposed || currentReceipt?.requestId !== receiptId) return;
      rearrangeRelease();
      rearrangeRelease = feature.mount(workspace, {
        orderId: receiptId, band, destinations,
      });
      performance.mark('rearrange-ready');
      workspace.addEventListener('rearranged', event => {
        showReceipt(event.detail);
        status.textContent = '补办已生效，供货清单已更新';
      }, {once: true});
    } catch (error) {
      workspace.replaceChildren(element('p', error.message, {role: 'alert'}));
    }
  }

  async function lookup() {
    if (!restore.value) {
      status.textContent = '请填写确认编号';
      return;
    }
    const token = ++recoveryId;
    const version = dirty;
    try {
      const [receipt, delivery] = await Promise.all([
        request('/api/order/'+encodeURIComponent(restore.value.trim()),{signal:controller.signal}),
        request('/api/delivery',{signal:controller.signal}),
      ]);
      if (disposed || token !== recoveryId || version !== dirty) return;
      notices = delivery.notices ?? [];
      destinations = delivery.destinations ?? [];
      showReceipt(receipt);
      active = null;
      status.textContent = '已找回原确认单据';
      controls();
    } catch (error) {
      if (!disposed && token === recoveryId && version !== dirty) return;
      if (!disposed && token === recoveryId) status.textContent = error.message;
    }
  }

  const unsubscribe = cart.subscribe(() => {change(); render();});
  destination.addEventListener('change',change);
  day.addEventListener('change',change);
  host.replaceChildren(element('h2','采购单'),selection,
    labelled('配送地',destination),labelled('到货日',day),quote,place,status,result,
    element('h3','查询已确认单据'),labelled('确认编号',restore),recover);
  render();
  request('/api/delivery',{signal:controller.signal}).then(delivery => {
    destinations = delivery.destinations ?? [];
    notices = delivery.notices ?? [];
    for (const item of destinations) destination.append(element('option',item.label,{value:item.id}));
    loaded = true;
    if (status.textContent === '正在准备配送选项') {
      status.textContent = '请选择配送条件并核算';
    }
    controls();
  }).catch(error => {
    if (!disposed) status.textContent = error.message;
  });
  return () => {
    disposed = true;
    controller.abort();
    unsubscribe();
    rearrangeRelease();
  };
}var purchase=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$1});const bandLabel = band => band === 'chilled' ? '冷藏' : '常温';

const blockedReasons = {
  DAY_UNAVAILABLE:'候选到货日不在承运范围',
  BAND_UNAVAILABLE:'候选收货点不承运该温层',
  ROUTE_SUSPENDED:'候选发运时段仍处于停运',
  UNAVAILABLE:'满足到货与售卖窗口的批次余量不足',
  MINIMUM:'未到起订数量',
};

function renderPlan(plan) {
  if (!plan.feasible) {
    return element('p', blockedReasons[plan.reason] ?? '候选线路暂不能补办',
      {id:'rearrange-blocked', role:'alert', 'data-reason': plan.reason});
  }
  const headline = plan.sameBatch ?
    element('p','原已分配批次可满足新的到货及售卖窗口，可沿用原批次。',
      {id:'rearrange-same-batch', 'data-same':'true'}) :
    element('p','原批次无法满足新窗口，需要换批，交货差异如下：',
      {id:'rearrange-swap', 'data-same':'false'});
  const changes = plan.changes.length ?
    table(['批次','原安排','新安排','到期'], plan.changes.map(change => [
      change.lot, change.from + ' 件', change.to + ' 件',
      change.expiry === null ? '—' : businessDay(change.expiry) + '到期',
    ])) :
    element('p','批次与数量均无变化');
  const summary = element('p',
    '新运费 ' + money(plan.consignment.charge) +
    '（运费变化 ' + money(plan.freightDelta) + '）', {id:'rearrange-freight'});
  const box = element('div','',{id:'rearrange-plan','data-feasible':'true'});
  box.append(headline, changes, summary);
  return box;
}

function mount(host, {orderId, band, destinations}) {
  const controller = new AbortController();
  const destination = element('select','',{id:'rearrange-destination', required:''});
  const day = element('select','',{id:'rearrange-day'});
  for (let i = 0; i <= 6; i++) day.append(element('option', businessDay(i), {value: i}));
  const status = element('p','请选择新的到货日或收货点',{id:'rearrange-status', role:'status'});
  const planBox = element('div','',{id:'rearrange-plan-box'});
  const preview = action('核对候选线路', check, {id:'rearrange-preview', class:'primary'});
  const submit = action('确认补办', confirm, {id:'rearrange-confirm'});
  submit.disabled = true;
  let plan = null;
  let pendingId = null;
  let running = false;
  let disposed = false;
  let token = 0;

  for (const site of destinations.filter(item => item.bands.includes(band))) {
    destination.append(element('option', site.label, {value: site.id}));
  }

  function controls() {
    preview.disabled = running;
    submit.disabled = running || !plan?.feasible;
    destination.disabled = running;
    day.disabled = running;
  }

  function basePayload() {
    return {orderId, band, destination: destination.value, day: Number(day.value)};
  }

  function invalidate() {
    plan = null;
    pendingId = null;
    submit.disabled = true;
    planBox.replaceChildren();
  }
  destination.addEventListener('change', invalidate);
  day.addEventListener('change', invalidate);

  async function check() {
    const version = ++token;
    running = true;
    controls();
    status.textContent = '正在核验收货点、到货日与批次窗口';
    performance.mark('rearrange-preview-submit');
    try {
      pendingId = 'req-' + crypto.randomUUID();
      plan = await request('/api/rearrange/preview',
        {data: {...basePayload(), requestId: pendingId}, signal: controller.signal});
      if (disposed || version !== token) return;
      planBox.replaceChildren(renderPlan(plan));
      status.textContent = plan.feasible ?
        '候选线路可承诺，确认后原安排将被替换' : '候选线路暂不能补办，原安排仍保持有效';
      controls();
      performance.mark('rearrange-preview-result');
    } catch (error) {
      if (disposed || version !== token) return;
      invalidate();
      status.textContent = error.message;
      controls();
    } finally {
      running = false;
      controls();
    }
  }

  async function confirm() {
    if (!plan?.feasible || running || !pendingId) return;
    const version = token;
    running = true;
    controls();
    status.textContent = '正在办理补办，旧占用将在成功后才释放';
    performance.mark('rearrange-submit');
    try {
      const receipt = await request('/api/rearrange',
        {data: {...basePayload(), requestId: pendingId}, signal: controller.signal});
      if (disposed || version !== token) return;
      status.textContent = receipt.repeated ? '该补办已生效，已返回原补办结果' : '补办已生效，原安排已替换';
      host.dispatchEvent(new CustomEvent('rearranged', {bubbles: true, detail: receipt}));
      performance.mark('rearrange-result');
    } catch (error) {
      if (disposed || version !== token) return;
      invalidate();
      status.textContent = error.message + '，原安排保持有效';
      planBox.replaceChildren(element('p', error.message,
        {id:'rearrange-blocked', role:'alert', 'data-reason': error.code}));
    } finally {
      running = false;
      controls();
    }
  }

  host.replaceChildren(
    element('h3','补办受影响的' + bandLabel(band) + '包裹'),
    element('p','原确认编号 ' + orderId, {id:'rearrange-order'}),
    labelled('新收货点',destination), labelled('新到货日',day),
    preview, submit, status, planBox,
  );
  controls();
  return () => {
    disposed = true;
    controller.abort();
  };
}var rearrange=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount});