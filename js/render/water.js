// Animated water: custom ShaderMaterial with GPU vertex waves, scrolling
// ripple normals, fresnel transparency and a real planar reflection of the
// scene (mirror-camera render target — same technique as three's Reflector).
// No textures needed; the surface detail is fully procedural.

import * as THREE from 'three';

export function createWater(scene, { size, level }) {
  // keep in sync with the DirectionalLight in main.js
  const SUN_DIR = new THREE.Vector3(180, 300, 120).normalize();

  // --- planar reflection -----------------------------------------------------
  const reflectionRT = new THREE.WebGLRenderTarget(1024, 1024, { samples: 4 });

  const virtualCamera = new THREE.PerspectiveCamera();
  const reflectorPlane = new THREE.Plane();
  const normal = new THREE.Vector3();
  const reflectorWorldPosition = new THREE.Vector3();
  const cameraWorldPosition = new THREE.Vector3();
  const rotationMatrix = new THREE.Matrix4();
  const lookAtPosition = new THREE.Vector3();
  const clipPlane = new THREE.Vector4();
  const view = new THREE.Vector3();
  const target = new THREE.Vector3();
  const q = new THREE.Vector4();
  const textureMatrix = new THREE.Matrix4();

  // --- shaders -----------------------------------------------------------------
  const vertexShader = /* glsl */ `
    uniform float uTime;
    uniform mat4 uTextureMatrix;

    varying vec3 vWorldPos;
    varying vec3 vWaveNormal;
    varying float vWaveH;
    varying vec4 vMirrorCoord;

    #include <fog_pars_vertex>

    void main() {
      vec3 p = position;
      vec2 xz = p.xz;
      float t = uTime;

      // four directional sine waves (unrolled): height + analytic gradient
      float h = 0.0;
      vec2 grad = vec2(0.0);
      #define WAVE(DX, DZ, K, SP, A) { vec2 d = vec2(DX, DZ); float ph = dot(xz, d) * (K) + t * (SP); h += (A) * sin(ph); grad += d * ((K) * (A) * cos(ph)); }
      WAVE( 1.0,  0.3, 0.07, 0.9, 0.30)
      WAVE(-0.7,  1.0, 0.11, 1.3, 0.20)
      WAVE( 0.4, -1.0, 0.19, 1.7, 0.12)
      WAVE(-1.0, -0.4, 0.29, 2.1, 0.06)

      p.y += h;
      vWaveH = h;
      vWaveNormal = normalize(vec3(-grad.x, 1.0, -grad.y));

      vec4 wp = modelMatrix * vec4(p, 1.0);
      vWorldPos = wp.xyz;
      vMirrorCoord = uTextureMatrix * wp;

      vec4 mvPosition = viewMatrix * wp;
      gl_Position = projectionMatrix * mvPosition;

      #include <fog_vertex>
    }
  `;

  const fragmentShader = /* glsl */ `
    uniform float uTime;
    uniform sampler2D uReflection;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uWaterDeep;
    uniform vec3 uWaterCrest;
    uniform float uDistortion;
    uniform float uRippleStrength;
    uniform float uReflFloor;
    uniform float uReflMax;
    uniform float uSpecStrength;
    uniform float uAlphaMin;

    varying vec3 vWorldPos;
    varying vec3 vWaveNormal;
    varying float vWaveH;
    varying vec4 vMirrorCoord;

    #include <fog_pars_fragment>

    // gradient (Perlin-style) noise with analytic derivatives — organic ripples
    vec2 hash2(vec2 p) {
      p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
      return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
    }
    vec3 noised(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
      vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
      vec2 ga = hash2(i);
      vec2 gb = hash2(i + vec2(1.0, 0.0));
      vec2 gc = hash2(i + vec2(0.0, 1.0));
      vec2 gd = hash2(i + vec2(1.0, 1.0));
      float va = dot(ga, f);
      float vb = dot(gb, f - vec2(1.0, 0.0));
      float vc = dot(gc, f - vec2(0.0, 1.0));
      float vd = dot(gd, f - vec2(1.0, 1.0));
      float v = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
      vec2 d = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
             + du * (u.yx * (va - vb - vc + vd) + vec2(vb - va, vc - va));
      return vec3(v, d.x, d.y);
    }

    void main() {
      // big-wave normal + fine procedural ripples (animated gradient noise)
      vec3 n = normalize(vWaveNormal);
      vec2 p = vWorldPos.xz;
      float t = uTime;
      // fine ripples: two octaves of animated gradient noise → organic normals
      vec3 n1 = noised(p * 1.3 + vec2(t * 0.8, t * 0.55));
      vec3 n2 = noised(mat2(0.36, 0.93, -0.93, 0.36) * p * 2.7 + vec2(-t * 0.6, t * 0.9));
      vec2 rip = n1.yz + n2.yz * 0.35;
      n = normalize(n + vec3(-rip.x, 0.0, -rip.y) * uRippleStrength);

      vec3 viewDir = normalize(cameraPosition - vWorldPos);
      float ndv = clamp(dot(n, viewDir), 0.0, 1.0);

      // reflection of the whole scene, distorted by the surface normal
      vec4 mc = vMirrorCoord;
      mc.xy += n.xz * uDistortion;
      vec3 refl = texture2DProj(uReflection, mc).rgb;

      // water body color: crests catch a bit more light
      float crest = clamp(vWaveH * 0.5 + 0.5, 0.0, 1.0);
      vec3 base = mix(uWaterDeep, uWaterCrest, crest * 0.35);

      vec3 col = mix(base, refl, mix(uReflFloor, uReflMax, pow(1.0 - ndv, 4.0)));

      // sun glitter
      vec3 halfDir = normalize(uSunDir + viewDir);
      float spec = pow(max(dot(n, halfDir), 0.0), 200.0);
      col += uSunColor * spec * uSpecStrength;

      // a little see-through: most transparent when looking straight down
      float alpha = mix(uAlphaMin, 0.97, pow(1.0 - ndv, 2.0));

      gl_FragColor = vec4(col, alpha);

      #include <colorspace_fragment>
      #include <fog_fragment>
    }
  `;

  // reflection strength constants — shared by the uniforms and the toggle
  const REFL_FLOOR = 0.06, REFL_MAX = 0.95;

  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: { value: 0 },
      uWaterDeep: { value: new THREE.Color(0x0a5590) }, // deep blue body
      uWaterCrest: { value: new THREE.Color(0x1e78ac) },
      uSunDir: { value: SUN_DIR },
      uSunColor: { value: new THREE.Color(0xfff3dd) },
      uDistortion: { value: 0.03 },
      uRippleStrength: { value: 0.28 },
      uReflFloor: { value: REFL_FLOOR },
      uReflMax: { value: REFL_MAX },
      uSpecStrength: { value: 0.3 },
      uAlphaMin: { value: 0.88 },
    },
  ]);
  // merge() clones values — (re)bind the live resources afterwards
  uniforms.uReflection = { value: reflectionRT.texture };
  uniforms.uTextureMatrix = { value: textureMatrix };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    fog: true,
  });

  // dense enough that the vertex waves look smooth
  const geometry = new THREE.PlaneGeometry(size, size, 128, 128);
  geometry.rotateX(-Math.PI / 2);

  const water = new THREE.Mesh(geometry, material);
  water.position.y = level;
  scene.add(water);

  // Reflections toggle (settings.md S1 "water refl."): OFF skips the entire
  // mirror-camera pass (the single most expensive optional effect — settings.md
  // §2) AND zeroes the reflection contribution via uniforms, so no shader
  // recompile is needed and the water reads as plain shader water (waves, sun
  // spec, fresnel alpha still work).
  let reflOn = true;

  // mirror-camera pass, modelled on three's Reflector
  water.onBeforeRender = function (renderer, renderScene, camera) {
    if (!reflOn) return;
    reflectorWorldPosition.setFromMatrixPosition(water.matrixWorld);
    cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);

    rotationMatrix.extractRotation(water.matrixWorld);
    normal.set(0, 0, 1);
    normal.applyMatrix4(rotationMatrix);

    view.subVectors(reflectorWorldPosition, cameraWorldPosition);
    if (view.dot(normal) > 0) return; // camera below the surface — keep last frame

    // reflected camera position + look target
    view.reflect(normal).negate();
    view.add(reflectorWorldPosition);

    rotationMatrix.extractRotation(camera.matrixWorld);
    lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraWorldPosition);
    target.subVectors(reflectorWorldPosition, lookAtPosition);
    target.reflect(normal).negate();
    target.add(reflectorWorldPosition);

    virtualCamera.position.copy(view);
    virtualCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(normal);
    virtualCamera.lookAt(target);
    virtualCamera.far = camera.far;
    virtualCamera.updateMatrixWorld();
    virtualCamera.projectionMatrix.copy(camera.projectionMatrix);

    // project world positions into the mirror texture in the vertex shader
    textureMatrix.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0, 1
    );
    textureMatrix.multiply(virtualCamera.projectionMatrix);
    textureMatrix.multiply(virtualCamera.matrixWorldInverse);

    // oblique near-plane clipping so geometry under the water plane
    // (the riverbed) doesn't leak into the reflection
    reflectorPlane.setFromNormalAndCoplanarPoint(normal, reflectorWorldPosition);
    reflectorPlane.applyMatrix4(virtualCamera.matrixWorldInverse);
    clipPlane.set(
      reflectorPlane.normal.x,
      reflectorPlane.normal.y,
      reflectorPlane.normal.z,
      reflectorPlane.constant
    );
    const projectionMatrix = virtualCamera.projectionMatrix;
    q.x = (Math.sign(clipPlane.x) + projectionMatrix.elements[8]) / projectionMatrix.elements[0];
    q.y = (Math.sign(clipPlane.y) + projectionMatrix.elements[9]) / projectionMatrix.elements[5];
    q.z = -1.0;
    q.w = (1.0 + projectionMatrix.elements[10]) / projectionMatrix.elements[14];
    clipPlane.multiplyScalar(2.0 / clipPlane.dot(q));
    projectionMatrix.elements[2] = clipPlane.x;
    projectionMatrix.elements[3] = clipPlane.y;
    projectionMatrix.elements[4] = clipPlane.z;
    projectionMatrix.elements[5] = clipPlane.w;

    // render the mirrored scene (shadows were already computed this frame)
    const prevShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    water.visible = false;
    const prevRenderTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(reflectionRT);
    renderer.state.buffers.depth.setMask(true);
    if (!renderer.autoClear) renderer.clear();
    renderer.render(renderScene, virtualCamera);
    renderer.setRenderTarget(prevRenderTarget);
    if (prevRenderTarget === null) renderer.state.buffers.depth.setMask(true);
    water.visible = true;
    renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
  };

  return {
    mesh: water,
    setReflections(on) {
      reflOn = !!on;
      uniforms.uReflFloor.value = reflOn ? REFL_FLOOR : 0;
      uniforms.uReflMax.value = reflOn ? REFL_MAX : 0;
    },
    update(dt) {
      uniforms.uTime.value += dt;
    },
    dispose() {
      scene.remove(water);
      geometry.dispose();
      material.dispose();
      reflectionRT.dispose();
    },
  };
}
