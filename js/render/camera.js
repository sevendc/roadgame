// Camera rig: OrbitControls tuned for city-building (left mouse stays free for building).
//
// Input scheme (doc/plan.md §6, updated 2026-12-25):
//  - desktop mouse:  left-drag orbit (Select mode) · wheel zoom · right-drag orbit
//                    middle-drag pan · Shift+left-drag pan (trackpads have no
//                    middle button) · right-click cancels a build gesture
//  - Mac trackpad:   two-finger scroll zooms · pinch (ctrl+wheel) zooms ·
//                    Shift+drag pans · two-finger press-drag orbits ·
//                    two-finger scroll while drawing/chaining bends the road
//  - touch screens:  one-finger drag orbits (Select mode) or draws (build mode) ·
//                    pinch = zoom + pan · pinch never draws
//  - keyboard:       WASD / arrow keys pan the camera in the view direction
//                    (ground plane) · Q/E orbit around the target · R/F raise
//                    and lower the camera (polar angle) · speed scales with
//                    the zoom distance
// In build mode the left mouse button and one-finger touch are handed to the
// build tools; two-finger pinch stays with the camera so it can still be moved.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createCamera(domElement) {
  const camera = new THREE.PerspectiveCamera(50, domElement.clientWidth / domElement.clientHeight, 1, 5000);
  camera.position.set(-140, 340, 470);

  const controls = new OrbitControls(camera, domElement);
  controls.target.set(0, 0, 0);
  controls.screenSpacePanning = false;
  controls.minDistance = 60;
  controls.maxDistance = 1100;
  controls.maxPolarAngle = Math.PI / 2.15; // don't go below the horizon
  controls.minPolarAngle = 0.15;
  controls.zoomSpeed = 1.2;
  controls.rotateSpeed = 0.8;
  controls.panSpeed = 1.0;
  // left button: rotates the camera in Select mode, reserved for building otherwise
  let buildMode = false;
  const leftDefault = () => (buildMode ? null : THREE.MOUSE.ROTATE);
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  // touch gestures: one finger orbits (Select mode), two fingers zoom + pan.
  // setBuildMode hands ONE over to the build tools; pinch always stays camera.
  controls.touches = {
    ONE: THREE.TOUCH.ROTATE,
    TWO: THREE.TOUCH.DOLLY_PAN,
  };

  // Shift+left-drag pans on any tool. Trackpads have no middle button, so this
  // is the pan gesture while a road tool is active. We set LEFT to ROTATE and
  // let OrbitControls' own modifier rule do the swap (ROTATE + shiftKey → PAN);
  // setting PAN directly would swap to ROTATE instead. Capture phase: must run
  // before OrbitControls reads mouseButtons.LEFT during its pointerdown.
  domElement.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' && e.button === 0 && e.shiftKey) {
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    }
  }, true);
  const restoreLeft = (e) => {
    if (e.pointerType !== 'touch') controls.mouseButtons.LEFT = leftDefault();
  };
  domElement.addEventListener('pointerup', restoreLeft, true);
  domElement.addEventListener('pointercancel', restoreLeft, true);

  // prevent the browser context menu on right-drag
  const onContextMenu = (e) => e.preventDefault();
  domElement.addEventListener('contextmenu', onContextMenu);

  // --- keyboard controls: WASD/arrows + Q/E + R/F ----------------------------
  // Pans the whole rig (camera + orbit target) along the ground plane, so the
  // current orbit angle/zoom is preserved — same effect as middle-drag pan.
  // Q/E orbit around the target and R/F change the polar angle (camera
  // height), written through OrbitControls' spherical coordinates so the
  // clamps in min/maxPolarAngle stay in force. Keys are polled each frame in
  // update(dt) rather than moved on keydown, so motion is frame-rate
  // independent and smooth across held keys.
  const keys = new Set();
  const KEY_CODES = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'KeyQ', 'KeyE', 'KeyR', 'KeyF',
  ]);
  window.addEventListener('keydown', (e) => {
    if (!KEY_CODES.has(e.code)) return;
    // don't steal keys while typing in a text field
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    keys.add(e.code);
    e.preventDefault(); // arrows scroll the page otherwise
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); });
  window.addEventListener('blur', () => keys.clear());

  const fwd = new THREE.Vector3();
  const right = new THREE.Vector3();
  const pan = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const sph = new THREE.Spherical();

  const ROT_SPEED = 1.6;  // rad/s around the orbit target
  const TILT_SPEED = 1.1; // rad/s change in camera height (polar angle)

  // Follow mode (inspector.md I3): each frame re-aims the orbit target at the
  // followed car; the orbit offset (angle + zoom) is preserved, so the rig
  // glides along. Any user camera gesture (OrbitControls 'start', or the
  // keyboard pan/orbit keys) cancels it and fires onFollowEnd.
  let follow = null; // () => {x, y?, z} | null
  let onFollowEnd = null;

  function clearFollow(notify = true) {
    if (!follow) return;
    follow = null;
    if (notify) onFollowEnd?.();
  }
  controls.addEventListener('start', () => clearFollow());

  function keysStep(dt) {
    // orbit (Q/E) and height (R/F) via spherical coords around the target
    const rotate = (keys.has('KeyQ') ? 1 : 0) - (keys.has('KeyE') ? 1 : 0);
    const tilt = (keys.has('KeyR') ? 1 : 0) - (keys.has('KeyF') ? 1 : 0);
    if (rotate || tilt) {
      clearFollow(); // manual camera control takes over
      offset.subVectors(camera.position, controls.target);
      sph.setFromVector3(offset);
      sph.theta += rotate * ROT_SPEED * dt;
      // clamp against the same horizon/directly-overhead limits as the mouse
      sph.phi = THREE.MathUtils.clamp(
        sph.phi - tilt * TILT_SPEED * dt,
        controls.minPolarAngle, controls.maxPolarAngle,
      );
      offset.setFromSpherical(sph);
      camera.position.copy(controls.target).add(offset);
      camera.lookAt(controls.target);
    }

    // pan (WASD/arrows) along the ground plane
    if (keys.size === 0) return;
    const f = ((keys.has('KeyW') || keys.has('ArrowUp')) ? 1 : 0) -
              ((keys.has('KeyS') || keys.has('ArrowDown')) ? 1 : 0);
    const s = ((keys.has('KeyD') || keys.has('ArrowRight')) ? 1 : 0) -
              ((keys.has('KeyA') || keys.has('ArrowLeft')) ? 1 : 0);
    if (!f && !s) return;
    camera.getWorldDirection(fwd);
    fwd.y = 0; // pan along the ground, don't dive into/pull out of it
    if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, -1); // fully top-down fallback
    fwd.normalize();
    right.crossVectors(fwd, camera.up).normalize(); // screen-right on the ground
    pan.copy(fwd).multiplyScalar(f).addScaledVector(right, s);
    if (pan.lengthSq() === 0) return;
    clearFollow(); // manual camera control takes over
    pan.normalize();
    // scale with the zoom distance so panning feels the same at any zoom level
    const speed = Math.min(Math.max(camera.position.distanceTo(controls.target) * 0.7, 40), 1500);
    pan.multiplyScalar(speed * dt);
    camera.position.add(pan);
    controls.target.add(pan);
  }

  return {
    camera,
    controls,
    // called when the player switches tools: building tools take over the left
    // mouse button AND the one-finger touch gesture. Two-finger touch keeps
    // DOLLY_PAN so pinch zoom/pan still works while a chain is pending.
    setBuildMode(active) {
      buildMode = active;
      controls.mouseButtons.LEFT = leftDefault();
      controls.touches.ONE = active ? null : THREE.TOUCH.ROTATE;
    },
    // dt (seconds) drives keyboard panning; optional because callers may not
    update(dt = 0) {
      // follow: glide the orbit target along with the followed car
      if (follow) {
        const p = follow();
        if (p) controls.target.set(p.x, p.y ?? controls.target.y, p.z);
        else clearFollow(); // car gone
      }
      keysStep(dt);
      controls.update();
    },
    // hand the camera to a car (inspector.md I3): the getter returns {x, z} each
    // frame; any manual camera gesture cancels follow and fires onFollowEnd
    setFollow(getter, onEnd = null) {
      follow = getter;
      onFollowEnd = onEnd;
    },
    clearFollow,
    get following() { return !!follow; },
    resize(w, h) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
  };
}
