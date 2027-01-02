// City rendering: textured terrain, water, district zones, road ribbons that
// follow terrain height, mountains, trees and procedural district buildings.
// Low-poly minimalist style; textures are subtle (see doc/art-pipeline.md).

import * as THREE from 'three';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { pathCum, samplePath, mulberry32 } from '../core/math2d.js';
import { height as heightField, groundHeight, setGroundGrid, isWater, waterLevel } from '../core/terrain.js';
import { cellRect, parseCell } from '../core/districts.js';
import { createWater } from './water.js';
import { layoutDistrictBuildings } from './buildingLayout.js';
import { procTexture, procNormal, setBump } from './proctex.js';

// everything that sits ON the terrain samples the ground mesh's surface
const terrainH = groundHeight;

// Shared horizon / fog colour: the sky dome's horizon, the fog and the
// fallback background all use it so distant terrain melts into the sky with
// no visible white seam.
export const SKY_HORIZON = 0xa9cbe8;

// --- helpers -----------------------------------------------------------------

// Procedural texture swap (noisetex.md P3): every former PNG name maps to a
// recipe rendered at boot — no bitmap assets. `mirrored` is kept for call-site
// compatibility, but a torus-tiling texture needs no mirror trick, so it only
// changes the wrap mode.
function loadTexture(file, repeatX = 1, repeatY = 1, mirrored = false) {
  const name = file.replace(/\.png$/i, '');
  const tex = procTexture(name);
  tex.wrapS = tex.wrapT = mirrored ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  return tex;
}

// P4: attach the recipe's normal map to a Lambert material (the ⚙ "Bump maps"
// toggle can detach it live — see proctex.js setBump). Returns the material.
function bump(material, recipeName, scale = 1) {
  material.normalMap = procNormal(recipeName);
  setBump(material, recipeName, scale);
  return material;
}

// --- scene setup ---------------------------------------------------------------

export function createCityScene(scene, districts) {
  // terrain: displaced plane following the height field (dense enough that roads
  // sampled from the same surface never dip under it). The sheet reaches out to
  // ±1600 m so the mountain rings sit on real terrain instead of a visible edge.
  const SEG = 260, SIZE = 3200;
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
  // grass: torus-tiling procedural texture — seamless everywhere, so plain
  // repeat tiling needs no mirrored-repeat crutch (noisetex.md P3)
  const groundTex = procTexture('grass');
  groundTex.wrapS = groundTex.wrapT = THREE.MirroredRepeatWrapping;
  groundTex.repeat.set(640, 640);
  groundTex.anisotropy = 8;
  const ground = new THREE.Mesh(
    groundGeo,
    // DoubleSide: the water's mirror camera looks at the world from below the
    // water plane, so an open height-field sheet would be backface-culled there
    bump(new THREE.MeshLambertMaterial({ map: groundTex, color: 0xdfe4d0, side: THREE.DoubleSide }), 'grass', 0.5)
  );
  ground.receiveShadow = true;
  scene.add(ground);

  // distant ground skirt: fills the area beyond the terrain sheet (SIZE) so
  // no background void shows below the horizon from edge / high views.
  const skirt = new THREE.Mesh(
    new THREE.CircleGeometry(5200, 64),
    new THREE.MeshLambertMaterial({ color: 0x9fb07e })
  );
  skirt.rotation.x = -Math.PI / 2;
  skirt.position.y = -2;
  scene.add(skirt);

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
  const waterFx = createWater(scene, { size: SIZE, level: waterLevel() });
  const water = waterFx.mesh;

  // district zones (translucent patches that follow the terrain surface) —
  // rebuilt whenever districts grow (G2) or the ground is re-displaced
  const zoneParts = [];
  // layer visibility (ui-overhaul.md §7, U6): the flags survive refreshDistricts
  // rebuilds — buildZones re-applies them to every new mesh
  const layerVis = { zones: true, labels: true };
  function buildZones(ds) {
    for (const d of ds.list) {
      // translucent zone patches follow the OWNED cells only (a multi-cell
      // district's bbox may contain unowned cells — those must stay grass, not
      // read as an empty lot)
      const zones = [];
      const zoneMat = new THREE.MeshLambertMaterial({
        color: d.color, transparent: true, opacity: 0.3, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide,
      });
      let cx = 0, cz = 0;
      const cells = [...d.cells].map(parseCell);
      for (const { i, j } of cells) {
        const cr = cellRect(i, j);
        const zx = (cr.minX + cr.maxX) / 2, zz = (cr.minZ + cr.maxZ) / 2;
        cx += zx; cz += zz;
        const geo = new THREE.PlaneGeometry(cr.maxX - cr.minX, cr.maxZ - cr.minZ, 8, 8);
        geo.rotateX(-Math.PI / 2);
        const p = geo.attributes.position;
        for (let k = 0; k < p.count; k++) {
          p.setY(k, groundHeight(p.getX(k) + zx, p.getZ(k) + zz) + 0.08);
        }
        geo.computeVertexNormals();
        const zone = new THREE.Mesh(geo, zoneMat);
        zone.position.set(zx, 0, zz);
        zone.userData.layer = 'zones';
        zone.visible = layerVis.zones;
        scene.add(zone);
        zones.push(zone);
      }
      // label centre = centroid of the owned cells (equals the bbox centre for
      // rectangular districts, stays inside the district for L-shapes)
      const labelCx = cells.length ? cx / cells.length : (d.rect.minX + d.rect.maxX) / 2;
      const labelCz = cells.length ? cz / cells.length : (d.rect.minZ + d.rect.maxZ) / 2;
      const label = makeDistrictLabel(d.name);
      label.sprite.userData.layer = 'labels';
      label.sprite.visible = layerVis.labels;
      // floating billboard over the district centre, clear of the tallest
      // buildings (mid-air, not hugging the edge at ground level)
      const labelY = groundHeight(labelCx, labelCz) + 26;
      label.sprite.position.set(labelCx, labelY, labelCz);
      scene.add(label.sprite);
      drawLabelBar(label.ctx, growthPct(d));
      label.tex.needsUpdate = true;
      zoneParts.push({ zones, zoneMat, label, district: d });
    }
  }
  buildZones(districts);

  // growth engine ticks every 2 s and meters move then — redraw the bars
  function updateBars(ds) {
    for (const part of zoneParts) {
      drawLabelBar(part.label.ctx, growthPct(part.district));
      part.label.tex.needsUpdate = true;
    }
  }

  // growth hook (G2): re-displace the ground from the updated flat zones,
  // re-register its surface, then rebuild the zone patches on top
  function refreshDistricts(ds) {
    const pos = groundGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const h = heightField(pos.getX(i), pos.getZ(i));
      samples[i] = h;
      pos.setY(i, h);
    }
    // the CPU-side attribute moved — flag it or the GPU keeps rendering the
    // OLD terrain while roads/zones/buildings ride the new heights (clip!)
    pos.needsUpdate = true;
    setGroundGrid(SIZE, SEG, samples);
    groundGeo.computeVertexNormals();
    for (const { zones, zoneMat, label } of zoneParts) {
      for (const zone of zones) {
        scene.remove(zone);
        zone.geometry.dispose();
      }
      zoneMat.dispose();
      scene.remove(label.sprite);
      label.tex.dispose();
      label.sprite.material.dispose();
    }
    zoneParts.length = 0;
    buildZones(ds);
  }

  const sky = createSky(scene);
  createInterstateEdge(scene);
  createMountains(scene);

  // hover picking for the district tooltip (G4, growth.md §6): raycast the
  // owned-cell zone patches and return the district under the NDC point.
  // zoneParts is rebuilt by refreshDistricts, so the raycast always sees the
  // live patches.
  const raycaster = new THREE.Raycaster();
  function pickZone(nx, ny, camera) {
    raycaster.setFromCamera({ x: nx, y: ny }, camera);
    const hit = raycaster.intersectObjects(zoneParts.flatMap((p) => p.zones), false)[0];
    if (!hit) return null;
    return zoneParts.find((p) => p.zones.includes(hit.object))?.district ?? null;
  }

  return {
    water,
    waterFx, // controller: setReflections() (settings.md S1) + update/dispose
    sky, // the sky dome mesh — daynight.js drives its palette/sun uniforms
    update(dt, camera = null) {
      waterFx.update(dt); // advances wave/ripple time uniforms
      // keep the sky sphere centred on the camera so it always surrounds the
      // view (and stays inside the camera's far plane at any pan distance)
      if (camera) sky.position.copy(camera.position);
    },
    refreshDistricts,
    updateBars,
    pickZone,
    // layer toggles (ui-overhaul.md §7, U6): flips every zone patch / label
    // sprite; refreshDistricts re-applies the flags to rebuilt meshes
    setZonesVisible(on) {
      layerVis.zones = !!on;
      for (const p of zoneParts) for (const z of p.zones) z.visible = layerVis.zones;
    },
    setLabelsVisible(on) {
      layerVis.labels = !!on;
      for (const p of zoneParts) p.label.sprite.visible = layerVis.labels;
    },
  };
}

