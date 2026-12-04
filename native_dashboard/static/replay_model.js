/* Recorded data clock adapter. Analysis local-time columns remain untouched. */
export function decodeReplayTable(buffer) {
  const length = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  const body = 4 + length + (header.bodyPadding || 0), data = {};
  const types = {
    '<f4': Float32Array, '=f4': Float32Array, '<f8': Float64Array, '=f8': Float64Array,
    '<u4': Uint32Array, '=u4': Uint32Array, '<i4': Int32Array, '=i4': Int32Array,
    '<u2': Uint16Array, '=u2': Uint16Array, '<i2': Int16Array, '=i2': Int16Array,
    '|u1': Uint8Array, '|b1': Uint8Array, '|i1': Int8Array,
  };
  for (const [name, d] of Object.entries(header.arrays)) {
    if (!types[d.dtype]) throw new Error(`Unsupported recorded column ${d.dtype}`);
    data[name] = new types[d.dtype](buffer, body + d.offset, d.length);
  }
  return {header, data};
}

export function buildReplayProduct(header, data, originTicks, budget = 240000) {
  if (!data.replayTime || !header.replayTimeline?.originTicks) throw new Error('This compiled dataset has no global recorded clock; update the viewer.');
  const shift = Number(BigInt(header.replayTimeline.originTicks) - BigInt(originTicks)) / 1e7;
  const rows = data.x.length, stride = Math.max(1, Math.ceil(rows / Math.max(1, budget)));
  const linkA = [], linkB = [], tracks = new Map();
  let previous = -1, retainedPoints = 0;
  let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
  const hasY = Boolean(data.y);
  for (let row = 0; row < rows; row++) {
    const seg = data.segment[row], t = Number(data.replayTime[row]) + shift;
    const scene = String(header.categories.scene?.[data.segmentScene[seg]] || '').toLowerCase();
    const file = String(header.categories.file?.[data.segmentFile[seg]] || '').toLowerCase();
    if (scene === 'controlscene' || scene === 'replayscene' || /_(controlscene|replayscene)_/.test(file) || !Number.isFinite(t) || t < 0 || !Number.isFinite(data.x[row]) || !Number.isFinite(data.z[row])) { previous = -1; continue; }
    const first = row === 0 || data.segment[row - 1] !== seg;
    const last = row === rows - 1 || data.segment[row + 1] !== seg;
    if (!first && !last && row % stride) continue;
    const animal = data.segmentAnimal[seg], name = header.categories.animal?.[animal] || String(animal);
    const yVal = hasY && Number.isFinite(data.y[row]) ? data.y[row] : 0;
    const point = {t, x: data.x[row], z: data.z[row], y: yVal, yaw: data.orientation?.[row] || 0, seg, color: animal % 16, name};
    let track = tracks.get(animal);
    if (!track) { track = []; tracks.set(animal, track); }
    track.push(point);
    retainedPoints += 1;
    if (point.x < xmin) xmin = point.x;
    if (point.x > xmax) xmax = point.x;
    if (point.z < zmin) zmin = point.z;
    if (point.z > zmax) zmax = point.z;
    if (previous >= 0 && data.segment[previous] === seg && data.replayTime[previous] <= data.replayTime[row]) {
      linkA.push(previous);
      linkB.push(row);
    }
    previous = row;
  }
  for (const track of tracks.values()) track.sort((a, b) => a.t - b.t);
  const n = linkA.length;
  const vertices = new Float32Array(n * 4), times = new Float32Array(n * 2), panels = new Uint16Array(n * 2);
  const colors = new Uint8Array(n * 2), animals = new Uint16Array(n * 2), segments = new Uint32Array(n * 2), samples = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = linkA[i], b = linkB[i], seg = data.segment[a], animal = data.segmentAnimal[seg];
    const vBase = i * 4, pBase = i * 2, color = animal % 16;
    vertices[vBase] = data.x[a];
    vertices[vBase + 1] = data.z[a];
    vertices[vBase + 2] = data.x[b];
    vertices[vBase + 3] = data.z[b];
    times[pBase] = Number(data.replayTime[a]) + shift;
    times[pBase + 1] = Number(data.replayTime[b]) + shift;
    colors[pBase] = color; colors[pBase + 1] = color;
    animals[pBase] = animal; animals[pBase + 1] = animal;
    segments[pBase] = seg; segments[pBase + 1] = seg;
  }
  const product = {
    vertices, times, panels, colors, animals, segments, samples, links: n,
    segmentCount: data.segmentTrial.length, segmentLabels: header.segmentIds,
    panelCount: 1, panelNames: ['Recorded trajectories'], animalNames: header.categories.animal, columns: 1,
    bounds: Number.isFinite(xmin) ? {xmin, xmax, zmin, zmax} : {xmin: -1, xmax: 1, zmin: -1, zmax: 1},
    rois: [], currentPoses: [],
  };
  return {product, tracks, retainedPoints};
}

export function replayCursors(tracks, seconds) {
  const poses = [];
  for (const points of tracks.values()) {
    if (!points.length || seconds < points[0].t || seconds > points.at(-1).t) continue;
    let lo = 0, hi = points.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (points[mid].t <= seconds) lo = mid; else hi = mid - 1; }
    const a = points[lo], b = points[lo + 1]; let f = 0;
    if (b && b.seg === a.seg && b.t > a.t) f = Math.max(0, Math.min(1, (seconds - a.t) / (b.t - a.t)));
    const delta = b ? ((b.yaw - a.yaw + 540) % 360) - 180 : 0;
    poses.push({
      ...a, panel: 0,
      x: b ? a.x + (b.x - a.x) * f : a.x,
      z: b ? a.z + (b.z - a.z) * f : a.z,
      y: b ? (a.y || 0) + ((b.y || 0) - (a.y || 0)) * f : (a.y || 0),
      yaw: a.yaw + delta * f,
      stale: seconds - a.t > 1 && f === 0,
    });
  }
  return poses;
}
