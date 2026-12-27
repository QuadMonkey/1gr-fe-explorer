// Loading, component state, camera, interaction and the on-demand render loop.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TrackballOrbitControls } from './TrackballOrbitControls.js';
import { createStage, createMaterial } from './scene.js';
import { createPicker } from './picking.js';
import { createLabels } from './labels.js';
import { createDirectory, createInfoPanel } from './ui.js';
import { createMotion } from './motion.js';
import { createSound, startSpeed, START_TIME } from './sound.js';

const $ = (id) => document.getElementById(id);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const api = window.__explorer = { ready: false };

const VIEWS = {
  'three-quarter': [[0.68, 0.45, 0.78], [0, 1, 0]],
  front: [[0, 0, 1], [0, 1, 0]],
  rear: [[0, 0, -1], [0, 1, 0]],
  left: [[1, 0, 0], [0, 1, 0]],
  right: [[-1, 0, 0], [0, 1, 0]],
  top: [[0, 1, 0], [0, 0, -1]],
  bottom: [[0, -1, 0], [0, 0, 1]],
};
const LAYERS = {
  complete: () => [false, false],
  'without-cover': (d) => [d.id === 'engine_cover', false],
  bare: (d) => [['accessories', 'intake', 'fuel', 'electrical'].includes(d.category)
    || ['coolant_hoses', 'ps_pipes', 'cooling_fan', 'fan_clutch', 'engine_cover'].includes(d.id), false],
  // these sit round the cylinders and would hide the pistons
  internals: (d) => [d.layer === 'external' || ['water_jacket_spacer', 'head_gaskets', 'knock_sensors'].includes(d.id), false],
};

// Exploded travel of one part for global amount t: nothing before `stage`, then smoothstep.
function travel(t, stage) {
  const k = THREE.MathUtils.clamp((t - stage) / Math.max(1e-3, 1 - stage), 0, 1);
  return k * k * (3 - 2 * k);
}
console.assert(travel(0.5, 0.6) === 0 && travel(1, 0.6) === 1 && travel(1, 1) === 0 && travel(0.5, 0) === 0.5, 'explode remap');

// Outermost vertex in 26 directions: a few points that bound a part far tighter than its box.
const DIRECTIONS = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) DIRECTIONS.push(new THREE.Vector3(x, y, z).normalize());
function hull(meshes) {
  const best = DIRECTIONS.map(() => -Infinity);
  const points = DIRECTIONS.map(() => new THREE.Vector3());
  const v = new THREE.Vector3();
  for (const mesh of meshes) {
    const { index, attributes: { position } } = mesh.geometry;
    for (let i = 0; i < (index ? index.count : position.count); i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      for (let k = 0; k < 26; k++) {
        const d = v.dot(DIRECTIONS[k]);
        if (d > best[k]) { best[k] = d; points[k].copy(v); }
      }
    }
  }
  return points;
}

// Split a mesh by the side of x = 0 each triangle sits on; the halves share the vertex data.
function splitByBank(mesh) {
  const { index, attributes } = mesh.geometry;
  const sides = [[], []];
  const v = new THREE.Vector3();
  const count = index ? index.count : attributes.position.count;
  const at = (i) => (index ? index.getX(i) : i);
  for (let i = 0; i < count; i += 3) {
    let x = 0;
    for (let k = 0; k < 3; k++) x += v.fromBufferAttribute(attributes.position, at(i + k)).applyMatrix4(mesh.matrixWorld).x;
    sides[x >= 0 ? 0 : 1].push(at(i), at(i + 1), at(i + 2));
  }
  return sides.map((list) => {
    if (!list.length) return null;
    const geometry = new THREE.BufferGeometry();
    for (const name in attributes) geometry.setAttribute(name, attributes[name]);
    geometry.setIndex(list);
    geometry.computeBoundingSphere();
    const half = new THREE.Mesh(geometry, mesh.material);
    half.position.copy(mesh.position);
    half.quaternion.copy(mesh.quaternion);
    half.scale.copy(mesh.scale);
    return half;
  });
}

function fail(message, help) {
  $('loading-screen').hidden = true;
  $('error-screen').hidden = false;
  $('error-message').textContent = message;
  $('error-help').textContent = help;
}
$('error-retry').addEventListener('click', () => location.reload());

function progress(fraction, message) {
  const percent = Math.round(fraction * 100);
  $('loading-progress').style.width = `${percent}%`;
  $('loading-percent').textContent = `${percent}%`;
  $('loading-progress').parentElement.setAttribute('aria-valuenow', String(percent));
  if (message) $('loading-message').textContent = message;
}

