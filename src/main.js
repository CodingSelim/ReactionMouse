import './style.css'
import * as THREE from 'three'
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { AfterimagePass } from 'three/examples/jsm/postprocessing/AfterimagePass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'

const SIM_SIZE = 256
const NUM_PARTICLES = SIM_SIZE * SIM_SIZE
const BOUNDS = 220
const MAX_WAVES = 4

let renderer
let scene
let camera
let composer
let points
let gpuCompute
let velocityVariable
let positionVariable
const paletteSets = [
  [new THREE.Color('#ff4bd8'), new THREE.Color('#53e8ff')],
  [new THREE.Color('#faff7b'), new THREE.Color('#ff3f6c')],
  [new THREE.Color('#00ffd1'), new THREE.Color('#4d6bff')],
  [new THREE.Color('#ff9d00'), new THREE.Color('#7cfffa')],
]
const tempColorA = new THREE.Color()
const tempColorB = new THREE.Color()

const clock = new THREE.Clock()
const mouse = new THREE.Vector3()
const mouseNdc = new THREE.Vector2()
const raycaster = new THREE.Raycaster()
const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)

const shockCenters = Array.from({ length: MAX_WAVES }, () => new THREE.Vector4())
const shockTimes = new Array(MAX_WAVES).fill(-1000)
let shockIndex = 0

const state = {
  pointerStrength: 0,
  pointerDown: false,
  lastPointer: new THREE.Vector2(),
}

function buildUI() {
  const root = document.querySelector('#app')
  root.innerHTML = ''
  root.classList.add('app-shell')

  const canvasHost = document.createElement('div')
  canvasHost.id = 'canvas-host'
  root.appendChild(canvasHost)

  const hud = document.createElement('div')
  hud.className = 'hud'
  hud.innerHTML = `
    <div class="title">Neon Smoke Protocol</div>
    <div class="subtitle">GPU curl noise / mouse pressure / shockwaves</div>
    <div class="hint">drag to disturb · click to detonate · edges wrap</div>
  `
  root.appendChild(hud)

  const footer = document.createElement('div')
  footer.className = 'footer'
  footer.textContent = `Particles ${NUM_PARTICLES.toLocaleString()} · additive glow · dystopia mode`
  root.appendChild(footer)

  const glitch = document.createElement('div')
  glitch.className = 'glitch-bar'
  root.appendChild(glitch)

  return canvasHost
}

function setupRenderer(target) {
  renderer = new THREE.WebGLRenderer({
    antialias: false,
    alpha: true,
    powerPreference: 'high-performance',
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(window.innerWidth, window.innerHeight)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.2
  target.appendChild(renderer.domElement)
}

function setupScene() {
  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(
    60,
    window.innerWidth / window.innerHeight,
    0.1,
    2000,
  )
  camera.position.set(0, 0, 420)
}

function fillPositionTexture(texture) {
  const data = texture.image.data
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (Math.random() - 0.5) * BOUNDS
    data[i + 1] = (Math.random() - 0.5) * BOUNDS
    data[i + 2] = (Math.random() - 0.5) * 40
    data[i + 3] = 1
  }
}

function fillVelocityTexture(texture) {
  const data = texture.image.data
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (Math.random() - 0.5) * 4
    data[i + 1] = (Math.random() - 0.5) * 4
    data[i + 2] = (Math.random() - 0.5) * 4
    data[i + 3] = 1
  }
}

