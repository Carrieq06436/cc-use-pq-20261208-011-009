import {createHash} from 'node:crypto';
import {brotliCompressSync,gzipSync} from 'node:zlib';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {rollup} from 'rollup';

function describe(name, data, extra) {
  return {
    bytes:data.length, gzip:gzipSync(data).length, brotli:brotliCompressSync(data).length,
    type:name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
    ...extra,
  };
}

export function initialChunks(manifest) {
  const visited = new Set();
  function walk(name) {
    if (visited.has(name)) return;
    visited.add(name);
    for (const item of manifest.assets[name].imports ?? []) walk(item);
  }
  walk(manifest.entry);
  return [...visited];
}

export async function build(directory, mode='split') {
  if (!['split','full'].includes(mode)) throw new Error('未知的发布模式');
  await mkdir(directory,{recursive:true});
  const input = fileURLToPath(new URL('../web/storefront.js',import.meta.url));
  const styleBytes = await readFile(new URL('../web/store.css',import.meta.url));
  const sha = data => createHash('sha256').update(data).digest('hex');
  const style = 'store-'+sha(styleBytes).slice(0,16)+'.css';
  const bundle = await rollup({input});
  const assets = {[style]:describe(style,styleBytes)};
  let entry;
  const digest = createHash('sha256').update(styleBytes);
  await writeFile(join(directory,style),styleBytes);
  try {
    const output = await bundle.generate({
      format:'es',entryFileNames:'[name]-[hash].js',chunkFileNames:'[name]-[hash].js',
      inlineDynamicImports:mode === 'full',compact:true,
    });
    for (const item of output.output) {
      if (item.type !== 'chunk') throw new Error('未预期的构建文件');
      const raw = Buffer.from(item.code);
      if (item.isEntry) entry = item.fileName;
      digest.update(item.fileName).update(raw);
      assets[item.fileName] = describe(item.fileName,raw,{imports:item.imports,dynamic:item.dynamicImports,
        feature:Object.keys(item.modules).map(path => path.split('/').at(-1)).sort()});
      await writeFile(join(directory,item.fileName),raw);
    }
  } finally {
    await bundle.close();
  }
  if (!entry) throw new Error('缺少浏览器入口');
  const manifest = {entry,style,id:digest.digest('hex'),mode,assets};
  manifest.initial = initialChunks(manifest);
  manifest.initialGzip = manifest.initial.reduce((sum,key) => sum + assets[key].gzip,0);
  manifest.featureGzip = Object.values(assets).filter(item => 'imports' in item)
    .reduce((sum,item) => sum+item.gzip,0);
  await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  return manifest;
}
