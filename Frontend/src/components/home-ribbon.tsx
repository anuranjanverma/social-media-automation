import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Public home page: the dark "Plan in Motion" scroll ribbon.
 *
 * The scroll-driven three.js scene is illustrative only: eight stage cards travel
 * along a ribbon and land in a grid. Nothing on this page shows live studio data.
 * If WebGL is missing, the user prefers reduced motion, or the stock clips do not
 * load, the page falls back to a static composition with the same links.
 */

const PEXELS_CDN = "https://videos.pexels.com/video-files/";

/** Illustrative workflow stages (no platform status claims). */
const STAGES = [
  { stage: "Calendar", clip: "9056443/9056443-hd_1920_1080_25fps.mp4" },
  { stage: "Draft", clip: "12433253/12433253-hd_1920_1080_30fps.mp4" },
  { stage: "Review", clip: "12433204/12433204-hd_1080_1920_30fps.mp4" },
  { stage: "Approve", clip: "7659842/7659842-hd_1920_1080_25fps.mp4" },
  { stage: "Schedule", clip: "7659667/7659667-hd_1920_1080_25fps.mp4" },
  { stage: "Publish", clip: "4232959/4232959-hd_1920_1080_24fps.mp4" },
  { stage: "Article", clip: "5805069/5805069-hd_1080_1920_25fps.mp4" },
  { stage: "Client", clip: "13929685/13929685-hd_1080_1920_24fps.mp4" },
] as const;

const PUBLIC_LINKS = [
  { to: "/about", label: "About" },
  { to: "/privacy", label: "Privacy Policy" },
  { to: "/terms", label: "Terms & Conditions" },
  { to: "/contact", label: "Contact" },
] as const;

const MEDIA_TIMEOUT_MS = 6_000;

type GridSlot = { x: number; y: number; w: number; h: number; vw: number; vh: number; c: number; r: number };

interface RibbonCard {
  i: number;
  stage: string;
  v: HTMLVideoElement;
  mat: import("three").ShaderMaterial;
  geo: import("three").PlaneGeometry;
  mesh: import("three").Mesh;
  rect: GridSlot | null;
}

interface RibbonElements {
  canvas: HTMLCanvasElement;
  track: HTMLDivElement;
  l1: HTMLDivElement;
  l2: HTMLDivElement;
  cap: HTMLDivElement;
  hint: HTMLDivElement;
  pager: HTMLDivElement;
  cross: HTMLDivElement;
  glow: HTMLDivElement;
  rule: HTMLDivElement;
  name: HTMLDivElement;
  onFallback: () => void;
}

function hasWebGL(): boolean {
  try {
    const probe = document.createElement("canvas");
    return !!(probe.getContext("webgl2") ?? probe.getContext("webgl"));
  } catch {
    return false;
  }
}

/* ---------- ribbon geometry (ported from the prototype) ---------- */
const FOV = 35;
const PH0 = -1.5;
const PH1 = Math.PI * 2 + 1.35;
const SAMPLES = 1200;
const CARD_W = 2.1;
const CARD_H = 1.32;
const GAP = 0.03;
const STEP = CARD_W + GAP;
const NX = 28;
const NY = 3;
const GZ = 8;
const RIB_A = 0.14;
const RIB_B = 0.63;

const VERTEX_SHADER = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const FRAGMENT_SHADER = `uniform sampler2D map;uniform vec2 cover;uniform float aspect,ready,radius;varying vec2 vUv;
void main(){
  vec2 q=(abs(vUv-.5)-.5)*vec2(aspect,1.)+radius;
  float d=length(max(q,0.))+min(max(q.x,q.y),0.)-radius;
  float px=fwidth(d),a=1.-smoothstep(-px,px,d);
  if(a<.01)discard;
  vec2 uv=vUv;if(!gl_FrontFacing)uv.x=1.-uv.x;
  vec3 c=mix(vec3(.075),texture2D(map,(uv-.5)*cover+.5).rgb,ready);
  float edge=smoothstep(-.012-px,-.012,d);
  gl_FragColor=vec4(mix(c,vec3(1.),edge*.1),a);
}`;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
const out = (t: number) => 1 - (1 - t) ** 3;
const span = (p: number, a: number, b: number) => clamp((p - a) / (b - a));

