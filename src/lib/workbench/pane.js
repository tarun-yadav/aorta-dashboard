import * as THREE from 'three';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { pointerRay, acceptSample } from './protocol.js';
import { displayNormals } from './normals.js';
import { displayClipPlanes, focusTransition, GLOBE_MIN_DISTANCE } from './camera.js';
import { clampHandleDrag, isPartialRotation } from './commands.js';
import { makeSphereGuide } from './sphere-guide.js';
import { AnalyticSphere } from './analytic-sphere.js';
import { chartToSphere } from './chart.js';

const movementStops = ['#3d287e', '#286ba0', '#28a194', '#9bd05b', '#f5df54'].map((v) => new THREE.Color(v));
const areaStops = ['#477bd1', '#e4e7eb', '#d66a5c'].map((v) => new THREE.Color(v));
const CLICK_TRAVEL_PX = 5;
const CENTER_DURATION_MS = 220;
function colorAt(value, stops, color) {
  const t = Math.max(0, Math.min(1, value)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(t));
  return color.copy(stops[i]).lerp(stops[i + 1], t - i);
}

/** Official Three.js display. Geometry has identity transform in source axes.
 * Pointer rays go to the backend; display triangles never supply material beta.
 */
export class SurfacePane {
  constructor(element, pane, callbacks) {
    Object.assign(this, { element, pane, callbacks, field: 'shape', mode: 'inspect', dragging: false, dirty: true });
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#202631');
    this.camera = new THREE.PerspectiveCamera(38, 1, .001, 10000);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', pane === 'native' ? 'Interactive aortic surface' : 'Interactive spherical coordinates');
    element.append(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight('#e9f1ff', '#56647e', 2.2));
    const light = new THREE.DirectionalLight('#fff7e8', 2.2);
    light.position.set(1, -2, 3);
    this.scene.add(light);
    this.markers = {};
    for (const [kind, color] of Object.entries({ hover: '#62d5eb', selected: '#ffc75e', handle: '#e57bbe' })) {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false }));
      marker.renderOrder = kind === 'selected' ? 12 : 11;
      marker.visible = false;
      marker.raycast = () => {}; // annotations are not physical geometry pick targets
      this.markers[kind] = marker;
      this.scene.add(marker);
    }
    // Let the edit grip claim the pointer before the camera sees it.
    if (pane === 'native') this.createGizmo();
    this.controls = new TrackballControls(this.camera, this.renderer.domElement);
    this.controls.staticMoving = true;
    this.controls.rotateSpeed = 1.5;
    this.controls.keys = [];
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.controls.addEventListener('start', () => {
      this.navigating = true; this.centering = null; this.overview = false; this.dirty = true;
      this.callbacks.clearHover();
    });
    this.controls.addEventListener('end', () => { this.navigating = false; });
    this.bindPointer();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(element);
  }

  createGizmo() {
    this.pullArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 1, '#f3d5e9');
    for (const part of [this.pullArrow.line, this.pullArrow.cone]) {
      part.material.depthTest = false; part.material.depthWrite = false;
      part.renderOrder = 10; part.raycast = () => {};
    }
    this.pullArrow.visible = false;
    this.scene.add(this.pullArrow);
    this.markers.original = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8),
      new THREE.MeshBasicMaterial({ color: '#f3d5e9', depthTest: false, depthWrite: false }));
    this.markers.original.raycast = () => {};
    this.markers.original.renderOrder = 10;
    this.markers.original.visible = false;
    this.scene.add(this.markers.original);
    this.gizmoTarget = new THREE.Object3D();
    this.scene.add(this.gizmoTarget);
    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setMode('translate');
    this.gizmo.setSpace('world');
    this.gizmo.setSize(.8);
    this.gizmo.attach(this.gizmoTarget);
    this.gizmo.getHelper().visible = false;
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('change', () => { this.dirty = true; });
    this.gizmo.addEventListener('dragging-changed', (event) => {
      this.dragging = event.value;
      this.controls.enabled = !event.value;
      if (event.value) {
        this.centering = null;
        this.overview = false;
        this.dragStart = this.gizmoTarget.position.clone();
        this.translationStart = [...(this.state.handle.requested_translation ?? this.state.handle.translation)];
        this.lastDragTranslation = [...this.translationStart];
        this.dragId = (this.dragId || 0) + 1;
        this.callbacks.dragStart?.(this.dragId);
      } else {
        const cancelled = Boolean(this.dragCancelled);
        this.dragCancelled = false;
        this.callbacks.dragEnd?.(this.dragId, cancelled);
      }
    });
    this.gizmo.addEventListener('objectChange', () => {
      if (!this.dragging) return;
      const delta = this.gizmoTarget.position.clone().sub(this.dragStart).toArray();
      const requested = delta.map((v, i) => v + this.translationStart[i]);
      if (!this.state.preview_control) { this.callbacks.deform(requested); return; }
      const { translation, limited } = clampHandleDrag(this.translationStart, requested, this.state.preview_control.maximum_translation_norm);
      this.gizmoTarget.position.copy(this.dragStart).add(new THREE.Vector3(...translation.map((v, i) => v - this.translationStart[i])));
      this.gizmoTarget.updateMatrixWorld(true);
      this.callbacks.dragLimit?.(limited);
      if (Math.hypot(...translation.map((v, i) => v - this.lastDragTranslation[i])) <= 1e-12) return;
      this.lastDragTranslation = [...translation];
      this.callbacks.preview({ handle_translation: translation });
    });
  }

  resize() {
    const width = this.element.clientWidth, height = this.element.clientHeight;
    if (width < 1 || height < 1) return;
    this.renderer.setSize(width, height, false);
    this.controls.handleResize();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.overview && this.mesh) this.fit();
    this.dirty = true;
  }

  setState(state, initial = false) {
    this.state = state;
    this.previewFrame = null;
    if (initial) {
      this.faces = state.faces;
      if (this.pane === 'sphere' && state.sphere_chart) {
        this.sphere = new AnalyticSphere(state.sphere_chart, this.faces, { area: areaStops, movement: movementStops });
        this.mesh = this.sphere.mesh;
      } else {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.faces.length * 9), 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.faces.length * 9), 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.faces.length * 9), 3));
        const material = new THREE.MeshStandardMaterial({ color: '#c9d4e5', roughness: .7, side: THREE.FrontSide });
        this.mesh = new THREE.Mesh(geometry, material);
        if (this.pane === 'native') {
          this.reverseMesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#38526b', roughness: .85, side: THREE.BackSide }));
          this.scene.add(this.reverseMesh);
        } else this.scene.add(makeSphereGuide());
      }
      this.scene.add(this.mesh);
      if (state.boundary_loop?.length) {
        if (this.sphere) this.createAnalyticRim(state);
        else this.rim = this.outline(state.boundary_loop.length, '#76e0cc');
      }
    }
    this.updateDisplay(state.vertices_current, initial);
    this.setMode(this.mode);
    if (initial) this.fit();
  }

  setPreview(frame, sequence) {
    this.previewFrame = frame;
    this.previewSequence = sequence;
    this.updateDisplay(frame.vertices_current, false);
  }

  updateDisplay(nativeVertices, initial) {
    const state = this.state, vertices = this.pane === 'native' ? nativeVertices : state.sphere_reference;
    let maxChangeSquared = 0;
    if (!this.sphere && (initial || this.pane === 'native')) {
      const positions = this.mesh.geometry.attributes.position.array;
      const normals = this.mesh.geometry.attributes.normal.array;
      const sourceNormals = displayNormals(vertices, this.faces, this.pane);
      let offset = 0;
      for (const face of this.faces) for (const id of face) {
        let squared = 0;
        for (let axis = 0; axis < 3; axis++) {
          const before = positions[offset];
          positions[offset] = vertices[id][axis]; normals[offset] = sourceNormals[id * 3 + axis];
          squared += (positions[offset++] - before) ** 2;
        }
        maxChangeSquared = Math.max(maxChangeSquared, squared);
      }
      this.mesh.geometry.attributes.position.needsUpdate = true;
      this.mesh.geometry.attributes.normal.needsUpdate = true;
      this.mesh.geometry.computeBoundingSphere();
      if (this.rim) {
        this.updateOutline(this.rim, state.boundary_loop.map((id) => vertices[id]));
      }
    }
    this.setField(this.field);
    if (state.handle && state.provider.name !== 'fsge-pressure') {
      const physical = this.previewFrame ? nativeVertices[state.preview_control.handle_vertex_index] : state.handle.physical_point;
      this.markers.handle.position.fromArray(this.pane === 'native' ? physical : state.handle.spherical_point);
      this.markers.handle.visible = true;
      if (this.gizmoTarget && !this.dragging) this.gizmoTarget.position.fromArray(physical);
      if (this.pullArrow && state.provider_options) {
        const original = this.markers.original.position.fromArray(state.vertices_reference[state.preview_control.handle_vertex_index]);
        const displacement = new THREE.Vector3(...physical).sub(original);
        const length = displacement.length();
        this.pullArrow.visible = this.markers.original.visible = length > 1e-9;
        if (this.pullArrow.visible) {
          this.pullArrow.position.copy(original);
          this.pullArrow.setDirection(displacement.divideScalar(length));
          this.pullArrow.setLength(length, .22 * length, .16 * length);
        }
      }
    }
    this.lastBufferChange = initial ? 0 : Math.sqrt(maxChangeSquared);
    this.dirty = true;
  }

  setField(field) {
    this.field = field;
    if (!this.mesh) return;
    const fields = this.previewFrame?.fields ?? this.state.fields;
    const values = field === 'movement' ? fields.movement : fields.area_change_percent;
    const range = this.state.field_ranges[field === 'movement' ? 'movement' : 'area_change_percent'];
    this.areaWitness = null;
    if (this.sphere) {
      this.sphere.update(field, values, range);
      if (field === 'area') {
        const face = values.reduce((best, value, id) => Math.abs(value) > Math.abs(values[best]) ? id : best, 0);
        const color = colorAt((values[face]-range[0])/(range[1]-range[0]), areaStops, new THREE.Color());
        this.areaWitness = { face, value: values[face], color: [color.r, color.g, color.b].map(Math.fround) };
      }
      this.dirty = true;
      return;
    }
    if (this.mesh.material.vertexColors !== (field !== 'shape')) {
      this.mesh.material.vertexColors = field !== 'shape';
      this.mesh.material.color.set(field === 'shape' ? '#c9d4e5' : '#e4ebf6');
      this.mesh.material.needsUpdate = true;
    }
    if (this.reverseMesh && this.reverseMesh.material.vertexColors !== (field !== 'shape')) {
      this.reverseMesh.material.vertexColors = field !== 'shape';
      this.reverseMesh.material.needsUpdate = true;
    }
    if (field !== 'shape') {
      if (!values || !range) throw new Error('The backend did not supply the selected field');
      const colors = this.mesh.geometry.attributes.color.array;
      const color = new THREE.Color();
      let offset = 0;
      const colorOf = (value, stops) => {
        if (!Number.isFinite(value)) throw new Error('The displayed field has an undefined value');
        return colorAt((value - range[0]) / Math.max(range[1] - range[0], 1e-15), stops, color);
      };
      this.faces.forEach((face, faceIndex) => {
        if (field === 'area') colorOf(values[faceIndex], areaStops);
        for (const id of face) {
          if (field === 'movement') colorOf(values[id], movementStops);
          colors[offset++] = color.r; colors[offset++] = color.g; colors[offset++] = color.b;
        }
        if (field === 'area' && (!this.areaWitness || Math.abs(values[faceIndex]) > Math.abs(this.areaWitness.value))) {
          this.areaWitness = { face: faceIndex, value: values[faceIndex] };
        }
      });
      if (this.areaWitness) {
        const i = 9 * this.areaWitness.face;
        this.areaWitness.color = Array.from(colors.slice(i, i + 3));
      }
      this.mesh.geometry.attributes.color.needsUpdate = true;
    }
    this.dirty = true;
  }

  setInspection(inspection) {
    for (const kind of ['hover', 'selected']) {
      const sample = inspection[kind];
      this.markers[kind].visible = acceptSample(sample, this.state) && (!this.previewFrame || kind === 'selected');
      if (this.markers[kind].visible) {
        let position = this.pane === 'native' ? sample.physical_point : sample.spherical_point;
        if (this.previewFrame && this.pane === 'native') {
          const ids = this.faces[sample.address.native_face_index], beta = sample.address.native_barycentric;
          position = [0, 1, 2].map((axis) => ids.reduce((sum, id, i) => sum + beta[i] * this.previewFrame.vertices_current[id][axis], 0));
        }
        this.markers[kind].position.fromArray(position);
      }
    }
    this.dirty = true;
  }

  setMode(mode) {
    this.mode = mode;
    if (this.gizmo) {
      const enabled = mode === 'deform' && this.state?.capabilities?.translate_handle === true && !isPartialRotation(this.state);
      this.gizmo.enabled = enabled;
      this.gizmo.getHelper().visible = enabled;
    }
    this.dirty = true;
  }

  setAxis(axis) {
    if (this.gizmo) {
      this.gizmo.showX = axis === 'free' || axis === 'x';
      this.gizmo.showY = axis === 'free' || axis === 'y';
      this.gizmo.showZ = axis === 'free' || axis === 'z';
      this.dirty = true;
    }
  }

  /** Return the control glyph to the accepted backend point after a drag. */
  restoreHandleControl() {
    if (this.gizmoTarget && this.state?.handle && !this.dragging) {
      this.gizmoTarget.position.fromArray(this.state.handle.physical_point);
      this.dirty = true;
    }
  }

  outline(count, color) {
    const geometry = new LineSegmentsGeometry().setPositions(new Float32Array(6 * count));
    const material = new LineMaterial({ color, linewidth: 2.4, alphaToCoverage: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const line = new LineSegments2(geometry, material);
    line.raycast = () => {};
    line.frustumCulled = false;
    line.renderOrder = 3;
    this.scene.add(line);
    return line;
  }

  updateOutline(line, points) {
    const { instanceStart: start, instanceEnd: end } = line.geometry.attributes;
    for (let i = 0; i < points.length; i++) {
      start.setXYZ(i, ...points[i]);
      end.setXYZ(i, ...points[(i + 1) % points.length]);
    }
    start.data.needsUpdate = true;
  }

  createAnalyticRim(state) {
    const { boundary_loop: loop, sphere_chart: chart } = state;
    const pieces = 16;
    const points = loop.flatMap((id, i) => {
      const a = chart.raw_uv[id], b = chart.raw_uv[loop[(i+1) % loop.length]];
      return Array.from({ length: pieces }, (_, j) => {
        const raw = a.map((x, k) => x + (b[k]-x)*j/pieces);
        return chartToSphere(raw, chart).map((v) => v*1.00001);
      });
    });
    this.rim = this.outline(points.length, '#76e0cc');
    this.updateOutline(this.rim, points);
  }

  focusCut() {
    const rim = this.state.boundary_loop.map((i) => new THREE.Vector3(...this.state.vertices_current[i]));
    const center = rim.reduce((mean, point) => mean.add(point), new THREE.Vector3()).multiplyScalar(1 / rim.length);
    const normal = new THREE.Vector3();
    const offsets = rim.map((point) => point.sub(center));
    offsets.forEach((a, i) => normal.add(a.clone().cross(offsets[(i + 1) % offsets.length])));
    if (normal.lengthSq() === 0) throw new Error('The cut has no resolved viewing direction');
    normal.normalize().negate(); // The outward cap direction opposes the face-induced boundary loop.
    const radius = Math.max(...offsets.map((v) => v.length()));
    this.centering = null; this.overview = false;
    this.camera.fov = 38;
    const vertical = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const halfAngle = Math.min(vertical, Math.atan(this.camera.aspect * Math.tan(vertical)));
    const distance = 1.18 * radius / Math.sin(halfAngle);
    this.camera.up.set(0, Math.abs(normal.z) > .95 ? 1 : 0, Math.abs(normal.z) > .95 ? 0 : 1);
    this.camera.position.copy(center).addScaledVector(normal, distance);
    this.controls.target.copy(center);
    this.controls.minDistance = radius * .02;
    this.updateClipping(); this.camera.updateProjectionMatrix(); this.controls.update(); this.dirty = true;
  }

  fit() {
    this.centering = null;
    const box = new THREE.Box3().setFromBufferAttribute(this.mesh.geometry.attributes.position);
    const pressure = this.state.provider.name === 'fsge-pressure';
    if (pressure && this.pane === 'native') {
      const point = new THREE.Vector3();
      box.makeEmpty();
      this.state.vertices_reference.forEach((v) => box.expandByPoint(point.fromArray(v)));
    }
    const center = this.pane === 'sphere' ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const radius = this.pane === 'sphere' ? 1 : box.getSize(new THREE.Vector3()).length() / 2;
    this.referenceRadius = radius;
    const direction = this.pane === 'sphere' ? new THREE.Vector3(this.state.handle.spherical_point[0], this.state.handle.spherical_point[1], 0) : new THREE.Vector3(1, -.7, -.6);
    if (!direction.lengthSq()) direction.set(1, 0, 0);
    if (this.pane === 'sphere') direction.setZ(.60 * direction.length());
    direction.normalize();
    this.camera.up.set(0, 0, 1);
    this.camera.fov = 38;
    const width = this.element.clientWidth, height = this.element.clientHeight;
    if (width > 0 && height > 0) this.camera.aspect = width / height;
    const vertical = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect);
    let distance = radius * Math.max(3.4, 1.05 / Math.sin(Math.min(horizontal, vertical)));
    if (this.pane === 'native' && (this.state.provider_options || pressure)) {
      const right = this.camera.up.clone().cross(direction).normalize();
      const up = direction.clone().cross(right);
      const point = new THREE.Vector3();
      distance = radius;
      const fitVertices = pressure ? [this.state.vertices_reference] : [this.state.vertices_reference, this.state.vertices_current];
      for (const vertices of fitVertices) {
        for (const vertex of vertices) {
          point.fromArray(vertex).sub(center);
          const offset = Math.max(Math.abs(point.dot(right)) / Math.tan(horizontal), Math.abs(point.dot(up)) / Math.tan(vertical));
          distance = Math.max(distance, point.dot(direction) + 1.15 * offset);
        }
      }
    }
    this.camera.position.copy(center).addScaledVector(direction, distance);
    this.controls.target.copy(center);
    this.controls.minDistance = this.pane === 'sphere' ? GLOBE_MIN_DISTANCE : radius * .002;
    this.controls.maxDistance = Math.max(radius * 30, distance);
    this.overview = true;
    this.updateClipping(); this.camera.updateProjectionMatrix(); this.controls.update(); this.dirty = true;
  }

  focus(sample, editing = false) {
    if (!sample || this.dragging || this.navigating) return;
    this.overview = false;
    const globe = this.pane === 'sphere';
    const point = new THREE.Vector3(...(globe ? sample.spherical_point : sample.physical_point));
    const distance = editing ? this.mesh.geometry.boundingSphere.radius * .8 : undefined;
    const apply = focusTransition(this.camera, this.controls.target, point, { globe, distance });
    this.centering = null;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) apply(1);
    else this.centering = { apply, start: performance.now() };
    this.dirty = true;
  }

  updateClipping() {
    if (this.pane === 'sphere' && this.camera.position.lengthSq() < 1.001 ** 2) {
      this.camera.position.setLength(1.001);
      this.camera.lookAt(this.controls.target);
    }
    const clip = displayClipPlanes(this.referenceRadius, this.camera.position.distanceTo(this.controls.target));
    if (this.camera.near !== clip.near || this.camera.far !== clip.far) {
      this.camera.near = clip.near; this.camera.far = clip.far;
      this.camera.updateProjectionMatrix();
    }
  }

  ray(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height);
    this.camera.updateMatrixWorld(true);
    const caster = new THREE.Raycaster();
    caster.setFromCamera(ndc, this.camera);
    const ray = pointerRay(this.pane, caster.ray.origin.toArray(), caster.ray.direction.toArray(), this.state.revision);
    return this.sphere ? { ...ray, front_only: true } : ray;
  }

  pointerContext(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.camera.updateMatrixWorld(true);
    return { pane: this.pane, pointer_canvas_css: [event.clientX - rect.left, event.clientY - rect.top],
      viewport_css: [rect.width, rect.height], viewport_buffer: [this.renderer.domElement.width, this.renderer.domElement.height],
      camera_world_matrix: this.camera.matrixWorld.toArray(), projection_matrix: this.camera.projectionMatrix.toArray(),
      model_transform: 'identity; original source coordinates' };
  }

  handleHit(event) {
    if (!this.markers.handle.visible) return false;
    const p = this.markers.handle.position.clone().project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return p.z >= -1 && p.z <= 1 && Math.hypot(event.clientX - (rect.left + (p.x + 1) * rect.width / 2), event.clientY - (rect.top + (1 - p.y) * rect.height / 2)) < 11;
  }

  bindPointer() {
    const canvas = this.renderer.domElement;
    let press = null, clickReady = false, firstSelection = null;
    const modified = (event) => event.shiftKey || event.ctrlKey || event.metaKey;
    const withinClick = (event) => press && press.id === event.pointerId
      && Math.hypot(event.clientX - press.x, event.clientY - press.y) < CLICK_TRAVEL_PX;
    canvas.addEventListener('pointerdown', (event) => {
      this.controls.mouseButtons.LEFT = modified(event) ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    }, { capture: true });
    canvas.addEventListener('pointerdown', (event) => {
      clickReady = false;
      press = this.state && event.isPrimary && event.button === 0 && !modified(event) && !this.dragging
        ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
      clearTimeout(this.hoverTimer); this.hoverTimer = null;
    });
    canvas.addEventListener('pointerup', (event) => {
      clickReady = event.button === 0 && withinClick(event);
      press = null;
      if (!clickReady) firstSelection = null;
    });
    canvas.addEventListener('click', (event) => {
      if (!clickReady) return;
      clickReady = false;
      if (event.detail === 2 && firstSelection) {
        this.callbacks.centerBoth(firstSelection);
        firstSelection = null;
        return;
      }
      const query = this.handleHit(event) ? { target: 'handle' } : this.ray(event);
      firstSelection = this.callbacks.pick(query, this.pointerContext(event));
    });
    canvas.addEventListener('pointermove', (event) => {
      if (press && !withinClick(event)) press = null;
      if (this.navigating) this.dirty = true;
      if (!this.state || event.buttons || this.dragging) return;
      this.hoverPointer = { clientX: event.clientX, clientY: event.clientY };
      if (!this.hoverTimer) this.hoverTimer = setTimeout(() => {
        this.hoverTimer = null;
        if (this.hoverPointer && !this.dragging) this.callbacks.hover(this.handleHit(this.hoverPointer) ? { target: 'handle' } : this.ray(this.hoverPointer), this.pointerContext(this.hoverPointer));
      }, 85);
    });
    canvas.addEventListener('pointerleave', () => { clearTimeout(this.hoverTimer); this.hoverTimer = null; this.hoverPointer = null; this.callbacks.clearHover(); });
    const cancelDrag = () => {
      if (!this.dragging || !this.state?.preview_control) return;
      this.dragCancelled = true;
      // TransformControls does not finish its gesture on pointercancel.
      this.gizmo.pointerUp(null);
    };
    canvas.addEventListener('pointercancel', () => {
      press = null; clickReady = false; firstSelection = null; this.navigating = false;
      cancelDrag();
    });
    canvas.addEventListener('lostpointercapture', cancelDrag);
  }

  render(time) {
    if (!this.mesh || !this.element.clientWidth || !this.element.clientHeight) return;
    if (this.centering) {
      const t = THREE.MathUtils.clamp((time - this.centering.start) / CENTER_DURATION_MS, 0, 1);
      this.centering.apply(t * t * (3 - 2 * t));
      if (t === 1) this.centering = null;
      this.dirty = true;
    } else if (this.controls.enabled) this.controls.update();
    if (this.dirty) {
      this.updateClipping();
      for (const [kind, marker] of Object.entries(this.markers)) {
        const pixelRadius = kind === 'hover' || kind === 'original' ? 3 : kind === 'selected' ? 5 : 6;
        const radius = this.camera.position.distanceTo(marker.position) * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / this.element.clientHeight * pixelRadius;
        marker.scale.setScalar(radius);
      }
      this.renderer.render(this.scene, this.camera); this.dirty = false;
      if (this.previewFrame && this.renderedPreview !== this.previewSequence) {
        this.renderedPreview = this.previewSequence;
        this.callbacks.previewDraw?.({ event: 'renderedPreview', pane: this.pane, preview_sequence: this.previewSequence,
          accepted_revision: this.state.revision, drag_id: this.dragId ?? null, drag_active: this.dragging,
          max_position_buffer_change: this.lastBufferChange, displayed_faces: this.faces.length,
          display_field: this.field, area_witness: this.areaWitness, sphere_coordinates_unchanged: this.pane === 'sphere' });
      }
    }
  }
}
