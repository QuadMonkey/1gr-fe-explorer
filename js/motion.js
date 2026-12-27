// Running engine: every moving piece posed for one crank angle. No imports, so node can check the maths.
// Geometry is baked in scene units (mm / 100) with model (x, z) on scene (X, Y), so every motion is in the
// scene XY plane. A pose is [a, b, c, d, tx, ty]: x' = a x + c y + tx, y' = b x + d y + ty.
// Angles: theta is total crank degrees (not wrapped); clockwise from the front is a negative turn about +Z.
// The drive belt stays still on purpose: its ribs run lengthwise, so no movement would be visible.

const RAD = Math.PI / 180;
const BANK = { RH: -30, LH: 30 };
const wrap = (i, n) => ((i % n) + n) % n;

// Turn by `angle` radians (anticlockwise) taking point (px, py) to (qx, qy).
function rigid(angle, px, py, qx = px, qy = py) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c, s, -s, c, qx - (c * px - s * py), qy - (s * px + c * py)];
}

export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// Value of a 720 degree table at any crank angle.
function lookup(angles, values, theta) {
  const n = angles.length, f = wrap(theta, 720) / 720 * n, i = Math.floor(f) % n;
  return values[i] + (values[(i + 1) % n] - values[i]) * (f - Math.floor(f));
}

// Where crank pin and piston pin of cylinder c are (scene units).
export function slider(crank, c, theta) {
  const { throw: r, rod, pins, cyl } = crank;
  const bank = BANK[cyl[c][0]] * RAD, a = (pins[c] + theta) * RAD;
  const w = r * Math.cos(a - bank) + Math.sqrt(rod * rod - (r * Math.sin(a - bank)) ** 2);
  return { big: [r * Math.sin(a) / 100, r * Math.cos(a) / 100], small: [w * Math.sin(bank) / 100, w * Math.cos(bank) / 100] };
}

