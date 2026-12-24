// GPU id-buffer picking: exact on any triangle count, no BVH to build.
import * as THREE from 'three';

export function createPicker(renderer, scene, camera, parts) {
  const one = new THREE.WebGLRenderTarget(1, 1);
  const low = new THREE.WebGLRenderTarget(1, 1);
  const pixel = new Uint8Array(4);
  parts.forEach((part, i) => {
    part.idMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false, fog: false });
    part.idMaterial.color.setRGB((i + 1) / 255, 0, 0);
  });

  // include(part) decides what is drawn; the id stored is parts index + 1.
  function draw(target, include) {
    const background = scene.background;
    const saved = [];
    scene.background = null;
    for (const part of parts) {
      const show = include(part);
      saved.push(part.node.visible);
      part.node.visible = show;
      if (show) for (const mesh of part.meshes) mesh.material = part.idMaterial;
    }
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    scene.background = background;
    parts.forEach((part, i) => {
      part.node.visible = saved[i];
      for (const mesh of part.meshes) mesh.material = mesh.userData.material;
    });
  }

  const pickable = (part) => part.shown && !part.ghosted;

  return {
    // x, y in CSS pixels relative to the canvas; offset is the camera's panel shift.
    pick(x, y, width, height, offset) {
      camera.setViewOffset(width, height, Math.floor(x) - offset.x, Math.floor(y) - offset.y, 1, 1);
      let hit = null;
      for (const include of [pickable, (part) => part.shown && part.ghosted]) {
        draw(one, include);
        renderer.readRenderTargetPixels(one, 0, 0, 1, 1, pixel);
        if ((hit = parts[pixel[0] - 1])) break;
      }
      camera.setViewOffset(width, height, -offset.x, -offset.y, width, height);
      return hit || null;
    },
    // Low-resolution id image, row 0 at the bottom. Uses the camera as currently set.
    map(width, height, include = pickable) {
      const w = 480, h = Math.max(1, Math.round(w * height / width));
      low.setSize(w, h);
      draw(low, include);
      const data = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(low, 0, 0, w, h, data);
      return { w, h, data };
    },
  };
}
