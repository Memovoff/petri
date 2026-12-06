import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { MAX_AGENTS, WORLD_RADIUS } from './sim.js';

const AGAR_VERT = /* glsl */`
  varying vec2 vWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xy;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const AGAR_FRAG = /* glsl */`
  uniform sampler2D uField;
  uniform float uRadius;
  uniform float uTime;
  varying vec2 vWorld;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    vec2 uv = (vWorld + uRadius) / (2.0 * uRadius);
    vec4 f = texture2D(uField, uv);
    float nutrient = f.r;
    float drug = f.g;
    float r = length(vWorld) / uRadius;

    // Dark-field agar: barely visible plate, teal haze where food is left.
    vec3 col = vec3(0.004, 0.007, 0.009);
    col += vec3(0.010, 0.055, 0.052) * nutrient * 0.34;
    col += vec3(0.040, 0.020, 0.085) * drug * 0.7;

    // Grain + faint optical banding so the plate does not read as flat black.
    float grain = hash21(vWorld * 9.0 + vWorld.yx * 3.0);
    col += (grain - 0.5) * 0.008;
    col += (0.5 + 0.5 * sin(r * 120.0 + uTime * 0.15)) * 0.0018;

    col *= mix(1.0, 0.22, smoothstep(0.5, 1.0, r));

    float rim = smoothstep(0.975, 0.985, r) * (1.0 - smoothstep(0.992, 1.0, r));
    col += vec3(0.10, 0.30, 0.26) * rim * 0.35;

    if (r > 1.0) col = vec3(0.0);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const CELL_VERT = /* glsl */`
  attribute vec2 iPos;
  attribute float iAngle;
  attribute float iEnergy;
  attribute float iStrain;

  uniform float uLen;
  uniform float uWidth;

  varying vec2 vLocal;
  varying float vEnergy;
  varying float vStrain;
  varying float vSeed;

  void main() {
    vec2 local = position.xy * vec2(uLen, uWidth);
    vLocal = local;

    float c = cos(iAngle);
    float s = sin(iAngle);
    vec2 rotated = vec2(c * local.x - s * local.y, s * local.x + c * local.y);

    vec3 p = vec3(iPos + rotated, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);

    vEnergy = iEnergy;
    vStrain = iStrain;
    vSeed = fract(sin(iPos.x * 12.9898 + iPos.y * 78.233) * 43758.5453);
  }
`;

const CELL_FRAG = /* glsl */`
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform float uLen;
  uniform float uWidth;

  varying vec2 vLocal;
  varying float vEnergy;
  varying float vStrain;
  varying float vSeed;

  void main() {
    float halfSeg = max(uLen * 0.5 - uWidth * 0.5, 0.001);
    float rad = uWidth * 0.5;
    vec2 q = vec2(abs(vLocal.x) - halfSeg, vLocal.y);
    float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - rad;

    float aa = fwidth(d) * 1.1 + 0.02;
    float core = 1.0 - smoothstep(-aa, aa, d);
    float halo = exp(-max(d, 0.0) * 2.4) * 0.5;

    vec3 tint = mix(uColorA, uColorB, step(0.5, vStrain));
    tint *= 0.92 + 0.16 * vSeed;

    float alive = clamp(vEnergy, 0.0, 1.0);
    vec3 col = tint * (0.32 + 0.6 * alive);
    col += tint * core * 0.3;

    // Slightly darker cell wall: keeps individual rods readable in a dense colony.
    float wall = smoothstep(-0.16, 0.03, d);
    col *= mix(1.0, 0.52, wall);

    float alpha = core * 0.84 + halo * 0.2;
    gl_FragColor = vec4(col, alpha);
  }
`;

export class PetriRenderer {
  constructor(canvas, sim) {
    this.sim = sim;
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x010204);

    this.camera = new THREE.PerspectiveCamera(34, 1, 1, 1000);
    this.tilt = THREE.MathUtils.degToRad(22);

    this.agarUniforms = {
      uField: { value: sim.fieldTexture },
      uRadius: { value: WORLD_RADIUS },
      uTime: { value: 0 },
    };
    const agar = new THREE.Mesh(
      new THREE.PlaneGeometry(WORLD_RADIUS * 2, WORLD_RADIUS * 2),
      new THREE.ShaderMaterial({
        vertexShader: AGAR_VERT,
        fragmentShader: AGAR_FRAG,
        uniforms: this.agarUniforms,
      }),
    );
    agar.position.z = 0;
    this.scene.add(agar);

