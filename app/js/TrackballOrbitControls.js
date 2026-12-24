import {
  EventDispatcher,
  Matrix4,
  Plane,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
} from 'three';

const _change = { type: 'change' };
const _start = { type: 'start' };
const _end = { type: 'end' };
const _identity = new Quaternion();

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class TrackballOrbitControls extends EventDispatcher {
  constructor(camera, element, requestRender, reducedMotion = false) {
    super();
    this.camera = camera;
    this.element = element;
    this.requestRender = requestRender;
    this.reducedMotion = reducedMotion;
    this.target = new Vector3();
    this.minDistance = 1;
    this.maxDistance = 100;
    this.rotateSpeed = 1;
    this.panSpeed = 1;
    this.zoomSpeed = 1;
    this.enabled = true;
    this.isDragging = false;

    this._pointers = new Map();
    this._lastBall = new Vector3();
    this._lastPan = new Vector2();
    this._lastTouchDistance = 0;
    this._lastTouchMid = new Vector2();
    this._rotationDelta = new Quaternion();
    this._stepRotation = new Quaternion();
    this._inverseRotation = new Quaternion();
    this._panDelta = new Vector3();
    this._panStep = new Vector3();
    this._tween = null;
    this._raycaster = new Raycaster();
    this._plane = new Plane();
    this._direction = new Vector3();
    this._right = new Vector3();
    this._up = new Vector3();
    this._offset = new Vector3();
    this._before = new Vector3();
    this._after = new Vector3();
    this._ndc = new Vector2();
    this._axis = new Vector3();
    this._lastInteraction = 0;

    this._onPointerDown = this._pointerDown.bind(this);
    this._onPointerMove = this._pointerMove.bind(this);
    this._onPointerUp = this._pointerUp.bind(this);
    this._onWheel = this._wheel.bind(this);
    this._onContextMenu = (event) => event.preventDefault();

    element.addEventListener('pointerdown', this._onPointerDown);
    element.addEventListener('pointermove', this._onPointerMove);
    element.addEventListener('pointerup', this._onPointerUp);
    element.addEventListener('pointercancel', this._onPointerUp);
    element.addEventListener('wheel', this._onWheel, { passive: false });
    element.addEventListener('contextmenu', this._onContextMenu);
  }

  dispose() {
    const element = this.element;
    element.removeEventListener('pointerdown', this._onPointerDown);
    element.removeEventListener('pointermove', this._onPointerMove);
    element.removeEventListener('pointerup', this._onPointerUp);
    element.removeEventListener('pointercancel', this._onPointerUp);
    element.removeEventListener('wheel', this._onWheel);
    element.removeEventListener('contextmenu', this._onContextMenu);
  }

  get moving() {
    return this.isDragging || this._tween !== null ||
      this._rotationDelta.angleTo(_identity) > 0.00001 || this._panDelta.lengthSq() > 0.000001;
  }

  get lastInteraction() {
    return this._lastInteraction;
  }

  // Where the camera is, or is heading: the direction from target to camera, and up.
  get heading() {
    const q = this._tween?.toQ ?? this.camera.quaternion;
    return { direction: new Vector3(0, 0, 1).applyQuaternion(q), up: new Vector3(0, 1, 0).applyQuaternion(q) };
  }

  cancelAnimation() {
    this._tween = null;
  }

  moveTo(position, target, up = this.camera.up, duration = 650) {
    this._rotationDelta.identity();
    this._panDelta.set(0, 0, 0);
    if (this.reducedMotion || duration <= 0) {
      this.camera.position.copy(position);
      this.target.copy(target);
      this.camera.up.copy(up).normalize();
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
      this._lastInteraction = performance.now();
      this.dispatchEvent(_change);
      this.requestRender();
      return;
    }
    this._tween = {
      start: performance.now(),
      duration,
      fromDistance: this.camera.position.distanceTo(this.target),
      toDistance: position.distanceTo(target),
      fromTarget: this.target.clone(),
      toTarget: target.clone(),
      fromQ: this.camera.quaternion.clone(),
      toQ: new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(position, target, up)),
    };
    this._lastInteraction = performance.now();
    this.requestRender();
  }

  rotateBy(horizontal, vertical) {
    this.cancelAnimation();
    if (horizontal !== 0) {
      this._axis.copy(this.camera.up).normalize();
      this._stepRotation.setFromAxisAngle(this._axis, horizontal * this.rotateSpeed);
      this._rotationDelta.premultiply(this._stepRotation);
    }
    if (vertical !== 0) {
      this._axis.setFromMatrixColumn(this.camera.matrix, 0).normalize();
      this._stepRotation.setFromAxisAngle(this._axis, vertical * this.rotateSpeed);
      this._rotationDelta.premultiply(this._stepRotation);
    }
    this._lastInteraction = performance.now();
    this.requestRender();
  }

  zoomBy(factor) {
    this.cancelAnimation();
    this._zoomAt(null, null, factor);
  }

  _trackball(x, y, out) {
    const rect = this.element.getBoundingClientRect();
    const radius = Math.max(80, Math.min(rect.width, rect.height) * 0.43);
    out.set(
      (x - (rect.left + rect.width / 2)) / radius,
      ((rect.top + rect.height / 2) - y) / radius,
      0,
    );
    const lengthSq = out.x * out.x + out.y * out.y;
    out.z = lengthSq < 1 ? Math.sqrt(1 - lengthSq) : 0;
    return out.normalize();
  }

  _pointerDown(event) {
    if (!this.enabled || (event.pointerType === 'mouse' && event.button > 2)) return;
    this.cancelAnimation();
    try { this.element.setPointerCapture(event.pointerId); } catch {} // synthetic pointers cannot be captured
    this._pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.isDragging = true;
    this.element.classList.add('is-dragging');
    this._rotationDelta.identity();
    this._panDelta.set(0, 0, 0);

    if (this._pointers.size === 1) {
      this._trackball(event.clientX, event.clientY, this._lastBall);
      this._lastPan.set(event.clientX, event.clientY);
    } else {
      this._resetTouchState();
    }
    this._lastInteraction = performance.now();
    this.dispatchEvent(_start);
    this.requestRender();
  }

  _pointerMove(event) {
    if (!this._pointers.has(event.pointerId)) return;
    event.preventDefault();
    this._pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (this._pointers.size >= 2) {
      const points = [...this._pointers.values()];
      const dx = points[0].x - points[1].x;
      const dy = points[0].y - points[1].y;
      const distance = Math.max(10, Math.hypot(dx, dy));
      const midX = (points[0].x + points[1].x) / 2;
      const midY = (points[0].y + points[1].y) / 2;
      if (this._lastTouchDistance > 0) {
        this._zoomAt(midX, midY, this._lastTouchDistance / distance);
        this._panBy(midX - this._lastTouchMid.x, midY - this._lastTouchMid.y);
      }
      this._lastTouchDistance = distance;
      this._lastTouchMid.set(midX, midY);
    } else {
      const pan = event.button === 2 || event.button === 1 || event.shiftKey ||
        (event.buttons & 6) !== 0;
      if (pan) {
        this._panBy(event.clientX - this._lastPan.x, event.clientY - this._lastPan.y);
        this._lastPan.set(event.clientX, event.clientY);
        this._trackball(event.clientX, event.clientY, this._lastBall);
      } else {
        const current = new Vector3();
        this._trackball(event.clientX, event.clientY, current);
        this._stepRotation.setFromUnitVectors(current, this._lastBall);
        this._stepRotation.premultiply(this.camera.quaternion)
          .multiply(this._inverseRotation.copy(this.camera.quaternion).invert());
        const angle = 2 * Math.acos(Math.min(1, Math.abs(this._stepRotation.w)));
        if (angle > 0.000001) {
          if (angle > Math.PI) this._stepRotation.invert();
          this._rotationDelta.premultiply(this._stepRotation).normalize();
        }
        this._lastBall.copy(current);
        this._lastPan.set(event.clientX, event.clientY);
      }
    }
    this._lastInteraction = performance.now();
    this.requestRender();
  }

  _pointerUp(event) {
    if (!this._pointers.has(event.pointerId)) return;
    this._pointers.delete(event.pointerId);
    if (this.element.hasPointerCapture(event.pointerId)) {
      this.element.releasePointerCapture(event.pointerId);
    }
    if (this._pointers.size === 1) {
      const [point] = this._pointers.values();
      this._trackball(point.x, point.y, this._lastBall);
      this._lastPan.set(point.x, point.y);
      this._lastTouchDistance = 0;
    } else if (this._pointers.size === 0) {
      this.isDragging = false;
      this.element.classList.remove('is-dragging');
      this._lastTouchDistance = 0;
      this.dispatchEvent(_end);
    } else {
      this._resetTouchState();
    }
    this._lastInteraction = performance.now();
    this.requestRender();
  }

  _resetTouchState() {
    const points = [...this._pointers.values()];
    if (points.length < 2) return;
    this._lastTouchDistance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    this._lastTouchMid.set((points[0].x + points[1].x) / 2, (points[0].y + points[1].y) / 2);
  }

  _panBy(dx, dy) {
    const rect = this.element.getBoundingClientRect();
    const distance = this.camera.position.distanceTo(this.target);
    const worldHeight = 2 * Math.tan(this.camera.fov * Math.PI / 360) * distance;
    const scale = worldHeight / Math.max(1, rect.height) * this.panSpeed;
    this._right.setFromMatrixColumn(this.camera.matrix, 0);
    this._up.setFromMatrixColumn(this.camera.matrix, 1);
    this._panStep.copy(this._right).multiplyScalar(-dx * scale)
      .addScaledVector(this._up, dy * scale);
    this._panDelta.add(this._panStep);
  }

  _wheel(event) {
    if (!this.enabled) return;
    event.preventDefault();
    this.cancelAnimation();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.element.clientHeight : 1;
    const delta = Math.max(-240, Math.min(240, event.deltaY * unit));
    const scale = Math.exp(delta * 0.0012 * this.zoomSpeed);
    this._zoomAt(event.clientX, event.clientY, scale);
    this._lastInteraction = performance.now();
    this.requestRender();
  }

  _zoomAt(x, y, scale) {
    this._offset.copy(this.camera.position).sub(this.target);
    const oldDistance = this._offset.length();
    if (oldDistance < 0.00001) return;
    const newDistance = Math.max(this.minDistance, Math.min(this.maxDistance, oldDistance * scale));
    const actualScale = newDistance / oldDistance;
    if (Math.abs(actualScale - 1) < 0.00001) return;

    this.camera.getWorldDirection(this._direction);
    let hasAnchor = false;
    if (x !== null && y !== null) {
      const rect = this.element.getBoundingClientRect();
      this._ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
      this._plane.setFromNormalAndCoplanarPoint(this._direction, this.target);
      this._raycaster.setFromCamera(this._ndc, this.camera);
      hasAnchor = this._raycaster.ray.intersectPlane(this._plane, this._before) !== null;
    }

    this.camera.position.copy(this.target).addScaledVector(this._direction, -newDistance);
    this.camera.updateMatrixWorld();
    if (hasAnchor) {
      this._raycaster.setFromCamera(this._ndc, this.camera);
      if (this._raycaster.ray.intersectPlane(this._plane, this._after) !== null) {
        this._after.subVectors(this._before, this._after);
        this.camera.position.add(this._after);
        this.target.add(this._after);
      }
    }
    this.camera.lookAt(this.target);
    this._lastInteraction = performance.now();
    this.dispatchEvent(_change);
    this.requestRender();
  }

  update(now = performance.now()) {
    let changed = false;
    if (this._tween) {
      const tween = this._tween;
      const t = Math.min(1, (now - tween.start) / tween.duration);
      const eased = easeInOutCubic(t);
      const q = this._stepRotation.slerpQuaternions(tween.fromQ, tween.toQ, eased);
      this.target.lerpVectors(tween.fromTarget, tween.toTarget, eased);
      const distance = tween.fromDistance + (tween.toDistance - tween.fromDistance) * eased;
      this.camera.position.set(0, 0, distance).applyQuaternion(q).add(this.target);
      this.camera.up.set(0, 1, 0).applyQuaternion(q);
      changed = true;
      if (t >= 1) this._tween = null;
    } else {
      if (this._rotationDelta.angleTo(_identity) > 0.000001) {
        const response = this.isDragging ? 32 : 10;
        const fraction = this.reducedMotion ? 1 : 1 - Math.exp(-Math.min(0.05, (now - (this._previousUpdate || now - 16)) / 1000) * response);
        this._stepRotation.identity().slerp(this._rotationDelta, fraction);
        this._offset.copy(this.camera.position).sub(this.target).applyQuaternion(this._stepRotation);
        this.camera.position.copy(this.target).add(this._offset);
        this.camera.up.applyQuaternion(this._stepRotation).normalize();
        this._rotationDelta.premultiply(this._inverseRotation.copy(this._stepRotation).invert()).normalize();
        if (this._rotationDelta.angleTo(_identity) < 0.00001) this._rotationDelta.identity();
        changed = true;
      }
      if (this._panDelta.lengthSq() > 0.0000001) {
        const elapsed = Math.min(0.05, (now - (this._previousUpdate || now - 16)) / 1000);
        const fraction = this.reducedMotion ? 1 : 1 - Math.exp(-elapsed * (this.isDragging ? 35 : 12));
        this._panStep.copy(this._panDelta).multiplyScalar(fraction);
        this.camera.position.add(this._panStep);
        this.target.add(this._panStep);
        this._panDelta.sub(this._panStep);
        if (this._panDelta.lengthSq() < 0.0000001) this._panDelta.set(0, 0, 0);
        changed = true;
      }
    }
    this._previousUpdate = now;
    if (changed) {
      this.camera.lookAt(this.target);
      this.camera.updateMatrixWorld();
      this._lastInteraction = now;
      this.dispatchEvent(_change);
      this.requestRender();
    }
    return changed;
  }
}
