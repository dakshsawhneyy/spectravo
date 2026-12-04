"use client";

// Vo, the Spectravo character, rendered live in WebGL (three.js).
// A small glass creature: a clear, iridescent body with a glowing heart (and orbiting crystals) visible
// through the glass, big glossy eyes that follow your cursor, a crown of glass shards that split light
// into rainbows, and a spectrum halo (spectrum + voice = Spectravo).
// three.js is loaded lazily, rendering pauses when off screen, and reduced motion renders one still frame.
import { useEffect, useRef } from "react";

type Mood = "happy" | "sleepy" | "curious" | "cheer";

export function Vo3D({ className = "", mood = "happy", interactive = true }: { className?: string; mood?: Mood; interactive?: boolean }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    let stop = () => {};
    let cancelled = false;
    (async () => {
      const THREE = await import("three");
      const { RoomEnvironment } = await import("three/examples/jsm/environments/RoomEnvironment.js");
      if (cancelled) return;
      stop = mount(THREE, RoomEnvironment, el, mood, interactive);
    })();
    return () => {
      cancelled = true;
      stop();
    };
  }, [mood, interactive]);

  return <div ref={host} className={className} aria-hidden />;
}

function mount(
  THREE: typeof import("three"),
  RoomEnvironment: typeof import("three/examples/jsm/environments/RoomEnvironment.js").RoomEnvironment,
  el: HTMLDivElement,
  mood: Mood,
  interactive: boolean,
) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.style.cssText = "width:100%;height:100%;display:block";
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;

  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
  camera.position.set(0, 0.35, 8.2);
  camera.lookAt(0, 0.25, 0);

  // Lights: the environment does most of the work; two coloured rims give the "spectrum" edge.
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-3, 4, 5);
  const rimA = new THREE.PointLight(0x5ee6ff, 14, 10);
  rimA.position.set(2.6, 1.2, -1.5);
  const rimB = new THREE.PointLight(0xb98cff, 12, 10);
  rimB.position.set(-2.6, -0.4, -1.5);
  scene.add(key, rimA, rimB, new THREE.AmbientLight(0xffffff, 0.25));

  const disposables: { dispose: () => void }[] = [env, pmrem];
  const track = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);

  const vo = new THREE.Group();
  scene.add(vo);

  // ---- body: a soft mochi-gem shape, wider at the bottom, glass with an iridescent film
  const bodyGeo = track(new THREE.SphereGeometry(1, 128, 96));
  const pos = bodyGeo.attributes.position as import("three").BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const widen = 1 + 0.14 * Math.max(0, -y) - 0.04 * Math.max(0, y);
    const flatBottom = y < -0.72 ? -0.72 + (y + 0.72) * 0.35 : y;
    pos.setXYZ(i, x * widen, flatBottom * 0.94, z * widen * 0.92);
  }
  bodyGeo.computeVertexNormals();
  const glass = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xc9fbe8,
      roughness: 0.05,
      metalness: 0,
      transmission: 1,
      thickness: 0.9,
      ior: 1.38,
      attenuationColor: new THREE.Color(0x3fd6a4),
      attenuationDistance: 4,
      iridescence: 1,
      iridescenceIOR: 1.32,
      iridescenceThicknessRange: [180, 720],
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      sheen: 0.6,
      sheenColor: new THREE.Color(0x7fffd8),
      sheenRoughness: 0.3,
      specularIntensity: 1,
      dispersion: 2.5,
    }),
  );
  const body = new THREE.Mesh(bodyGeo, glass);
  vo.add(body);

  // ---- the heart: an opaque glowing gem inside the glass (opaque, so the transmission pass sees it),
  //      with tiny crystals orbiting it in spectrum colours
  const coreMat = track(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x7affc8, emissiveIntensity: 1.6, roughness: 0.3, flatShading: true, toneMapped: false }));
  const core = new THREE.Mesh(track(new THREE.OctahedronGeometry(0.3, 1)), coreMat);
  core.position.set(0, -0.18, -0.05);
  vo.add(core);
  const motes: { m: import("three").Mesh; r: number; s: number; o: number; y: number }[] = [];
  const moteGeo = track(new THREE.OctahedronGeometry(0.095, 0));
  [0x45e39a, 0x2ed3d3, 0x4f8cff, 0x8b6bff, 0xd36bff, 0xff7aa8, 0xffd36b].forEach((h, i) => {
    const m = new THREE.Mesh(moteGeo, track(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: h, emissiveIntensity: 1.5, flatShading: true, toneMapped: false })));
    vo.add(m);
    motes.push({ m, r: 0.42 + (i % 3) * 0.1, s: 0.6 + i * 0.13, o: i * 0.9, y: -0.35 + (i % 4) * 0.14 });
  });
  // surface helper: point on the deformed body, in direction (x, y) from the front
  const surface = (x: number, y: number, push = 0) => {
    const zz = Math.sqrt(Math.max(0.02, 1 - x * x - y * y));
    const widen = 1 + 0.14 * Math.max(0, -y) - 0.04 * Math.max(0, y);
    return new THREE.Vector3(x * widen, y * 0.94, zz * widen * 0.92 + push);
  };
  const faceOn = (o: import("three").Object3D, p: import("three").Vector3) => {
    o.position.copy(p);
    o.lookAt(p.clone().multiplyScalar(2));
  };

  // ---- face
  const face = new THREE.Group();
  vo.add(face);
  // transparent: true keeps the face out of the glass's refraction pass (otherwise it shows up as "ghost eyes" inside the body)
  const ink = track(new THREE.MeshPhysicalMaterial({ color: 0x0f0c18, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.02, transparent: true }));
  const white = track(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true }));
  const eyeGeo = track(new THREE.SphereGeometry(0.175, 48, 32));
  const glintGeo = track(new THREE.SphereGeometry(0.05, 16, 12));
  const glint2Geo = track(new THREE.SphereGeometry(0.024, 12, 8));
  const eyes: { lid: import("three").Group; ball: import("three").Mesh }[] = [];
  for (const side of [-1, 1]) {
    const lid = new THREE.Group(); // scaled on Y to blink
    faceOn(lid, surface(0.33 * side, 0.1, -0.03));
    const ball = new THREE.Mesh(eyeGeo, ink);
    ball.scale.set(0.92, 1.12, 0.5);
    const g1 = new THREE.Mesh(glintGeo, white);
    g1.position.set(0.055, 0.075, 0.09);
    const g2 = new THREE.Mesh(glint2Geo, white);
    g2.position.set(-0.05, -0.06, 0.09);
    ball.add(g1, g2);
    lid.add(ball);
    face.add(lid);
    eyes.push({ lid, ball });
  }
  // blush
  const blushMat = track(new THREE.MeshBasicMaterial({ color: 0xff6f9c, transparent: true, opacity: 0.38, depthWrite: false }));
  for (const side of [-1, 1]) {
    const b = new THREE.Mesh(track(new THREE.CircleGeometry(0.115, 32)), blushMat);
    faceOn(b, surface(0.56 * side, -0.1, 0.012));
    b.scale.set(1.3, 0.75, 1);
    face.add(b);
  }
  // mouth: a small smile, or an open cheer
  const mouth = new THREE.Group();
  faceOn(mouth, surface(0, -0.1, 0.005));
  if (mood === "cheer") {
    const m = new THREE.Mesh(track(new THREE.CircleGeometry(0.085, 32, Math.PI, Math.PI)), ink);
    mouth.add(m);
  } else if (mood === "sleepy") {
    const m = new THREE.Mesh(track(new THREE.CircleGeometry(0.035, 24)), ink);
    mouth.add(m);
  } else {
    const m = new THREE.Mesh(track(new THREE.TorusGeometry(0.06, 0.017, 12, 32, Math.PI)), ink);
    m.rotation.z = Math.PI;
    mouth.add(m);
  }
  face.add(mouth);

  // ---- little arms and feet, same glass but a touch more solid
  const limbMat = track(glass.clone());
  limbMat.transmission = 0.5;
  const armGeo = track(new THREE.CapsuleGeometry(0.11, 0.2, 8, 16));
  const arms: import("three").Mesh[] = [];
  for (const side of [-1, 1]) {
    const a = new THREE.Mesh(armGeo, limbMat);
    a.position.set(1.0 * side, -0.25, 0.1);
    a.rotation.z = side * (mood === "cheer" ? -2.4 : 0.55);
    if (mood === "cheer") a.position.y = 0.35;
    vo.add(a);
    arms.push(a);
  }
  const footGeo = track(new THREE.SphereGeometry(0.2, 32, 16));
  for (const side of [-1, 1]) {
    const f = new THREE.Mesh(footGeo, limbMat);
    f.scale.set(1.15, 0.55, 1.3);
    f.position.set(0.38 * side, -0.9, 0.22);
    vo.add(f);
  }

  // ---- crown: three glass shards with dispersion (they split light into rainbows on their own),
  //      and a thin spectrum halo ring floating above
  const halo = new THREE.Group();
  halo.position.set(0, 0.86, -0.05);
  vo.add(halo);
  const shardMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.02,
      transmission: 1,
      thickness: 0.5,
      ior: 1.7,
      dispersion: 10,
      iridescence: 1,
      iridescenceIOR: 1.5,
      clearcoat: 1,
      specularIntensity: 1,
      flatShading: true,
    }),
  );
  const shardGeo = track(new THREE.OctahedronGeometry(0.2, 0));
  const shards: import("three").Mesh[] = [];
  [
    [0, 0.26, 0, 1.0, 0],
    [-0.27, 0.12, 0.04, 0.72, 0.42],
    [0.27, 0.12, 0.04, 0.72, -0.42],
  ].forEach(([x, y, z, k, rz]) => {
    const m = new THREE.Mesh(shardGeo, shardMat);
    m.position.set(x, y, z);
    m.scale.set(0.62 * k, 1.5 * k, 0.62 * k);
    m.rotation.z = rz;
    halo.add(m);
    shards.push(m);
  });
  // tiny glowing tips on the shards
  const tipGeo = track(new THREE.SphereGeometry(0.035, 12, 8));
  shards.forEach((m, i) => {
    const tip = new THREE.Mesh(tipGeo, track(new THREE.MeshBasicMaterial({ color: [0x7affc8, 0x8fb4ff, 0xff9fd0][i] })));
    tip.position.y = 0.2;
    m.add(tip);
  });
  // spectrum ring: vertex colours around the circle
  const ringGeo = track(new THREE.TorusGeometry(0.62, 0.022, 12, 160));
  const rc = new Float32Array(ringGeo.attributes.position.count * 3);
  const tmp = new THREE.Color();
  for (let i = 0; i < ringGeo.attributes.position.count; i++) {
    const ang = Math.atan2(ringGeo.attributes.position.getY(i), ringGeo.attributes.position.getX(i));
    tmp.setHSL(((ang / (Math.PI * 2) + 1) % 1) * 0.8 + 0.3, 0.9, 0.62);
    rc.set([tmp.r, tmp.g, tmp.b], i * 3);
  }
  ringGeo.setAttribute("color", new THREE.BufferAttribute(rc, 3));
  const ring = new THREE.Mesh(ringGeo, track(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 })));
  ring.rotation.x = Math.PI / 2 - 0.25;
  ring.position.y = 0.52;
  halo.add(ring);
  const ringGlow = new THREE.Mesh(
    track(new THREE.TorusGeometry(0.62, 0.07, 12, 160)),
    track(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false })),
  );
  ringGlow.geometry.setAttribute("color", new THREE.BufferAttribute(rc.slice(0, ringGlow.geometry.attributes.position.count * 3), 3));
  ring.add(ringGlow);

  // ---- sparkles drifting around
  const starTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const x = c.getContext("2d")!;
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.25, "rgba(255,255,255,.6)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    x.fillStyle = "rgba(255,255,255,.9)";
    x.fillRect(30, 4, 4, 56);
    x.fillRect(4, 30, 56, 4);
    return track(new THREE.CanvasTexture(c));
  })();
  const N = 46;
  const sp = new Float32Array(N * 3);
  const sc = new Float32Array(N * 3);
  const seeds: number[] = [];
  const col = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 1.45 + Math.random() * 1.1;
    sp.set([Math.cos(a) * r, -0.6 + Math.random() * 2.6, Math.sin(a) * r * 0.6 - 0.2], i * 3);
    col.setHSL(0.35 + Math.random() * 0.55, 0.9, 0.7);
    sc.set([col.r, col.g, col.b], i * 3);
    seeds.push(Math.random() * 10);
  }
  const sparkGeo = track(new THREE.BufferGeometry());
  sparkGeo.setAttribute("position", new THREE.BufferAttribute(sp, 3));
  sparkGeo.setAttribute("color", new THREE.BufferAttribute(sc, 3));
  const sparkMat = track(new THREE.PointsMaterial({ size: 0.14, map: starTex, vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  const sparks = new THREE.Points(sparkGeo, sparkMat);
  scene.add(sparks);

  // ---- soft contact shadow
  const shadowTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const x = c.getContext("2d")!;
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(0,0,0,.35)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    return track(new THREE.CanvasTexture(c));
  })();
  const shadow = new THREE.Mesh(track(new THREE.PlaneGeometry(2.6, 2.6)), track(new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -1.08;
  shadow.scale.set(1, 0.55, 1);
  scene.add(shadow);

  // ---- interaction + animation
  const pointer = new THREE.Vector2(0, 0);
  const look = new THREE.Vector2(0, 0);
  const onMove = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    pointer.set(((e.clientX - (r.left + r.width / 2)) / innerWidth) * 2, -((e.clientY - (r.top + r.height / 2)) / innerHeight) * 2);
  };
  if (interactive) addEventListener("pointermove", onMove, { passive: true });

  const resize = () => {
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(() => {
    resize();
    if (reduce) renderer.render(scene, camera);
  });
  ro.observe(el);
  resize();

  const clock = new THREE.Clock();
  let nextBlink = 1.5 + Math.random() * 2;
  let raf = 0;
  let onScreen = true;

  const frame = () => {
    const t = clock.getElapsedTime();
    // idle: gentle bob with squash and stretch
    const bob = Math.sin(t * 1.7);
    vo.position.y = 0.05 + bob * 0.07;
    body.scale.set(1 + bob * 0.018, 1 - bob * 0.028, 1 + bob * 0.018);
    shadow.scale.set(1 - bob * 0.06, 0.55 - bob * 0.03, 1);
    // turn toward the cursor
    look.lerp(pointer, 0.06);
    vo.rotation.y = THREE.MathUtils.clamp(look.x, -1, 1) * 0.42 + Math.sin(t * 0.5) * 0.06;
    vo.rotation.x = -THREE.MathUtils.clamp(look.y, -1, 1) * 0.16;
    for (const e of eyes) e.ball.position.set(THREE.MathUtils.clamp(look.x, -1, 1) * 0.035, THREE.MathUtils.clamp(look.y, -1, 1) * 0.03, 0);
    // blink (sleepy keeps the eyes half shut)
    const base = mood === "sleepy" ? 0.35 : 1;
    let lidY = base;
    if (t > nextBlink) {
      const k = (t - nextBlink) / 0.16;
      lidY = k < 1 ? base * Math.abs(1 - 2 * k) + 0.06 : base;
      if (k >= 1) nextBlink = t + 2.2 + Math.random() * 3;
    }
    for (const e of eyes) e.lid.scale.y = Math.max(0.06, lidY);
    // arms
    if (mood === "cheer") {
      arms[0].rotation.z = -2.4 + Math.sin(t * 6) * 0.25;
      arms[1].rotation.z = 2.4 - Math.sin(t * 6 + 1) * 0.25;
    } else {
      arms[1].rotation.z = 0.55 + Math.max(0, Math.sin(t * 1.1)) ** 3 * 0.9; // an occasional little wave
      arms[0].rotation.z = -0.55 - bob * 0.04;
    }
    // crown + halo
    halo.position.y = 0.86 + Math.sin(t * 1.3 + 1) * 0.025;
    shards.forEach((m, i) => (m.rotation.y = t * (0.5 + i * 0.15)));
    ring.rotation.z = t * 0.35;
    ring.position.y = 0.52 + Math.sin(t * 1.6) * 0.04;
    // the heart pulses and cycles through the spectrum; motes orbit it
    coreMat.emissive.setHSL((0.42 + t * 0.04) % 1, 0.95, 0.55);
    core.rotation.y = t * 0.8;
    core.rotation.x = t * 0.3;
    core.scale.setScalar(1 + Math.sin(t * 2.4) * 0.06);
    motes.forEach(({ m, r, s: sp, o, y }) => {
      m.position.set(Math.cos(t * sp + o) * r, y + Math.sin(t * sp * 1.3 + o) * 0.08, -0.05 + Math.sin(t * sp + o) * r * 0.7);
      m.rotation.set(t * 2, t * 1.5, 0);
    });
    // sparkles twinkle and drift up
    const p = sparkGeo.attributes.position as import("three").BufferAttribute;
    for (let i = 0; i < N; i++) {
      let y = p.getY(i) + 0.0035;
      if (y > 2.2) y = -0.7;
      p.setY(i, y);
    }
    p.needsUpdate = true;
    sparkMat.size = 0.12 + Math.sin(t * 3) * 0.02;
    sparks.rotation.y = t * 0.05;

    renderer.render(scene, camera);
    if (onScreen && !reduce) raf = requestAnimationFrame(frame);
  };

  const io = new IntersectionObserver(([e]) => {
    onScreen = e.isIntersecting;
    if (onScreen && !reduce && !raf) raf = requestAnimationFrame(frame);
    if (!onScreen && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  });
  io.observe(el);
  frame();

  return () => {
    cancelAnimationFrame(raf);
    io.disconnect();
    ro.disconnect();
    removeEventListener("pointermove", onMove);
    disposables.forEach((d) => d.dispose());
    renderer.dispose();
    renderer.domElement.remove();
  };
}