    this.buildCells();
    this.buildDisks();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.3, // strength
      0.35, // radius
      1.0, // threshold
    );
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.raycaster = new THREE.Raycaster();
    this.plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    this.pointer = new THREE.Vector2();

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  buildCells() {
    const geo = new THREE.InstancedBufferGeometry();
    const base = new THREE.PlaneGeometry(1, 1);
    geo.index = base.index;
    geo.setAttribute('position', base.attributes.position);
    geo.setAttribute('uv', base.attributes.uv);

    this.iPos = new Float32Array(MAX_AGENTS * 2);
    this.iAngle = new Float32Array(MAX_AGENTS);
    this.iEnergy = new Float32Array(MAX_AGENTS);
    this.iStrain = new Float32Array(MAX_AGENTS);

    const dynamic = THREE.DynamicDrawUsage;
    this.posAttr = new THREE.InstancedBufferAttribute(this.iPos, 2).setUsage(dynamic);
    this.angleAttr = new THREE.InstancedBufferAttribute(this.iAngle, 1).setUsage(dynamic);
    this.energyAttr = new THREE.InstancedBufferAttribute(this.iEnergy, 1).setUsage(dynamic);
    this.strainAttr = new THREE.InstancedBufferAttribute(this.iStrain, 1).setUsage(dynamic);

    geo.setAttribute('iPos', this.posAttr);
    geo.setAttribute('iAngle', this.angleAttr);
    geo.setAttribute('iEnergy', this.energyAttr);
    geo.setAttribute('iStrain', this.strainAttr);
    geo.instanceCount = 0;

    const mat = new THREE.ShaderMaterial({
      vertexShader: CELL_VERT,
      fragmentShader: CELL_FRAG,
      uniforms: {
        uColorA: { value: new THREE.Color('#27ffa3') },
        uColorB: { value: new THREE.Color('#ff5fd0') },
        uLen: { value: 1.45 },
        uWidth: { value: 0.48 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });

    this.cells = new THREE.Mesh(geo, mat);
    this.cells.frustumCulled = false;
    this.cells.renderOrder = 1;
    this.scene.add(this.cells);
    this.cellsGeo = geo;
    this.cellCount = -1;
  }

  buildDisks() {
    this.diskMeshes = [];
    const coreGeo = new THREE.CircleGeometry(2.9, 48);
    const glowGeo = new THREE.RingGeometry(2.2, 4.4, 48);
    for (let i = 0; i < 8; i++) {
      const group = new THREE.Group();
      const core = new THREE.Mesh(coreGeo, new THREE.MeshBasicMaterial({
        color: 0xefe8d6,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        depthTest: false,
      }));
      const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({
        color: 0x7aa8ff,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }));
      group.add(core, glow);
      group.userData = { core, glow };
      group.visible = false;
      group.position.z = 1.4;
      group.renderOrder = 4;
      this.scene.add(group);
      this.diskMeshes.push(group);
    }
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w, h);

    const aspect = w / h;
    this.camera.aspect = aspect;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const fit = (WORLD_RADIUS * 2 * 1.12) / (2 * Math.tan(fov / 2));
    const dist = fit * Math.max(1, 1 / aspect) * 1.02;
    // Lift the plate a little so the control bar never covers the rim.
    this.camera.position.set(
      0,
      -3.4 - Math.sin(this.tilt) * dist,
      Math.cos(this.tilt) * dist,
    );
    this.camera.lookAt(0, -3.4, 0);
    this.camera.updateProjectionMatrix();
  }

  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.plane, hit)) return null;
    return { x: hit.x, y: hit.y };
  }

  updateCells(sim) {
    const n = sim.count;
    if (n === 0) {
      this.cellsGeo.instanceCount = 0;
      this.cellCount = 0;
      return;
    }
    const pos = this.iPos;
    const ang = this.iAngle;
    const en = this.iEnergy;
    const st = this.iStrain;
    for (let i = 0; i < n; i++) {
      pos[i * 2] = sim.ax[i];
      pos[i * 2 + 1] = sim.ay[i];
      ang[i] = sim.aa[i];
      en[i] = sim.ae[i];
      st[i] = sim.as[i];
    }
    this.posAttr.needsUpdate = true;
    this.angleAttr.needsUpdate = true;
    this.energyAttr.needsUpdate = true;
    this.strainAttr.needsUpdate = true;
    this.cellsGeo.instanceCount = n;
    this.cellCount = n;
  }

  updateDisks(sim) {
    for (let i = 0; i < this.diskMeshes.length; i++) {
      const mesh = this.diskMeshes[i];
      const disk = sim.disks[i];
      if (!disk) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      mesh.position.x = disk.x;
      mesh.position.y = disk.y;
      const fade = Math.min(1, disk.life / 8) * Math.min(1, (disk.maxLife - disk.life) / 1.5 + 0.2);
      mesh.userData.core.material.opacity = 0.85 * fade;
      mesh.userData.glow.material.opacity = 0.26 * fade;
    }
  }

  update(sim, elapsed) {
    this.agarUniforms.uTime.value = elapsed;
    this.updateCells(sim);
    this.updateDisks(sim);
    this.composer.render();
  }
}
