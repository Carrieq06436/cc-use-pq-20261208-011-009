import {mkdir} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {runRearrangementAcceptance} from './rearrange-acceptance.js';

async function main() {
  const reportPath = resolve(process.argv[2] ?? 'reports/rearrange-report.json');
  await mkdir(dirname(reportPath), {recursive: true});
  const results = await runRearrangementAcceptance(reportPath);
  for (const item of results) {
    console.log([
      item.mode, item.scenario, item.expect,
      '获知变化 ' + item.learnedMs + 'ms',
      '候选核对 ' + item.previewWaitedMs + 'ms',
      item.confirmWaitedMs === null ? '确认禁用' : '补办生效 ' + item.confirmWaitedMs + 'ms',
      '查商品请求 ' + item.browseOnly.calls + ' 次（无补办功能块/订单数据）',
    ].join(' · '));
  }
  console.log('真实 Chromium 补办验收报告 ' + reportPath);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