// District label + growth-meter bar, ONE canvas sprite: the name plate (as
// before) and a subtle progress pill in a strip ABOVE it — drawn into the
// same canvas so the opaque plate can't cover the bar. The sprite floats
// mid-air over the district centre (buildZones positions it). The bar region
// is redrawn on growth ticks via updateBars(); meter/need drives the fill,
// and a full-but-stalled bar (capped/landlocked district) simply stays full.
const LABEL_W = 256, LABEL_H = 88, PLATE_H = 64, PLATE_Y = 24;
const BAR_X = 16, BAR_Y = 4, BAR_W = LABEL_W - 32, BAR_H = 16;

function makeDistrictLabel(text) {
  const canvas = document.createElement('canvas');
  canvas.width = LABEL_W; canvas.height = LABEL_H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(20,26,32,0.75)';
  ctx.fillRect(0, PLATE_Y, LABEL_W, PLATE_H);
  ctx.fillStyle = '#f2f4f6';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, LABEL_W / 2, PLATE_Y + PLATE_H / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  // the plate keeps its old 48×12 world size; the strip adds height above
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  sprite.scale.set(48, 12 * (LABEL_H / PLATE_H), 1);
  return { canvas, ctx, tex, sprite };
}

function growthPct(d) {
  return d.growth.need > 0 ? Math.max(0, Math.min(1, d.growth.meter / d.growth.need)) : 0;
}

function drawLabelBar(ctx, pct) {
  ctx.clearRect(BAR_X, BAR_Y, BAR_W, BAR_H);
  // track
  ctx.fillStyle = 'rgba(14, 20, 27, 0.72)';
  ctx.beginPath();
  ctx.roundRect(BAR_X, BAR_Y, BAR_W, BAR_H, 7);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // fill pill (hidden while empty) — HUD blue accent: pops on grass,
  // matches the toolbar's active highlight
  if (pct > 0.02) {
    ctx.fillStyle = '#5b9bd5';
    const fw = Math.max(BAR_H - 2, (BAR_W - 2) * pct);
    ctx.beginPath();
    ctx.roundRect(BAR_X + 1, BAR_Y + 1, fw, BAR_H - 2, 5.5);
    ctx.fill();
  }
}

// --- mountains -----------------------------------------------------------------

