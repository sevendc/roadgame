// City rendering: textured terrain, water, district zones, road ribbons that
// follow terrain height, mountains, trees and procedural district buildings.
// Low-poly minimalist style; textures are subtle (see doc/art-pipeline.md).

import * as THREE from 'three';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { height as heightField, groundHeight, setGroundGrid, isWater, waterLevel } from '../core/terrain.js';
import { createWater } from './water.js';

// everything that sits ON the terrain samples the ground mesh's surface
const terrainH = groundHeight;

// --- helpers -----------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadTexture(file, repeatX = 1, repeatY = 1) {
  const tex = new THREE.TextureLoader().load(`assets/textures/${file}`);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// --- scene setup ---------------------------------------------------------------

export function createCityScene(scene, map) {
  // terrain: displaced plane following the height field (dense enough that roads
  // sampled from the same surface never dip under it)
  const SEG = 220, SIZE = 2600;
  const groundGeo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
  groundGeo.rotateX(-Math.PI / 2);
  const pos = groundGeo.attributes.position;
  const samples = new Float32Array((SEG + 1) * (SEG + 1));
  const w = SEG + 1;
  for (let iz = 0; iz <= SEG; iz++) {
    for (let ix = 0; ix <= SEG; ix++) {
      const i = iz * w + ix; // PlaneGeometry vertex order: z-outer, x-inner
      const h = heightField(pos.getX(i), pos.getZ(i));
      samples[i] = h;
      pos.setY(i, h);
    }
  }
  // register the mesh's own surface: roads/zones/buildings sample THIS so they
  // always sit exactly on the visible terrain
  setGroundGrid(SIZE, SEG, samples);
  groundGeo.computeVertexNormals();
  // grass: raw texture + mirrored repeat tiling — organic detail with no seam
  // blend bands and no visible repetition
  const groundTex = new THREE.TextureLoader().load('assets/textures/raw/grass.png');
  groundTex.wrapS = groundTex.wrapT = THREE.MirroredRepeatWrapping;
  groundTex.repeat.set(520, 520);
  groundTex.colorSpace = THREE.SRGBColorSpace;
  groundTex.anisotropy = 8;
  const ground = new THREE.Mesh(
    groundGeo,
    // DoubleSide: the water's mirror camera looks at the world from below the
    // water plane, so an open height-field sheet would be backface-culled there
    new THREE.MeshLambertMaterial({ map: groundTex, color: 0xdfe4d0, side: THREE.DoubleSide })
  );
  ground.receiveShadow = true;
  scene.add(ground);

  // subtle grid on layer 1 (main camera renders it; the water reflection camera
  // only sees layer 0, so the river doesn't mirror the grid as crosshatch)
  const grid = new THREE.GridHelper(2400, 240, 0x769a4b, 0x7fa050);
  grid.position.y = 0.01;
  grid.material.opacity = 0.18;
  grid.material.transparent = true;
  grid.layers.set(1);
  scene.add(grid);

  // water: animated shader plane below terrain level — visible only where the
  // terrain dips into the river/lake channels (see render/water.js)
  const water = createWater(scene, { size: SIZE, level: waterLevel() });

  // district zones (translucent patches that follow the terrain surface)
  for (const d of map.districts) {
    const w = d.rect.maxX - d.rect.minX, h = d.rect.maxZ - d.rect.minZ;
    const zoneCx = (d.rect.minX + d.rect.maxX) / 2;
    const zoneCz = (d.rect.minZ + d.rect.maxZ) / 2;
    const geo = new THREE.PlaneGeometry(w, h, 16, 16);
    geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      p.setY(i, groundHeight(p.getX(i) + zoneCx, p.getZ(i) + zoneCz) + 0.08);
    }
    geo.computeVertexNormals();
    const zone = new THREE.Mesh(
      geo,
      new THREE.MeshLambertMaterial({ color: d.color, transparent: true, opacity: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide })
    );
    zone.position.set(zoneCx, 0, zoneCz);
    scene.add(zone);

    const label = makeLabel(d.name);
    label.position.set((d.rect.minX + d.rect.maxX) / 2, 3, d.rect.minZ - 8);
    scene.add(label);
  }

  createMountains(scene);

  return {
    water,
    update(dt) {
      water.update(dt); // advances wave/ripple time uniforms
    },
  };
}

function makeLabel(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(20,26,32,0.75)';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#f2f4f6';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  sprite.scale.set(48, 12, 1);
  return sprite;
}

