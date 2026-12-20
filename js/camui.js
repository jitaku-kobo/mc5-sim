/* CAM の作業画面：左 = 工程の並び、真ん中 = 3D（素材・できあがりの形・工具経路・工具の向き・再生）、右 = 入力（図つき）、下 = 時間・A/C・警告
   機械とのやりとりは app.js が出す window.__camHost（工具表・素材の交換・プログラム一覧へ入れる）だけを使う */
(function () {
  'use strict';
  const THREE = window.THREE, H = window.__camHost, C2 = window.CAM2;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const KEY = 'mcsim5.cam2';
  const OP_COLORS = [0x3fd0ff, 0x7ee787, 0xffb86b, 0xd2a8ff, 0xff7b9c, 0xf2e94e];

  // ================= 寸法の図（SVG） =================
  const svgWrap = (body, w = 300, h = 170) => `<svg viewBox="0 0 ${w} ${h}" class="cam-svg">${body}</svg>`;
  const T = (x, y, s, c = '#ffd36b', a = 'middle') => `<text x="${x}" y="${y}" fill="${c}" font-size="12" text-anchor="${a}" font-family="Consolas,monospace" font-weight="700">${s}</text>`;
  const DIM = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#ffd36b" stroke-width="1.2" marker-start="url(#ar)" marker-end="url(#ar)"/>`;
  const DEFS = '<defs><marker id="ar" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z" fill="#ffd36b"/></marker></defs>';
  const PART = 'fill="#9aa7b4" stroke="#dfe6ee" stroke-width="1.2"', CUT = 'fill="none" stroke="#6b7785" stroke-dasharray="4 3"';
  const SVG = {
    dome: () => svgWrap(DEFS + `<rect x="95" y="30" width="110" height="120" ${CUT}/><path d="M95,150 L95,85 A55,55 0 0 1 205,85 L205,150 Z" ${PART}/>`
      + DIM(95, 160, 205, 160) + T(150, 168, 'D') + DIM(225, 30, 225, 150) + T(240, 95, 'L') + `<line x1="150" y1="85" x2="189" y2="46" stroke="#ffd36b" stroke-width="1.2" marker-end="url(#ar)"/>` + T(160, 62, 'R')
      + T(60, 20, '横から見た図', '#9fb3c8')),
    wall: () => svgWrap(DEFS + `<rect x="60" y="30" width="180" height="110" ${CUT}/><path d="M60,140 L60,90 L110,90 L130,30 L240,30 L240,140 Z" ${PART}/>`
      + DIM(40, 30, 40, 140) + T(28, 88, 'Z') + DIM(250, 30, 250, 90) + T(262, 64, 'h') + DIM(60, 100, 110, 100) + T(85, 114, 'e')
      + `<line x1="110" y1="90" x2="110" y2="40" stroke="#6b7785" stroke-dasharray="3 3"/><path d="M110,62 A28,28 0 0 1 120,60" fill="none" stroke="#ffd36b"/>` + T(122, 54, 'θ', '#ffd36b', 'start')
      + T(150, 158, '手前 ← 奥（横から見た図）。θ は左端 θ1 → 右端 θ2', '#9fb3c8')),
    pocket: () => svgWrap(DEFS + `<rect x="50" y="25" width="200" height="120" ${PART}/><rect x="95" y="50" width="110" height="70" rx="16" fill="#3a4550" stroke="#dfe6ee"/>`
      + DIM(95, 135, 205, 135) + T(150, 132, 'a') + DIM(220, 50, 220, 120) + T(232, 90, 'b') + `<line x1="189" y1="66" x2="200" y2="55" stroke="#ffd36b" marker-end="url(#ar)"/>` + T(180, 72, 'r')
      + T(150, 162, '上から見た図（深さ d・ポケットは素材の中央）', '#9fb3c8')),
    holes: () => svgWrap(DEFS + `<rect x="40" y="40" width="220" height="100" ${PART}/>`
      + `<g transform="rotate(-30 150 40)"><rect x="141" y="32" width="18" height="10" fill="#3a4550" stroke="#dfe6ee"/><rect x="145" y="42" width="10" height="70" fill="#3a4550" stroke="#dfe6ee"/></g>`
      + `<line x1="150" y1="40" x2="150" y2="10" stroke="#6b7785" stroke-dasharray="3 3"/>` + T(165, 18, 'θ', '#ffd36b', 'start') + T(205, 108, 'φd・L', '#ffd36b') + T(120, 32, 'φD', '#ffd36b')
      + T(150, 160, '横から見た図（奥 ← 手前）。上面の中心の線に n 個、間隔 p', '#9fb3c8')),
    helix: () => svgWrap(DEFS + `<rect x="110" y="20" width="80" height="135" ${PART}/>`
      + [0, 1, 2].map((k) => `<path d="M110,${40 + k * 28} L190,${54 + k * 28}" stroke="#3a4550" stroke-width="7"/>`).join('')
      + DIM(110, 163, 190, 163) + T(150, 175, 'D') + DIM(210, 40, 210, 68) + T(222, 58, 'P') + DIM(85, 20, 85, 40) + T(72, 34, 's') + T(60, 110, '溝の深さ t', '#ffd36b')
      + T(240, 120, '長さ L', '#ffd36b')),
    rough: () => svgWrap(DEFS + `<path d="M40,30 L260,30 L260,140 L40,140 Z" fill="#59636d"/><path d="M40,30 L150,30 L150,60 L170,60 L170,90 L190,90 L190,140 L40,140" fill="#9aa7b4"/>`
      + `<path d="M150,60 L260,60 M170,90 L260,90" stroke="#3fd0ff" stroke-dasharray="5 3"/>` + DIM(270, 30, 270, 60) + T(284, 48, 'ap') + T(210, 125, '取り代を残す', '#ffd36b') + T(150, 160, '等高線で 1 段ずつ下げる（横から見た図）', '#9fb3c8')),
    floor: () => svgWrap(DEFS + `<rect x="40" y="100" width="220" height="40" fill="#9aa7b4"/><rect x="40" y="94" width="220" height="6" fill="#59636d"/>` + T(150, 88, '底の取り代だけを 1 段で', '#ffd36b')),
    contour: () => svgWrap(DEFS + `<rect x="60" y="30" width="180" height="110" rx="20" fill="#3a4550" stroke="#dfe6ee"/><rect x="72" y="42" width="156" height="86" rx="10" fill="none" stroke="#3fd0ff" stroke-dasharray="6 3"/>`
      + `<path d="M228,85 l-6,-10 l12,0 z" fill="#3fd0ff"/>` + T(150, 160, '反時計回りに一周（下向き削り）', '#9fb3c8')),
    spot: () => svgWrap(DEFS + `<rect x="40" y="60" width="220" height="90" fill="#9aa7b4"/><rect x="120" y="60" width="60" height="14" fill="#3a4550"/>`
      + `<path d="M130,40 C150,46 170,48 170,52 C170,56 130,56 130,60" stroke="#3fd0ff" fill="none"/>` + T(150, 30, 'らせんに下りて入口を平らに', '#ffd36b')),
    drill: () => svgWrap(DEFS + `<rect x="40" y="40" width="220" height="110" fill="#9aa7b4"/><rect x="140" y="40" width="20" height="80" fill="#3a4550"/>`
      + `<path d="M130,40 L130,60 M128,60 L132,60 M130,60 L130,45" stroke="#3fd0ff"/>` + T(110, 70, 'Q', '#ffd36b') + T(200, 30, 'Q ずつ下りては戻る（G83）', '#9fb3c8')),
    swarf: () => svgWrap(DEFS + `<path d="M40,140 L40,90 L110,90 L140,30 L260,30 L260,140 Z" fill="#9aa7b4"/><g transform="rotate(25 112 88)"><rect x="96" y="20" width="16" height="68" fill="#c4cad1"/></g>`
      + T(150, 160, '工具の横（側面）を壁に当てて傾けたまま', '#9fb3c8')),
    surface: () => svgWrap(DEFS + `<path d="M60,150 L60,110 A90,90 0 0 1 240,110 L240,150 Z" fill="#9aa7b4"/><circle cx="214" cy="48" r="8" fill="#c4cad1"/><line x1="214" y1="48" x2="250" y2="10" stroke="#c4cad1" stroke-width="10"/>`
      + `<line x1="150" y1="110" x2="236" y2="26" stroke="#6b7785" stroke-dasharray="3 3"/>` + T(70, 40, '← 起こす角度', '#ffd36b', 'start') + T(150, 168, '面の法線から上へ起こして当てる', '#9fb3c8')),
    wrap: () => svgWrap(DEFS + `<rect x="60" y="60" width="180" height="60" fill="#9aa7b4"/>` + [0, 1, 2, 3].map((k) => `<path d="M${80 + k * 40},60 L${100 + k * 40},120" stroke="#3a4550" stroke-width="6"/>`).join('')
      + `<line x1="150" y1="20" x2="150" y2="60" stroke="#c4cad1" stroke-width="8"/>` + T(150, 150, '寝かせた棒を C で回しながら', '#9fb3c8')),
  };

  // ================= 状態 =================
  let job = null, sel = { k: 'shape' }, res = null, nc = null, playing = false, recompTimer = 0;
  const toolsArr = () => H.tools();
  const toolLabel = (t) => `T${t.t} φ${t.dia} ${H.typeLabel(t.type)}`;
  function loadJob() {
    const j = H.store.get(KEY, null);
    if (j && C2.SHAPES[j.shape] && Array.isArray(j.ops)) return C2.sanitize(j);   // 古い・壊れた保存は欄を補って読む
    return C2.defaultJob('dome', toolsArr());
  }
  const saveJob = () => H.store.set(KEY, job);

  // ================= 3D =================
  let R3 = null;
  function init3D() {
    const host = $('camView');
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(renderer.domElement);
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x1d232b);
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000); camera.up.set(0, 0, 1);
    const controls = new window.OrbitControls(camera, renderer.domElement); controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404850, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-200, -300, 400); scene.add(sun);
    const grid = new THREE.GridHelper(400, 40, 0x3a4450, 0x2c343d); grid.rotation.x = Math.PI / 2; scene.add(grid);   // 高さは素材の底（drawPart で合わせる）
    const axes = new THREE.AxesHelper(30); scene.add(axes);
    const groups = { stock: new THREE.Group(), part: new THREE.Group(), path: new THREE.Group(), sticks: new THREE.Group(), tool: new THREE.Group() };
    for (const g of Object.values(groups)) scene.add(g);
    new ResizeObserver(() => { const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }).observe(host);
    R3 = { renderer, scene, camera, controls, groups, grid, partKey: '', partStock: null };
    (function loop() { if (!$('camWS').hidden) { controls.update(); renderer.render(scene, camera); } requestAnimationFrame(loop); })();
  }
  const clear = (g) => { while (g.children.length) { const c = g.children.pop(); c.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); } };
  // 素材の座標（左手前・上面）← G54 の座標：丸棒は上面の中心が G54 なので半径だけずらす
  const g54ToLocal = (st) => (st.shape === 'round' ? { x: st.x / 2, y: st.x / 2 } : { x: 0, y: 0 });

  function drawPart() {
    const st = res.stock, key = JSON.stringify([job.shape, job.P, res.part && job.ops.filter((o) => o.m === 'wrap').map((o) => o.M.T)]);
    const G = R3.groups;
    if (key !== R3.partKey) {
      R3.partKey = key;
      clear(G.part); clear(G.stock);
      if (R3.partStock) R3.partStock.dispose();
      const sy = st.shape === 'round' ? st.x : st.y, off = g54ToLocal(st);
      const vs = new window.VoxelStock(st.x, sy, st.z, Math.max(0.6, Math.max(st.x, sy, st.z) / 140), st.shape === 'round' ? 'round' : 'box');
      vs.mat.color.setHex(0xb8c4d0); vs.mat.vertexColors = false; vs.mat.metalness = 0.2; vs.mat.roughness = 0.6;
      vs.fillFrom((x, y, z) => res.part({ x: x - off.x, y: y - off.y, z }));
      vs.buildAll();
      vs.group.position.set(-off.x, -off.y, 0);
      G.part.add(vs.group); R3.partStock = vs;
      // 素材（線だけ）
      const geo = st.shape === 'round' ? new THREE.CylinderGeometry(st.x / 2, st.x / 2, st.z, 48, 1).rotateX(Math.PI / 2).translate(0, 0, -st.z / 2)
        : new THREE.BoxGeometry(st.x, st.y, st.z).translate(st.x / 2, st.y / 2, -st.z / 2);
      G.stock.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), new THREE.LineBasicMaterial({ color: 0x8892a0, transparent: true, opacity: 0.6 })));
      const sz = Math.max(st.x, sy, st.z), c = st.shape === 'round' ? [0, 0, -st.z / 2] : [st.x / 2, st.y / 2, -st.z / 2];
      R3.center = c; R3.size = sz;
      R3.grid.position.z = -st.z - 0.5;
      if (!R3.framed) { R3.framed = true; frameView(); }
    }
  }
  function frameView() {
    const c = R3.center, s = R3.size;
    R3.camera.position.set(c[0] - s * 1.9, c[1] - s * 2.7, c[2] + s * 2.0); R3.controls.target.set(...c); R3.controls.update();
  }
  let flat = [];   // 再生用：全工程の点 [{ p, u, op, rapid }]
  function drawPaths() {
    const G = R3.groups; clear(G.path); clear(G.sticks);
    flat = [];
    const only = sel.k === 'op' ? sel.i : -1;
    res.ops.forEach((o, i) => {
      if (!o.path.length) return;
      const rap = [], fed = [];
      let prev = null;
      for (const q of o.path) {
        if (prev) (q.rapid ? rap : fed).push(prev.x, prev.y, prev.z, q.p.x, q.p.y, q.p.z);
        prev = q.p; flat.push({ ...q, op: i });
      }
      const dim = only >= 0 && only !== i;
      const col = OP_COLORS[i % OP_COLORS.length];
      if (fed.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(fed, 3)); G.path.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: dim ? 0x4a5560 : col, transparent: true, opacity: dim ? 0.35 : 0.95 }))); }
      if (rap.length && !dim) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(rap, 3)); const l = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ color: 0xff9f43, dashSize: 3, gapSize: 2, transparent: true, opacity: 0.6 })); l.computeLineDistances(); G.path.add(l); }
      // 工具の向き（5 軸・3+2 は数か所に棒）
      if (o.kind !== '3ax' && !dim) {
        const st = []; const every = Math.max(1, Math.floor(o.path.length / 60));
        o.path.forEach((q, k) => { if (!q.rapid && k % every === 0) st.push(q.p.x, q.p.y, q.p.z, q.p.x + q.u.x * 25, q.p.y + q.u.y * 25, q.p.z + q.u.z * 25); });
        if (st.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(st, 3)); G.sticks.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xf2e94e, transparent: true, opacity: 0.7 }))); }
      }
    });
    $('camSlider').max = Math.max(0, flat.length - 1);
    if (+$('camSlider').value > flat.length - 1) $('camSlider').value = 0;
    drawTool();
  }
  function drawTool() {
    const G = R3.groups; clear(G.tool);
    const k = +$('camSlider').value, q = flat[k];
    if (!q) { $('camPos').textContent = ''; return; }
    const o = res.ops[q.op], t = o.tool; if (!t) return;
    const r = t.dia / 2, Lt = t.len, mat = new THREE.MeshStandardMaterial({ color: 0xe8edf2, metalness: 0.8, roughness: 0.3 });
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, Lt - (t.type === 'ball' ? r : 0), 24).rotateX(Math.PI / 2), mat);
    body.position.z = (t.type === 'ball' ? r : 0) + (Lt - (t.type === 'ball' ? r : 0)) / 2; g.add(body);
    if (t.type === 'ball') { const b = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 12), mat); b.position.z = r; g.add(b); }
    const hold = new THREE.Mesh(new THREE.CylinderGeometry(r + 9, 25, 40, 24).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3d444c, metalness: 0.7, roughness: 0.4 }));
    hold.position.z = Lt + 20; g.add(hold);
    g.position.set(q.p.x, q.p.y, q.p.z);
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(q.u.x, q.u.y, q.u.z));
    G.tool.add(g);
    $('camPos').textContent = `工程 ${q.op + 1}　刃先 X${q.p.x.toFixed(2)} Y${q.p.y.toFixed(2)} Z${q.p.z.toFixed(2)}　工具の向き ${(Math.acos(Math.max(-1, Math.min(1, q.u.z))) * 180 / Math.PI).toFixed(1)}°`;
  }

  // ================= 計算・表示 =================
  function recompute() {
    clearTimeout(recompTimer); recompTimer = 0;
    const toolOf = (T) => { const t = toolsArr().find((x) => x.t === T); return t ? { type: t.type, dia: t.dia, len: t.len } : null; };
    res = C2.compute(job, { tool: toolOf, aLim: H.aLim });
    nc = C2.post(job, res, { aLim: H.aLim, o: 7001 });
    drawPart(); drawPaths(); renderTree(); renderInfo();
  }
  const later = () => { clearTimeout(recompTimer); recompTimer = setTimeout(recompute, 350); };
  const fmtT = (s) => { const t = Math.round(s), m = Math.floor(t / 60); return `${m}:${String(t - m * 60).padStart(2, '0')}`; };
  function renderInfo() {
    let tot = 0; for (const o of res.ops) tot += o.time || 0;
    const w = [...new Set([...res.warns, ...res.ops.flatMap((o, i) => [...(o.err ? [`工程 ${i + 1}: ${o.err}`] : []), ...o.warns.map((x) => `工程 ${i + 1}: ${x}`)]), ...nc.warns])];
    $('camInfo').innerHTML = `加工時間の目安 <b>${fmtT(tot)}</b>（工具交換・割り出しは除く）　A <b>${nc.aMin.toFixed(1)}〜${nc.aMax.toFixed(1)}°</b>　C <b>${nc.cMin.toFixed(0)}〜${nc.cMax.toFixed(0)}°</b>　NC ${nc.lines} 行`
      + (w.length ? `<div class="cam-warn">⚠ ${w.map(esc).join('<br>⚠ ')}</div>` : '');
  }
  function renderTree() {
    const sh = C2.SHAPES[job.shape];
    const items = [`<li class="${sel.k === 'shape' ? 'on' : ''}" data-k="shape"><span class="cam-n">形</span>${esc(sh.name)}<small>${res.stock.shape === 'round' ? `丸棒 φ${res.stock.x}×${res.stock.z}` : `角材 ${res.stock.x}×${res.stock.y}×${res.stock.z}`}</small></li>`];
    job.ops.forEach((o, i) => {
      const r = res.ops[i] || {}, t = toolsArr().find((x) => x.t === o.M.T);
      const kind = { '3ax': '3 軸', '32': '3+2', '5ax': '同時 5 軸' }[C2.METHODS[o.m].kind];
      items.push(`<li class="${sel.k === 'op' && sel.i === i ? 'on' : ''}" data-k="op" data-i="${i}"><span class="cam-n" style="background:#${OP_COLORS[i % OP_COLORS.length].toString(16).padStart(6, '0')}">${i + 1}</span>${esc(C2.METHODS[o.m].name)}<small>${kind} ・ ${t ? toolLabel(t) : 'T' + o.M.T + '（無し）'} ・ ${fmtT(r.time || 0)}${r.err || (r.warns && r.warns.length) ? ' ⚠' : ''}</small></li>`);
    });
    $('camTree').innerHTML = items.join('');
    const allowed = C2.ALLOWED[job.shape] || [];
    $('camAddSel').innerHTML = '<option value="">＋ 工程を足す…</option>' + allowed.map((m) => `<option value="${m}">${esc(C2.METHODS[m].name)}</option>`).join('');
  }
  function fieldRow(f, v, attr) {
    return `<label class="cam-f"><span>${esc(f.label)}${f.dim ? ` <b class="cam-dim">${esc(f.dim)}</b>` : ''}</span><input type="number" step="any" min="${f.min}" max="${f.max}" value="${v}" ${attr}><em>${esc(f.unit)}</em></label>`;
  }
  function renderProps() {
    const box = $('camProps');
    if (sel.k === 'shape') {
      const sh = C2.SHAPES[job.shape];
      box.innerHTML = `<h3>形の型と寸法</h3><label class="cam-f wide"><span>形の型</span><select id="camShapeSel">${Object.entries(C2.SHAPES).map(([k, s]) => `<option value="${k}"${k === job.shape ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>`
        + `<p class="note">${esc(sh.about)}</p>${SVG[job.shape] ? SVG[job.shape]() : ''}`
        + sh.fields.map((f) => fieldRow(f, job.P[f.k], `data-p="${f.k}"`)).join('')
        + `<p class="note">形を変えると、工程は型の既定に並べ直します。</p>`;
      $('camShapeSel').onchange = (e) => { job = C2.defaultJob(e.target.value, toolsArr()); sel = { k: 'shape' }; saveJob(); renderProps(); R3.framed = false; recompute(); };
    } else {
      const o = job.ops[sel.i], m = C2.METHODS[o.m];
      const tools = toolsArr();
      box.innerHTML = `<h3>工程 ${sel.i + 1}：${esc(m.name)}</h3><p class="note">${esc(m.about)}</p>${SVG[o.m] ? SVG[o.m]() : ''}`
        + m.fields.map((f) => f.k === 'dir'
          ? `<label class="cam-f"><span>走る向き</span><select data-m="dir"><option value="1"${o.M.dir !== 2 ? ' selected' : ''}>X 方向（左右に往復）</option><option value="2"${o.M.dir === 2 ? ' selected' : ''}>Y 方向（前後に往復）</option></select><em></em></label>`
          : f.k === 'T'
          ? `<label class="cam-f"><span>${esc(f.label)}</span><select data-m="T">${tools.map((t) => `<option value="${t.t}"${t.t === o.M.T ? ' selected' : ''}>${esc(toolLabel(t))}</option>`).join('')}</select><em></em></label>`
          : fieldRow(f, o.M[f.k], `data-m="${f.k}"`)).join('')
        + `<div class="cam-opbtn"><button data-act="up">↑ 前へ</button><button data-act="down">↓ 後へ</button><button data-act="del">削除</button></div>`;
    }
  }
  // 入力
  function bind() {
    $('camProps').addEventListener('change', (e) => {
      const el = e.target;
      // 範囲の外・空は欄の範囲に収めて書き戻す（0 などで計算が止まらないように）
      const fix = (f, v) => { const n = Number.isFinite(v) ? Math.min(f.max, Math.max(f.min, v)) : f.v; if (n !== v) el.value = n; return n; };
      if (el.dataset.p) { const f = C2.SHAPES[job.shape].fields.find((x) => x.k === el.dataset.p); job.P[el.dataset.p] = fix(f, parseFloat(el.value)); saveJob(); later(); }
      else if (el.dataset.m) {
        const k = el.dataset.m, f = C2.METHODS[job.ops[sel.i].m].fields.find((x) => x.k === k);
        job.ops[sel.i].M[k] = k === 'T' ? +el.value : fix(f, parseFloat(el.value)); saveJob(); later();
      }
    });
    $('camProps').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]'); if (!b) return;
      const i = sel.i, a = b.dataset.act;
      if (a === 'del') { job.ops.splice(i, 1); sel = { k: 'shape' }; }
      if (a === 'up' && i > 0) { [job.ops[i - 1], job.ops[i]] = [job.ops[i], job.ops[i - 1]]; sel.i = i - 1; }
      if (a === 'down' && i < job.ops.length - 1) { [job.ops[i + 1], job.ops[i]] = [job.ops[i], job.ops[i + 1]]; sel.i = i + 1; }
      saveJob(); renderProps(); recompute();
    });
    $('camTree').addEventListener('click', (e) => {
      const li = e.target.closest('li'); if (!li) return;
      sel = li.dataset.k === 'shape' ? { k: 'shape' } : { k: 'op', i: +li.dataset.i };
      renderProps(); renderTree(); drawPaths();
    });
    $('camAddSel').onchange = (e) => {
      const m = e.target.value; e.target.value = ''; if (!m) return;
      job.ops.push(C2.defaultOp(m, job.shape, job.P, toolsArr()));
      sel = { k: 'op', i: job.ops.length - 1 }; saveJob(); renderProps(); recompute();
    };
    $('camSlider').oninput = () => drawTool();
    $('camPlay').onclick = () => { playing = !playing; $('camPlay').textContent = playing ? '■ 止める' : '▶ 再生'; };
    (function tick() {
      if (playing && !$('camWS').hidden && flat.length) {
        const s = $('camSlider'); let v = +s.value + Math.max(1, Math.round(flat.length / 600));
        if (v >= flat.length) { v = flat.length - 1; playing = false; $('camPlay').textContent = '▶ 再生'; }
        s.value = v; drawTool();
      }
      setTimeout(tick, 33);
    })();
    $('camFrame').onclick = frameView;
    $('camClose').onclick = () => { $('camWS').hidden = true; playing = false; };
    $('camOut').onclick = () => {
      recompute();
      const w = [...res.warns, ...nc.warns, ...res.ops.filter((o) => o.err).map((o) => o.err)];
      if (res.ops.some((o) => o.err)) { alert('作れない工程があります：\n' + w.join('\n')); return; }
      const msg = H.output(nc.text, 7001, res.stock, C2.SHAPES[job.shape].name);
      if (msg) { alert(msg); return; }
      $('camWS').hidden = true; playing = false;
    };
  }
  function open() {
    if (!R3) { init3D(); bind(); }
    job = job || loadJob();
    $('camWS').hidden = false;
    renderProps(); recompute();
  }
  window.CamUI = { open, get job() { return job; }, get res() { return res; }, get nc() { return nc; }, recompute, set job(j) { job = j; } };
  $('btnCam').onclick = open;
})();
