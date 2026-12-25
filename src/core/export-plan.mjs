// Reserve original paths before allocating converted paths. No skipped original
// may disappear when a converted file has the same output name.
export function planExport(items, keepOthers = true) {
  const eligible = items.filter(it => it.kind === 'image' || keepOthers);
  if (eligible.some(it => it.decision === 'review')) throw new Error('还有图片待确认，请先审查或保留原图');
  const accepted = it => it.kind === 'image' && it.decision === 'accept' && it.blob && !it.qualityRejected && it.status !== 'error';
  // Every original name is reserved, including images that are also converted.
  const used = new Set(eligible.map(it => it.path));
  return eligible.map(it => {
    if (!accepted(it)) return {name: it.path, blob: it.file};
    const ext = it.outputExt || 'webp';
    if (it.path.split('.').pop().toLowerCase() === ext) return {name:it.path,blob:it.blob};
    const base = it.path.replace(/\.[^./\\]+$/, '');
    let name = base + '.' + ext, suffix = 1;
    while (used.has(name)) name = base + '-' + suffix++ + '.' + ext;
    used.add(name);
    return {name, blob: it.blob};
  });
}
