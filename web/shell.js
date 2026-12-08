const markup = `<main>
  <header class="hero">
    <div><p class="brand">本地农交会</p><h1>农品订货台</h1><p class="intro">浏览展品，按到货日和批次余量安排采购。</p></div>
    <button id="cart-open" class="primary" type="button">采购单 <span id="count">0</span></button>
  </header>
  <form id="search-form" role="search">
    <label>查找商品<input type="search" id="keyword" maxlength="100" placeholder="商品名称或编号"></label>
    <label>分类<select id="group">
      <option value="">全部分类</option><option value="grain">高原杂粮</option>
      <option value="fresh">鲜食玉米</option><option value="roots">薯类产品</option>
    </select></label>
    <button type="submit">查询</button>
  </form>
  <p id="status" role="status">正在加载展品</p>
  <section id="products" aria-label="展品目录"></section>
  <section id="panel" hidden aria-label="采购详情"></section>
</main>`;

export function shell({entry,style}) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>农品订货台</title><link rel="stylesheet" href="/assets/'+style+'"></head>'+
    '<body>'+markup+'<script type="module" src="/assets/'+entry+'"></script></body></html>';
}