// --- mountains -----------------------------------------------------------------

function createMountains(scene) {
  const rand = mulberry32(1337);
  const mat = new THREE.MeshLambertMaterial({ map: loadTexture('cliff.png', 3, 2), side: THREE.DoubleSide });
  const group = new THREE.Group();
  for (let i = 0; i < 26; i++) {
    const ang = (i / 26) * Math.PI * 2 + rand() * 0.2;
    const dist = 1350 + rand() * 550;
    const h = 260 + rand() * 320;
    const r = 170 + rand() * 170;
    const geo = new THREE.ConeGeometry(r, h, 7, 3);
    // jitter vertices for an irregular rocky silhouette
    const p = geo.attributes.position;
    for (let v = 0; v < p.count; v++) {
      const y = p.getY(v);
      if (Math.abs(y - h / 2) < 1) continue; // keep apex intact
      p.setX(v, p.getX(v) + (rand() - 0.5) * r * 0.28);
      p.setZ(v, p.getZ(v) + (rand() - 0.5) * r * 0.28);
      if (y < h / 2 - 5) p.setY(v, y + (rand() - 0.5) * h * 0.12);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(Math.cos(ang) * dist, h / 2 - 30, Math.sin(ang) * dist);
    mesh.rotation.y = rand() * Math.PI;
    group.add(mesh);
  }
  scene.add(group);
}

// --- road ribbons ---------------------------------------------------------------

// Insert points along a polyline so consecutive points are at most `step` m
// apart (original vertices are kept). Road ribbons need this: a long 2-point
// segment would otherwise render as a flat chord that cuts through terrain.
function densifyPts(pts, step = 6) {
  if (pts.length < 2) return pts.map((p) => ({ x: p.x, z: p.z }));
  const out = [{ x: pts[0].x, z: pts[0].z }];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      out.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f });
    }
  }
  return out;
}

