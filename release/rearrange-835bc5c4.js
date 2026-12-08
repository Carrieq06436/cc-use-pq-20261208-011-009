import {e as element,b as businessDay,a as action,r as request,l as labelled,t as table,m as money}from'./storefront-611b6d2d.js';const bandLabel = band => band === 'chilled' ? '冷藏' : '常温';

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
}export{mount};