async function request(url) {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw Object.assign(new Error(`${url} returned HTTP ${response.status}`), { status: response.status });
  return response;
}

async function download(url, onFraction) {
  const response = await request(url);
  const total = Number(response.headers.get('Content-Length'));
  if (!total || !response.body) return response.arrayBuffer();
  const chunks = [];
  let loaded = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onFraction(Math.min(1, loaded / total));
  }
  return new Blob(chunks).arrayBuffer();
}

async function start() {
  let stage;
  try {
    stage = createStage($('viewport'));
  } catch (error) {
    console.warn(error);
    return fail('This browser could not start WebGL 2, which the 3D view needs.',
      'Update the browser, turn hardware acceleration on in its settings, then try again.');
  }

  let data, gltf;
  try {
    progress(0.02, 'Reading component data');
    data = await (await request('assets/components.json')).json();
    if (!Array.isArray(data.components) || !Array.isArray(data.categories)) throw new Error('components.json has no components or categories list');
    progress(0.05, 'Loading engine geometry');
    const buffer = await download('assets/engine.glb', (f) => progress(0.05 + f * 0.85));
    progress(0.92, 'Preparing materials');
    gltf = await new GLTFLoader().parseAsync(buffer, 'assets/');
  } catch (error) {
    console.warn(error);
    return fail(error.status === 404 ? 'A model file is missing.' : 'The model files could not be read.',
      `${error.message}. The app needs app/assets/engine.glb and app/assets/components.json. Build the model (model/build.py with --glb app/assets/engine.glb), then try again.`);
  }
  // Optional: without it the model is the same, only still.
  let motion = null;
  try { motion = await (await request('assets/motion.json')).json(); } catch (error) { console.warn(error); }
  run(stage, data, gltf, motion);
}

