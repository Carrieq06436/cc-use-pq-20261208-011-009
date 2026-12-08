export function observePage() {
  performance.setResourceTimingBufferSize(1600);
  globalThis.blocked = [];
  new PerformanceObserver(list => {
    for (const item of list.getEntries()) {
      globalThis.blocked.push({start:item.startTime,duration:item.duration});
    }
  }).observe({type:'longtask',buffered:true});
}

export function collectPage() {
  return {
    marks:Object.fromEntries(performance.getEntriesByType('mark').map(entry => [entry.name,entry.startTime])),
    assets:performance.getEntriesByType('resource').map(entry => ({
      path:new URL(entry.name).pathname,start:entry.startTime,duration:entry.duration,
      network:entry.transferSize, encoded:entry.encodedBodySize, decoded:entry.decodedBodySize,
    })),
    longTasks:globalThis.blocked,
    navigation:performance.getEntriesByType('navigation')[0].transferSize,
  };
}

export function boundStage(measurement, manifest) {
  const {marks,assets,navigation,longTasks} = measurement;
  const boundary = marks['list-ready'];
  if (!Number.isFinite(boundary) || boundary < 0) throw new Error('缺少可见目录的时间标记');
  const initial = assets.filter(resource => resource.start <= boundary);
  const name = item => item.path.slice('/assets/'.length);
  for (const entry of assets.filter(item => item.path.startsWith('/assets/'))) {
    if (manifest.assets[name(entry)]?.bytes !== entry.decoded) {
      throw new Error('浏览器资源与构建清单长度不一致：'+entry.path);
    }
  }
  return {
    firstViewMs:boundary,navigation,
    firstViewBytes:navigation+initial.reduce((sum,entry) => sum+entry.network,0),
    startupJavaScript:initial.filter(item => item.path.endsWith('.js')).map(name),
    assetRequests:assets.filter(resource => resource.path.startsWith('/assets/')),
    detailLatency:marks['batch-data-ready'] === undefined ? null :
      marks['batch-data-ready']-marks['detail-start'],
    quoteReady:marks['purchase-ready'] === undefined ? null :
      marks['purchase-ready']-marks['purchase-start'],
    longTasks,
    blocking:longTasks.reduce((sum,entry) => sum+Math.max(0,entry.duration-50),0),
  };
}

export function checkBudget(manifests, profiles) {
  const full = manifests.find(item => item.mode === 'full');
  const split = manifests.find(item => item.mode === 'split');
  if (!full || !split || split.initialGzip > full.initialGzip * .78 || split.initialGzip > 5800) {
    throw new Error('拆包版的首屏脚本未达到体积预算');
  }
  for (const result of profiles) {
    const manifest = manifests.find(item => item.mode === result.mode);
    const facts = result.metrics;
    if (facts.firstViewMs > 6500 || facts.firstViewBytes > 48000 ||
        result.commitMs > 5500 || facts.blocking > 2000) {
      throw new Error('实际浏览器保障超限：'+result.mode+' '+result.workload);
    }
    if (facts.startupJavaScript.some(name => !manifest.initial.includes(name))) {
      throw new Error('首屏提前请求了后续功能');
    }
    if (facts.startupJavaScript.length !== manifest.initial.length) {
      throw new Error('首屏资源与发布依赖闭包不一致');
    }
    if (result.mode === 'split') {
      for (const [file, stage] of [['batches.js','detail'],['purchase.js','purchase']]) {
        const asset = facts.assetRequests.find(resource => manifest.assets[resource.path.slice(8)]?.feature?.includes(file));
        if (!asset || asset.start <= facts.firstViewMs || !(stage === 'detail' ? facts.detailLatency : facts.quoteReady)) {
          throw new Error('按需入口没有通过真实交互加载：'+file);
        }
      }
    }
  }
}

function durationBetween(marks,first,last) {
  const begin = marks[first];
  const end = marks[last];
  if (!Number.isFinite(begin) || !Number.isFinite(end) || end < begin) {
    throw new Error('缺少有序交互时间标记：'+first+' 至 '+last);
  }
  return end-begin;
}

export function interactiveEvidence(raw, manifest) {
  const {marks, assets, longTasks} = raw;
  const ordered = [
    ['catalogue',0,'list-ready'],
    ['batch','detail-start','batch-data-ready'],
    ['cart','purchase-start','purchase-ready'],
    ['quotation','quote-submit','quote-result'],
    ['commit','confirm-submit','purchase-result'],
  ];
  const phases = ordered.map(([label,first,last]) => {
    const start = first === 0 ? 0 : marks[first];
    const finish = marks[last];
    const ms = first === 0 ? finish : durationBetween(marks,first,last);
    const owned = assets.filter(entry => entry.start >= start && entry.start+entry.duration <= finish+30);
    return {
      label,ms,start,finish,
      transferred:owned.reduce((value,entry) => value+entry.network,0),
      scripts:owned.filter(entry => entry.path.endsWith('.js')).map(entry => ({
        name:entry.path.slice(8), network:entry.network,
      })),
      tasks:longTasks.filter(task => task.start >= start && task.start < finish),
    };
  });
  for (const phase of phases) {
    if (!Number.isFinite(phase.ms) || phase.ms < 0 || phase.transferred < 0) throw new Error('交互样本无效');
    for (const asset of phase.scripts) {
      if (!manifest.assets[asset.name] || asset.network <= 0) {
        throw new Error('没有真实网络脚本样本：'+asset.name);
      }
    }
  }
  const quote = assets.find(entry => entry.path === '/api/quote');
  const confirmation = assets.find(entry => entry.path === '/api/orders');
  if (!quote || !confirmation || quote.decoded <= 0 || confirmation.decoded <= 0) {
    throw new Error('报价或确认没有产生可核验的网络记录');
  }
  return phases;
}
