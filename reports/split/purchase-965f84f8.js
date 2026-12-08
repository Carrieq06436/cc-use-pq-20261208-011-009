import {e as element,b as businessDay,a as action,l as labelled,r as request,t as table,m as money,c as totals}from'./storefront-611b6d2d.js';const recoveryKey = 'harvest-receipt-v1';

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

function mount(host, cart) {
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
      const feature = await import('./rearrange-835bc5c4.js');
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
}export{mount};