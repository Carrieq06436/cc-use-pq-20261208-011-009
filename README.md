# 农品订货台

农交会批发买手可按目录查看展品，查阅一件商品的可发货日和批次余量，再对整份采购单核算到货资格、分批供货与运费。示例中展馆可自提，大同集散点仅承接常温货，杭州城区有单独的冷藏运费和停运日。商品、时间、价格、库存与订单为本地合成样本。

报价明确列出批次、到期时间、商品金额和按温层合并的发运费用。提交时服务会核对这些承诺；因并发下单导致批次变化后，买手需重新核算并确认。已确认单据可用确认编号找回，也可下载供货清单。演示服务只监听回环地址，适用于本地单进程订货。

## 本地运行

在使用 Node.js 22.23.4 与锁定依赖的环境中运行：

```sh
npm test
npm run build
npm start
```

浏览器访问 `http://127.0.0.1:4173`。可设置 `PORT`、`HARVEST_ARCHIVE`。服务使用订单档案保留已确认承诺，无需网络或第三方服务。确认编号用于复查单据，应由买手保管。

`npm run acceptance` 用固定 Chromium 比较两种真实 Rollup 发布。用桌面与窄屏压力样本分别访问目录、按需打开批次及采购功能并争抢同一批次；输出浏览器时序、实际网络字节、脚本加载与供货清单核对结果。可用 `HARVEST_CHROMIUM` 指向对应的 Chromium 可执行文件。详细报告在 `reports/browser-report.json`。

## 业务入口

- `GET /api/catalog` 支持 `q` 和 `group`。商品批次通过 `GET /api/product/<sku>` 单独读取。
- `GET /api/delivery` 列出配送方案。`POST /api/quote` 接收 `destination`、`day`、`lines`。其中 `day` 从合成展会首日起算，`lines` 由 `sku` 与 `quantity` 组成。
- `POST /api/orders` 接收 `requestId`、`pickup` 和报价返回的 `proof`。报价对应的承诺变化时返回 409 及当前报价。相同确认请求可重试。
- `GET /api/order/<requestId>` 找回承诺，`GET /api/packing/<requestId>` 下载按温层分组的供货清单。
