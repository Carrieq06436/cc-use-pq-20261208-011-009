import {resolve} from 'node:path';
import {build} from './ops/build.js';
import {startMarket} from './market/http.js';

async function main() {
  const [action='serve',directory='release'] = process.argv.slice(2);
  if (action === 'build') {
    const result = await build(resolve(directory));
    console.log('已生成拆分发布 '+result.id+' · 首屏脚本 gzip '+result.initialGzip+' 字节');
  } else if (action === 'measure') {
    const {measure} = await import('./ops/acceptance.js');
    await measure(resolve(directory === 'release' ? 'reports' : directory));
  } else if (action === 'serve') {
    const archive = process.env.HARVEST_ARCHIVE ?? 'orders.json';
    const server = await startMarket(resolve(directory),{port:Number(process.env.PORT ?? 4173),archive});
    console.log('农品订货台 '+server.url);
    for (const signal of ['SIGTERM','SIGINT']) process.once(signal,() => {void server.close();});
  } else {
    throw new Error('请选择 build、serve 或 measure');
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
