import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from './build.js';
import {exercise,openChromium} from './browser.js';
import {checkBudget} from './trace.js';
import {compareProfiles} from './compare.js';

export async function measure(root) {
  const manifests = [];
  const profiles = [];
  await mkdir(root,{recursive:true});
  const browser = await openChromium();
  try {
    for (const mode of ['full','split']) {
      const directory = join(root,mode);
      const manifest = await build(directory,mode);
      manifests.push(manifest);
      for (const workload of ['desk','slow-mobile']) {
        profiles.push(await exercise(browser,directory,workload));
      }
    }
  } finally {
    await browser.close();
  }
  const comparisons = compareProfiles(manifests,profiles);
  const result = {manifests,profiles,comparisons};
  const report = join(root,'browser-report.json');
  await writeFile(report,JSON.stringify(result,null,2)+'\n');
  checkBudget(manifests,profiles);
  for (const manifest of manifests) {
    console.log(manifest.mode+' 首屏 JavaScript gzip '+manifest.initialGzip+' 字节');
  }
  for (const profile of profiles) {
    const metrics = profile.metrics;
    console.log([profile.mode,profile.workload,'Chromium '+profile.browser,profile.cards+' 件',
      '可查目录 '+metrics.firstViewMs.toFixed(1)+' ms',
      '首屏 '+metrics.firstViewBytes+' B',
      '竞争确认 '+profile.commitMs.toFixed(1)+' ms',
      '主线程阻塞 '+metrics.blocking.toFixed(1)+' ms',
    ].join(' · '));
  }
  for (const entry of comparisons) {
    console.log(entry.workload+' 实际首屏节省 '+entry.savedBytes+' B · 批次打开差值 '+
      entry.detailDifference.toFixed(1)+' ms · 采购单打开差值 '+entry.cartDifference.toFixed(1)+' ms');
  }
  console.log('详细浏览器及网络证据 '+report);
  return result;
}