async function startRibbon(opts: RibbonElements): Promise<(() => void) | null> {
  if (!hasWebGL()) return null;

  let THREE: typeof import("three");
  try {
    THREE = await import("three");
  } catch {
    return null;
  }

  let renderer: import("three").WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: opts.canvas, antialias: true, alpha: true });
  } catch {
    return null;
  }
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);

  /* ---------- ribbon path ---------- */
  let path: import("three").CatmullRomCurve3;
  let PATH_L = 1;
  const pathP: import("three").Vector3[] = [];
  const pathT: import("three").Vector3[] = [];

  const buildPath = () => {
    const pts: import("three").Vector3[] = [];
    for (let i = 0; i <= 160; i++) {
      const t = i / 160;
      const ph = mix(PH0, PH1, t);
      const cs = Math.cos(ph);
      const u = 2 * t - 1;
      // a shallow arc close to the camera, then long runs far behind it
      const depth = cs > 0 ? 7.6 + 16.4 * cs ** 0.9 : 7.6 + 2.2 * cs;
      const edge = 0.84 + 0.5 * span(0.14 - t, 0, 0.14) + 0.8 * span(t, 0.84, 1);
      pts.push(
        new THREE.Vector3(
          edge * Math.sin(ph) * depth * 0.561,
          0.5 * Math.sign(u) * Math.abs(u) ** 1.4 * depth * 0.63,
          -depth,
        ),
      );
    }
    path = new THREE.CatmullRomCurve3(pts, false, "centripetal");
    path.arcLengthDivisions = 1500;
    PATH_L = path.getLength();
    pathP.length = 0;
    pathT.length = 0;
    for (let i = 0; i <= SAMPLES; i++) {
      const u = i / SAMPLES;
      pathP.push(path.getPointAt(u));
      pathT.push(path.getTangentAt(u));
    }
  };

  buildPath();

  const at = (
    s: number,
    outP: import("three").Vector3,
    outT: import("three").Vector3,
  ) => {
    const f = clamp(s / PATH_L) * SAMPLES;
    const i = Math.min(SAMPLES - 1, Math.floor(f));
    const k = f - i;
    outP.lerpVectors(pathP[i]!, pathP[i + 1]!, k);
    outT.lerpVectors(pathT[i]!, pathT[i + 1]!, k).normalize();
  };

  /* ---------- cards ---------- */
  let readyCount = 0;
  let errorCount = 0;
  let firstReady = false;
  let stopped = false;
  let failTimer = 0;
  let raf = 0;
  let target = 0;
  let p = 0;

  const cards: RibbonCard[] = STAGES.map((entry, i) => {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = "auto";
    v.src = PEXELS_CDN + entry.clip;
    v.setAttribute("playsinline", "");

    const tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.NoColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;

    const geo = new THREE.PlaneGeometry(1, 1, NX, NY);
    const cover = new THREE.Vector2(1, 1);
    const ready = { value: 0 };
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      side: THREE.DoubleSide,
      uniforms: {
        map: { value: tex },
        cover: { value: cover },
        aspect: { value: CARD_W / CARD_H },
        ready,
        radius: { value: 0.018 },
      },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);

    return { i, stage: entry.stage, v, mat, geo, mesh, rect: null };
  });

  /* ---------- layout ---------- */
  let W = 1;
  let H = 1;
  let asp = 1;
  let cols = 3;
  let rows = 2;
  let tanH = 0.3153;

  const resize = () => {
    W = window.innerWidth;
    H = window.innerHeight;
    asp = W / H;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W, H, false);
    camera.aspect = asp;
    camera.fov = asp < 16 / 9 ? (Math.atan(0.561 / asp) * 360) / Math.PI : FOV;
    camera.updateProjectionMatrix();
    tanH = Math.tan((camera.fov * Math.PI) / 360);
    cols = asp < 0.9 ? 2 : 3;
    rows = asp < 0.9 ? 3 : 2;
  };

  const grid = (i: number): GridSlot => {
    const vh = 2 * GZ * tanH;
    const vw = vh * asp;
    const gw = vw * (cols === 3 ? 0.74 : 0.88);
    const gap = gw * 0.017;
    const cw = (gw - gap * (cols - 1)) / cols;
    const ch = cw / (CARD_W / CARD_H);
    const gh = ch * rows + gap * 1.6 * (rows - 1);
    const c = i % cols;
    const r = Math.floor(i / cols);
    return {
      x: -gw / 2 + cw / 2 + c * (cw + gap),
      y: gh / 2 - ch / 2 - r * (ch + gap * 1.6),
      w: cw,
      h: ch,
      vw,
      vh,
      c,
      r,
    };
  };

  /* ---------- pose ---------- */
  const op = new THREE.Vector3();
  const ot = new THREE.Vector3();
  const up = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  const vp = new THREE.Vector3();

  const poseRibbon = (c: RibbonCard, head: number) => {
    const pos = c.geo.attributes["position"];
    if (!pos) return;
    const centre = head - c.i * STEP;
    for (let iy = 0; iy <= NY; iy++) {
      for (let ix = 0; ix <= NX; ix++) {
        const k = iy * (NX + 1) + ix;
        const lu = ix / NX - 0.5;
        const lv = 0.5 - iy / NY;
        at(centre + lu * CARD_W, op, ot);
        // keep the sheet upright, leaning a little into the turn
        up.copy(Y).addScaledVector(ot, -Y.dot(ot)).normalize();
        vp.copy(op).addScaledVector(up, lv * CARD_H);
        pos.setXYZ(k, vp.x, vp.y, vp.z);
      }
    }
    pos.needsUpdate = true;
  };

  const poseGrid = (c: RibbonCard, q: number) => {
    const g = grid(c.i);
    const pos = c.geo.attributes["position"];
    if (!pos) return;
    const dx = (g.c - (cols - 1) / 2) * 1.2;
    const dy = g.r < rows / 2 ? 1 : -1;
    const ox = dx * g.vw * 0.62 * (1 - q);
    const oy = dy * g.vh * (g.c === 1 ? 0.95 : 0.34) * (1 - q);
    const tilt = (1 - q) * 0.22 * (g.c - 1 || 0.5) * dy;
    const cs = Math.cos(tilt);
    const sn = Math.sin(tilt);
    for (let iy = 0; iy <= NY; iy++) {
      for (let ix = 0; ix <= NX; ix++) {
        const k = iy * (NX + 1) + ix;
        const x = (ix / NX - 0.5) * g.w;
        const y = (0.5 - iy / NY) * g.h;
        pos.setXYZ(
          k,
          g.x + ox + x * cs - y * sn,
          g.y + oy + x * sn + y * cs,
          -GZ - (1 - q) * 0.6 * Math.sin((ix / NX) * Math.PI),
        );
      }
    }
    pos.needsUpdate = true;
    c.rect = g;
  };

  /* ---------- scroll + render ---------- */
  const readScroll = () => {
    const range = Math.max(1, opts.track.offsetHeight - window.innerHeight);
    target = clamp(window.scrollY / range);
  };

  const renderFrame = () => {
    const rise = 1 - out(span(p, 0, 0.12));
    const run = mix(-50, 76, span(p, 0, 0.58));
    opts.l1.style.transform = `translate3d(${run}vw, ${rise * 34}vh, 0)`;
    opts.l2.style.transform = `translate3d(${-run}vw, ${rise * 34}vh, 0)`;
    const capA = 1 - span(p, 0.52, 0.57);
    opts.cap.style.opacity = String(capA);
    opts.cap.style.transform = `translate(-50%, calc(-50% + ${rise * 34}vh))`;
    const intro = 1 - span(p, 0, 0.05);
    opts.hint.style.opacity = String(intro);
    opts.pager.style.opacity = String(intro);
    opts.cross.style.opacity = String(intro);
    opts.glow.style.opacity = String(intro);
    opts.rule.style.transform = `scaleX(${ease(span(p, 0.72, 0.86))})`;

    const pr = span(p, RIB_A, RIB_B);
    const head = mix(0, PATH_L + cards.length * STEP, pr);
    for (const c of cards) {
      const s = head - c.i * STEP;
      const end = PATH_L - CARD_W;
      if (s < end) {
        c.mesh.visible = s > CARD_W;
        c.rect = null;
        if (c.mesh.visible) poseRibbon(c, head);
      } else if (c.i < cols * rows) {
        // each card flies to its slot the moment it leaves the rail
        const st = mix(RIB_A, RIB_B, (end + c.i * STEP) / (PATH_L + cards.length * STEP));
        const q = out(span(p, st, st + 0.13));
        c.mesh.visible = q > 0.001;
        if (c.mesh.visible) poseGrid(c, q);
      } else {
        c.mesh.visible = false;
        c.rect = null;
      }
    }
    renderer.render(scene, camera);
  };

  /* ---------- hover name pill ---------- */
  const onPointerMove = (e: PointerEvent) => {
    let hit: RibbonCard | null = null;
    if (p > 0.86) {
      const nx = e.clientX / W - 0.5;
      const ny = 0.5 - e.clientY / H;
      for (const c of cards) {
        const g = c.rect;
        if (!g) continue;
        const x = nx * g.vw;
        const y = ny * g.vh;
        if (Math.abs(x - g.x) < g.w / 2 && Math.abs(y - g.y) < g.h / 2) hit = c;
      }
    }
    opts.name.style.opacity = hit ? "1" : "0";
    if (hit) {
      opts.name.textContent = `Illustrative · ${hit.stage}`;
      opts.name.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 16}px)`;
    }
  };

  const onResize = () => {
    resize();
    renderFrame();
  };

  const loop = () => {
    if (stopped) return;
    p += (target - p) * 0.09;
    if (Math.abs(target - p) < 0.00005) p = target;
    for (const c of cards) {
      if (c.mesh.visible && c.v.paused) {
        void c.v.play().catch(() => {});
      } else if (!c.mesh.visible && !c.v.paused) {
        c.v.pause();
      }
    }
    renderFrame();
    raf = requestAnimationFrame(loop);
  };

  /* ---------- teardown / fallback ---------- */
  const teardown = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    window.clearTimeout(failTimer);
    window.removeEventListener("scroll", readScroll);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("pointermove", onPointerMove);
    for (const c of cards) {
      c.v.pause();
      c.v.removeAttribute("src");
      c.v.load();
      c.mat.dispose();
      c.geo.dispose();
    }
    scene.clear();
    renderer.dispose();
  };

  const fail = () => {
    if (stopped) return;
    teardown();
    opts.onFallback();
  };

  for (const c of cards) {
    c.v.addEventListener("loadeddata", () => {
      const ca = CARD_W / CARD_H;
      const va = c.v.videoHeight ? c.v.videoWidth / c.v.videoHeight : ca;
      const cover = c.mat.uniforms["cover"]?.value as import("three").Vector2 | undefined;
      const ready = c.mat.uniforms["ready"];
      cover?.set(va > ca ? ca / va : 1, va > ca ? 1 : va / ca);
      if (ready) ready.value = 1;
      readyCount += 1;
      if (!firstReady) {
        firstReady = true;
        window.clearTimeout(failTimer);
      }
    });
    c.v.addEventListener("error", () => {
      errorCount += 1;
      if (errorCount === cards.length && readyCount === 0) fail();
    });
  }
  failTimer = window.setTimeout(() => {
    if (!firstReady) fail();
  }, MEDIA_TIMEOUT_MS);

  resize();
  window.addEventListener("scroll", readScroll, { passive: true });
  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onPointerMove);

  readScroll();
  renderFrame();
  loop();

  return teardown;
}

/* ---------- static fallback / first paint ---------- */
function StaticStage() {
  return (
    <section className="hr-static" data-testid="home-static-stage">
      <p className="hr-static-eyebrow">Illustrative preview · not live data</p>
      <h1 className="hr-static-title" aria-label="Plan in motion">
        <span aria-hidden="true">PLAN IN</span>
        <span aria-hidden="true">MOTION</span>
      </h1>
      <p className="hr-static-cap">AI drafts. You approve. Publishing runs on schedule.</p>
      <div className="hr-static-cta">
        <Link to="/dashboard" className="hr-btn hr-btn-primary">
          Open the studio
        </Link>
        <Link to="/contact" className="hr-btn hr-btn-ghost">
          Let&apos;s talk
        </Link>
      </div>
      <ol className="hr-static-grid" aria-label="Illustrative workflow stages">
        {STAGES.map((s, i) => (
          <li key={s.stage} className={cn("hr-card", `hr-tone-${i % 4}`)}>
            <span className="hr-card-no">{String(i + 1).padStart(2, "0")}</span>
            <span className="hr-card-label">{s.stage}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ---------- page ---------- */
export function HomeRibbon() {
  const [mode, setMode] = useState<"static" | "live">("static");
  const [menuOpen, setMenuOpen] = useState(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const actsRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const l1Ref = useRef<HTMLDivElement | null>(null);
  const l2Ref = useRef<HTMLDivElement | null>(null);
  const capRef = useRef<HTMLDivElement | null>(null);
  const hintRef = useRef<HTMLDivElement | null>(null);
  const pagerRef = useRef<HTMLDivElement | null>(null);
  const crossRef = useRef<HTMLDivElement | null>(null);
  const glowRef = useRef<HTMLDivElement | null>(null);
  const ruleRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLDivElement | null>(null);

  // Decide whether the animated WebGL stage can run. Keeps the static composition otherwise.
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (typeof window === "undefined") return;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      if (!hasWebGL()) return;
      try {
        await import("three");
      } catch {
        return;
      }
      if (alive) setMode("live");
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Three.js scene lifecycle: only exists while the live stage is mounted.
  useEffect(() => {
    if (mode !== "live") return;
    const canvas = canvasRef.current;
    const track = trackRef.current;
    const l1 = l1Ref.current;
    const l2 = l2Ref.current;
    const cap = capRef.current;
    const hint = hintRef.current;
    const pager = pagerRef.current;
    const cross = crossRef.current;
    const glow = glowRef.current;
    const rule = ruleRef.current;
    const name = nameRef.current;
    if (!canvas || !track || !l1 || !l2 || !cap || !hint || !pager || !cross || !glow || !rule || !name) return;

    let cancelled = false;
    let destroy: (() => void) | null = null;
    void startRibbon({
      canvas,
      track,
      l1,
      l2,
      cap,
      hint,
      pager,
      cross,
      glow,
      rule,
      name,
      onFallback: () => {
        if (!cancelled) setMode("static");
      },
    }).then((stop) => {
      if (cancelled) {
        stop?.();
        return;
      }
      if (!stop) {
        setMode("static");
        return;
      }
      destroy = stop;
    });
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [mode]);

  // Close the public menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!actsRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const go = (dir: number) => {
    window.scrollBy({ top: dir * window.innerHeight * 0.86, behavior: "smooth" });
  };

  return (
    <div className={cn("home-ribbon", mode === "live" ? "is-live" : "is-static")}>
      <div className="hr-track" ref={trackRef}>
        <main className="hr-stage">
          <header className="hr-top">
            <Link to="/" className="hr-logo" aria-label="Social AI home">
              <img src="/logo-light.svg" alt="Social AI" width={502} height={106} />
            </Link>
            {mode === "live" && (
              <div className="hr-pager" ref={pagerRef}>
                <button type="button" aria-label="Back one screen" onClick={() => go(-1)}>
                  ←
                </button>
                <button type="button" aria-label="Forward one screen" onClick={() => go(1)}>
                  →
                </button>
              </div>
            )}
            <div className="hr-acts" ref={actsRef}>
              <Link to="/contact" className="hr-pill hr-talk">
                <i className="hr-dot" aria-hidden="true" />
                LET&apos;S TALK
              </Link>
              <button
                type="button"
                className="hr-pill"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls="hr-menu"
                onClick={() => setMenuOpen((open) => !open)}
              >
                MENU
                <b className="hr-menu-icon" aria-hidden="true" />
              </button>
              {menuOpen && (
                <nav id="hr-menu" className="hr-menu" role="menu" aria-label="Public pages">
                  {PUBLIC_LINKS.map((item) => (
                    <Link key={item.to} to={item.to} role="menuitem" onClick={() => setMenuOpen(false)}>
                      {item.label}
                    </Link>
                  ))}
                </nav>
              )}
            </div>
          </header>

          {mode === "live" ? (
            <>
              <h1 className="hr-h1" aria-label="Plan in motion">
                <span className="hr-hl hr-l1" aria-hidden="true" ref={l1Ref}>
                  <span>PLAN IN</span>
                </span>
                <span className="hr-hl hr-l2" aria-hidden="true" ref={l2Ref}>
                  <span>MOTION</span>
                </span>
              </h1>
              <div className="hr-cap" ref={capRef}>
                AI drafts. You approve. Publishing runs on schedule.
              </div>
              <div className="hr-glow" ref={glowRef} aria-hidden="true" />
              <div className="hr-cross" ref={crossRef} aria-hidden="true">
                <i>+</i>
              </div>
              <div className="hr-rule" ref={ruleRef} aria-hidden="true" />
              <canvas ref={canvasRef} className="hr-gl" aria-hidden="true" />
              <div className="hr-hint-wrap" ref={hintRef}>
                <Link to="/dashboard" className="hr-hint">
                  START A CAMPAIGN →
                </Link>
              </div>
              <div className="hr-name" ref={nameRef} aria-hidden="true" />
            </>
          ) : (
            <StaticStage />
          )}

          <footer className="hr-bot">
            <div>
              <p>
                Plan, draft, review and publish every client&apos;s calendar in one studio. Nothing goes out without your
                approval, and analytics only counts what actually published.
              </p>
              <p className="hr-note">Illustrative visuals · Pexels stock clips</p>
            </div>
            <div className="hr-mid" aria-hidden="true">
              POSTS<span className="hr-slash">/</span>ARTICLES<span className="hr-slash">/</span>EVENTS
              <span className="hr-slash">/</span>CAMPAIGNS
            </div>
            <Link to="/dashboard" className="hr-cta">
              OPEN THE STUDIO
            </Link>
          </footer>
        </main>
      </div>
    </div>
  );
}
