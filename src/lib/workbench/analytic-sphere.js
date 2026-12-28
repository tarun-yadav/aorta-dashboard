import * as THREE from 'three';
import { chartIndex } from './chart.js';
import fragmentShader from './sphere-view.frag.glsl?raw';

function table(values) {
  const width = 1024, height = Math.ceil(values.length/(4*width));
  const data = new Float32Array(4*width*height);
  data.set(values);
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

export class AnalyticSphere {
  constructor(chart, faces, { area, movement }) {
    const { nodes, triangles } = chartIndex(chart.raw_uv, faces);
    const phase = ({ phase }) => new THREE.Vector2(Math.cos(phase), Math.sin(phase));
    const inverseRotation = new THREE.Matrix3();
    if (chart.placement) inverseRotation.set(...chart.placement.rotation.flat());
    this.faces = faces;
    const uniforms = {
      nodes: { value: table(nodes) }, triangles: { value: table(triangles) }, nodeCount: { value: nodes.length/8 },
      values: { value: table(new Float32Array(faces.length*4)) }, field: { value: 0 }, range: { value: new THREE.Vector2(0, 1) },
      gaugeCenter: { value: new THREE.Vector2(...chart.gauge.center) }, gaugePhase: { value: phase(chart.gauge) },
      normalizerCenter: { value: new THREE.Vector2(...chart.normalizer.center) }, normalizerPhase: { value: phase(chart.normalizer) },
      placementCenter: { value: new THREE.Vector3(...(chart.placement?.center ?? [0, 0, 0])) },
      inverseRotation: { value: inverseRotation },
      wallColor: { value: new THREE.Color('#c9d4e5') }, contextColor: { value: new THREE.Color('#414c5d') },
      areaColors: { value: area }, movementColors: { value: movement },
      projectionInverse: { value: new THREE.Matrix4() }, cameraWorld: { value: new THREE.Matrix4() },
      worldToClip: { value: new THREE.Matrix4() },
    };
    const vertexShader = 'out vec2 ndc; void main() { ndc = position.xy; gl_Position = vec4(ndc, 0.0, 1.0); }';
    const material = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader, fragmentShader, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    this.mesh.frustumCulled = false;
    this.mesh.raycast = () => {};
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      uniforms.projectionInverse.value.copy(camera.projectionMatrixInverse);
      uniforms.cameraWorld.value.copy(camera.matrixWorld);
      uniforms.worldToClip.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    };
    this.uniforms = uniforms;
  }

  update(field, values, range) {
    const mode = { shape: 0, movement: 1, area: 2 }[field];
    this.uniforms.field.value = mode;
    if (!mode) return;
    if (range) this.uniforms.range.value.set(range[0], Math.max(range[0] + 1e-15, range[1]));
    const texture = this.uniforms.values.value, data = texture.image.data;
    const nodal = mode === 1;
    this.faces.forEach((face, i) => {
      const offset = 4*i;
      data[offset] = values[nodal ? face[0] : i];
      if (nodal) {
        data[offset+1] = values[face[1]];
        data[offset+2] = values[face[2]];
      }
    });
    texture.needsUpdate = true;
  }
}