// --- sky dome -------------------------------------------------------------------
// Procedural sky map: zenith-to-horizon gradient, soft sun halo + disc, and a
// faint cloud layer. Rendered on a big inward-facing sphere so it surrounds the
// scene from every camera angle (and gets mirrored by the water reflection).
function createSky(scene) {
  const sunDir = new THREE.Vector3(180, 300, 120).normalize();
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uHorizon: { value: new THREE.Color(SKY_HORIZON) },
      uMid: { value: new THREE.Color(0x6fa6d8) },
      uZenith: { value: new THREE.Color(0x2d5f9e) },
      uGround: { value: new THREE.Color(0x9fb07e) },
      uSunDir: { value: sunDir },
      uSunColor: { value: new THREE.Color(0xfff4d6) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uHorizon, uMid, uZenith, uGround, uSunColor, uSunDir;
      varying vec3 vDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash(i), b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        vec3 dir = normalize(vDir);
        float h = dir.y;
        vec3 col;
        if (h >= 0.0) {
          float t = pow(clamp(h, 0.0, 1.0), 0.55);
          col = mix(uHorizon, uMid, smoothstep(0.0, 0.5, t));
          col = mix(col, uZenith, smoothstep(0.45, 1.0, t));
          // cheap two-octave cloud wisps, fading at the horizon and zenith
          vec2 cuv = dir.xz / (max(h, 0.05) + 0.28) * 1.4;
          float c = noise(cuv * 1.7 + vec2(3.1, 1.7)) * 0.65
                  + noise(cuv * 3.4 + vec2(-2.3, 4.9)) * 0.35;
          float cloud = smoothstep(0.52, 0.78, c)
            * smoothstep(0.02, 0.20, h) * (1.0 - smoothstep(0.70, 0.98, h));
          col = mix(col, vec3(1.0, 1.0, 0.985), cloud * 0.5);
        } else {
          // below the horizon: muted haze/land tone (no white void under the map)
          col = mix(uHorizon, uGround, smoothstep(0.0, -0.25, h));
        }
        float sd = max(dot(dir, normalize(uSunDir)), 0.0);
        col += uSunColor * pow(sd, 180.0) * 1.1;                    // soft halo
        col += uSunColor * smoothstep(0.9992, 0.9997, sd) * 1.4;   // sun disc
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(4200, 32, 16), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  scene.add(sky);
  return sky;
}

// --- distant mountains ----------------------------------------------------------
// One mountain = an irregular multi-peak heightfield patch (not a single cone):
// 2-3 summits blended with max(), a jagged circumferential rim and angular
// ridge noise, triangulated as flat-shaded low-poly facets. Overlapping the
// ring at different distances gives broken, mountain-like skyline silhouettes.
function mountainGeometry(rand, radius, height) {
  const N = 16, RINGS = 6;
  const nPeaks = 2 + ((rand() * 2) | 0);
  const peaks = [];
  for (let i = 0; i < nPeaks; i++) {
    const a = rand() * Math.PI * 2;
    const dist = i === 0 ? 0 : radius * (0.12 + rand() * 0.28);
    peaks.push({
      x: Math.cos(a) * dist,
      z: Math.sin(a) * dist,
      h: height * (i === 0 ? 1 : 0.5 + rand() * 0.35),
      r: radius * (i === 0 ? 0.95 : 0.5 + rand() * 0.25),
    });
  }
  const rim = [];
  const ridge = [];
  for (let k = 0; k < N; k++) {
    rim.push(radius * (0.78 + rand() * 0.36));
    ridge.push(0.82 + rand() * 0.36);
  }
  const heightAt = (x, z) => {
    let h = 0;
    for (const p of peaks) {
      const d = Math.hypot(x - p.x, z - p.z);
      const v = Math.max(0, 1 - d / p.r);
      h = Math.max(h, p.h * Math.pow(v, 1.45));
    }
    return h;
  };
  const rings = [[{ x: 0, y: height, z: 0 }]];
  for (let ri = 1; ri <= RINGS; ri++) {
    const t = ri / RINGS;
    const ring = [];
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2;
      const rr = rim[k] * t;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      const y = ri === RINGS ? -3 : heightAt(x, z) * ridge[k] * (1 - t * t * 0.85);
      ring.push({ x, y, z });
    }
    rings.push(ring);
  }
  const pos = [], uv = [];
  const push = (v) => {
    pos.push(v.x, v.y, v.z);
    uv.push(v.x / (radius * 2) + 0.5, v.z / (radius * 2) + 0.5);
  };
  for (let k = 0; k < N; k++) {
    push(rings[0][0]); push(rings[1][(k + 1) % N]); push(rings[1][k]);
  }
  for (let ri = 1; ri < RINGS; ri++) {
    for (let k = 0; k < N; k++) {
      const k1 = (k + 1) % N;
      const a = rings[ri][k], b = rings[ri][k1], c = rings[ri + 1][k], d = rings[ri + 1][k1];
      push(a); push(b); push(c);
      push(b); push(d); push(c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

function createMountains(scene) {
  const rand = mulberry32(1337);
  const mat = bump(new THREE.MeshLambertMaterial({ map: loadTexture('cliff.png', 3, 2), side: THREE.DoubleSide }), 'cliff', 1.2);
  const group = new THREE.Group();
  // Three overlapping rings (near ridges, mid range, far silhouette). Bases
  // overlap all the way around the horizon so no sky/background shows between
  // peaks, and no mountain is placed in front of the interstate tunnel mouths.
  const rings = [
    { count: 48, dMin: 1450, dMax: 1750, hMin: 170, hMax: 330, rMin: 190, rMax: 330 },
    { count: 56, dMin: 1850, dMax: 2400, hMin: 250, hMax: 460, rMin: 280, rMax: 470 },
    { count: 48, dMin: 2500, dMax: 3250, hMin: 340, hMax: 620, rMin: 400, rMax: 660 },
  ];
  rings.forEach((ring, ri) => {
    for (let i = 0; i < ring.count; i++) {
      const ang = (i / ring.count) * Math.PI * 2
        + (ri % 2 ? Math.PI / ring.count : 0)
        + (rand() - 0.5) * 0.12;
      const h = ring.hMin + rand() * (ring.hMax - ring.hMin);
      const r = ring.rMin + rand() * (ring.rMax - ring.rMin);
      let dist = ring.dMin + rand() * (ring.dMax - ring.dMin);
      let x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
      // keep the tunnel mouths readable: push a mountain back if its base
      // would swallow either portal
      for (const sz of [-1, 1]) {
        const dTunnel = Math.hypot(x - INTERSTATE_X, z - sz * MAP_EDGE_Z);
        if (dTunnel < r + 70) {
          dist += r + 70 - dTunnel;
          x = Math.cos(ang) * dist;
          z = Math.sin(ang) * dist;
        }
      }
      const mesh = new THREE.Mesh(mountainGeometry(rand, r, h), mat);
      mesh.position.set(x, -30, z);
      mesh.rotation.y = rand() * Math.PI;
      group.add(mesh);
    }
  });
  scene.add(group);
}

// --- interstate edge extension + tunnels ---------------------------------------
// testmap.js's drivable interstate ends at the portals (z = ±620). Visually the
// road continues to the map edge and disappears into a tunnel mouth, instead of
// stopping in the grass. This is scenery only: the portals stay the traffic
// entry/exit points, so demand, routing and the portal anchor tests are
// untouched.
const INTERSTATE_X = 260;
const INTERSTATE_PORTAL_Z = 620;
const MAP_EDGE_Z = 1294;

function createInterstateEdge(scene) {
  const def = ROAD_TYPES.highway;
  const w = roadWidth(def);
  const lift = 0.32; // same as a locked highway in rebuildRoads
  const mat = ribbonMaterial('highway', true);
  const group = new THREE.Group();
  for (const side of [-1, 1]) {
    const portal = { x: INTERSTATE_X, z: side * INTERSTATE_PORTAL_Z };
    const edge = { x: INTERSTATE_X, z: side * MAP_EDGE_Z };
    // direction of travel: north side runs toward the city (+z), south away (-z)
    const pts = side < 0 ? [edge, portal] : [portal, edge];
    const ribbon = new THREE.Mesh(ribbonGeometry(pts, w, lift, 7, 0), mat);
    ribbon.receiveShadow = true;
    group.add(ribbon);
    const mark = markingGeometry(pts, def, lift);
    if (mark.white) {
      const m = new THREE.Mesh(mark.white, MARK_MATS.white);
      m.receiveShadow = true;
      group.add(m);
    }
    if (mark.median) {
      const m = new THREE.Mesh(mark.median, MARK_MATS.highwayMedian);
      m.receiveShadow = true;
      group.add(m);
    }
  }
  scene.add(group);
  createTunnelPortals(scene);
}

function createTunnelPortals(scene) {
  const rockMat = bump(new THREE.MeshLambertMaterial({ map: loadTexture('cliff.png', 3, 2), side: THREE.DoubleSide }), 'cliff', 1.2);
  const frameMat = new THREE.MeshLambertMaterial({ map: loadTexture('cliff.png', 1, 1), color: 0x8f9296 });
  const darkMat = new THREE.MeshBasicMaterial({ color: 0x07090b });
  for (const side of [-1, 1]) {
    const zEdge = side * MAP_EDGE_Z;
    const gy = groundHeight(INTERSTATE_X, zEdge);
    const facing = -side; // mouth faces the map
    const mouthZ = zEdge + facing * 0.8;
    // dark tunnel opening (26 m wide × 11 m tall, bottom at road level)
    const mouth = new THREE.Mesh(new THREE.PlaneGeometry(26, 11), darkMat);
    mouth.position.set(INTERSTATE_X, gy + 5.5, mouthZ);
    if (facing < 0) mouth.rotation.y = Math.PI;
    scene.add(mouth);
    // rock portal frame: two jambs + lintel
    for (const sx of [-1, 1]) {
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(7, 15, 9), frameMat);
      jamb.position.set(INTERSTATE_X + sx * 16.5, gy + 6.5, mouthZ + facing * 0.5);
      jamb.castShadow = true;
      scene.add(jamb);
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(40, 6, 9), frameMat);
    lintel.position.set(INTERSTATE_X, gy + 13, mouthZ + facing * 0.5);
    lintel.castShadow = true;
    scene.add(lintel);
    // rock mass behind the mouth so it reads as a tunnel into the hillside
    const hill = new THREE.Mesh(mountainGeometry(mulberry32(side > 0 ? 0x91 : 0x92), 54, 56), rockMat);
    hill.position.set(INTERSTATE_X, gy - 3, zEdge + side * 68);
    scene.add(hill);
  }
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

// --- edge roughness (gravel roads) ----------------------------------------------
// Dirt/gravel road edges wobble laterally so the road-to-grass boundary reads
// as ragged gravel instead of a ruled line. The wobble is a deterministic 2D
// value noise sampled from WORLD positions (same doctrine as the world-affine
// UVs: pure function of position, so identical fragments stay identical), and
// the skirt reuses the ribbon's own wobbled edge columns, so the two meshes
// can never open a seam between them.

const ROUGH_STEP = 2.4; // densify step for rough edges (smooth wobble silhouette)
const ROUGH_FADE = 6;   // m: wobble fades to 0 this far from each ribbon end, so
                        // every end (junction cut, node, free end) stays a clean
                        // straight cross-section that meets pads/neighbors exactly
export const ROUGH_AMP = 0.55; // m: max lateral edge displacement
const EDGE_FEATHER = 1.2; // m: alpha-blended band beyond each gravel road edge
const SKIRT_W = 2.4;      // m: embankment skirt width (feather drapes onto it)

function ih32(n) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function vnoise2(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const h = (i, j) => ih32(Math.imul(i, 0x8da6b343) ^ Math.imul(j, 0xd8163841) ^ seed);
  const a = h(ix, iz), b = h(ix + 1, iz), c = h(ix, iz + 1), d = h(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}
// ±~1.4 combined wobble at two octaves (λ ≈ 5 m and 2.2 m), clamped to ±1
function edgeWobble(x, z, seed) {
  const v = (vnoise2(x / 5, z / 5, seed) - 0.5) * 2 + (vnoise2(x / 2.2, z / 2.2, seed ^ 0x9e37) - 0.5) * 0.9;
  return Math.max(-1, Math.min(1, v));
}

// Shared per-segment ribbon data: densified rows with base edge positions,
// crest heights and (rough mode) wobbled edge columns. ribbonGeometry and the
// rough skirtGeometry both consume this so their shared edge matches exactly.
function ribbonRows(pts, w, lift, rough = 0) {
  const hw = w / 2;
  const dpts = densifyPts(pts, rough > 0 ? ROUGH_STEP : 6);
  const n = dpts.length;
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(dpts[i].x - dpts[i - 1].x, dpts[i].z - dpts[i - 1].z);
  }
  const total = cum[n - 1];
  const rows = [];
  for (let i = 0; i < n; i++) {
    let dx, dz;
    if (i === 0) { dx = dpts[1].x - dpts[0].x; dz = dpts[1].z - dpts[0].z; }
    else if (i === n - 1) { dx = dpts[n - 1].x - dpts[n - 2].x; dz = dpts[n - 1].z - dpts[n - 2].z; }
    else { dx = dpts[i + 1].x - dpts[i - 1].x; dz = dpts[i + 1].z - dpts[i - 1].z; }
    const l = Math.hypot(dx, dz) || 1;
    const nx = -dz / l, nz = dx / l;
    const px = dpts[i].x, pz = dpts[i].z;
    const env = rough > 0 ? Math.min(1, Math.min(cum[i], total - cum[i]) / ROUGH_FADE) : 0;
    // each edge wobbles independently (meander + width variation); noise is
    // sampled at the UNDISPLACED base edge position so ribbon and skirt agree
    const jL = rough > 0 ? edgeWobble(px + nx * hw, pz + nz * hw, 0x51ed) * rough * env : 0;
    const jR = rough > 0 ? edgeWobble(px - nx * hw, pz - nz * hw, 0x27d4) * rough * env : 0;
    const y = roadSurfaceY(px, pz, nx, nz, hw) + lift;
    rows.push({
      px, pz, nx, nz, y, cum: cum[i],
      lx: px + nx * (hw + jL), lz: pz + nz * (hw + jL), // +n edge, wobbled
      rx: px - nx * (hw + jR), rz: pz - nz * (hw + jR), // −n edge, wobbled independently
    });
  }
  return { rows, total, rough };
}

// Ribbon geometry along a polyline (x,z). Lifts vertices above the terrain and
// adds WORLD-SPACE affine UVs (u = (x+z)/tile, v = (x−z)/tile at each vertex's
// own position). World-pinned UVs matter: split ribbon pieces overlap in a
// small square around every junction node, and with affine world UVs the
// overlapping fragments of same-material roads sample identical texels — so
// coplanar overlap can't z-fight visibly, no depth-bias hacks needed.
// y = lift above ground. rough > 0 (gravel): 4 columns per row — the road edge
// plus an alpha-feather band beyond it (see ribbonMaterial) — with a per-vertex
// `aT` fade attribute (0 at the edge, 1 at the band's outer boundary).
export function ribbonGeometry(pts, w, lift = 0.06, tileLen = 7, rough = 0) {
  const { rows } = ribbonRows(pts, w, lift, rough);
  const n = rows.length;
  const cols = rough > 0 ? 4 : 2;
  const positions = new Float32Array(n * cols * 3);
  const uvs = new Float32Array(n * cols * 2);
  const aT = rough > 0 ? new Float32Array(n * cols) : null;
  const indices = [];
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const set = (c, x, y, z, t) => {
      positions[(i * cols + c) * 3 + 0] = x;
      positions[(i * cols + c) * 3 + 1] = y;
      positions[(i * cols + c) * 3 + 2] = z;
      uvs[(i * cols + c) * 2 + 0] = (x + z) / tileLen;
      uvs[(i * cols + c) * 2 + 1] = (x - z) / tileLen;
      if (aT) aT[i * cols + c] = t;
    };
    if (rough > 0) {
      // feather band width varies with noise (patchy fade), but the outer
      // boundary always lands exactly at alpha 0 — no visible polygon edge.
      // The band is draped onto the skirt slope (linear between the skirt's
      // inner column at y−0.2 and its outer column at ground−0.12) so it never
      // floats above the embankment at grazing angles.
      const fL = EDGE_FEATHER * (0.8 + 0.35 * edgeWobble(r.lx + r.nx * EDGE_FEATHER, r.lz + r.nz * EDGE_FEATHER, 0x33c7));
      const fR = EDGE_FEATHER * (0.8 + 0.35 * edgeWobble(r.rx - r.nx * EDGE_FEATHER, r.rz - r.nz * EDGE_FEATHER, 0x5f17));
      const olx = r.lx + r.nx * fL, olz = r.lz + r.nz * fL;
      const orx = r.rx - r.nx * fR, orz = r.rz - r.nz * fR;
      const yOutL = (r.y - 0.2) + ((groundHeight(olx, olz) - 0.12) - (r.y - 0.2)) * (fL / SKIRT_W);
      const yOutR = (r.y - 0.2) + ((groundHeight(orx, orz) - 0.12) - (r.y - 0.2)) * (fR / SKIRT_W);
      set(0, olx, yOutL, olz, 1);
      set(1, r.lx, r.y, r.lz, 0);
      set(2, r.rx, r.y, r.rz, 0);
      set(3, orx, yOutR, orz, 1);
    } else {
      set(0, r.lx, r.y, r.lz);
      set(1, r.rx, r.y, r.rz);
    }
    if (i < n - 1) {
      for (let c = 0; c < cols - 1; c++) {
        const a = i * cols + c;
        // same up-facing pattern as the 2-column ribbon, per strip (lateral
        // column direction is consistently −n): (c_i, c_{i+1}, c+1_i), …
        indices.push(a, a + cols, a + 1, a + cols, a + cols + 1, a + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (aT) geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// road surface height at one cross-section: the highest ground sample across
// the road rectangle. Sampled DENSELY (lateral × along): the terrain mesh is
// bilinear between its grid samples and can bulge well above a sparse max-of-3
// sampling — at grazing camera angles such bulges occlude the ribbon and read
// as gaps at junction seams (verified via downward raycasts). A dense crest
// keeps the ribbon (and the paint riding it) above the rendered terrain.
export function roadSurfaceY(px, pz, nx, nz, hw) {
  const tx = nz, tz = -nx; // along-track tangent from the cross-section normal
  let m = -Infinity;
  for (let i = 0; i <= 6; i++) {
    const u = -hw + (2 * hw * i) / 6;
    for (let j = -1; j <= 1; j++) {
      const x = px + nx * u + tx * j, z = pz + nz * u + tz * j;
      const h = groundHeight(x, z);
      if (h > m) m = h;
    }
  }
  return m;
}

// Embankment skirt: a graded slope from each road edge down to the terrain.
// Four vertex columns per polyline point: [left-outer, left-inner, right-inner,
// right-outer]; inner columns sit just under the road surface, outer columns
// exactly on the ground mesh surface — so the skirt always meets the terrain.
// UVs are world-affine (same scheme as ribbonGeometry) so overlapping skirt
// pieces of identically-oriented roads render identically.
// rough > 0 (gravel): the skirt is built from the RIBBON's own rows, so its
// inner columns are the ribbon's wobbled edge itself (no seam possible), and
// only the buried outer edge gets an independent wobble for a ragged
// road-to-grass boundary. Rows within 3 m of the ribbon ends are dropped —
// the old "trim 3 m extra" clearance to the junction pad, expressed in rows.
export function skirtGeometry(pts, w, lift, skirtW = 2.4, rough = 0) {
  if (rough > 0) {
    const hw = w / 2;
    const { rows, total } = ribbonRows(pts, w, lift, rough);
    const kept = rows.filter((r) => r.cum >= 3 && total - r.cum >= 3);
    const n = kept.length;
    const cols = 4;
    const positions = new Float32Array(Math.max(n, 2) * cols * 3);
    const uvs = new Float32Array(Math.max(n, 2) * cols * 2);
    const indices = [];
    for (let i = 0; i < n; i++) {
      const r = kept[i];
      // outer edges wobble independently (noise at their own base positions);
      // they are buried 12 cm below the terrain, so no end envelope is needed
      const oR = edgeWobble(r.px - r.nx * (hw + skirtW), r.pz - r.nz * (hw + skirtW), 0x1d3b) * rough * 0.8;
      const oL = edgeWobble(r.px + r.nx * (hw + skirtW), r.pz + r.nz * (hw + skirtW), 0x7ab1) * rough * 0.8;
      const set = (c, x, y, z) => {
        positions[(i * cols + c) * 3 + 0] = x;
        positions[(i * cols + c) * 3 + 1] = y;
        positions[(i * cols + c) * 3 + 2] = z;
        uvs[(i * cols + c) * 2 + 0] = (x + z) / 7;
        uvs[(i * cols + c) * 2 + 1] = (x - z) / 7;
      };
      // column layout identical to straight mode: [outer −n, inner −n, inner +n, outer +n];
      // inner columns ARE the ribbon's wobbled edges, 20 cm below its plane
      const ronx = r.px - r.nx * (hw + skirtW + oR), ronz = r.pz - r.nz * (hw + skirtW + oR);
      set(0, ronx, groundHeight(ronx, ronz) - 0.12, ronz);
      set(1, r.rx, r.y - 0.2, r.rz);
      set(2, r.lx, r.y - 0.2, r.lz);
      const ropx = r.px + r.nx * (hw + skirtW + oL), ropz = r.pz + r.nz * (hw + skirtW + oL);
      set(3, ropx, groundHeight(ropx, ropz) - 0.12, ropz);
      if (i < n - 1) {
        for (let c = 0; c < cols - 1; c++) {
          const a = i * cols + c;
          const b = (i + 1) * cols + c;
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

// --- lane markings & median strips ----------------------------------------------
// Paint and medians are thin flat strips riding a fixed lift ABOVE the road
// ribbon plane (same constant-lift doctrine as the locked/player groups: no
// jitter, no polygonOffset). They use the same junction trims as the ribbon,
// and their materials are UNTEXTURED solid colors — any residual coplanar
// overlap of same-color strips renders identical fragments, so it cannot
// flicker (same argument as the world-affine UVs on textured ribbons).

const MARK_LIFT = 0.08; // above the ribbon plane (matches the locked/player 8 cm separation)

const MARK_MATS = {
  white: new THREE.MeshLambertMaterial({ color: 0xeceadf }),
  avenueMedian: new THREE.MeshLambertMaterial({ color: 0xb7b0a0 }),  // pale concrete
  highwayMedian: new THREE.MeshLambertMaterial({ color: 0x74904f }), // graded grass
};

// Build all marking strips for one segment into a single BufferGeometry.
// strips: [{ s0, s1, offset, w }] in arc-length space along the (trimmed)
// segment polyline; offset is signed lateral shift, + = right of travel.
// tris: painted triangles (one-way arrowheads) as [p0, p1, p2] world points
// with y already set — winding is auto-fixed up-facing.
function stripsToGeometry(strips, center, cum, yAt, yLift, tris = []) {
  const positions = [], uvs = [], indices = [];
  let base = 0;
  for (const st of strips) {
    const n = Math.max(1, Math.ceil((st.s1 - st.s0) / 2));
    const cols = [];
    for (let k = 0; k <= n; k++) {
      const s = st.s0 + ((st.s1 - st.s0) * k) / n;
      const r = samplePath(center, cum, s);
      cols.push({ x: r.x, z: r.z, nx: -r.tz, nz: r.tx, y: yAt(s) + yLift });
    }
    const hw = st.w / 2;
    const vi = base;
    for (let i = 0; i < cols.length; i++) {
      const p = cols[i];
      // column order matches ribbonGeometry (even = +normal side) so the
      // triangle winding — verified up-facing there — stays up-facing here
      const ax = p.x + p.nx * (st.offset + hw), az = p.z + p.nz * (st.offset + hw);
      const bx = p.x + p.nx * (st.offset - hw), bz = p.z + p.nz * (st.offset - hw);
      positions.push(ax, p.y, az, bx, p.y, bz);
      uvs.push((ax + az) / 7, (ax - az) / 7, (bx + bz) / 7, (bx - bz) / 7);
      if (i < cols.length - 1) {
        const a = vi + i * 2;
        indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      }
    }
    base += cols.length * 2;
  }
  for (const t of tris) {
    // flip to a +y winding (computeVertexNormals takes the facing from this)
    const up = (t[1].z - t[0].z) * (t[2].x - t[0].x) - (t[1].x - t[0].x) * (t[2].z - t[0].z);
    const v = up < 0 ? [t[0], t[2], t[1]] : t;
    const vi = positions.length / 3;
    for (const p of v) {
      positions.push(p.x, p.y, p.z);
      uvs.push((p.x + p.z) / 7, (p.x - p.z) / 7);
    }
    indices.push(vi, vi + 1, vi + 2);
  }
  if (!positions.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// White paint (center dashes, lane dividers, edge lines) + median strip for a
// road type. Returns { white: BufferGeometry|null, median: BufferGeometry|null }.
export function markingGeometry(pts, def, lift) {
  if (def.key === 'dirt') return { white: null, median: null };
  const center = densifyPts(pts, 6);
  if (center.length < 2) return { white: null, median: null };
  const cum = pathCum(center);
  const total = cum.at(-1);
  const hw = roadWidth(def) / 2;
  // per-vertex ribbon surface height (the crest), exactly like ribbonGeometry,
  // so paint rides the same embankment plane the ribbon was built on
  const ys = [];
  for (let i = 0; i < center.length; i++) {
    let dx, dz;
    if (i === 0) { dx = center[1].x - center[0].x; dz = center[1].z - center[0].z; }
    else if (i === center.length - 1) { dx = center[i].x - center[i - 1].x; dz = center[i].z - center[i - 1].z; }
    else { dx = center[i + 1].x - center[i - 1].x; dz = center[i + 1].z - center[i - 1].z; }
    const l = Math.hypot(dx, dz) || 1;
    ys.push(roadSurfaceY(center[i].x, center[i].z, -dz / l, dx / l, hw));
  }
  const yAt = (s) => {
    const t = Math.max(0, Math.min(total, s));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= t) lo = mid; else hi = mid; }
    const f = (t - cum[lo]) / ((cum[hi] - cum[lo]) || 1);
    return ys[lo] * (1 - f) + ys[hi] * f;
  };

  const strips = [];
  const dash = (offset, w, dashLen, gap) => {
    for (let s = 0; s < total - 0.4; s += dashLen + gap) {
      const e = Math.min(s + dashLen, total);
      if (e - s > 0.4) strips.push({ s0: s, s1: e, offset, w });
    }
  };
  const solid = (offset, w) => { if (total > 0.4) strips.push({ s0: 0, s1: total, offset, w }); };

  const laneEdge = def.median / 2 + def.lanesPerDir * def.laneW;
  let medianStrip = null;
  // painted travel-direction arrowheads for one-way roads (known issue #10):
  // the lane center gets a chevron every ~14 m pointing along the polyline,
  // and there is no center line (a single direction has nothing to divide)
  const tris = [];
  if (def.oneway) {
    const mid = def.median / 2 + def.laneW / 2;
    for (let s = 4; s < total - 4; s += 14) {
      const tipS = Math.min(s + 3.2, total - 1);
      const at = (ss) => {
        const r = samplePath(center, cum, ss);
        // samplePath returns the tangent (tx, tz); lateral = (-tz, tx)
        return { x: r.x - r.tz * mid, z: r.z + r.tx * mid, y: yAt(ss) + lift + MARK_LIFT };
      };
      const a = at(s), tip = at(tipS);
      const dirx = tip.x - a.x, dirz = tip.z - a.z;
      const l = Math.hypot(dirx, dirz) || 1;
      const nx = -dirz / l, nz = dirx / l; // lateral
      tris.push([
        { x: tip.x, y: tip.y, z: tip.z },
        { x: a.x + nx * 1.3, y: a.y, z: a.z + nz * 1.3 },
        { x: a.x - nx * 1.3, y: a.y, z: a.z - nz * 1.3 },
      ]);
    }
  } else if (def.median > 0) {
    // avenue/highway: a physical median instead of a painted center line
    medianStrip = { s0: 0, s1: total, offset: 0, w: Math.max(def.median - 0.5, 0.6) };
  } else {
    dash(0, 0.28, 3, 3); // two-way center line
  }
  for (let li = 1; li < def.lanesPerDir; li++) {
    const off = def.median / 2 + def.laneW * li;
    const seg = def.key === 'highway' ? [6, 6] : [2.5, 2.5];
    dash(off, 0.22, seg[0], seg[1]);
    dash(-off, 0.22, seg[0], seg[1]);
  }
  solid(laneEdge + 0.15, 0.3);  // edge lines, inside the shoulder band
  solid(-(laneEdge + 0.15), 0.3);

  return {
    white: stripsToGeometry(strips, center, cum, yAt, lift + MARK_LIFT, tris),
    median: medianStrip ? stripsToGeometry([medianStrip], center, cum, yAt, lift + MARK_LIFT) : null,
  };
}

// --- junction pads ---------------------------------------------------------------
// When an arm is trimmed back from a junction, its end is cut perpendicular to
// its own tangent, but the through road's edge line runs along the through
// road's own direction. Unless the two directions are perpendicular AND the
// widths match, the cut leaves triangular grass wedges at the contact (clearly
// visible at 45° junctions). The pad is a flat polygon at the node that covers
// the whole junction pad area: fan from the node over every arm's cross-section
// endpoints at their cut positions. Rendering-only (lane graph untouched).

// Build pad geometry from the arm descriptions of one junction node.
// arms: [{ nx, nz, hw, trim }] — arm direction AWAY from the node, road
// halfwidth, trim distance along the arm from the node (0 = passes through).
// lift: the pad plane's lift above groundHeight (max of the pieces' lifts).
export function junctionPadGeometry(node, arms, lift) {
  const pts = [];
  for (const a of arms) {
    const tx = a.nz, tz = -a.nx; // lateral to the arm
    for (const s of [-a.hw, a.hw]) {
      pts.push({
        x: node.x + a.nx * a.trim + tx * s,
        z: node.z + a.nz * a.trim + tz * s,
      });
    }
  }
  if (pts.length < 4) return null;
  pts.sort((p, q) => Math.atan2(p.z - node.z, p.x - node.x) - Math.atan2(q.z - node.z, q.x - node.x));
  const oy = Math.max(groundHeight(node.x, node.z), ...pts.map((p) => groundHeight(p.x, p.z))) + lift;
  // vertex 0 = node (fan center), ring vertices 1..n around it
  const positions = [node.x, oy, node.z];
  const uvs = [(node.x + node.z) / 7, (node.x - node.z) / 7];
  const indices = [];
  for (let i = 0; i < pts.length; i++) {
    positions.push(pts[i].x, oy, pts[i].z);
    uvs.push((pts[i].x + pts[i].z) / 7, (pts[i].x - pts[i].z) / 7);
    if (i > 0) indices.push(0, i, i + 1);
  }
  indices.push(0, pts.length, 1); // close the ring
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const roadTex = {
  // gravel: raw output + MirroredRepeatWrapping (mirror-tiled like the terrain
  // grass) — the blend-band crossfade of the normal pipeline averages the
  // gravel grain away, leaving a flat color
  dirt: () => 'gravel.png',
  street: () => 'asphalt.png',
  avenue: () => 'asphalt.png',
  highway: () => 'asphalt.png',
  oneway: () => 'asphalt.png',
};
const TEX = new Map();
function texFor(type) {
  if (!TEX.has(type)) TEX.set(type, loadTexture(roadTex[type](), 1, 1, type === 'dirt'));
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
function ribbonMaterial(type, locked, rough = 0) {
  const alpha = rough > 0;
  const mat = bump(new THREE.MeshLambertMaterial({
    map: texFor(type),
    side: THREE.DoubleSide,
    ...(alpha ? { transparent: true } : {}),
  }), type === 'dirt' ? 'gravel' : 'asphalt', 0.6);
  // the asphalt texture is very dark — brighten with an over-unity tint so the
  // texture detail stays visible from the default camera
  const base = type === 'dirt' ? new THREE.Color(1.35, 1.25, 1.05) : new THREE.Color(2.0, 2.05, 2.1);
  mat.color = locked ? base.lerp(new THREE.Color(0.55, 0.58, 0.62), 0.45) : base;
  if (alpha) {
    // gravel roads alpha-blend into their skirt/shoulder: a `aT` vertex
    // attribute (0 at the road edge, 1 at the feather band's outer boundary)
    // drives a smoothstep fade in the fragment shader. The band's outer
    // boundary is always exactly alpha 0, so the polygon edge itself never
    // shows. Opaque pass (skirts, pads, terrain) renders first; the ribbon
    // blends over it — depthWrite stays on so depth stays deterministic.
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', 'attribute float aT;\nvarying float vT;\n#include <common>')
        .replace('#include <begin_vertex>', 'vT = aT;\n#include <begin_vertex>');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', 'varying float vT;\n#include <common>')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= 1.0 - smoothstep(0.0, 1.0, vT);');
    };
    mat.customProgramCacheKey = () => 'ribbon-alpha';
  }
  return mat;
}
const SKIRT_COLOR = new THREE.Color(0.62, 0.78, 0.45); // graded earth, slightly darker than grass

// --- junction trimming ----------------------------------------------------------

// Group the pieces meeting at `node` into roads (pieces collinear through the
// node — opposite directions — belong to the same road).
function nodeGroups(net, node) {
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
  return groups;
}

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
// continuous (the widest one through it — or, where every road ends, the
// widest one present; ties broken by smallest piece id) and every other
// piece is trimmed back to that road's edge — the trim
// distance is measured along the piece's own tangent so oblique junctions
// work too. Rendering-only: net.pts stay intact (lanes/traffic drive to the
// node); cars simply cross the continuous road's ribbon over the junction.
function trimAtNode(net, seg, node) {
  if (!node || node.segs.size <= 1) return 0;
  const groups = nodeGroups(net, node);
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
  // …or, when every road ends here (corner or Y junction), the same priority
  // contest runs among ALL groups: the widest road stays continuous (ties →
  // smallest piece id) and every other arm trims back to its edge, so the
  // junction pad has trimmed cuts to fill instead of bare overlapping ribbons
  const win = groups.slice().sort((a, b) => (b.maxHw - a.maxHw) || (a.minId - b.minId))[0];
  const iWin = mine && (win === mine || (win.maxHw === mine.maxHw && win.minId > mine.minId));
  return iWin ? 0 : edgeDist(win);
}

// How far this piece's PAINT (edge lines, dashes, median) must stop short of
// `node` so every junction square reads as bare asphalt. Even when the road's
// ribbon passes through the junction untrimmed (it wins the contest), its
// paint would run straight across the pad — the crossing then reads as two
// overlapped strips instead of an intersection. The pad reaches along this
// road's axis as far as the farthest other road's edge, so the paint pulls
// back by exactly that much, and never less than the ribbon trim (which
// already stops losing arms at the square).
function markTrimAtNode(net, seg, node) {
  if (!node || node.segs.size <= 1) return 0;
  const groups = nodeGroups(net, node);
  const myArm = pieceArm(seg, node);
  if (!myArm) return 0;
  const mine = groups.find((g) => Math.abs(g.nx * myArm.nx + g.nz * myArm.nz) > 0.985);
  let t = 0;
  for (const g of groups) {
    if (g === mine) continue;
    t = Math.max(t, Math.min(g.maxHw / Math.max(Math.abs(myArm.nx * g.nz - myArm.nz * g.nx), 0.2), 60));
  }
  return t;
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
    const rough = def.key === 'dirt' ? ROUGH_AMP : 0; // gravel: ragged edges
    const trimA = trimAtNode(net, seg, net.nodes.get(seg.a));
    const trimB = trimAtNode(net, seg, net.nodes.get(seg.b));
    const trimmed = trimPolyline(seg.pts, trimA, trimB);
    // embankment slope: connects the road edge down to the terrain on both
    // sides. Rough mode builds it from the ribbon's own polyline (the skirt
    // drops rows near the ends itself to stay clear of the junction pad);
    // straight mode keeps the extra 3 m trim
    const skirtPts = rough ? trimmed : trimPolyline(seg.pts, trimA + 3, trimB + 3);
    const skirt = new THREE.Mesh(
      skirtGeometry(skirtPts, roadWidth(def), lift, SKIRT_W, rough),
      skirtMat
    );
    skirt.receiveShadow = true;
    group.add(skirt);
    const mesh = new THREE.Mesh(
      ribbonGeometry(trimmed, roadWidth(def), lift, 7, rough),
      // junction pads below keep the plain opaque material (no aT attribute)
      ribbonMaterial(seg.type, seg.locked, rough)
    );
    mesh.receiveShadow = true;
    mesh.userData.segId = seg.id;
    if (rough) mesh.renderOrder = -1; // alpha ribbon: draw before district zone overlays so zones tint it like opaque roads
    group.add(mesh);
    segMeshes.set(seg.id, mesh);
    // paint + median: pulled back past the junction square on BOTH ends so
    // every crossing shows a bare asphalt intersection instead of the through
    // road's paint running across it (the ribbon itself keeps its own trim)
    const markA = Math.max(trimA, markTrimAtNode(net, seg, net.nodes.get(seg.a)));
    const markB = Math.max(trimB, markTrimAtNode(net, seg, net.nodes.get(seg.b)));
    const mark = markingGeometry(trimPolyline(seg.pts, markA, markB), def, lift);
    if (mark.white) {
      const m = new THREE.Mesh(mark.white, MARK_MATS.white);
      m.receiveShadow = true;
      group.add(m);
    }
    if (mark.median) {
      const m = new THREE.Mesh(
        mark.median,
        seg.type === 'avenue' ? MARK_MATS.avenueMedian : MARK_MATS.highwayMedian
      );
      m.receiveShadow = true;
      group.add(m);
    }
  }
  // junction pads: fill the wedge gaps left where trimmed arms meet the
  // through road's edge (perpendicular cuts vs oblique edge lines)
  for (const node of net.nodes.values()) {
    if (node.segs.size < 2) continue;
    const arms = [];
    let anyTrim = 0, anyLocked = false, widest = null, maxHw = 0, maxLift = 0;
    for (const id of node.segs) {
      const seg = net.segments.get(id);
      if (!seg) continue;
      const arm = pieceArm(seg, node);
      if (!arm) continue;
      const def = ROAD_TYPES[seg.type];
      const hw = roadWidth(def) / 2;
      const trim = trimAtNode(net, seg, node);
      arms.push({ nx: arm.nx, nz: arm.nz, hw, trim });
      if (trim > anyTrim) anyTrim = trim;
      anyLocked = anyLocked || seg.locked;
      if (hw > maxHw) { maxHw = hw; widest = seg.type; }
      maxLift = Math.max(maxLift, seg.locked ? 0.32 : 0.24);
    }
    if (!anyTrim || !widest) continue;
    const geo = junctionPadGeometry(node, arms, maxLift);
    if (!geo) continue;
    const pad = new THREE.Mesh(geo, ribbonMaterial(widest, anyLocked));
    pad.receiveShadow = true;
    group.add(pad);
  }
  scene.add(group);
  return { group, segMeshes };
}

// marking materials are module-level and shared across rebuilds — never dispose
const SHARED_MATS = new Set(Object.values(MARK_MATS));

export function disposeRoads(scene, built) {
  if (!built) return;
  scene.remove(built.group);
  built.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material && !SHARED_MATS.has(o.material)) o.material.dispose(); // per-segment materials
  });
}

// --- trees -----------------------------------------------------------------------

export function createTrees(scene, net, districts) {
  const rand = mulberry32(4242);
  const trees = []; // { x, z, y, s, kind, hidden }
  for (let i = 0; i < 2600 && trees.length < 420; i++) {
    const x = (rand() - 0.5) * 1900;
    const z = (rand() - 0.5) * 1900;
    const h = terrainH(x, z);
    if (h < 0.3 || h > 22 || isWater(x, z)) continue;
    // not inside (or near) districts
    let inDistrict = false;
    for (const d of districts.list) {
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

  // after terrain changes (district growth re-displaces the ground), trees
  // outside the changed zones may float/sink — re-sample their ground height
  function refresh() {
    for (const t of trees) t.y = groundHeight(t.x, t.z);
    update(net);
  }

  update(net);
  scene.add(new THREE.Group()); // placeholder no-op (keep API shape)
  return { update, refresh };
}

// --- district buildings -----------------------------------------------------------
//
// Placement is generic (grid + street clearance per district); the buildings
// themselves come from the modular factory in js/render/houses.js, which
// returns per-building part lists. Parts are merged into InstancedMesh pools
// keyed by (geometry, material), so the whole city is a handful of draw calls.

export function createBuildings(scene, districts, net) {
  const spots = []; // obstacle registry for build validation
  let meshes = [];  // InstancedMesh pools from the last assemble

  function assemble(ds, n) {
    // dispose the previous pools (geometries/materials are per-assemble)
    for (const mesh of meshes) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    meshes = [];
    spots.length = 0;

    // candidate spots are planned per owned cell (see buildingLayout.js) so
    // every annexed cell gets buildings regardless of the district's grid phase
    const buildings = layoutDistrictBuildings(ds, n);
    for (const b of buildings) {
      // obstacle registry: rect test in buildtools (r kept as a coarse
      // circle fallback for anything still reading it) + the inspector meta
      // (M6: kind/districtName/seed/w/l/h ride along — extra fields are
      // ignored by the rect validation)
      spots.push({
        x: b.x, z: b.z, ex: b.ex, ez: b.ez, r: b.r,
        rot: b.rot,
        kind: b.kind, districtName: b.districtName, seed: b.seed, w: b.w, l: b.l, h: b.h,
      });
    }

    meshes = assembleBuildings(scene, buildings);
  }

  assemble(districts, net);
  // growth rebuild: same spots array identity (buildtools reads it live)
  return { spots, rebuild: (ds, n) => { assemble(ds, n); return spots; } };
}

// Unit geometries shared by every pool; parts are scaled per instance.
function gableRoofGeometry() {
  // unit gable roof centered on origin: footprint [-0.5, 0.5]^2, eaves at
  // y = -0.5, ridge at y = +0.5 running along z. Non-indexed → flat facets.
  const A = [-0.5, -0.5, -0.5], B = [0.5, -0.5, -0.5], C = [0.5, -0.5, 0.5], D = [-0.5, -0.5, 0.5];
  const R0 = [0, 0.5, -0.5], R1 = [0, 0.5, 0.5];
  const tris = [
    R1, C, B, R1, B, R0, // +x slope
    R0, A, D, R0, D, R1, // -x slope
    A, R0, B, C, R1, D, // gable ends
  ];
  const pos = new Float32Array(tris.length * 3);
  tris.forEach((v, i) => pos.set(v, i * 3));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function assembleBuildings(scene, buildings) {
  const geos = {
    box: new THREE.BoxGeometry(1, 1, 1),
    pyramid: (() => { const g = new THREE.ConeGeometry(0.72, 1, 4); g.rotateY(Math.PI / 4); return g; })(),
    gable: gableRoofGeometry(),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
  };
  // one material per part-mat key; tinted pools get per-instance colors
  const mats = {
    wall: { mat: bump(new THREE.MeshLambertMaterial({ map: loadTexture('facade.png', 2, 2) }), 'facade', 0.6), tint: true, cast: true },
    trim: { mat: new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cast: true },
    roof: { mat: new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cast: true },
    metal: { mat: new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cast: true },
    concrete: { mat: new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cast: true },
    door: { mat: new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cast: true },
    glass: { mat: new THREE.MeshLambertMaterial({ color: 0x26313d }), tint: false, cast: false },
    lit: { mat: new THREE.MeshLambertMaterial({ color: 0x584a2e, emissive: 0xffc26e, emissiveIntensity: 0.5 }), tint: false, cast: false },
  };

  // bucket every part of every building into pools keyed by (kind, mat)
  const pools = new Map();
  for (const b of buildings) {
    const baseY = terrainH(b.x, b.z);
    const c = Math.cos(b.rot), s = Math.sin(b.rot);
    for (const p of b.parts) {
      const key = `${p.kind}:${p.mat}`;
      let pool = pools.get(key);
      if (!pool) { pool = { geo: geos[p.kind], def: mats[p.mat], list: [] }; pools.set(key, pool); }
      pool.list.push({
        x: b.x + p.pos[0] * c + p.pos[2] * s,
        z: b.z - p.pos[0] * s + p.pos[2] * c,
        y: baseY + p.pos[1],
        sx: p.size[0], sy: p.size[1], sz: p.size[2],
        rot: b.rot + (p.rot ?? 0),
        color: p.color ?? 0xffffff,
      });
    }
  }

  const m = new THREE.Matrix4(), col = new THREE.Color();
  const out = [];
  for (const { geo, def, list } of pools.values()) {
    const mesh = new THREE.InstancedMesh(geo, def.mat, list.length);
    mesh.count = list.length;
    mesh.castShadow = def.cast;
    mesh.frustumCulled = false;
    list.forEach((it, i) => {
      m.makeRotationY(it.rot);
      m.scale(new THREE.Vector3(it.sx, it.sy, it.sz));
      m.setPosition(it.x, it.y, it.z);
      mesh.setMatrixAt(i, m);
      if (def.tint) mesh.setColorAt(i, col.set(it.color));
    });
    if (def.tint && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(mesh);
    out.push(mesh);
  }
  return out;
}