function velocityShader() {
  return /* glsl */ `
    uniform float time;
    uniform float delta;
    uniform float bounds;
    uniform vec3 mousePos;
    uniform float mouseStrength;
    uniform float mouseRadius;
    uniform float curlStrength;
    uniform float noiseScale;
    uniform float noiseSpeed;
    uniform vec4 shockCenters[${MAX_WAVES}];
    uniform float shockTimes[${MAX_WAVES}];
    uniform float shockLife;
    uniform float shockSpeed;
    uniform float shockStrength;

    // Simplex noise helpers from IQ
    vec3 mod289(vec3 x){return x - floor(x*(1.0/289.0))*289.0;}
    vec4 mod289(vec4 x){return x - floor(x*(1.0/289.0))*289.0;}
    vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
    vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}

    float snoise(vec3 v){
      const vec2  C = vec2(1.0/6.0, 1.0/3.0) ;
      const vec4  D = vec4(0.0, 0.5, 1.0, 2.0);

      vec3 i  = floor(v + dot(v, C.yyy) );
      vec3 x0 =   v - i + dot(i, C.xxx) ;

      vec3 g = step(x0.yzx, x0.xyz);
      vec3 l = 1.0 - g;
      vec3 i1 = min( g.xyz, l.zxy );
      vec3 i2 = max( g.xyz, l.zxy );

      vec3 x1 = x0 - i1 + 1.0 * C.xxx;
      vec3 x2 = x0 - i2 + 2.0 * C.xxx;
      vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;

      i = mod289(i);
      vec4 p = permute( permute( permute(
                 i.z + vec4(0.0, i1.z, i2.z, 1.0 ))
               + i.y + vec4(0.0, i1.y, i2.y, 1.0 ))
               + i.x + vec4(0.0, i1.x, i2.x, 1.0 ));

      float n_ = 0.142857142857;
      vec3  ns = n_ * D.wyz - D.xzx;

      vec4 j = p - 49.0 * floor(p * ns.z * ns.z);

      vec4 x_ = floor(j * ns.z);
      vec4 y_ = floor(j - 7.0 * x_ );

      vec4 x = x_ *ns.x + ns.yyyy;
      vec4 y = y_ *ns.x + ns.yyyy;
      vec4 h = 1.0 - abs(x) - abs(y);

      vec4 b0 = vec4( x.xy, y.xy );
      vec4 b1 = vec4( x.zw, y.zw );

      vec4 s0 = floor(b0)*2.0 + 1.0;
      vec4 s1 = floor(b1)*2.0 + 1.0;
      vec4 sh = -step(h, vec4(0.0));

      vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy ;
      vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww ;

      vec3 p0 = vec3(a0.xy,h.x);
      vec3 p1 = vec3(a0.zw,h.y);
      vec3 p2 = vec3(a1.xy,h.z);
      vec3 p3 = vec3(a1.zw,h.w);

      vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
      p0 *= norm.x;
      p1 *= norm.y;
      p2 *= norm.z;
      p3 *= norm.w;

      vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1),
        dot(x2,x2), dot(x3,x3)), 0.0);
      m = m * m;
      return 42.0 * dot( m*m, vec4( dot(p0,x0), dot(p1,x1),
                                    dot(p2,x2), dot(p3,x3) ) );
    }

    vec3 curlNoise(vec3 p){
      const float e = 0.1;
      float n1 = snoise(vec3(p.x, p.y + e, p.z));
      float n2 = snoise(vec3(p.x, p.y - e, p.z));
      float n3 = snoise(vec3(p.x, p.y, p.z + e));
      float n4 = snoise(vec3(p.x, p.y, p.z - e));
      float n5 = snoise(vec3(p.x + e, p.y, p.z));
      float n6 = snoise(vec3(p.x - e, p.y, p.z));
      float x = n2 - n1;
      float y = n5 - n6;
      float z = n3 - n4;
      return normalize(vec3(x, y, z));
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / resolution.xy;
      vec3 pos = texture2D(positionTexture, uv).xyz;
      vec3 vel = texture2D(velocityTexture, uv).xyz;

      vel *= 0.99;

      vec3 curl = curlNoise(pos * noiseScale + vec3(time * noiseSpeed));
      vel += curl * curlStrength * delta;

      vec3 toCenter = normalize(-pos + vec3(0.001));
      vel += toCenter * 2.8 * delta;

      vec2 mDir2 = mousePos.xy - pos.xy;
      float mDist = length(mDir2);
      float mFalloff = exp(-pow(mDist / mouseRadius, 1.05));
      vec3 mouseDir = vec3(mDir2, 0.0);
      vec3 swirl = vec3(-mDir2.y, mDir2.x, 0.0);
      vel += normalize(mouseDir + 0.001) * mouseStrength * mFalloff * delta;
      vel += normalize(swirl + 0.001) * mouseStrength * 0.7 * mFalloff * delta;

      for (int i = 0; i < ${MAX_WAVES}; i++) {
        float t = shockTimes[i];
        if (t < 0.0) continue;
        float age = time - t;
        if (age > shockLife) continue;
        vec3 c = shockCenters[i].xyz;
        float amp = shockCenters[i].w;
        vec3 dir = pos - c;
        float dist = max(length(dir), 0.001);
        float waveFront = age * shockSpeed;
        float envelope = exp(-abs(dist - waveFront) * 0.045);
        vel += normalize(dir) * shockStrength * amp * envelope * delta;
      }

      float speedLimit = 110.0;
      float len = length(vel);
      if (len > speedLimit) {
        vel = (vel / len) * speedLimit;
      }

      gl_FragColor = vec4(vel, 1.0);
    }
  `
}

