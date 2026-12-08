function resolvedFeatures(manifest) {
  const result = new Set();
  for (const name of manifest.initial) {
    for (const module of manifest.assets[name]?.feature ?? []) result.add(module);
  }
  return result;
}

function successfulTraffic(profile) {
  const keys = profile.api.reduce((events,item) => {
    const path = item.path.replace(/\/api\/(order|packing)\/req-[\w-]+/,'/api/$1/<key>');
    const key = item.method+' '+path+' '+item.status;
    const prior = events.get(key) ?? {calls:0,bytes:0};
    prior.calls++;
    prior.bytes += item.bytes;
    events.set(key,prior);
    return events;
  },new Map());
  return Object.fromEntries([...keys].sort((a,b) => a[0].localeCompare(b[0])));
}

function checkTraffic(base, candidate) {
  const before = successfulTraffic(base);
  const after = successfulTraffic(candidate);
  const same = Object.keys(before).length === Object.keys(after).length &&
    Object.entries(before).every(([key,item]) => item.calls === after[key]?.calls &&
      item.bytes === after[key]?.bytes);
  if (!same) throw new Error('拆包版本的真实业务请求与对照不同');
  return after;
}

export function compareProfiles(manifests,profiles) {
  const full = manifests.find(item => item.mode === 'full');
  const split = manifests.find(item => item.mode === 'split');
  if (!full || !split || full.id === split.id) throw new Error('缺少独立的拆包和合包发布');
  const baseFeatures = resolvedFeatures(full);
  const nextFeatures = resolvedFeatures(split);
  for (const feature of ['batches.js','purchase.js']) {
    if (!baseFeatures.has(feature) || nextFeatures.has(feature)) {
      throw new Error('发布图的首屏功能归属错误：'+feature);
    }
  }
  const output = [];
  for (const workload of ['desk','slow-mobile']) {
    const base = profiles.find(profile => profile.mode === 'full' && profile.workload === workload);
    const candidate = profiles.find(profile => profile.mode === 'split' && profile.workload === workload);
    if (!base || !candidate || base.browser !== candidate.browser || base.cards !== candidate.cards) {
      throw new Error('对照组和拆包组缺少相同浏览条件');
    }
    const before = base.metrics;
    const after = candidate.metrics;
    const traffic = checkTraffic(base,candidate);
    if (after.firstViewBytes >= before.firstViewBytes) {
      throw new Error('拆包没有减少实际首屏传输：'+workload);
    }
    output.push({
      workload,traffic,savedBytes:before.firstViewBytes-after.firstViewBytes,
      browseDifference:after.firstViewMs-before.firstViewMs,
      detailDifference:after.detailLatency-before.detailLatency,
      cartDifference:after.quoteReady-before.quoteReady,
      commitDifference:candidate.commitMs-base.commitMs,
      workDifference:after.blocking-before.blocking,
    });
  }
  return output;
}
