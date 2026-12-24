// Leader-line labels in two columns outside the model, driven by the id image (so covered parts drop out).
const SVG = 'http://www.w3.org/2000/svg';
const MAX = 18;
const GAP = 32;

export function createLabels(layer, svg, parts, onSelect) {
  const nodes = new Map();

  function node(part) {
    let n = nodes.get(part);
    if (!n) {
      const button = document.createElement('button');
      button.className = 'component-label';
      button.textContent = part.data.name;
      button.addEventListener('click', () => onSelect(part.data.id));
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('class', 'leader-path');
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('class', 'leader-dot');
      dot.setAttribute('r', '2.5');
      nodes.set(part, n = { button, path, dot });
    }
    if (!n.button.isConnected) {
      layer.append(n.button);
      svg.append(n.path, n.dot);
    }
    return n;
  }

  const remove = (n) => { n.button.remove(); n.path.remove(); n.dot.remove(); };

  // area: the free screen rectangle {left, right, top, bottom} in CSS pixels.
  function update(map, width, height, area, selected) {
    if (!map) return nodes.forEach(remove);
    const { w, h, data } = map;
    const sum = parts.map(() => ({ n: 0, x: 0, y: 0 }));
    let minX = w, maxX = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const id = data[(y * w + x) * 4];
        if (!id) continue;
        const s = sum[id - 1];
        s.n++; s.x += x; s.y += y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    const chosen = parts.map((part, i) => ({ part, i, ...sum[i] }))
      .filter((c) => c.part.data.major && c.n >= 25)
      .sort((a, b) => b.n - a.n)
      .slice(0, Math.min(MAX, 2 * Math.floor((area.bottom - area.top) / GAP)));
    // Anchor on a pixel that really belongs to the part: the one nearest its centroid.
    for (const c of chosen) {
      const cx = c.x / c.n, cy = c.y / c.n;
      let best = Infinity, at = 0;
      for (let p = 0; p < w * h; p++) {
        if (data[p * 4] !== c.i + 1) continue;
        const x = p % w, y = (p / w) | 0, d = (x - cx) ** 2 + (y - cy) ** 2;
        if (d < best) { best = d; at = p; }
      }
      c.px = ((at % w) + 0.5) / w * width;
      c.py = (1 - (((at / w) | 0) + 0.5) / h) * height;
    }
    chosen.sort((a, b) => a.px - b.px);
    const half = Math.ceil(chosen.length / 2);
    const sides = [chosen.slice(0, half), chosen.slice(half)];
    const used = new Set();
    // Two leaders on one side cross: swapping their slots shortens both, so this settles.
    const cross = (a, b, c, d) => (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    const crosses = (p, q, r, s) => cross(p, q, p, r) * cross(p, q, p, s) < 0 && cross(r, s, r, p) * cross(r, s, r, q) < 0;
    sides.forEach((list, side) => {
      list.sort((a, b) => a.py - b.py);
      let y = area.top;
      for (const c of list) { c.ly = y = Math.max(y, c.py - 14); y += GAP; }
      let limit = area.bottom - GAP;
      for (let i = list.length - 1; i >= 0; i--) { list[i].ly = Math.min(list[i].ly, limit); limit = list[i].ly - GAP; }
      const column = side === 0 ? Math.max(area.left, minX / w * width - 18) + 14 : Math.min(area.right, (maxX + 1) / w * width + 18) - 14;
      for (let pass = 0, swapped = true; swapped && pass < 20; pass++) {
        swapped = false;
        for (const a of list) for (const b of list) {
          if (a.ly >= b.ly || !crosses([column, a.ly + 27], [a.px, a.py], [column, b.ly + 27], [b.px, b.py])) continue;
          [a.ly, b.ly] = [b.ly, a.ly];
          swapped = true;
        }
      }
      for (const c of list) {
        const n = node(c.part);
        used.add(c.part);
        n.button.classList.toggle('left', side === 0);
        n.button.classList.toggle('is-selected', c.part === selected);
        const bw = n.button.offsetWidth, bh = n.button.offsetHeight;
        const bx = side === 0
          ? Math.max(area.left, minX / w * width - 18 - bw)
          : Math.min(area.right - bw, (maxX + 1) / w * width + 18);
        n.button.style.transform = `translate(${Math.round(bx)}px, ${Math.round(c.ly)}px)`;
        const edge = side === 0 ? bx + bw : bx;
        const elbow = edge + (side === 0 ? 14 : -14);
        n.path.setAttribute('d', `M${edge} ${c.ly + bh}L${elbow} ${c.ly + bh}L${c.px} ${c.py}`);
        n.dot.setAttribute('cx', c.px);
        n.dot.setAttribute('cy', c.py);
      }
    });
    nodes.forEach((n, part) => { if (!used.has(part)) remove(n); });
  }

  return { update };
}
