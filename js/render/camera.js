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
    update() { controls.update(); },
    resize(w, h) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
  };
}
