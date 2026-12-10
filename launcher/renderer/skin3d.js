// The player preview: skinview3d's model, with the skin's second layer rebuilt out of little cubes the way the
// pack's 3D Skin Layers mod shows it in game.
import * as THREE from 'three';
import { SkinViewer, IdleAnimation } from 'skinview3d';

// a Minecraft box's UV layout: where each face of a w×h×d box sits on the texture, from the box's corner (u, v)
function faces(u, v, w, h, d) {
  return [
    // [texture x, texture y, width, height, pixel (i, j) -> position on the box surface, one pixel outside it]
    [u + d, v + d, w, h, (i, j) => [-w / 2 + i + 0.5, h / 2 - j - 0.5, d / 2 + 0.5]],             // front
    [u + 2 * d + w, v + d, w, h, (i, j) => [w / 2 - i - 0.5, h / 2 - j - 0.5, -d / 2 - 0.5]],      // back
    [u, v + d, d, h, (i, j) => [-w / 2 - 0.5, h / 2 - j - 0.5, -d / 2 + i + 0.5]],                // right side
    [u + d + w, v + d, d, h, (i, j) => [w / 2 + 0.5, h / 2 - j - 0.5, d / 2 - i - 0.5]],           // left side
    [u + d, v, w, d, (i, j) => [-w / 2 + i + 0.5, h / 2 + 0.5, -d / 2 + j + 0.5]],                // top
    [u + d + w, v, w, d, (i, j) => [-w / 2 + i + 0.5, -h / 2 - 0.5, d / 2 - j - 0.5]],             // bottom
  ];
}