function positionShader() {
  return /* glsl */ `
    uniform float delta;
    uniform float bounds;

    void main() {
      vec2 uv = gl_FragCoord.xy / resolution.xy;
      vec3 pos = texture2D(positionTexture, uv).xyz;
      vec3 vel = texture2D(velocityTexture, uv).xyz;

      pos += vel * delta;

      if (pos.x < -bounds) pos.x += bounds * 2.0;
      if (pos.x > bounds) pos.x -= bounds * 2.0;
      if (pos.y < -bounds) pos.y += bounds * 2.0;
      if (pos.y > bounds) pos.y -= bounds * 2.0;
      if (pos.z < -bounds * 0.25) pos.z += bounds * 0.5;
      if (pos.z > bounds * 0.25) pos.z -= bounds * 0.5;

      gl_FragColor = vec4(pos, 1.0);
    }
  `
}

function initCompute() {
  gpuCompute = new GPUComputationRenderer(SIM_SIZE, SIM_SIZE, renderer)
  const dtPosition = gpuCompute.createTexture()
  const dtVelocity = gpuCompute.createTexture()
  fillPositionTexture(dtPosition)
  fillVelocityTexture(dtVelocity)

  velocityVariable = gpuCompute.addVariable(
    'velocityTexture',
    velocityShader(),
    dtVelocity,
  )
  positionVariable = gpuCompute.addVariable(
    'positionTexture',
    positionShader(),
    dtPosition,
  )

  gpuCompute.setVariableDependencies(velocityVariable, [
    positionVariable,
    velocityVariable,
  ])
  gpuCompute.setVariableDependencies(positionVariable, [
    positionVariable,
    velocityVariable,
  ])

  const vUniforms = velocityVariable.material.uniforms
  vUniforms.time = { value: 0 }
  vUniforms.delta = { value: 0 }
  vUniforms.bounds = { value: BOUNDS }
  vUniforms.mousePos = { value: mouse }
  vUniforms.mouseStrength = { value: 0 }
  vUniforms.mouseRadius = { value: 220 }
  vUniforms.curlStrength = { value: 38 }
  vUniforms.noiseScale = { value: 0.015 }
  vUniforms.noiseSpeed = { value: 0.18 }
  vUniforms.shockCenters = { value: shockCenters }
  vUniforms.shockTimes = { value: shockTimes }
  vUniforms.shockLife = { value: 4.0 }
  vUniforms.shockSpeed = { value: 60.0 }
  vUniforms.shockStrength = { value: 120.0 }

  const pUniforms = positionVariable.material.uniforms
  pUniforms.delta = { value: 0 }
  pUniforms.bounds = { value: BOUNDS }

  velocityVariable.wrapS = THREE.RepeatWrapping
  velocityVariable.wrapT = THREE.RepeatWrapping
  positionVariable.wrapS = THREE.RepeatWrapping
  positionVariable.wrapT = THREE.RepeatWrapping

  const error = gpuCompute.init()
  if (error) {
    console.error(error)
  }
}

function particleVertexShader() {
  return /* glsl */ `
    uniform sampler2D positionTexture;
    uniform sampler2D velocityTexture;
    uniform float pointSize;
    uniform float time;
    uniform float bounds;
    varying float vStrength;

    void main() {
      vec3 pos = texture2D(positionTexture, uv).xyz;
      vec3 vel = texture2D(velocityTexture, uv).xyz;
      vStrength = clamp(length(vel) * 0.01, 0.0, 1.0);
      float size = pointSize * (0.8 + vStrength * 1.8);
      vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
      gl_PointSize = size * (300.0 / -mvPosition.z);
      gl_Position = projectionMatrix * mvPosition;
    }
  `
}

function particleFragmentShader() {
  return /* glsl */ `
    uniform vec3 colorA;
    uniform vec3 colorB;
    uniform float time;
    varying float vStrength;

    void main() {
      vec2 p = gl_PointCoord - 0.5;
      float r = length(p);
      float alpha = smoothstep(0.5, 0.0, r);
      float glow = smoothstep(0.45, 0.0, r) * (0.6 + vStrength * 0.7);
      vec3 hue = mix(colorA, colorB, 0.4 + 0.6 * vStrength + 0.2 * sin(time * 0.25 + vStrength * 3.14));
      gl_FragColor = vec4(hue, alpha * glow);
    }
  `
}

