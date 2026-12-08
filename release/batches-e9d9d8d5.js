import {e as element,a as action,r as request,t as table,b as businessDay}from'./storefront-611b6d2d.js';function mount(host,cart,product,add) {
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
}export{mount};