const CUBE = new THREE.BoxGeometry(1, 1, 1);
const MATERIAL = new THREE.MeshStandardMaterial();

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export function createPreview(canvas) {
  const viewer = new SkinViewer({ canvas, width: canvas.clientWidth || 300, height: canvas.clientHeight || 480 });
  viewer.background = null;
  viewer.renderer.setClearColor(0x000000, 0);   // see-through, so the End shows behind the player
  viewer.fov = 38;
  viewer.zoom = 0.6;
  viewer.autoRotate = true;
  viewer.autoRotateSpeed = 0.5;
  viewer.animation = new IdleAnimation();
  viewer.controls.enableZoom = false;
  viewer.controls.enablePan = false;
  viewer.controls.addEventListener('start', () => (viewer.autoRotate = false));
  viewer.controls.addEventListener('end', () => setTimeout(() => (viewer.autoRotate = true), 2500));

  let voxels = [];
  let plates = [];
  let held = null;

  // armour: the same little cubes as the skin's second layer, around a box a little larger than the body part. The armour
  // texture is laid out like an old 64x32 skin; layer 2 is the leggings, worn closer to the body.
  function armorPart(img, part, u, v, [w, h, d], grow) {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 32;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 64, 32);     // high resolution armour is shown at the model's own pixel size
    const px = g.getImageData(0, 0, 64, 32).data;
    const cubes = [];
    for (const [fx, fy, fw, fh, at] of faces(u, v, w, h, d)) {
      for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) {
        const k = ((fy + j) * 64 + fx + i) * 4;
        if (px[k + 3] >= 128) cubes.push([at(i, j), px[k], px[k + 1], px[k + 2]]);
      }
    }
    if (!cubes.length) return;
    const inner = part.innerLayer;
    const sx = (w + 2 * grow) / w, sy = (h + 2 * grow) / h, sz = (d + 2 * grow) / d;
    const mesh = new THREE.InstancedMesh(CUBE, MATERIAL, cubes.length);
    const m = new THREE.Matrix4(), color = new THREE.Color();
    const scale = new THREE.Matrix4().makeScale(sx * 0.98, sy * 0.98, sz * 0.98);
    cubes.forEach(([[x, y, z], r, gr, b], n) => {
      m.makeTranslation(inner.position.x + x * sx, inner.position.y + y * sy, inner.position.z + z * sz).multiply(scale);
      mesh.setMatrixAt(n, m);
      mesh.setColorAt(n, color.setRGB(r / 255, gr / 255, b / 255, THREE.SRGBColorSpace));
    });
    inner.parent.add(mesh);
    plates.push(mesh);
  }


  function buildLayer(img) {
    voxels.forEach(m => { m.parent?.remove(m); m.dispose(); });
    voxels = [];
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, 64, 64).data;
    const legacy = img.height === 32;   // old skins have a second layer on the head only
    const skin = viewer.playerObject.skin;
    const parts = [
      [skin.head, 32, 0], [skin.body, 16, 32], [skin.rightArm, 40, 32],
      [skin.leftArm, 48, 48], [skin.rightLeg, 0, 32], [skin.leftLeg, 0, 48],
    ];
    // cubes a hair smaller than a pixel, a different hair for every part: no two faces ever share a plane, so nothing
    // flickers where a sleeve meets the jacket or a cube touches the skin under it
    parts.forEach(([part], n) => (part.cubeSize = 0.96 - n * 0.006));
    for (const [part, u, v] of parts) {
      part.outerLayer.visible = false;
      if (legacy && part !== skin.head) continue;
      const inner = part.innerLayer;
      const p = inner.geometry.parameters;
      const w = Math.round(p.width * inner.scale.x), h = Math.round(p.height * inner.scale.y), d = Math.round(p.depth * inner.scale.z);
      const cubes = [];
      for (const [fx, fy, fw, fh, at] of faces(u, v, w, h, d)) {
        for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) {
          const k = ((fy + j) * 64 + fx + i) * 4;
          if (px[k + 3] < 128) continue;
          cubes.push([at(i, j), px[k], px[k + 1], px[k + 2]]);
        }
      }
      if (!cubes.length) continue;
      const mesh = new THREE.InstancedMesh(CUBE, MATERIAL, cubes.length);
      const m = new THREE.Matrix4();
      const scale = new THREE.Matrix4().makeScale(part.cubeSize, part.cubeSize, part.cubeSize);
      const color = new THREE.Color();
      cubes.forEach(([[x, y, z], r, gr, b], n) => {
        m.makeTranslation(inner.position.x + x, inner.position.y + y, inner.position.z + z).multiply(scale);
        mesh.setMatrixAt(n, m);
        mesh.setColorAt(n, color.setRGB(r / 255, gr / 255, b / 255, THREE.SRGBColorSpace));
      });
      inner.parent.add(mesh);
      voxels.push(mesh);
    }
  }

  return {
    // pieces: [head, chest, legs, feet], each { layer1, layer2 } (data URLs) or null
    async armor(pieces) {
      const images = await Promise.all(pieces.map(async (p, slot) => {
        const src = p && (slot === 2 ? p.layer2 : p.layer1);
        return src ? loadImage(src).catch(() => null) : null;
      }));
      plates.forEach(m => { m.parent?.remove(m); m.dispose(); });
      plates = [];
      const [head, chest, legs, feet] = images;
      const s = viewer.playerObject.skin;
      const limb = [4, 12, 4], torso = [8, 12, 4];
      if (head) armorPart(head, s.head, 0, 0, [8, 8, 8], 1);
      if (chest) {
        armorPart(chest, s.body, 16, 16, torso, 1);
        for (const arm of [s.rightArm, s.leftArm]) armorPart(chest, arm, 40, 16, limb, 1);
      }
      if (legs) {
        armorPart(legs, s.body, 16, 16, torso, 0.5);
        for (const leg of [s.rightLeg, s.leftLeg]) armorPart(legs, leg, 0, 16, limb, 0.5);
      }
      if (feet) for (const leg of [s.rightLeg, s.leftLeg]) armorPart(feet, leg, 0, 16, limb, 1);
    },
    // the item in the right hand: its icon as a flat picture, gripped at the lower end like a tool in the game
    async hold(icon) {
      const img = icon ? await loadImage(icon).catch(() => null) : null;
      if (held) { held.parent?.remove(held); held.geometry.dispose(); held.material.map.dispose(); held.material.dispose(); held = null; }
      if (!img) return;
      const size = Math.min(img.width, img.height);          // an animated texture is a strip: its first frame
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, 0, 0);
      const texture = new THREE.CanvasTexture(c);
      texture.magFilter = texture.minFilter = THREE.NearestFilter;
      texture.colorSpace = THREE.SRGBColorSpace;
      held = new THREE.Mesh(new THREE.PlaneGeometry(10, 10),
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide }));
      const hand = viewer.playerObject.skin.rightArm.innerLayer;
      // the plane stands front to back, so the blade (the icon's top right) points forward and up out of the fist
      held.rotation.y = Math.PI / 2;
      held.position.set(hand.position.x, hand.position.y - 2, hand.position.z + 6);
      hand.parent.add(held);
    },
    async show({ skin, model, cape }) {
      if (skin) {
        const img = await loadImage(skin);
        viewer.loadSkin(img, { model: model === 'slim' ? 'slim' : 'default' });
        buildLayer(img);
      } else viewer.loadSkin(null);
      if (cape) viewer.loadCape(await loadImage(cape));
      else viewer.loadCape(null);
    },
    resize(width, height) {
      viewer.setSize(width, height);
    },
  };
}