function initParticles() {
  const geometry = new THREE.BufferGeometry()
  const positions = new Float32Array(NUM_PARTICLES * 3)
  const uvs = new Float32Array(NUM_PARTICLES * 2)

  let p = 0
  let u = 0
  for (let i = 0; i < SIM_SIZE; i++) {
    for (let j = 0; j < SIM_SIZE; j++) {
      positions[p++] = 0
      positions[p++] = 0
      positions[p++] = 0
      uvs[u++] = i / (SIM_SIZE - 1)
      uvs[u++] = j / (SIM_SIZE - 1)
    }
  }

  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))

  const material = new THREE.ShaderMaterial({
    uniforms: {
      positionTexture: { value: null },
      velocityTexture: { value: null },
      pointSize: { value: 3.2 },
      colorA: { value: new THREE.Color('#ff4bd8') },
      colorB: { value: new THREE.Color('#53e8ff') },
      time: { value: 0 },
      bounds: { value: BOUNDS },
    },
    vertexShader: particleVertexShader(),
    fragmentShader: particleFragmentShader(),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  })

  points = new THREE.Points(geometry, material)
  scene.add(points)
}

function setupPost() {
  composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  const afterimage = new AfterimagePass()
  afterimage.uniforms.damp.value = 0.88
  composer.addPass(afterimage)
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.85,
    0.8,
    0.1,
  )
  composer.addPass(bloom)
}

function onPointerMove(event) {
  const nowPointer = new THREE.Vector2(event.clientX, event.clientY)
  if (state.lastPointer.lengthSq() === 0) {
    state.lastPointer.copy(nowPointer)
  }
  const delta = nowPointer.clone().sub(state.lastPointer)
  state.lastPointer.copy(nowPointer)
  const speed = delta.length()
  const impulse = Math.min(speed * 2.2, 480)
  const base = state.pointerDown ? 220 : 90
  const target = base + impulse
  state.pointerStrength = THREE.MathUtils.lerp(
    state.pointerStrength,
    target,
    0.48,
  )
  updateMouseFromEvent(event)
}

function onPointerDown(event) {
  state.pointerDown = true
  state.pointerStrength = 220
  updateMouseFromEvent(event)
  spawnShockwave(mouse)
  window.addEventListener('pointerup', onPointerUp, { once: true })
}

function onPointerUp() {
  state.pointerDown = false
}

function updateMouseFromEvent(event) {
  mouseNdc.x = (event.clientX / window.innerWidth) * 2 - 1
  mouseNdc.y = -(event.clientY / window.innerHeight) * 2 + 1
  raycaster.setFromCamera(mouseNdc, camera)
  const hit = raycaster.ray.intersectPlane(plane, mouse)
  if (!hit) {
    mouse.set(0, 0, 0)
  }
}

function spawnShockwave(position) {
  shockCenters[shockIndex].set(
    position.x,
    position.y,
    position.z,
    1.1 + Math.random() * 0.6,
  )
  shockTimes[shockIndex] = clock.elapsedTime
  shockIndex = (shockIndex + 1) % MAX_WAVES
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(window.innerWidth, window.innerHeight)
  composer.setSize(window.innerWidth, window.innerHeight)
}

function animate() {
  requestAnimationFrame(animate)
  const delta = Math.min(clock.getDelta(), 0.05)
  const elapsed = clock.elapsedTime

  const vUniforms = velocityVariable.material.uniforms
  const pUniforms = positionVariable.material.uniforms

  vUniforms.time.value = elapsed
  vUniforms.delta.value = delta
  vUniforms.mouseStrength.value = THREE.MathUtils.clamp(
    state.pointerStrength,
    0,
    520,
  )
  vUniforms.mousePos.value.copy(mouse)
  vUniforms.shockTimes.value = shockTimes
  pUniforms.delta.value = delta

  state.pointerStrength = THREE.MathUtils.lerp(state.pointerStrength, 0, 0.008)

  gpuCompute.compute()

  points.material.uniforms.positionTexture.value =
    gpuCompute.getCurrentRenderTarget(positionVariable).texture
  points.material.uniforms.velocityTexture.value =
    gpuCompute.getCurrentRenderTarget(velocityVariable).texture
  points.material.uniforms.time.value = elapsed
  const cycle = elapsed / 5.0
  const idx = Math.floor(cycle) % paletteSets.length
  const nextIdx = (idx + 1) % paletteSets.length
  const t = cycle - Math.floor(cycle)
  const blend = t * t * (3 - 2 * t)
  tempColorA.lerpColors(paletteSets[idx][0], paletteSets[nextIdx][0], blend)
  tempColorB.lerpColors(paletteSets[idx][1], paletteSets[nextIdx][1], blend)
  points.material.uniforms.colorA.value.copy(tempColorA)
  points.material.uniforms.colorB.value.copy(tempColorB)

  composer.render()
}

function init() {
  const canvasHost = buildUI()
  setupRenderer(canvasHost)
  setupScene()
  initCompute()
  initParticles()
  setupPost()
  updateMouseFromEvent({ clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 })
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('resize', onResize)
  animate()
}

init()
