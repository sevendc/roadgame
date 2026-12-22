// Camera rig: OrbitControls tuned for city-building (left mouse stays free for building).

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
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  // prevent the browser context menu on right-drag
  const onContextMenu = (e) => e.preventDefault();
  domElement.addEventListener('contextmenu', onContextMenu);

  return {
    camera,
    controls,
    // called when the player switches tools: building tools take over the left button
    setBuildMode(active) {
      controls.mouseButtons.LEFT = active ? null : THREE.MOUSE.ROTATE;
    },
    update() { controls.update(); },
    resize(w, h) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
  };
}
