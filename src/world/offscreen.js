// Vehicles and people out of the camera's view, hidden just while a frame is drawn. three.js culls
// their meshes itself, but only after updating every matrix and bone of the couple of hundred
// behind the camera. Also picks the detail level of the vehicles in view.
// Goes by scene children with userData.blob (see blobs.js): the things that move about. Those that
// also cast into the cached sun shadow map (blob.casts: cows) stay, or they'd be missing from it.
import * as THREE from 'three';

const _m = new THREE.Matrix4(), _f = new THREE.Frustum(), _s = new THREE.Sphere();

export class Offscreen {
  constructor(scene) { this.scene = scene; this.hidden = []; }

  hide(camera) {
    camera.updateMatrixWorld();
    _f.setFromProjectionMatrix(_m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    for (const o of this.scene.children) {
      const b = o.userData.blob;
      if (!b || !o.visible || b.casts) continue;
      _s.center.copy(o.position); _s.center.y += 1;
      _s.radius = Math.max(b.w, b.l) / 2 + 2; // (with room for a rider, a raised arm, a tilted lorry)
      if (!_f.intersectsSphere(_s)) { o.visible = false; this.hidden.push(o); } else o.userData.vehicle?.setLod(camera.position.distanceTo(o.position));
    }
  }

  // Back to what the game thinks: out of view isn't gone.
  restore() {
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
  }
}