// The chain's true path: tangents and arcs round its wheels, as the model builds it (valvetrain.py chain_path).
// Returns point(f) at fractional pin number f, in scene units. Smoothing the pins instead would stretch the pitch.
export function chainPath({ wheels, pins }) {
  const round = wheels.map(({ centre: [x, y], radius, rotation }) => ({ x, y, r: radius, s: rotation === 'cw' ? -1 : 1 }));
  const next = (i) => round[wrap(i + 1, round.length)];
  const tangents = round.map((w, i) => {
    const v = next(i);
    const a = Math.atan2(v.y - w.y, v.x - w.x) - Math.acos((w.s * w.r - v.s * v.r) / Math.hypot(v.x - w.x, v.y - w.y));
    return [w, v].map((o) => [o.x + Math.cos(a) * o.s * o.r, o.y + Math.sin(a) * o.s * o.r]);
  });
  const segments = [];
  let total = 0;
  const add = (length, at) => { segments.push({ from: total, length, at }); total += length; };
  round.forEach((_, i) => {
    const w = next(i), [p, q] = tangents[i], out = tangents[wrap(i + 1, round.length)][0];
    add(Math.hypot(q[0] - p[0], q[1] - p[1]), (t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    const a0 = Math.atan2(q[1] - w.y, q[0] - w.x);
    const sweep = wrap(w.s * (Math.atan2(out[1] - w.y, out[0] - w.x) - a0), 2 * Math.PI);
    add(sweep * w.r, (t) => [w.x + w.r * Math.cos(a0 + w.s * sweep * t), w.y + w.r * Math.sin(a0 + w.s * sweep * t)]);
  });
  return (f) => {
    const d = wrap(f / pins.length, 1) * total;
    const g = segments.findLast((segment) => segment.from <= d);
    return g.at((d - g.from) / g.length).map((v) => v / 100);
  };
}

// Pose of every link: link i joins pin i to pin i + 1 and has moved `theta / 360 * links_per_crank_rev` pins on.
export function chainPoses(chain, theta, point = chainPath(chain)) {
  const travel = theta / 360 * chain.links_per_crank_rev;
  return chain.pins.map((_, i) => {
    const a = point(i), b = point(i + 1), c = point(i + travel), d = point(i + 1 + travel);
    return rigid(Math.atan2(d[1] - c[1], d[0] - c[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]),
      (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (c[0] + d[0]) / 2, (c[1] + d[1]) / 2);
  });
}

export function chainsOf(motion) {
  const out = [];
  if (motion.timing_chain_primary) out.push(['timing_chain_primary', motion.timing_chain_primary]);
  for (const chain of Object.values(motion.timing_chains_secondary || {})) out.push(['timing_chains_secondary', chain]);
  return out;
}

// Everything that moves rigidly (or squashes): { id, key, at(theta) } for the piece node `id__key`,
// and { id, center, angle(theta) } for a component that turns as a whole.
export function posesOf(motion) {
  const pieces = [], whole = [];
  const piece = (id, key, at) => pieces.push({ id, key, at });
  const spin = (id, key, [x, y], ratio) => piece(id, key, (t) => rigid(-t * ratio * RAD, x / 100, y / 100));
  const { crankshaft: crank, camshafts, vvt, valves, rockers, belt = {}, crank_sprocket_oil_pump: pump } = motion;

  for (const id of ['crankshaft', 'flexplate', 'crank_pulley']) whole.push({ id, center: [0, 0], angle: (t) => -t * RAD });
  for (const c of Object.keys(crank.cyl)) {
    const rest = slider(crank, c, 0);
    piece('pistons', c, (t) => {
      const { small } = slider(crank, c, t);
      return [1, 0, 0, 1, small[0] - rest.small[0], small[1] - rest.small[1]];
    });
    const lean = (p) => Math.atan2(p.small[1] - p.big[1], p.small[0] - p.big[0]);
    piece('connecting_rods', c, (t) => {
      const now = slider(crank, c, t);
      return rigid(lean(now) - lean(rest), ...rest.big, ...now.big);
    });
  }

  for (const [prefix, table] of [['camshafts', camshafts], ['vvt', vvt]]) {
    for (const [name, v] of Object.entries(table || {})) {
      if (!v.axis) continue;
      const [side, kind] = name.split('_');
      spin(`${prefix}_${kind}`, side, v.axis, 0.5);
    }
  }

  for (const [key, v] of Object.entries(valves || {})) {
    if (!v.lift) continue;
    const id = `valves_${v.kind}`, name = key.slice(1);
    const ax = v.axis[0], ay = v.axis[2], rest = v.lift[0];
    const open = (t) => lookup(valves.angles, v.lift, t);
    piece(id, name, (t) => {
      const d = (rest - open(t)) / 100;
      return [1, 0, 0, 1, ax * d, ay * d];
    });
    // The spring keeps its seat end and follows the retainer: scale along the valve axis about the seat.
    const sx = (v.point[0] + ax * v.spring_seat) / 100, sy = (v.point[2] + ay * v.spring_seat) / 100;
    const span = v.spring_top - v.spring_seat;
    piece(id, `${name}s`, (t) => {
      const k = (span - open(t)) / (span - rest) - 1;
      const a = 1 + k * ax * ax, b = k * ax * ay, d = 1 + k * ay * ay;
      return [a, b, b, d, sx - a * sx - b * sy, sy - b * sx - d * sy];
    });
  }

  for (const [key, v] of Object.entries(rockers || {})) {
    if (!v.angle) continue;
    // right-hand about model +-Y is left-hand about scene +Z
    piece('rocker_arms', key, (t) => rigid(-v.axis[1] * (lookup(rockers.angles, v.angle, t) - v.angle[0]) * RAD, v.pivot[0] / 100, v.pivot[2] / 100));
  }

  if (pump) {
    spin('crank_sprocket_oil_pump', 'crank', pump.crank_axis, 1);
    spin('crank_sprocket_oil_pump', 'outer', pump.outer_axis, pump.outer_ratio);
  }

  const { chain_tensioners_guides: idler } = motion;
  if (idler) spin('chain_tensioners_guides', 'idle', idler.idle_axis, idler.ratio);

  // belt: name -> [x, z, radius, +1 ribbed side (turns with the crank) | -1 back side (turns against it)]
  for (const [name, [x, y, radius, sense]] of Object.entries(belt)) {
    if (name === 'crank_pulley') continue;
    const ratio = sense * belt.crank_pulley[2] / radius;
    const [id, key] = name.split('__');
    spin(id, key || 'spin', [x, y], ratio);
    if (id === 'water_pump') for (const fan of ['cooling_fan', 'fan_clutch']) whole.push({ id: fan, center: [x / 100, y / 100], angle: (t) => -t * ratio * RAD });
  }
  return { pieces, whole };
}

// Which link each chain vertex belongs to. The chain is one mesh of separate shells (plates, rollers, pin
// heads): weld each shell, then place it by where its middle is.
function linkShells(geometries, links) {
  const { position } = geometries[0].attributes;
  const p = position.array;
  const parent = Int32Array.from({ length: position.count }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const join = (a, b) => { parent[find(a)] = find(b); };
  const seen = new Map(), used = new Set();
  for (const { index } of geometries) {
    for (let i = 0; i < index.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = index.getX(i + k);
        used.add(v);
        join(v, index.getX(i));
        const at = `${Math.round(p[v * 3] * 1e4)},${Math.round(p[v * 3 + 1] * 1e4)},${Math.round(p[v * 3 + 2] * 1e4)}`;
        if (seen.has(at)) join(v, seen.get(at)); else seen.set(at, v);
      }
    }
  }
  const shells = new Map();
  for (const v of used) {
    const root = find(v);
    if (!shells.has(root)) shells.set(root, { verts: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    const shell = shells.get(root);
    shell.verts.push(v);
    for (let k = 0; k < 3; k++) { shell.min[k] = Math.min(shell.min[k], p[v * 3 + k]); shell.max[k] = Math.max(shell.max[k], p[v * 3 + k]); }
  }
  const owner = new Int16Array(position.count).fill(-1);
  const near = (points, x, y) => {
    let best = 0, d = Infinity;
    points.forEach(([px, py], i) => { const e = (px - x) ** 2 + (py - y) ** 2; if (e < d) { d = e; best = i; } });
    return [best, d];
  };
  const mids = links.map((l) => l.mid), pins = links.map((l) => l.pin);
  for (const { verts, min, max } of shells.values()) {
    const [x, y, z] = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
    const [pin, d] = near(pins, x, y);
    let link;
    if (d < 0.015 ** 2) { // round a pin: rollers belong to the inner (even) link, long pin heads to the outer (odd) one
      const { first, count, index } = links[pin];
      const outer = (max[2] - min[2]) / 2 > 0.03;
      link = (index % 2 === 1) === outer ? pin : first + wrap(index - 1, count);
    } else link = near(mids, x, y)[0];
    for (const v of verts) owner[v] = link;
  }
  return owner;
}

export function createMotion(motion, parts) {
  const byId = new Map(parts.map((p) => [p.data.id, p]));
  const { pieces, whole } = posesOf(motion);
  const movers = [];

  for (const { id, key, at } of pieces) {
    byId.get(id)?.node.traverse((node) => {
      if (node.name !== `${id}__${key}`) return;
      node.updateMatrix();
      const base = node.matrix.clone();
      node.matrixAutoUpdate = false;
      movers.push((theta) => {
        const [a, b, c, d, x, y] = at(theta);
        node.matrix.set(a, c, 0, x, b, d, 0, y, 0, 0, 1, 0, 0, 0, 0, 1).multiply(base);
        node.matrixWorldNeedsUpdate = true;
      });
    });
  }
  for (const { id, center, angle } of whole) {
    const node = byId.get(id)?.node;
    if (!node) continue;
    node.pivot = node.position.clone().set(center[0], center[1], 0); // leaves node.position to the explode code
    movers.push((theta) => { node.rotation.z = angle(theta); });
  }

  // chains: rewrite the link vertices in place (the two banks of a mirrored chain share them)
  const chains = chainsOf(motion);
  for (const id of new Set(chains.map(([name]) => name))) {
    const part = byId.get(id);
    if (!part) continue;
    const own = chains.filter(([name]) => name === id).map(([, chain]) => chain);
    const links = [];
    const paths = own.map(chainPath);
    own.forEach((chain, n) => {
      const first = links.length, count = chain.pins.length;
      for (let i = 0; i < count; i++) {
        const a = paths[n](i), b = paths[n](i + 1);
        links.push({ first, count, index: i, pin: a, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
      }
    });
    const shared = new Map(); // position attribute -> geometries using it
    for (const { geometry } of part.meshes) {
      const list = shared.get(geometry.attributes.position);
      if (list) list.push(geometry); else shared.set(geometry.attributes.position, [geometry]);
    }
    const meshes = [...shared.values()].map((geometries) => {
      const { position, normal } = geometries[0].attributes;
      return { position, normal, owner: linkShells(geometries, links), p0: position.array.slice(), n0: normal.array.slice() };
    });
    movers.push((theta) => {
      const poses = own.flatMap((chain, n) => chainPoses(chain, theta, paths[n]));
      for (const { position, normal, owner, p0, n0 } of meshes) {
        const p = position.array, n = normal.array;
        for (let v = 0, i = 0; v < owner.length; v++, i += 3) {
          const m = poses[owner[v]];
          if (!m) continue;
          p[i] = m[0] * p0[i] + m[2] * p0[i + 1] + m[4];
          p[i + 1] = m[1] * p0[i] + m[3] * p0[i + 1] + m[5];
          n[i] = m[0] * n0[i] + m[2] * n0[i + 1];
          n[i + 1] = m[1] * n0[i] + m[3] * n0[i + 1];
        }
        position.needsUpdate = normal.needsUpdate = true;
      }
    });
  }

  return { set(theta) { for (const move of movers) move(theta); } };
}