// Ribbon geometry along a polyline (x,z). Lifts vertices above the terrain and
// adds WORLD-SPACE affine UVs (u = (x+z)/tile, v = (x−z)/tile at each vertex's
// own position). World-pinned UVs matter: split ribbon pieces overlap in a
// small square around every junction node, and with affine world UVs the
// overlapping fragments of same-material roads sample identical texels — so
// coplanar overlap can't z-fight visibly, no depth-bias hacks needed.
// y = lift above ground.
export function ribbonGeometry(pts, w, lift = 0.06, tileLen = 7) {
  pts = densifyPts(pts, 6);
  const n = pts.length;
  const positions = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);
  const indices = [];
  for (let i = 0; i < n; i++) {
    let dx, dz;
    if (i === 0) { dx = pts[1].x - pts[0].x; dz = pts[1].z - pts[0].z; }
    else if (i === n - 1) { dx = pts[n - 1].x - pts[n - 2].x; dz = pts[n - 1].z - pts[n - 2].z; }
    else { dx = pts[i + 1].x - pts[i - 1].x; dz = pts[i + 1].z - pts[i - 1].z; }
    const l = Math.hypot(dx, dz) || 1;
    const nx = -dz / l, nz = dx / l;
    const hw = w / 2;
    const px = pts[i].x, pz = pts[i].z;
    // crest height: on a cross-slope the road rides on a small embankment —
    // take the highest of the center and both edges so no edge buries itself
    const y = roadSurfaceY(px, pz, nx, nz, hw) + lift;
    const lx = px + nx * hw, lz = pz + nz * hw;
    const rx = px - nx * hw, rz = pz - nz * hw;
    positions[i * 6 + 0] = lx;
    positions[i * 6 + 1] = y;
    positions[i * 6 + 2] = lz;
    positions[i * 6 + 3] = rx;
    positions[i * 6 + 4] = y;
    positions[i * 6 + 5] = rz;
    // affine world-space UVs at each edge vertex's own position
    uvs[i * 4 + 0] = (lx + lz) / tileLen; uvs[i * 4 + 1] = (lx - lz) / tileLen;
    uvs[i * 4 + 2] = (rx + rz) / tileLen; uvs[i * 4 + 3] = (rx - rz) / tileLen;
    if (i < n - 1) {
      const a = i * 2;
      // winding chosen so face normals point UP (+y): (r_i, r_{i+1}, l_i), (l_i, r_{i+1}, l_{i+1})
      indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// road surface height at one cross-section: highest of center and both edges —
// the embankment crest (skirts slope from here down to the terrain)
export function roadSurfaceY(px, pz, nx, nz, hw) {
  return Math.max(
    groundHeight(px, pz),
    groundHeight(px + nx * hw, pz + nz * hw),
    groundHeight(px - nx * hw, pz - nz * hw)
  );
}

// Embankment skirt: a graded slope from each road edge down to the terrain.
// Four vertex columns per polyline point: [left-outer, left-inner, right-inner,
// right-outer]; inner columns sit just under the road surface, outer columns
// exactly on the ground mesh surface — so the skirt always meets the terrain.
// UVs are world-affine (same scheme as ribbonGeometry) so overlapping skirt
// pieces of identically-oriented roads render identically.
export function skirtGeometry(pts, w, lift, skirtW = 2.4) {
  pts = densifyPts(pts, 6);
  const n = pts.length;
  const cols = 4;
  const positions = new Float32Array(n * cols * 3);
  const uvs = new Float32Array(n * cols * 2);
  const indices = [];
  for (let i = 0; i < n; i++) {
    let dx, dz;
    if (i === 0) { dx = pts[1].x - pts[0].x; dz = pts[1].z - pts[0].z; }
    else if (i === n - 1) { dx = pts[n - 1].x - pts[n - 2].x; dz = pts[n - 1].z - pts[n - 2].z; }
    else { dx = pts[i + 1].x - pts[i - 1].x; dz = pts[i + 1].z - pts[i - 1].z; }
    const l = Math.hypot(dx, dz) || 1;
    const nx = -dz / l, nz = dx / l;
    const hw = w / 2;
    const px = pts[i].x, pz = pts[i].z;
    const yRoad = roadSurfaceY(px, pz, nx, nz, hw) + lift - 0.2;
    // outer edges tuck slightly UNDER the ground mesh surface: the terrain's
    // bilinear surface can bulge above the straight skirt edge between grid
    // samples, which would z-fight along the seam at grazing angles — burying
    // the outer edge hides the seam instead. The 20 cm gap below the ribbon
    // plane keeps ribbon/skirt boundary pixels out of depth-epsilon range too.
    const lx = px - nx * (hw + skirtW), lz = pz - nz * (hw + skirtW);
    const rx = px + nx * (hw + skirtW), rz = pz + nz * (hw + skirtW);
    const yL = groundHeight(lx, lz) - 0.12;
    const yR = groundHeight(rx, rz) - 0.12;
    const set = (c, x, y, z) => {
      positions[(i * cols + c) * 3 + 0] = x;
      positions[(i * cols + c) * 3 + 1] = y;
      positions[(i * cols + c) * 3 + 2] = z;
      uvs[(i * cols + c) * 2 + 0] = (x + z) / 7;
      uvs[(i * cols + c) * 2 + 1] = (x - z) / 7;
    };
    set(0, lx, yL, lz);
    set(1, px - nx * hw, yRoad, pz - nz * hw);
    set(2, px + nx * hw, yRoad, pz + nz * hw);
    set(3, rx, yR, rz);
    if (i < n - 1) {
      for (let c = 0; c < cols - 1; c++) {
        const a = i * cols + c;
        const b = (i + 1) * cols + c;
        // up-facing triangles for every strip (verified winding on axis-aligned roads)
        indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const roadTex = {
  dirt: () => 'dirt.png',
  street: () => 'asphalt.png',
  avenue: () => 'asphalt.png',
  highway: () => 'asphalt.png',
};
const TEX = new Map();
function texFor(type) {
  if (!TEX.has(type)) TEX.set(type, loadTexture(roadTex[type](), 1, 1));
  return TEX.get(type);
}

// Road materials are shared per (type, locked). Overlap handling is geometric
// (see endTrims / trimAtNode): ribbons abut at junctions instead of overlapping,
// and the world-affine UVs in ribbon/skirt geometry keep any residual coplanar
// overlap flicker-free (identical fragments). Per-segment y-jitter was tried
// and removed — it breaks the identical-fragment property and shimmers at
// distance, and a polygonOffset bias was tried before that (occludes cars at
// grazing angles). Constant lift per group only: locked roads ride above player
// roads so locked/player seams resolve deterministically up to max zoom.
function ribbonMaterial(type, locked) {
  const mat = new THREE.MeshLambertMaterial({ map: texFor(type), side: THREE.DoubleSide });
  // the asphalt texture is very dark — brighten with an over-unity tint so the
  // texture detail stays visible from the default camera
  const base = type === 'dirt' ? new THREE.Color(1.35, 1.25, 1.05) : new THREE.Color(2.0, 2.05, 2.1);
  mat.color = locked ? base.lerp(new THREE.Color(0.55, 0.58, 0.62), 0.45) : base;
  return mat;
}
const SKIRT_COLOR = new THREE.Color(0.62, 0.78, 0.45); // graded earth, slightly darker than grass

// --- junction trimming ----------------------------------------------------------

// Direction of a piece's arm at `node`: unit vector pointing AWAY from the
// node along the piece. Null when the node isn't this piece's endpoint.
function pieceArm(piece, node) {
  const isA = piece.a === node.key, isB = piece.b === node.key;
  if (!isA && !isB) return null;
  const pts = piece.pts, n = pts.length;
  const [inner, endp] = isA ? [pts[1], pts[0]] : [pts[n - 2], pts[n - 1]];
  const dx = inner.x - endp.x, dz = inner.z - endp.z;
  const l = Math.hypot(dx, dz) || 1;
  return { nx: dx / l, nz: dz / l };
}

// How far to pull this piece's ribbon end back from `node` so it never
// overlaps another road's ribbon: at every node exactly ONE road stays
// continuous (the widest one passing through; ties broken by smallest piece
// id) and every other piece is trimmed back to that road's edge — the trim
// distance is measured along the piece's own tangent so oblique junctions
// work too. Rendering-only: net.pts stay intact (lanes/traffic drive to the
// node); cars simply cross the continuous road's ribbon over the junction.
function trimAtNode(net, seg, node) {
  if (!node || node.segs.size <= 1) return 0;
  // group the pieces meeting at this node into roads (pieces collinear
  // through the node — opposite directions — belong to the same road)
  const groups = [];
  for (const id of node.segs) {
    const piece = net.segments.get(id);
    if (!piece) continue;
    const arm = pieceArm(piece, node);
    if (!arm) continue;
    const hw = roadWidth(ROAD_TYPES[piece.type]) / 2;
    let g = groups.find((gr) => Math.abs(gr.nx * arm.nx + gr.nz * arm.nz) > 0.985);
    if (!g) groups.push(g = { nx: arm.nx, nz: arm.nz, maxHw: hw, minId: id, pieces: 0 });
    g.maxHw = Math.max(g.maxHw, hw);
    g.minId = Math.min(g.minId, id);
    g.pieces++;
  }
  const myArm = pieceArm(seg, node);
  if (!myArm) return 0;
  const mine = groups.find((g) => Math.abs(g.nx * myArm.nx + g.nz * myArm.nz) > 0.985);
  const myGroupPieces = mine ? mine.pieces : 1;
  const others = groups.filter((g) => g !== mine);
  // distance from the node to a group's road edge along my own tangent
  const edgeDist = (g) => Math.min(g.maxHw / Math.max(Math.abs(myArm.nx * g.nz - myArm.nz * g.nx), 0.2), 60);
  if (myGroupPieces >= 2) {
    // my road passes through: yield only where another through road wins the
    // priority contest (the wider road continues; ties → smaller piece id)
    const through = others.filter((g) => g.pieces >= 2);
    if (!through.length) return 0; // side arms end here and trim instead
    const win = through.sort((a, b) => (b.maxHw - a.maxHw) || (a.minId - b.minId))[0];
    const iWin = (win.maxHw < mine.maxHw) || (win.maxHw === mine.maxHw && win.minId > mine.minId);
    return iWin ? 0 : edgeDist(win);
  }
  // my piece ENDS here: trim back to the through road's edge…
  const through = others.filter((g) => g.pieces >= 2);
  if (through.length) return Math.max(...through.map(edgeDist));
  // …or, at a corner (every piece ends here), only the higher-id piece yields
  if (others.length === 1) return mine.minId > others[0].minId ? edgeDist(others[0]) : 0;
  return 0;
}

// pull polyline endpoint i inward toward point j by `amount` (clamped)
function pullEnd(pts, i, j, amount) {
  const dx = pts[j].x - pts[i].x, dz = pts[j].z - pts[i].z;
  const l = Math.hypot(dx, dz) || 1;
  const a = Math.min(amount, l * 0.85);
  pts[i] = { x: pts[i].x + (dx / l) * a, z: pts[i].z + (dz / l) * a };
}

// rendering copy of a piece's polyline with its ends trimmed at junctions
function trimPolyline(pts, trimA, trimB) {
  if (trimA <= 0 && trimB <= 0) return pts;
  const out = pts.map((p) => ({ x: p.x, z: p.z }));
  if (trimA > 0 && out.length >= 2) pullEnd(out, 0, 1, trimA);
  if (trimB > 0 && out.length >= 2) pullEnd(out, out.length - 1, out.length - 2, trimB);
  return out;
}

export function rebuildRoads(scene, net) {
  const group = new THREE.Group();
  const segMeshes = new Map();
  const skirtMat = new THREE.MeshLambertMaterial({ map: texFor('dirt'), color: SKIRT_COLOR });
  for (const seg of net.segments.values()) {
    const def = ROAD_TYPES[seg.type];
    const lift = seg.locked ? 0.32 : 0.24;
    const trimA = trimAtNode(net, seg, net.nodes.get(seg.a));
    const trimB = trimAtNode(net, seg, net.nodes.get(seg.b));
    // embankment slope: connects the road edge down to the terrain on both
    // sides (trimmed further so skirt bands stay clear of the continuous road)
    const skirt = new THREE.Mesh(
      skirtGeometry(trimPolyline(seg.pts, trimA + 3, trimB + 3), roadWidth(def), lift, 2.4),
      skirtMat
    );
    skirt.receiveShadow = true;
    group.add(skirt);
    const mesh = new THREE.Mesh(
      ribbonGeometry(trimPolyline(seg.pts, trimA, trimB), roadWidth(def), lift),
      ribbonMaterial(seg.type, seg.locked)
    );
    mesh.receiveShadow = true;
    mesh.userData.segId = seg.id;
    group.add(mesh);
    segMeshes.set(seg.id, mesh);
  }
  scene.add(group);
  return { group, segMeshes };
}

export function disposeRoads(scene, built) {
  if (!built) return;
  scene.remove(built.group);
  built.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose(); // per-segment materials (skirtMat disposed repeatedly is fine)
  });
}

// --- trees -----------------------------------------------------------------------

export function createTrees(scene, net, map) {
  const rand = mulberry32(4242);
  const trees = []; // { x, z, y, s, kind, hidden }
  for (let i = 0; i < 2600 && trees.length < 420; i++) {
    const x = (rand() - 0.5) * 1900;
    const z = (rand() - 0.5) * 1900;
    const h = terrainH(x, z);
    if (h < 0.3 || h > 22 || isWater(x, z)) continue;
    // not inside (or near) districts
    let inDistrict = false;
    for (const d of map.districts) {
      const r = d.rect;
      if (x > r.minX - 10 && x < r.maxX + 10 && z > r.minZ - 10 && z < r.maxZ + 10) { inDistrict = true; break; }
    }
    if (inDistrict) continue;
    // not on roads
    let nearRoad = false;
    for (const seg of net.segments.values()) {
      for (let k = 0; k < seg.pts.length - 1; k++) {
        const a = seg.pts[k], b = seg.pts[k + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const L2 = dx * dx + dz * dz;
        let t = L2 > 1e-9 ? ((x - a.x) * dx + (z - a.z) * dz) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        if (Math.hypot(x - (a.x + t * dx), z - (a.z + t * dz)) < 13) { nearRoad = true; break; }
      }
      if (nearRoad) break;
    }
    if (nearRoad) continue;
    trees.push({ x, z, y: groundHeight(x, z), s: 0.7 + rand() * 0.9, kind: rand() < 0.55 ? 0 : 1, hidden: false });
  }

  const trunkGeo = new THREE.CylinderGeometry(0.35, 0.5, 2.6, 5);
  trunkGeo.translate(0, 1.3, 0);
  const canopyPine = new THREE.ConeGeometry(2.2, 5.2, 6);
  canopyPine.translate(0, 4.6, 0);
  const canopyLeaf = new THREE.IcosahedronGeometry(2.4, 0);
  canopyLeaf.translate(0, 4.4, 0);
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4f35 });
  const pineMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const leafMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

  const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  const pine = new THREE.InstancedMesh(canopyPine, pineMat, trees.length);
  const leaf = new THREE.InstancedMesh(canopyLeaf, leafMat, trees.length);
  trunk.castShadow = pine.castShadow = leaf.castShadow = true;
  trunk.frustumCulled = pine.frustumCulled = leaf.frustumCulled = false;
  scene.add(trunk, pine, leaf);

  const greens = [0x4e7d3a, 0x5c8f42, 0x43682f, 0x6b9a4a];
  const tmpM = new THREE.Matrix4();
  const tmpC = new THREE.Color();

  function update(netNow) {
    let pi = 0, li = 0, ti = 0;
    for (const t of trees) {
      // hide trees under roads (player may build over them)
      let hidden = false;
      for (const seg of netNow.segments.values()) {
        for (let k = 0; k < seg.pts.length - 1; k++) {
          const a = seg.pts[k], b = seg.pts[k + 1];
          const dx = b.x - a.x, dz = b.z - a.z;
          const L2 = dx * dx + dz * dz;
          let f = L2 > 1e-9 ? ((t.x - a.x) * dx + (t.z - a.z) * dz) / L2 : 0;
          f = Math.max(0, Math.min(1, f));
          if (Math.hypot(t.x - (a.x + f * dx), t.z - (a.z + f * dz)) < roadWidth(ROAD_TYPES[seg.type]) / 2 + 2.5) {
            hidden = true; break;
          }
        }
        if (hidden) break;
      }
      t.hidden = hidden;
      if (hidden) continue;
      tmpM.makeScale(t.s, t.s, t.s);
      tmpM.setPosition(t.x, t.y, t.z);
      trunk.setMatrixAt(ti++, tmpM);
      const canopy = t.kind === 0 ? pine : leaf;
      canopy.setMatrixAt(t.kind === 0 ? pi++ : li++, tmpM);
      tmpC.setHex(greens[(Math.random() * greens.length) | 0]);
      canopy.setColorAt(t.kind === 0 ? pi - 1 : li - 1, tmpC);
    }
    trunk.count = ti; pine.count = pi; leaf.count = li;
    trunk.instanceMatrix.needsUpdate = true;
    pine.instanceMatrix.needsUpdate = true;
    leaf.instanceMatrix.needsUpdate = true;
    if (pine.instanceColor) pine.instanceColor.needsUpdate = true;
    if (leaf.instanceColor) leaf.instanceColor.needsUpdate = true;
  }

  update(net);
  scene.add(new THREE.Group()); // placeholder no-op (keep API shape)
  return { update };
}

// --- district buildings -----------------------------------------------------------

export function createBuildings(scene, map, net) {
  const rand = mulberry32(90210);
  const bodies = { housing: [], commercial: [], industrial: [] };
  const roofs = []; // { x, z, y, rx, rz, h, color }
  const chimneys = [];
  const spots = []; // obstacle registry for build validation

  // candidate spots on a grid inside each district, away from streets
  for (const d of map.districts) {
    const r = d.rect;
    const kind = d.name.includes('Housing') ? 'housing'
      : d.name.includes('Commercial') ? 'commercial' : 'industrial';
    for (let gx = r.minX + 10; gx < r.maxX - 8; gx += 14) {
      for (let gz = r.minZ + 10; gz < r.maxZ - 8; gz += 14) {
        const x = gx + (rand() - 0.5) * 5, z = gz + (rand() - 0.5) * 5;
        // keep clear of streets
        let near = false;
        for (const seg of net.segments.values()) {
          for (let k = 0; k < seg.pts.length - 1; k++) {
            const a = seg.pts[k], b = seg.pts[k + 1];
            const dx = b.x - a.x, dz = b.z - a.z;
            const L2 = dx * dx + dz * dz;
            let t = L2 > 1e-9 ? ((x - a.x) * dx + (z - a.z) * dz) / L2 : 0;
            t = Math.max(0, Math.min(1, t));
            if (Math.hypot(x - (a.x + t * dx), z - (a.z + t * dz)) < roadWidth(ROAD_TYPES[seg.type]) / 2 + 4.5) {
              near = true; break;
            }
          }
          if (near) break;
        }
        if (near) continue;
        if (kind === 'housing') {
          const w = 4 + rand() * 2.5, l = 5 + rand() * 4, h = 3.2 + rand() * 2.6;
          bodies.housing.push({ x, z, w, l, h, rot: rand() < 0.5 ? 0 : Math.PI / 2, color: pickHousingColor(rand) });
          roofs.push({ x, z, w: w + 0.7, l: l + 0.7, h: 1.6 + rand() * 1.1, color: 0x8a4a3a });
          spots.push({ x, z, r: Math.max(w, l) * 0.75 + 2.5 });
        } else if (kind === 'commercial') {
          const w = 10 + rand() * 8, l = 10 + rand() * 8, h = 8 + rand() * 9;
          bodies.commercial.push({ x, z, w, l, h, rot: 0, color: pickCommercialColor(rand) });
          spots.push({ x, z, r: Math.max(w, l) * 0.75 + 2.5 });
        } else {
          const w = 14 + rand() * 14, l = 14 + rand() * 14, h = 7 + rand() * 5;
          bodies.industrial.push({ x, z, w, l, h, rot: 0, color: pickIndustrialColor(rand) });
          if (rand() < 0.6) chimneys.push({ x: x + w * 0.3, z: z + l * 0.25, h: 13 + rand() * 7 });
          spots.push({ x, z, r: Math.max(w, l) * 0.75 + 2.5 });
        }
      }
    }
  }

  const facadeMat = new THREE.MeshLambertMaterial({ map: loadTexture('facade.png', 2, 2), color: 0xffffff });
  const roofMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const chimneyMat = new THREE.MeshLambertMaterial({ color: 0x8a5a4a });

  function addInstanced(list, geo, yOffsetFor) {
    const mesh = new THREE.InstancedMesh(geo, facadeMat.clone(), Math.max(list.length, 1));
    mesh.count = list.length;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    const m = new THREE.Matrix4();
    list.forEach((b, i) => {
      m.makeRotationY(b.rot ?? 0);
      m.scale(new THREE.Vector3(b.w, b.h, b.l));
      m.setPosition(b.x, (b.h / 2) + yOffsetFor(b) + terrainH(b.x, b.z), b.z);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, new THREE.Color(b.color));
    });
    scene.add(mesh);
    return mesh;
  }

  // housing: boxes + pyramid roofs
  addInstanced(bodies.housing, new THREE.BoxGeometry(1, 1, 1), () => 0);
  const roofGeo = new THREE.ConeGeometry(0.72, 1, 4); // unit pyramid, scaled per roof
  roofGeo.rotateY(Math.PI / 4);
  const roofMesh = new THREE.InstancedMesh(roofGeo, roofMat, Math.max(roofs.length, 1));
  roofMesh.count = roofs.length;
  roofMesh.castShadow = true;
  roofMesh.frustumCulled = false;
  {
    const m = new THREE.Matrix4();
    roofs.forEach((rf, i) => {
      const body = bodies.housing[i];
      m.makeRotationY(body.rot ?? 0);
      m.scale(new THREE.Vector3(rf.w, rf.h, rf.l));
      m.setPosition(rf.x, body.h + rf.h / 2 + terrainH(rf.x, rf.z), rf.z);
      roofMesh.setMatrixAt(i, m);
      roofMesh.setColorAt(i, new THREE.Color(rf.color));
    });
  }
  scene.add(roofMesh);

  addInstanced(bodies.commercial, new THREE.BoxGeometry(1, 1, 1), () => 0);
  addInstanced(bodies.industrial, new THREE.BoxGeometry(1, 1, 1), () => 0);

  // industrial chimneys
  if (chimneys.length) {
    const cGeo = new THREE.CylinderGeometry(0.9, 1.3, 1, 6);
    const cMesh = new THREE.InstancedMesh(cGeo, chimneyMat, chimneys.length);
    cMesh.castShadow = true;
    const m = new THREE.Matrix4();
    chimneys.forEach((c, i) => {
      m.identity();
      m.scale(new THREE.Vector3(1, c.h, 1));
      m.setPosition(c.x, c.h / 2 + terrainH(c.x, c.z), c.z);
      cMesh.setMatrixAt(i, m);
    });
    scene.add(cMesh);
  }

  return { spots };
}

function pickHousingColor(rand) {
  const palette = [0xd9b38c, 0xc9d4c5, 0xd9c9a3, 0xb8c9d4, 0xd4b8b8, 0xe0d6c2];
  return palette[(rand() * palette.length) | 0];
}
function pickCommercialColor(rand) {
  const palette = [0x9fc4c0, 0xcfd8dc, 0xb8cfd9, 0xd9d0c0, 0xa8b8c4];
  return palette[(rand() * palette.length) | 0];
}
function pickIndustrialColor(rand) {
  const palette = [0x9aa4ac, 0x8a939c, 0xa3a8ad, 0x8f9aa8];
  return palette[(rand() * palette.length) | 0];
}