function run(stage, data, gltf, motionData) {
  const { renderer, scene, camera, composer, outline } = stage;
  const canvas = renderer.domElement;
  const root = gltf.scene;
  scene.add(root);
  root.updateMatrixWorld(true);

  // ---- parts: one per components.json entry that has a matching top-level node
  const nodes = new Map(root.children.map((n) => [n.name, n]));
  const parts = [];
  for (const d of data.components) {
    let node = nodes.get(d.id);
    if (!node) { console.warn(`No geometry for component ${d.id}`); continue; }
    nodes.delete(d.id);
    const materials = new Map();
    const meshes = [];
    // A part on both banks travels as two mirrored groups but stays one component.
    let groups = [node];
    if (d.mirror) {
      // Moving pieces (`id__key`) keep their own node: whole into its bank, halved only if it straddles.
      const pieces = node.children.filter((c) => c.name.startsWith(`${d.id}__`));
      const units = (pieces.length ? pieces : [node]).map((unit) => {
        const originals = [];
        unit.traverse((mesh) => { if (mesh.isMesh) originals.push(mesh); });
        return { unit, originals, box: new THREE.Box3().setFromObject(unit) };
      });
      groups = [new THREE.Group(), new THREE.Group()];
      for (const { unit, originals, box } of units) {
        if (pieces.length && (box.min.x >= 0 || box.max.x <= 0)) { groups[box.min.x >= 0 ? 0 : 1].add(unit); continue; }
        const holders = groups.map((group) => {
          if (!pieces.length) return group;
          const holder = new THREE.Group();
          holder.name = unit.name;
          return holder;
        });
        for (const mesh of originals) {
          splitByBank(mesh).forEach((half, side) => { if (half) holders[side].add(half); });
        }
        if (pieces.length) holders.forEach((holder, side) => { if (holder.children.length) groups[side].add(holder); });
      }
      node.clear();
      // a single-mesh node is itself the mesh, which cannot be emptied
      if (node.isMesh) {
        const holder = new THREE.Group();
        holder.name = node.name;
        holder.position.copy(node.position);
        for (const g of groups) for (const half of g.children) half.position.set(0, 0, 0);
        root.remove(node);
        root.add(holder);
        node = holder;
      }
      node.add(...groups);
      node.updateMatrixWorld(true);
    }
    node.traverse((mesh) => {
      if (!mesh.isMesh) return;
      const name = mesh.material.name;
      if (!materials.has(name)) materials.set(name, createMaterial(name));
      mesh.material = mesh.userData.material = materials.get(name);
      mesh.castShadow = mesh.receiveShadow = true;
      meshes.push(mesh);
    });
    parts.push({
      data: d, node, meshes, materials: [...materials.values()],
      home: node.position.clone(),
      // one piece per travelling group: its bounding points and its full-explode vector
      pieces: groups.map((group, side) => {
        const own = [];
        group.traverse((mesh) => { if (mesh.isMesh) own.push(mesh); });
        const travels = new THREE.Vector3(...(d.explode || [0, 0, 0]));
        if (side) travels.x = -travels.x;
        const points = hull(own);
        return { group, travels, hull: points, box: new THREE.Box3().setFromPoints(points) };
      }),
      shown: true, ghosted: false,
    });
  }
  if (!parts.length) return fail('The model does not match the component data.', 'No top-level node name in engine.glb equals a component id in components.json.');
  for (const [name, node] of nodes) { console.warn(`No component data for node ${name}`); node.visible = false; }
  const byId = new Map(parts.map((p) => [p.data.id, p]));

  let motion = null, running = false, crank = 0, rpm = 700, chosenRpm = 700, sinceStart = 0;
  const sound = motionData && createSound(request('assets/engine.wav').then((r) => r.arrayBuffer()));
  const soundFailed = (error) => console.warn('No engine sound:', error);
  try {
    if (motionData) motion = createMotion(motionData, parts);
    motion?.set(0);
  } catch (error) {
    console.warn(error);
    motion = null;
  }

  const picker = createPicker(renderer, scene, camera, parts);
  const hidden = new Set();
  const ghost = new Set();
  let autoGhost = new Set();
  let isolated = null, selected = null, hovered = null;
  let layer = 'complete';
  let explode = 0, explodeTarget = 0;
  let labelsOn = false, labelsDirty = false, labelsAt = 0;
  let shadowDirty = true;
  let reach = 0, yaw = null;
  let reghost = false;
  let width = 1, height = 1;
  let shape = 1.15; // width / height of the model as last framed
  const offset = { x: 0, y: 0 }; // screen shift of the view centre, into the uncovered area
  let pointer = null;

  // ---- bounds
  const boundsBox = new THREE.Box3();
  const partBox = new THREE.Box3();
  const move = new THREE.Vector3();
  const pieceBox = new THREE.Box3();
  function partBounds(part, t, out) {
    const k = travel(t, part.data.stage || 0);
    out.makeEmpty();
    for (const piece of part.pieces) out.union(pieceBox.copy(piece.box).translate(move.copy(piece.travels).multiplyScalar(k)));
    return out;
  }
  function sphereAt(t) {
    boundsBox.makeEmpty();
    for (const part of parts) boundsBox.union(partBounds(part, t, partBox));
    return boundsBox.getBoundingSphere(new THREE.Sphere());
  }
  const home = sphereAt(0);
  // Screen space each side of the free viewing area is covered by interface.
  function insets() {
    if (width <= 760) return { left: 0, right: 0, top: 70, bottom: 130 };
    const dir = $('directory'), panel = $('info-panel');
    return {
      left: dir.classList.contains('is-collapsed') ? 0 : dir.offsetWidth + 24,
      right: panel.classList.contains('is-open') ? panel.offsetWidth + 24 : 0,
      top: 24, bottom: 84,
    };
  }
  function freeTan(fill = 0.8) {
    const i = insets(), tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / height;
    // Side panels are left out here: the lens zoom in tick() makes room for them.
    return { x: tan * width * fill, y: tan * Math.max(200, height - i.top - i.bottom) * fill };
  }
  const fitDistance = (radius) => {
    const t = freeTan(1);
    return radius / Math.sin(Math.atan(Math.min(t.x, t.y)));
  };

  // Target and distance that centre the visible parts, seen along `direction`, in the free area.
  function framing(direction, up, t) {
    const d = direction.clone().normalize();
    const r = new THREE.Vector3().crossVectors(up, d).normalize();
    const u = new THREE.Vector3().crossVectors(d, r);
    const points = [];
    for (const part of parts) {
      if (!part.shown) continue;
      const k = travel(t, part.data.stage || 0);
      for (const piece of part.pieces) for (const p of piece.hull) points.push(p.clone().addScaledVector(piece.travels, k));
    }
    if (!points.length) return { center: home.center.clone(), distance: fitDistance(home.radius), aspect: 1 };
    const center = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    const limit = freeTan();
    const p = new THREE.Vector3();
    let distance = 0, aspect = 1;
    for (let pass = 0; pass < 4; pass++) {
      distance = 0;
      for (const point of points) {
        p.subVectors(point, center);
        distance = Math.max(distance, p.dot(d) + Math.abs(p.dot(r)) / limit.x, p.dot(d) + Math.abs(p.dot(u)) / limit.y);
      }
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const point of points) {
        p.subVectors(point, center);
        const depth = distance - p.dot(d), x = p.dot(r) / depth, y = p.dot(u) / depth;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      center.addScaledVector(r, (x0 + x1) / 2 * distance).addScaledVector(u, (y0 + y1) / 2 * distance);
      aspect = (x1 - x0) / (y1 - y0);
    }
    return { center, distance, aspect };
  }

  // Fit the camera to where the model will end up. Every change to what is shown while
  // exploded goes through here; the last call wins.
  function frameModel(direction, up, duration) {
    const frame = framing(direction, up, explodeTarget);
    shape = frame.aspect;
    controls.moveTo(direction.clone().normalize().multiplyScalar(frame.distance).add(frame.center), frame.center, up, duration);
  }
  function refit(duration = 600) {
    const { direction, up } = controls.heading;
    frameModel(direction, up, duration);
  }

  // ---- render loop: frames only happen when something asks for one
  let frame = 0, last = 0, fast = false, settle = 0, frames = 0;
  function requestRender() {
    if (!frame) frame = requestAnimationFrame(tick);
  }
  const controls = new TrackballOrbitControls(camera, canvas, requestRender, reduced);
  controls.maxDistance = home.radius * 40;
  controls.minDistance = home.radius * 0.12;

  function applyExplode() {
    for (const part of parts) {
      const k = travel(explode, part.data.stage || 0);
      if (!part.data.mirror) {
        part.node.position.copy(part.home).addScaledVector(part.pieces[0].travels, k);
        continue;
      }
      // y and z move the whole node; only x differs between the banks
      const { y, z } = part.pieces[0].travels;
      part.node.position.set(part.home.x, part.home.y + y * k, part.home.z + z * k);
      for (const piece of part.pieces) piece.group.position.x = piece.travels.x * k;
    }
    shadowDirty = labelsDirty = true;
  }

  function stepExplode(dt) {
    if (explode === explodeTarget) return false;
    explode = reduced ? explodeTarget : explode + (explodeTarget - explode) * (1 - Math.exp(-dt * 7));
    if (Math.abs(explode - explodeTarget) < 0.002) explode = explodeTarget;
    applyExplode();
    reghost = true;
    const sphere = sphereAt(explode);
    reach = sphere.radius;
    stage.fitShadow(sphere.center, sphere.radius * 1.05);
    return true;
  }

  function labelArea() {
    const dir = $('directory'), info = $('info-panel');
    return {
      left: dir.classList.contains('is-collapsed') ? 16 : dir.offsetLeft + dir.offsetWidth + 12,
      right: info.classList.contains('is-open') ? info.offsetLeft - 12 : width - 16,
      top: 80, bottom: height - 90,
    };
  }

  function tick(now) {
    frame = 0;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;
    let busy = controls.update(now) || controls.moving;
    if (stepExplode(dt)) busy = true;
    if (running) {
      sinceStart += dt;
      rpm = Math.abs(chosenRpm - rpm) < 1 ? chosenRpm : rpm + (chosenRpm - rpm) * (1 - Math.exp(-dt * 6));
      const speed = startSpeed(sinceStart, rpm), before = crank;
      crank += dt * speed * 6;
      sound.frame(speed, sinceStart < START_TIME && sinceStart, before, crank, dt);
      motion.set(crank);
      shadowDirty = true;
    }

    const inset = insets();
    for (const [axis, goal] of [['x', Math.round((inset.left - inset.right) / 2)], ['y', Math.round((inset.top - inset.bottom) / 2)]]) {
      if (goal === offset[axis]) continue;
      offset[axis] = reduced || Math.abs(goal - offset[axis]) < 1 ? goal : offset[axis] + (goal - offset[axis]) * (1 - Math.exp(-dt * 12));
      busy = labelsDirty = true;
    }
    // Narrow the lens when open panels leave less width than the model needs at full height.
    const room = (free) => Math.min(1, free / (Math.max(200, height - inset.top - inset.bottom) * shape * 1.02));
    const zoom = room(width - inset.left - inset.right) / room(width);
    if (zoom !== camera.zoom) {
      camera.zoom = reduced || Math.abs(zoom - camera.zoom) < 0.002 ? zoom : camera.zoom + (zoom - camera.zoom) * (1 - Math.exp(-dt * 12));
      busy = labelsDirty = true;
    }
    scene.background.offset.set(-offset.x / width, offset.y / height);
    const distance = camera.position.distanceTo(controls.target);
    const span = Math.max(home.radius, reach);
    camera.near = Math.max(0.05, distance - span * 2.5);
    camera.far = distance + span * 3;
    camera.setViewOffset(width, height, -offset.x, -offset.y, width, height);

    // The visitor picks the quality. It never changes with movement, which looked blurred.
    const ratio = Math.min(devicePixelRatio || 1, 2);
    stage.setQuality(fast ? Math.min(ratio, 1) : ratio, !fast, width, height);
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const heading = Math.atan2(-right.z, right.x);
    if (yaw === null || Math.abs(Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw))) > 0.01) {
      yaw = heading;
      stage.turnLights(yaw);
      shadowDirty = true;
    }
    if (shadowDirty) { renderer.shadowMap.needsUpdate = true; shadowDirty = false; }
    composer.render();
    frames++;

    if (labelsOn && (labelsDirty || busy) && (now - labelsAt > 110 || !busy)) {
      labels.update(picker.map(width, height), width, height, labelArea(), selected);
      labelsAt = now;
      labelsDirty = false;
    }
    if (pointer && !controls.isDragging) {
      const part = picker.pick(pointer.x, pointer.y, width, height, offset);
      setHover(part, pointer);
      pointer = null;
    }
    if (!busy && reghost) {
      reghost = false;
      if (selected?.data.layer === 'internal') {
        autoGhost = new Set();
        autoGhost = occluders(selected);
        refresh();
      }
    }
    if (busy) {
      clearTimeout(settle);
      settle = setTimeout(() => { labelsDirty = true; requestRender(); }, 160);
    }
    if (busy || running) requestRender();
    else last = 0;
  }

  // ---- visibility and materials
  function refresh() {
    for (const part of parts) {
      const id = part.data.id;
      part.shown = !hidden.has(id) && (!isolated || isolated === part);
      part.ghosted = ghost.has(id) || autoGhost.has(id);
      part.node.visible = part.shown;
      const isSelected = part === selected;
      const isHovered = part === hovered;
      const dim = selected && !isSelected && !part.ghosted ? 0.72 : 1;
      for (const material of part.materials) {
        material.color.copy(material.userData.baseColor).multiplyScalar(dim);
        material.emissive.setRGB(0.1, 0.42, 0.39).multiplyScalar(isSelected ? 0.045 : isHovered ? 0.05 : 0);
        material.userData.rim.value = isSelected ? 0.22 : isHovered ? 0.3 : 0;
        if (material.transparent !== part.ghosted) {
          material.transparent = part.ghosted;
          material.opacity = part.ghosted ? 0.07 : 1;
          material.side = part.ghosted ? THREE.FrontSide : THREE.DoubleSide;
          material.depthWrite = !part.ghosted;
          material.needsUpdate = true;
        }
      }
      for (const mesh of part.meshes) {
        mesh.castShadow = !part.ghosted;
        isSelected ? mesh.layers.enable(1) : mesh.layers.disable(1);
      }
    }
    outline.active = !!selected?.shown;
    directory.update(selected, hovered);
    if (selected) info.pressed(isolated === selected, !selected.shown, ghost.has(selected.data.id));
    shadowDirty = labelsDirty = true;
    requestRender();
  }

  function setHover(part, at) {
    const tooltip = $('tooltip');
    canvas.classList.toggle('is-hovering', !!part && !!at);
    tooltip.hidden = !part || !at;
    if (part && at) {
      tooltip.textContent = part.data.name;
      tooltip.style.left = `${Math.min(at.x + 14, width - tooltip.offsetWidth - 8)}px`;
      tooltip.style.top = `${Math.min(at.y + 16, height - tooltip.offsetHeight - 8)}px`;
    }
    if (part !== hovered) { hovered = part; refresh(); }
  }

  // Whatever covers an internal part (casings first, then other internals), seen from the destination camera.
  function occluders(part) {
    const found = new Set();
    const own = picker.map(width, height, (p) => p === part);
    const id = parts.indexOf(part) + 1;
    const total = own.data.filter((v, i) => i % 4 === 0 && v === id).length;
    for (let pass = 0; pass < 8 && total; pass++) {
      const map = picker.map(width, height, (p) => p === part || (p.shown && !ghost.has(p.data.id) && !found.has(p.data.id)));
      const count = new Map();
      let covered = 0;
      for (let i = 0; i < own.data.length; i += 4) {
        if (own.data[i] !== id || map.data[i] === id) continue;
        const other = parts[map.data[i] - 1];
        if (!other) continue;
        covered++;
        count.set(other.data.id, (count.get(other.data.id) || 0) + 1);
      }
      if (covered < total * (found.size ? 0.12 : 0.4)) break;
      for (const [other, n] of count) if (n > total * 0.02) found.add(other);
    }
    return found;
  }

  // Run fn with the camera where it is heading, then put it back.
  function fromPose(position, target, up, fn) {
    const saved = [camera.position.clone(), camera.quaternion.clone(), camera.near, camera.far];
    camera.position.copy(position);
    const oldUp = camera.up.clone();
    camera.up.copy(up);
    camera.lookAt(target);
    camera.near = 0.05;
    camera.far = 1000;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const result = fn();
    camera.up.copy(oldUp);
    camera.position.copy(saved[0]);
    camera.quaternion.copy(saved[1]);
    camera.near = saved[2];
    camera.far = saved[3];
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return result;
  }

  function focusPose(part) {
    const sphere = partBounds(part, explodeTarget, partBox).getBoundingSphere(new THREE.Sphere());
    const distance = THREE.MathUtils.clamp(fitDistance(sphere.radius) * 1.2, home.radius * 0.45, controls.maxDistance);
    const direction = camera.position.clone().sub(controls.target).normalize();
    return { position: sphere.center.clone().addScaledVector(direction, distance), target: sphere.center };
  }

  function select(id, { focus = false } = {}) {
    const part = id ? byId.get(id) : null;
    if (id && !part) return false;
    selected = part;
    autoGhost = new Set();
    if (part) {
      hidden.delete(id);
      ghost.delete(id);
      if (isolated && isolated !== part) isolated = null;
    }
    info.show(part);
    refresh();
    if (part) {
      directory.reveal(part);
      const pose = focus ? focusPose(part) : { position: camera.position, target: controls.target };
      if (part.data.layer === 'internal') {
        autoGhost = fromPose(pose.position, pose.target, camera.up, () => occluders(part));
        refresh();
      }
      if (focus) controls.moveTo(pose.position, pose.target, camera.up, 650);
    }
    $('status').textContent = part ? `Selected ${part.data.name}` : 'Selection cleared';
    return true;
  }

  function focusOn(part) {
    const pose = focusPose(part);
    controls.moveTo(pose.position, pose.target, camera.up, 650);
  }

  function view(name, duration = 700) {
    const preset = VIEWS[name];
    if (!preset) return false;
    frameModel(new THREE.Vector3(...preset[0]).normalize(), new THREE.Vector3(...preset[1]), duration);
    $('view-select').value = name;
    return true;
  }

  function setLayer(name) {
    if (!LAYERS[name]) return false;
    layer = name;
    hidden.clear();
    ghost.clear();
    autoGhost.clear();
    isolated = null;
    for (const part of parts) {
      const [hide, see] = LAYERS[name](part.data);
      if (hide) hidden.add(part.data.id);
      if (see) ghost.add(part.data.id);
    }
    $('layer-select').value = name;
    refresh();
    refit();
    return true;
  }

  function setExplode(t) {
    const next = THREE.MathUtils.clamp(Number(t) || 0, 0, 1);
    const changed = next !== explodeTarget;
    explodeTarget = next;
    $('explode-toggle').setAttribute('aria-pressed', String(explodeTarget > 0));
    $('explode-slider-wrap').hidden = explodeTarget === 0;
    if (explodeTarget > 0) $('explode-range').value = Math.round(explodeTarget * 100);
    $('explode-value').textContent = Math.round(explodeTarget * 100);
    if (changed) refit();
    requestRender();
  }

  function setRunning(on) {
    if (!motion) return;
    if (on && !running) {
      sinceStart = 0;
      sound.start().catch(soundFailed);
    } else if (!on) sound.stop();
    running = on;
    $('run-toggle').setAttribute('aria-pressed', String(running));
    $('speed-wrap').hidden = $('volume-wrap').hidden = !running;
    $('status').textContent = running ? 'Engine running' : 'Engine paused';
    labelsDirty = true;
    requestRender();
  }

  function setCrank(degrees) {
    crank = Number(degrees) || 0;
    motion?.set(crank);
    shadowDirty = labelsDirty = true;
    requestRender();
  }

  function setLabels(on) {
    labelsOn = on;
    labelsDirty = true;
    $('labels-toggle').setAttribute('aria-pressed', String(on));
    if (!on) labels.update(null);
    requestRender();
  }

  function setDirectory(open) {
    $('directory').classList.toggle('is-collapsed', !open);
    $('directory').inert = !open;
    $('directory-toggle').classList.toggle('is-visible', !open);
    $('directory-toggle').setAttribute('aria-expanded', String(open));
    labelsDirty = true;
    requestRender();
  }

  const reset = () => { setRunning(false); setSpeed(700); setCrank(0); select(null); setExplode(0); setLayer('complete'); view('three-quarter'); };

  const actions = {
    choose(id) {
      if (innerWidth <= 760) setDirectory(false);
      select(id, { focus: true });
    },
    hover(id) { setHover(id ? byId.get(id) : null, null); },
    setHidden(ids, hide) {
      for (const id of ids) hide ? hidden.add(id) : hidden.delete(id);
      if (!hide) isolated = null;
      refresh();
      if (explodeTarget > 0) refit();
    },
  };
  const directory = createDirectory(data.categories, parts, actions);
  const info = createInfoPanel(data.categories, byId, actions);
  const labels = createLabels($('labels'), $('leaders'), parts, (id) => select(id));

  // ---- interface events
  $('wordmark').addEventListener('click', () => {
    select(null);
    info.showEngine(data.engine || {});
    requestRender();
  });
  $('info-close').addEventListener('click', () => select(null));
  $('action-focus').addEventListener('click', () => selected && focusOn(selected));
  $('action-isolate').addEventListener('click', () => {
    isolated = isolated === selected ? null : selected;
    if (isolated) hidden.delete(selected.data.id);
    refresh();
    if (isolated) focusOn(selected);
    else if (explodeTarget > 0) refit();
  });
  $('action-hide').addEventListener('click', () => {
    if (isolated === selected) isolated = null;
    actions.setHidden([selected.data.id], selected.shown);
  });
  $('action-seethrough').addEventListener('click', () => {
    const id = selected.data.id;
    ghost.has(id) ? ghost.delete(id) : ghost.add(id);
    refresh();
  });
  $('show-all').addEventListener('click', () => setLayer('complete'));
  $('directory-close').addEventListener('click', () => { setDirectory(false); $('directory-toggle').focus(); });
  $('directory-toggle').addEventListener('click', () => setDirectory($('directory').classList.contains('is-collapsed')));
  $('view-select').addEventListener('change', (e) => view(e.target.value));
  $('layer-select').addEventListener('change', (e) => setLayer(e.target.value));
  $('explode-toggle').addEventListener('click', () => setExplode(explodeTarget > 0 ? 0 : 1));
  $('explode-range').addEventListener('input', (e) => setExplode(e.target.value / 100));
  $('labels-toggle').addEventListener('click', () => setLabels(!labelsOn));
  $('reset-view').addEventListener('click', reset);
  $('run-toggle').hidden = !motion;
  $('run-toggle').addEventListener('click', () => setRunning(!running));
  const setSpeed = (value) => {
    chosenRpm = value;
    $('speed-idle').setAttribute('aria-pressed', String(value === 700));
    $('speed-slow').setAttribute('aria-pressed', String(value === 60));
  };
  $('speed-idle').addEventListener('click', () => setSpeed(700));
  $('speed-slow').addEventListener('click', () => setSpeed(60));
  const setVolume = (percent) => {
    $('volume-range').value = percent;
    $('volume-range').setAttribute('aria-valuetext', `${percent}%`);
    sound?.setVolume(percent / 100);
  };
  let volume = 70;
  try { volume = Number(localStorage.getItem('volume') ?? volume); } catch { /* storage blocked */ }
  setVolume(volume);
  $('volume-range').addEventListener('input', (e) => {
    setVolume(e.target.value);
    try { localStorage.setItem('volume', e.target.value); } catch { /* lasts for this visit only */ }
  });
  // no frames while the tab is hidden; carry on from the same pose when it comes back
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { sound?.resume(); return requestRender(); }
    sound?.suspend();
    cancelAnimationFrame(frame);
    frame = last = 0;
  });
  const setFast = (on) => {
    fast = on;
    $('quality-button').textContent = `Quality: ${fast ? 'Fast' : 'High'}`;
    requestRender();
  };
  try { setFast(localStorage.getItem('quality') === 'fast'); } catch { /* storage blocked: stay on High */ }
  $('quality-button').addEventListener('click', () => {
    setFast(!fast);
    try { localStorage.setItem('quality', fast ? 'fast' : 'high'); } catch { /* lasts for this visit only */ }
  });
  $('help-button').addEventListener('click', () => $('help-dialog').showModal());
  $('help-close').addEventListener('click', () => $('help-dialog').close());
  controls.addEventListener('start', () => setHover(null, null));

  // ---- pointer: hover, click (not drag), double-click
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pickAt = (at) => picker.pick(at.x, at.y, width, height, offset);
  let press = null, clicked = null;
  canvas.addEventListener('pointerdown', (e) => {
    document.activeElement?.blur(); // so arrow keys drive the camera again, without a focus ring on the canvas
    press = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, moved: false } : null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > (e.pointerType === 'touch' ? 10 : 5)) { press.moved = true; $('view-select').value = ''; }
    if (e.pointerType === 'mouse' && !e.buttons) { pointer = local(e); requestRender(); }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (press && !press.moved && e.isPrimary && e.button === 0) {
      // The view slides when the panel opens, so the second click of a double-click keeps the first one's part.
      const again = clicked && e.timeStamp - clicked.time < 500 && Math.hypot(e.clientX - clicked.x, e.clientY - clicked.y) < 6;
      if (!again) select(pickAt(local(e))?.data.id ?? null);
      clicked = again ? null : { x: e.clientX, y: e.clientY, time: e.timeStamp };
    }
    press = null;
  });
  canvas.addEventListener('pointerleave', () => { pointer = null; setHover(null, null); });
  canvas.addEventListener('dblclick', () => selected && select(selected.data.id, { focus: true }));

  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || $('help-dialog').open) return;
    if (e.key === 'Escape') return void select(null);
    if (e.target.closest?.('input, select, textarea')) return;
    const step = 0.13;
    const keys = {
      ArrowLeft: () => controls.rotateBy(-step, 0), ArrowRight: () => controls.rotateBy(step, 0),
      ArrowUp: () => controls.rotateBy(0, -step), ArrowDown: () => controls.rotateBy(0, step),
      '+': () => controls.zoomBy(0.85), '=': () => controls.zoomBy(0.85), '-': () => controls.zoomBy(1.18),
      r: reset, R: reset,
      p: () => e.repeat || setRunning(!running), P: () => e.repeat || setRunning(!running),
    };
    if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
  });

  function resize() {
    width = Math.max(1, $('viewport').clientWidth);
    height = Math.max(1, $('viewport').clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    labelsDirty = true;
    if (api.ready && explodeTarget > 0) refit(0);
    requestRender();
  }
  new ResizeObserver(resize).observe($('viewport'));
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    fail('The graphics context was lost.', 'Close other heavy 3D pages, then try again.');
  });

  // ---- test interface
  Object.assign(api, {
    select: (id) => select(id, { focus: true }),
    explode: setExplode,
    setLayer,
    view,
    run: (on) => { setRunning(!!on); return running; },
    crank: setCrank,
    sound,
    state: () => ({
      running, crank: ((crank % 720) + 720) % 720, rpm,
      selected: selected?.data.id ?? null,
      hovered: hovered?.data.id ?? null,
      isolated: isolated?.data.id ?? null,
      hidden: parts.filter((p) => !p.shown).map((p) => p.data.id),
      ghosted: parts.filter((p) => p.shown && p.ghosted).map((p) => p.data.id),
      layer, explode, labels: labelsOn, frames,
      moving: controls.moving || explode !== explodeTarget,
      camera: camera.position.toArray(), target: controls.target.toArray(), up: camera.up.toArray(),
    }),
    // A canvas point where the component can currently be clicked, or null.
    locate(id) {
      const part = byId.get(id);
      const { w, h, data: pixels } = picker.map(width, height);
      const want = parts.indexOf(part) + 1;
      const hits = [];
      for (let p = 0; p < w * h; p++) if (pixels[p * 4] === want) hits.push(p);
      if (!want || !hits.length) return null;
      const solid = hits.filter((p) => [1, -1, w, -w].every((o) => pixels[(p + o) * 4] === want));
      const p = (solid.length ? solid : hits)[(solid.length || hits.length) >> 1];
      return { x: ((p % w) + 0.5) / w * width, y: (1 - (Math.floor(p / w) + 0.5) / h) * height };
    },
  });

  resize();
  setDirectory(false);
  const inset = insets();
  offset.y = Math.round((inset.top - inset.bottom) / 2);
  stage.fitShadow(home.center, home.radius * 1.05);
  view('three-quarter', 0);
  applyExplode();
  refresh();
  progress(1, 'Ready');
  $('loading-screen').classList.add('is-complete');
  setTimeout(() => { $('loading-screen').hidden = true; }, 400);
  api.ready = true;
}

start().catch((error) => {
  console.error(error);
  fail('The Explorer stopped while starting.', String(error.message || error));
});
