// Hero visual: the VLSI Hub hierarchy as a top-to-bottom constellation.
// Project -> Design -> Block (BLOCK and TOP branches) -> Runs, flowing from the
// top down, with pulses travelling along the edges, floating nodes and a quiet
// starfield behind. Labels are HTML elements projected from 3D each frame.
// Three.js from CDN, no build step.

import * as THREE from "three";

const canvas = document.getElementById("signal-field");

if (canvas) {
  // Respect reduced-motion by calming the animation, never by freezing the
  // product's only visual: a static hero reads as broken. ?motion=full forces
  // the full animation for demos and QA.
  const forcedMotion = new URLSearchParams(window.location.search).get("motion");
  const reduceMotion = forcedMotion === "full"
    ? false
    : window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const motion = reduceMotion ? 0.35 : 1;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
  } catch (err) {
    renderer = null;
  }

  if (renderer) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
    camera.position.set(0, 0, 25);
    camera.lookAt(0, 0, 0);

    const group = new THREE.Group();
    scene.add(group);

    const accent = 0x8ab4ff;
    const paper = 0xd7c9a7;
    const edgeColor = 0x33415e;

    // ---------- top-to-bottom graph layout ----------
    const nodes = [
      { id: "proj", label: "PROJECT", pos: new THREE.Vector3(0.0, 7.4, 0.8), r: 0.22, color: accent, labelClass: "" },
      { id: "des", label: "DESIGN", pos: new THREE.Vector3(0.0, 4.6, -0.4), r: 0.18, color: accent, labelClass: "" },
      { id: "blk", label: "BLOCK LEVEL", pos: new THREE.Vector3(-2.8, 1.2, -1.4), r: 0.17, color: accent, labelClass: "block" },
      { id: "top", label: "TOP LEVEL", pos: new THREE.Vector3(2.8, 1.2, 1.2), r: 0.17, color: paper, labelClass: "top" },
      { id: "r1", label: "RUN", pos: new THREE.Vector3(-5.2, -2.8, -2.6), r: 0.09, color: accent, labelClass: "run" },
      { id: "r2", label: "RUN", pos: new THREE.Vector3(-2.6, -3.9, -0.9), r: 0.09, color: accent, labelClass: "run" },
      { id: "r3", label: "RUN", pos: new THREE.Vector3(2.6, -3.9, 2.5), r: 0.09, color: paper, labelClass: "run" },
      { id: "r4", label: "RUN", pos: new THREE.Vector3(5.2, -2.8, 1.1), r: 0.09, color: paper, labelClass: "run" },
    ];
    const edges = [
      ["proj", "des"],
      ["des", "blk"],
      ["des", "top"],
      ["blk", "r1"],
      ["blk", "r2"],
      ["top", "r3"],
      ["top", "r4"],
    ];
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

    // center the graph on the origin
    const center = new THREE.Vector3();
    nodes.forEach((n) => center.add(n.pos));
    center.divideScalar(nodes.length);
    group.position.set(-center.x, -center.y, -center.z);

    // ---------- nodes as floating groups ----------
    const sphereGeo = new THREE.SphereGeometry(1, 18, 18);
    const haloGeo = new THREE.SphereGeometry(1, 14, 14);
    const nodeObjs = [];

    nodes.forEach((n, ni) => {
      const g = new THREE.Group();
      g.position.copy(n.pos);

      const mesh = new THREE.Mesh(
        sphereGeo,
        new THREE.MeshBasicMaterial({ color: n.color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      mesh.scale.setScalar(n.r);
      g.add(mesh);

      const halo = new THREE.Mesh(
        haloGeo,
        new THREE.MeshBasicMaterial({ color: n.color, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      halo.scale.setScalar(n.r * 3.2);
      g.add(halo);

      if (n.id === "blk" || n.id === "top") {
        const ringPts = [];
        for (let k = 0; k <= 48; k++) {
          const a = (k / 48) * Math.PI * 2;
          ringPts.push(new THREE.Vector3(Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0));
        }
        const ring = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(ringPts),
          new THREE.LineBasicMaterial({ color: n.color, transparent: true, opacity: 0.28 })
        );
        g.add(ring);
      }

      group.add(g);
      nodeObjs.push({ node: n, g, mesh, phase: ni * 0.8 });
    });

    // ---------- edges + travelling pulses ----------
    const pulses = [];
    const edgeLines = [];
    edges.forEach((pair, i) => {
      const a = byId[pair[0]].pos;
      const b = byId[pair[1]].pos;
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.x += (i % 2 === 0 ? 0.8 : -0.8) + (i % 3) * 0.2;
      mid.z += 1.0 + (i % 3) * 0.35;
      const curve = new THREE.QuadraticBezierCurve3(a.clone(), mid, b.clone());
      const pts = curve.getPoints(36);
      const lineMat = new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.65 });
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
      group.add(line);
      edgeLines.push({ line, mat: lineMat, phase: i * 0.7 });

      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.06, 10, 10),
        new THREE.MeshBasicMaterial({ color: byId[pair[1]].color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      group.add(dot);
      pulses.push({ dot, curve, speed: 0.11 + (i % 4) * 0.035, offset: i / edges.length });
    });

    // ---------- starfield ----------
    const STARS = 520;
    const sPos = new Float32Array(STARS * 3);
    const seed = (i) => {
      const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    for (let i = 0; i < STARS; i++) {
      sPos[i * 3] = (seed(i) - 0.5) * 80;
      sPos[i * 3 + 1] = (seed(i + 40) - 0.5) * 44;
      sPos[i * 3 + 2] = -8 - seed(i + 80) * 30;
    }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute("position", new THREE.BufferAttribute(sPos, 3));
    const stars = new THREE.Points(
      sGeo,
      new THREE.PointsMaterial({ color: 0x6f7f9e, size: 0.06, transparent: true, opacity: 0.5, depthWrite: false })
    );
    scene.add(stars);

    // ---------- projected HTML labels ----------
    const labelEls = new Map();
    const parent = canvas.parentElement;
    for (const n of nodes) {
      if (n.labelClass === "run" && n.id !== "r1" && n.id !== "r3") continue;
      const el = document.createElement("span");
      el.className = "node-label" + (n.labelClass ? " " + n.labelClass : "");
      el.textContent = n.label;
      parent.appendChild(el);
      labelEls.set(n.id, el);
    }

    // ---------- pointer parallax ----------
    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    window.addEventListener("pointermove", (e) => {
      pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
    }, { passive: true });

    function resize() {
      const w = parent.clientWidth || 600;
      const h = parent.clientHeight || 400;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      // keep the tall graph inside narrow viewports
      const fit = Math.min(1, camera.aspect / 0.72);
      group.scale.setScalar(Math.max(0.5, fit));
    }
    resize();
    if ("ResizeObserver" in window) {
      new ResizeObserver(resize).observe(parent);
    } else {
      window.addEventListener("resize", resize);
    }

    const clock = new THREE.Clock();
    const projected = new THREE.Vector3();
    let raf = 0;

    function updateLabels() {
      const w = parent.clientWidth || 600;
      const h = parent.clientHeight || 400;
      for (const { node, g } of nodeObjs) {
        const el = labelEls.get(node.id);
        if (!el) continue;
        projected.copy(g.position);
        group.localToWorld(projected);
        projected.project(camera);
        const x = (projected.x * 0.5 + 0.5) * w;
        const y = (-projected.y * 0.5 + 0.5) * h;
        const visible = projected.z < 1;
        el.style.opacity = visible ? "1" : "0";
        el.style.transform = `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${(y + 12).toFixed(1)}px)`;
      }
    }

    function update(t) {
      pointer.x += (pointer.tx - pointer.x) * 0.045;
      pointer.y += (pointer.ty - pointer.y) * 0.045;
      group.rotation.y = (Math.sin(t * 0.09) * 0.16 + pointer.x * 0.16) * motion;
      group.rotation.x = (Math.sin(t * 0.07) * 0.035 + pointer.y * 0.06) * motion;

      // nodes float and breathe
      for (const { node, g, mesh, phase } of nodeObjs) {
        g.position.y = node.pos.y + Math.sin(t * 0.8 + phase) * 0.11 * motion;
        g.position.z = node.pos.z + Math.cos(t * 0.6 + phase) * 0.08 * motion;
        const s = 1 + Math.sin(t * 1.4 + phase) * 0.08 * motion;
        mesh.scale.setScalar(node.r * s);
      }

      // edge shimmer + travelling pulses
      for (const e of edgeLines) {
        e.mat.opacity = 0.42 + Math.sin(t * 0.7 + e.phase) * 0.18;
      }
      for (const p of pulses) {
        const tt = (t * p.speed + p.offset) % 1;
        p.dot.position.copy(p.curve.getPointAt(tt));
        p.dot.material.opacity = 0.25 + Math.sin(tt * Math.PI) * 0.75;
        p.dot.scale.setScalar(0.8 + Math.sin(tt * Math.PI) * 0.5);
      }

      // slow star drift
      const sp = sGeo.attributes.position.array;
      for (let i = 0; i < STARS; i++) {
        sp[i * 3 + 1] += 0.0012;
        if (sp[i * 3 + 1] > 22) sp[i * 3 + 1] = -22;
      }
      sGeo.attributes.position.needsUpdate = true;

      updateLabels();
    }

    function frame() {
      const t = clock.getElapsedTime();
      update(t);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    }

    frame();
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) cancelAnimationFrame(raf);
      else frame();
    });
  } else {
    canvas.style.display = "none";
  }
}
