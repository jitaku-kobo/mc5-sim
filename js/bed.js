/* 機械の足まわり（5 軸用）：ベッド・オイルパン・サドル（Y）・コラムの足元の送り（X）・テレスコカバー・クーラントの流れ。
   見た目だけで、当たり判定・加工には使わない。座標は世界座標（x = 右、y = 奥、z = 上、mm）。3 軸の js/bed.js と同じ考え方で、X がコラム側にあるところが違う。
   液と切りくずの道すじ：カバーの屋根 → ベッド両脇の斜面 → 左右の溝（奥へ下がる。コイルコンベヤが奥へ送る）→ 背面の口 → 背面の横向きチップコンベヤ（js/cover.js）→ 機械の右へ */
(function (global) {
  'use strict';
  const THREE = global.THREE;

  // ================= 寸法 =================
  const PAN = {
    y0: -515, y1: 1346,          // 手前・奥の端
    xb: 436, zb: 505,            // 手前の斜面の上端（Y のベッドの縁の下）
    xr: 800, yr: 548,            // 奥（X のベッド）の半幅と、始まる Y
    xi: 930, zi: 310,            // 斜面の下端 = 溝の内側の縁（ATC の柱より外）
    xo: 1115,                    // 溝の外側の縁
    xw: 1204, zw: 640, zt: 700,  // 外側の斜面の上端と、立ち上がりの上端
    yc: 1476,                    // 溝の先のシュートの端（背面のチップコンベヤの上）
  };
  const BZ = 514;                // ベッドの上面
  const SAD = { y: 165, x: 430 };   // サドルの前後・左右の半分
  const FOOT = 360, XEND = 790;  // コラムの足の覆いの半幅、X カバーの外側の端
  const XC = { W: 345, h: 168, ridge: 35, z: 492, y: 890, len: 180, n: 4, st: 4 };
  const YC = { W: 456, h: 120, ridge: 45, z: 495, st: 4 };
  const YREAR = 543;             // Y の後ろカバーの奥の端（X のベッドの前）
  const troughZ = (y) => 285 - Math.min(1, Math.max(0, (y - PAN.y0) / (PAN.y1 - PAN.y0))) * 90 - Math.max(0, y - PAN.y1) * 0.09;   // 溝の底の高さ（285→195、奥へ下がる）
  const slopeZ = (ax, y) => { const x = y < PAN.yr ? PAN.xb : PAN.xr; return PAN.zb - (ax - x) * (PAN.zb - PAN.zi) / (PAN.xi - x); };
  const outZ = (ax) => PAN.zi + (ax - PAN.xo) * (PAN.zw - PAN.zi) / (PAN.xw - PAN.xo);
  /** 機内の (x, y) で液や切りくずが当たる面の高さ。oy = サドルのずれ、bare = カバー［なし］（ベッドの上面に当たる） */
  function floorAt(x, y, oy, bare) {
    const ax = Math.abs(x);
    if (y < PAN.y0 || y > PAN.y1 || ax > PAN.xw) return 640;
    if (y > PAN.yr && ax < PAN.xr) return !bare && ax < XEND && Math.abs(y - XC.y) < XC.W ? XC.z + XC.h - Math.abs(y - XC.y) / XC.W * XC.ridge : BZ;
    if (y < PAN.yr && ax < YC.W) return Math.abs(y - oy) < SAD.y && ax < SAD.x ? (ax < 200 ? 690 - Math.abs(y - oy) * 0.22 : 700) : bare ? BZ : YC.z + YC.h - ax / YC.W * YC.ridge;
    if (ax < PAN.xi) return slopeZ(ax, y);
    return ax < PAN.xo ? troughZ(y) : outZ(ax);
  }
  /** パンの上の切りくずが流れる向きと速さ [vx, vy] mm/s */
  function drift(x, y, oy) {
    const ax = Math.abs(x), s = x < 0 ? -1 : 1, ly = y - oy;
    if (x > 668 && x < 932 && y > 308 && y < 542) return [0, -260];   // ATC の柱の水止めに沿って手前へ回る
    if (y < PAN.yr && ax < YC.W) return Math.abs(ly) < SAD.y && ax < SAD.x ? [0, (ly < 0 ? -1 : 1) * 260] : [s * 260, 0];
    if (y > PAN.yr && ax < PAN.xr) return y < XC.y ? [0, -260] : [s * 260, 0];
    if (ax >= PAN.xo - 12) return [-s * 420, 0];
    return ax < PAN.xi + 12 ? [s * 480, 0] : [0, 150];
  }

  /** o: { scene, fix（動かない構造物）, saddleG, colG（X に動くコラム）, M, env, mk, boxAt, pack, yEnd（ベッドの奥の端） } */
  function create(o) {
    const { scene, fix, saddleG, colG, M, env, mk, boxAt, pack, yEnd } = o;
    const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
    const cyl = (r, h, ax, s = 24) => { const g = new THREE.CylinderGeometry(r, r, h, s); return ax === 'x' ? g.rotateZ(Math.PI / 2) : ax === 'z' ? g.rotateX(Math.PI / 2) : g; };
    const mat = (color, roughness, metalness, k = 0.8) => new THREE.MeshStandardMaterial({ color, roughness, metalness, envMap: env, envMapIntensity: k });
    const sheet = mat(0x9aa4ad, 0.4, 0.72), sheetIn = mat(0x87919b, 0.46, 0.7), cover = mat(0xb4bcc3, 0.3, 0.85, 0.9), rail = mat(0xd3d8dc, 0.2, 0.95, 1);
    const block = mat(0x59626b, 0.35, 0.8), rubber = mat(0x17191c, 0.75, 0.05), bolt = mat(0x33393f, 0.4, 0.8), cast = mat(0x7d888b, 0.62, 0.2, 0.55), motor = mat(0x23282d, 0.45, 0.35), pipeM = mat(0xc4cace, 0.25, 0.9, 1);
    [sheet, sheetIn].forEach((m) => { m.side = THREE.DoubleSide; m.shadowSide = THREE.BackSide; });
    const lineM = new THREE.LineBasicMaterial({ color: 0x3a4248, transparent: true, opacity: 0.4 });
    const edge = (m) => { m.add(new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), lineM)); return m; };
    /** (x, z) の輪郭を、y の a から b まで押し出す */
    function profY(parent, pts, a, b, m, bev = 0) {
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map((q) => new THREE.Vector2(q[0], q[1]))), { depth: b - a - 2 * bev, bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev, bevelSegments: 2 });
      g.rotateX(Math.PI / 2); g.translate(0, b - bev, 0);
      const q = edge(mk(g, m)); parent.add(q); return q;
    }
    /** 4 つの角（反時計回り）で板を作る。厚みは板金の裏側へ t */
    function quad(parent, p, m) {
      const g = new THREE.BufferGeometry(), a = [];
      for (const i of [0, 1, 2, 0, 2, 3]) a.push(...p[i]);
      g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); g.computeVertexNormals();
      const q = edge(mk(g, m)); parent.add(q); return q;
    }

    // ================= ベッド（鋳物）：手前は Y のガイドの幅、奥はコラムが左右に動く幅 =================
    profY(fix, [[-425, BZ], [-425, 470], [-640, 385], [-640, 90], [640, 90], [640, 385], [425, 470], [425, BZ]], -500, 562, M.cast, 4);
    profY(fix, [[-794, BZ], [-794, 90], [794, 90], [794, BZ]], 556, yEnd, M.cast, 4);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 4; i++) { const y = -400 + i * 260; boxAt(fix, [Math.min(s * 638, s * 672), y, 90], [Math.max(s * 638, s * 672), y + 36, 370], M.cast, 0x3a4248); }
      for (let i = 0; i < 3; i++) { const y = 640 + i * 290; boxAt(fix, [Math.min(s * 792, s * 826), y, 90], [Math.max(s * 792, s * 826), y + 36, 430], M.cast, 0x3a4248); }
    }
    for (const [xs, ys] of [[[-540, 0, 540], [-410, 200]], [[-700, 0, 700], [660, 1220]]]) for (const x of xs) for (const y of ys) { fix.add(mk(cyl(62, 24, 'z', 32), M.dark, [x, y, 12])); fix.add(mk(cyl(24, 70, 'z'), M.steel, [x, y, 58])); }

    // ================= オイルパン（板金） =================
    const { y0, y1, xb, zb, xr, yr, xi, zi, xo, xw, zw, zt, yc } = PAN;
    for (const s of [-1, 1]) {
      const T = troughZ, f = s > 0 ? (a) => a : (a) => a.slice().reverse();
      quad(fix, f([[s * xb, y0, zb], [s * xi, y0, zi], [s * xi, yr, zi], [s * xb, yr, zb]]), sheet);           // 手前：ベッド側の斜面
      quad(fix, f([[s * xr, yr, zb], [s * xi, yr, zi], [s * xi, y1, zi], [s * xr, y1, zb]]), sheet);           // 奥：X のベッドの脇の急な斜面
      profY(fix, [[s * xb, zb], [s * xi, zi], [s * xr, zb]], yr - 3, yr, sheet);                                // 段のところの板
      quad(fix, f([[s * xo, y0, zi], [s * xw, y0, zw], [s * xw, y1, zw], [s * xo, y1, zi]]), sheet);           // 外側の斜面
      quad(fix, f([[s * xi, y0, T(y0)], [s * xo, y0, T(y0)], [s * xo, y1, T(y1)], [s * xi, y1, T(y1)]]), sheetIn);   // 溝の底（奥へ下がる）
      quad(fix, f([[s * xi, y0, zi], [s * xi, y0, T(y0)], [s * xi, y1, T(y1)], [s * xi, y1, zi]]), sheetIn);
      // 背面の口から出るシュート：チップコンベヤの上まで延ばす
      quad(fix, f([[s * xi, y1, T(y1)], [s * xo, y1, T(y1)], [s * xo, yc, T(yc)], [s * xi, yc, T(yc)]]), sheetIn);
      for (const x of [xi, xo]) quad(fix, [[s * x, y1, T(y1)], [s * x, yc, T(yc)], [s * x, yc, zi - 20], [s * x, y1, zi]], sheet);
      quad(fix, f([[s * xo, y0, T(y0)], [s * xo, y0, zi], [s * xo, y1, zi], [s * xo, y1, T(y1)]]), sheetIn);
      boxAt(fix, [Math.min(s * xw, s * (xw + 3)), y0, zw], [Math.max(s * xw, s * (xw + 3)), y1, zt], sheet, 0x3a4248);        // 立ち上がりと、内側へ折った水返し
      boxAt(fix, [Math.min(s * xw, s * (xw - 26)), y0, zt - 3], [Math.max(s * xw, s * (xw - 26)), y1, zt], sheet);
      // 板の継ぎ目（重ね代）と、とめるボルト
      const aO = Math.atan2(zw - zi, xw - xo), LO = Math.hypot(xw - xo, zw - zi);
      for (const y of [-200, 160, 900]) {
        const xs = y < yr ? xb : xr, ang = Math.atan2(zb - zi, xi - xs), L = Math.hypot(xi - xs, zb - zi);
        const a = mk(box(L - 6, 34, 3), sheet, [s * (xs + xi) / 2, y, (zb + zi) / 2 + 2]); a.rotation.y = s * ang; fix.add(edge(a));
        const b = mk(box(LO - 6, 34, 3), sheet, [s * (xo + xw) / 2, y, (zi + zw) / 2 + 2]); b.rotation.y = -s * aO; fix.add(edge(b));
        for (const k of [0.15, 0.5, 0.85]) {
          const c = mk(cyl(7, 5, 'z', 6), bolt, [s * (xs + (xi - xs) * k), y, zb + (zi - zb) * k + 5]); c.rotation.y = s * ang; fix.add(c);
          const d = mk(cyl(7, 5, 'z', 6), bolt, [s * (xo + (xw - xo) * k), y, zi + (zw - zi) * k + 5]); d.rotation.y = -s * aO; fix.add(d);
        }
      }
      // 洗浄の配管：外側の斜面の上から液を流して、切りくずを溝へ押し流す
      fix.add(mk(cyl(13, y1 - y0 - 90, 'y'), pipeM, [s * (xw - 38), (y0 + y1) / 2, 628]));
      for (let i = 0; i < 6; i++) {
        const y = -400 + i * 300, n = mk(new THREE.CylinderGeometry(7, 11, 34, 12), pipeM, [s * (xw - 53), y, 612]);
        n.rotation.z = s * -2.3 + Math.PI; fix.add(n); fix.add(mk(cyl(17, 22, 'y', 6), bolt, [s * (xw - 38), y, 628]));
        if (i % 2) boxAt(fix, [Math.min(s * (xw - 38), s * xw), y + 60, 622], [Math.max(s * (xw - 38), s * xw), y + 84, 634], sheet);
      }
      for (const y of [-380, 380, 1060]) boxAt(fix, [Math.min(s * (xo - 27), s * (xo - 3)), y, 0], [Math.max(s * (xo - 27), s * (xo - 3)), y + 40, T(y) - 2], M.dark);   // パンの脚
    }
    // 手前と奥の板。奥の左右は、シュートへ出る口を空ける
    const end = (y, pts) => profY(fix, pts, y - 1.5, y + 1.5, sheet);
    end(y0, [[-xw, zt], [-xw, 270], [xw, 270], [xw, zt], [1090, zt], [1010, 610], [-1010, 610], [-1090, zt]]);
    boxAt(fix, [-1010, y0, 607], [1010, y0 + 22, 610], sheet);                                  // 手前の水返し
    end(y1, [[-xw, zt], [-xw, 200], [-xo, 200], [-xo, zi], [-xi, zi], [-xi, 200], [xi, 200], [xi, zi], [xo, zi], [xo, 200], [xw, 200], [xw, zt]]);

    // ATC の柱がパンを貫くところの水止め（柱を囲む立ち上がり）
    for (const [a, b] of [[[680, 320, 290], [690, 530, 455]], [[910, 320, 290], [920, 530, 455]], [[680, 320, 290], [920, 330, 455]], [[680, 520, 290], [920, 530, 455]]]) boxAt(fix, a, b, sheet, 0x3a4248);
    // 左右の溝：コイルコンベヤ（ばねの形のらせん）。切りくずを奥へ送る。クーラントが出ている間は回る
    class Coil extends THREE.Curve {
      constructor(r, L, pitch) { super(); this.r = r; this.L = L; this.n = L / pitch; }
      getPoint(t, v = new THREE.Vector3()) { const a = t * this.n * Math.PI * 2; return v.set(Math.cos(a) * this.r, t * this.L, Math.sin(a) * this.r); }
    }
    const coilM = mat(0x8b949c, 0.35, 0.9), LC = yc - y0 - 40;
    const coils = [-1, 1].map((sd) => {
      const g = new THREE.Group(); g.position.set(sd * 1022, y0 + 30, troughZ(y0 + 30) + 58); g.rotation.x = -Math.atan2(90, y1 - y0); scene.add(g);
      const c = mk(new THREE.TubeGeometry(new Coil(46, LC, 82), Math.round(LC / 82) * 14, 6, 6), coilM); g.add(c);
      fix.add(mk(cyl(34, 40, 'y'), motor, [sd * 1022, y0 - 8, troughZ(y0) + 58]));
      return c;
    });

    // ガイド・ねじ・モータは、カバーを付けている間は見えないので描かない（カバー［なし］のときだけ出す）
    const inF = new THREE.Group(), inS = new THREE.Group(), inC = new THREE.Group(); scene.add(inF); saddleG.add(inS); colG.add(inC);
    const steps = (a, b, d) => { const r = []; for (let v = a; v <= b; v += d) r.push(v); return r; };
    const bolts = (parent, xs, ys, z, r = 6) => { for (const x of xs) for (const y of ys) parent.add(mk(cyl(r, 3, 'z', 10), bolt, [x, y, z])); };
    /** レールの断面：くびれのある形 */
    const railPts = (c, w, z0, z1) => { const h = z1 - z0; return [[c - w, z0], [c + w, z0], [c + w, z0 + h * 0.35], [c + w * 0.72, z0 + h * 0.52], [c + w, z0 + h * 0.72], [c + w, z1], [c - w, z1], [c - w, z0 + h * 0.72], [c - w * 0.72, z0 + h * 0.52], [c - w, z0 + h * 0.35]]; };
    const railX = (parent, y, w, z0, z1, a, b) => {
      const g = new THREE.Shape(railPts(0, w, 0, z1 - z0).map((q) => new THREE.Vector2(q[0], q[1])));
      parent.add(edge(mk(new THREE.ExtrudeGeometry(g, { depth: b - a, bevelEnabled: false }).applyMatrix4(new THREE.Matrix4().set(0, 0, 1, a, 1, 0, 0, y, 0, 1, 0, z0, 0, 0, 0, 1)), rail)));
    };

    // ================= Y の送り（手前のベッドの上）とサドル =================
    for (const s of [-1, 1]) { boxAt(inF, [s * 330 - 40, -494, BZ], [s * 330 + 40, 536, BZ + 8], cast); profY(inF, railPts(s * 330, 21, BZ + 8, 554), -492, 534, rail); }
    bolts(inF, [-330, 330], steps(-470, 520, 90), 554);
    const SY = 555;
    inF.add(mk(cyl(16, 836, 'y'), rail, [0, 98, SY]));
    boxAt(inF, [-26, -352, SY - 26], [26, -340, SY + 26], bolt); boxAt(inF, [-39, -490, SY - 39], [39, -352, SY + 39], motor, 0x000000);   // Y のサーボモータ（手前）
    for (const y of [-320, 516]) { boxAt(inF, [-70, y - 20, BZ], [70, y + 20, 588], cast, 0x3a4248); inF.add(mk(cyl(28, 46, 'y'), bolt, [0, y, SY])); }
    for (const s of [-1, 1]) for (const y of [-112, 112]) {
      boxAt(inS, [s * 330 - 44, y - 42, 532], [s * 330 + 44, y + 42, 592], block, 0x22282e);
      for (const e of [-1, 1]) boxAt(inS, [s * 330 - 43, y + e * 42 - 5, 533], [s * 330 + 43, y + e * 42 + 5, 586], rubber);
    }
    boxAt(inS, [-54, -50, 526], [54, 50, 604], cast, 0x3a4248); inS.add(mk(cyl(32, 130, 'y'), pipeM, [0, 0, SY]));
    // サドル（鋳物）：両側はトラニオンの支えを受ける台、中央は一段低くして、板金の屋根で前後へ流す
    const S = SAD.y;
    profY(saddleG, [[-SAD.x + 4, 696], [-SAD.x + 4, 640], [-400, 598], [400, 598], [SAD.x - 4, 640], [SAD.x - 4, 696], [214, 696], [200, 636], [-200, 636], [-214, 696]], -S, S, cast, 4);
    for (const x of [-380, -260, 260, 380]) for (const s of [-1, 1]) boxAt(saddleG, [x - 9, Math.min(s * S, s * (S + 10)), 640], [x + 9, Math.max(s * S, s * (S + 10)), 690], cast);
    for (const s of [-1, 1]) {
      const p = [[-203, 0, 690], [203, 0, 690], [203, s * (S + 14), 652], [-203, s * (S + 14), 652]]; quad(saddleG, s < 0 ? p.slice().reverse() : p, sheet);
      boxAt(saddleG, [-203, s * (S + 13) - 1.5, 634], [203, s * (S + 13) + 1.5, 652], sheet);
    }

    // ================= X の送り（奥のベッドの上。コラムが乗る）：リニアガイド・ボールねじ・モータ =================
    const RX = [670, 1110], SX = 566, SXY = XC.y;
    for (const y of RX) { boxAt(inF, [-700, y - 46, BZ], [700, y + 46, BZ + 10], cast); railX(inF, y, 24, BZ + 10, 562, -692, 692); }
    bolts(inF, steps(-660, 660, 88), RX, 562, 7);
    inF.add(mk(cyl(18, 1300, 'x'), rail, [0, SXY, SX]));
    for (const s of [-1, 1]) { boxAt(inF, [s * 660 - 24, SXY - 62, BZ], [s * 660 + 24, SXY + 62, 616], cast, 0x3a4248); inF.add(mk(cyl(34, 60, 'x'), bolt, [s * 660, SXY, SX])); }
    boxAt(inF, [684, SXY - 40, SX - 40], [704, SXY + 40, SX + 40], bolt); boxAt(inF, [704, SXY - 46, SX - 46], [782, SXY + 46, SX + 46], motor, 0x000000);   // X のサーボモータ
    for (const y of RX) for (const x of [-265, 265]) {
      boxAt(inC, [x - 72, y - 52, 536], [x + 72, y + 52, 592], block, 0x22282e);
      for (const e of [-1, 1]) boxAt(inC, [x + e * 72 - 6, y - 50, 537], [x + e * 72 + 6, y + 50, 586], rubber);
    }
    inC.add(mk(cyl(36, 140, 'x'), pipeM, [0, SXY, SX])); boxAt(inC, [-34, SXY - 50, 530], [34, SXY + 50, 592], cast, 0x3a4248);
    [inF, inS, inC].forEach((g) => pack(g));

    // ================= テレスコカバー =================
    /** 山形の断面の 1 段。長さは +x に 0〜len、幅は y、高さは z。先の端に折り返しとワイパー */
    function stage(W, h, ridge, len) {
      const pts = (d) => [[-W - d, 0], [W + d, 0], [W + d, h - ridge + d], [0, h + d], [-W - d, h - ridge + d]];
      const flat = (d) => ridge ? pts(d) : [[-W - d, 0], [W + d, 0], [W + d, h - 8 + d], [W - 8 + d, h + d], [-W + 8 - d, h + d], [-W - d, h - 8 + d]];
      const ex = (d, a, b) => new THREE.ExtrudeGeometry(new THREE.Shape(flat(d).map((q) => new THREE.Vector2(q[0], q[1]))), { depth: b - a, bevelEnabled: false })
        .applyMatrix4(new THREE.Matrix4().set(0, 0, 1, a, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1));
      const g = new THREE.Group(), lip = ridge ? 1.6 : 1;
      g.add(new THREE.Mesh(ex(0, 0, len - 18), cover)); g.add(new THREE.Mesh(ex(lip, len - 18, len - 5), cover)); g.add(new THREE.Mesh(ex(lip * 0.6, len - 5, len), rubber));
      pack(g); return g.children.map((c) => ({ g: c.geometry, m: c.material }));
    }
    const tele = new THREE.Group(), teleC = new THREE.Group(), teleS = new THREE.Group(); scene.add(tele); colG.add(teleC); saddleG.add(teleS);
    const _p = new THREE.Vector3(), _q = new THREE.Matrix4(), _s = new THREE.Vector3();
    /** 段の組。sets = [{ R（向き）, n, len, W, h, st }]、put(k, 位置, 全長) で並べる */
    function telescope(geo, len0, sets) {
      const total = sets.reduce((a, s) => a + s.n, 0), ms = geo.map((q) => { const m = new THREE.InstancedMesh(q.g, q.m, total); m.castShadow = m.receiveShadow = true; m.frustumCulled = false; tele.add(m); return m; });
      let at = 0; for (const s of sets) { s.at = at; at += s.n; }
      return (k, x, y, z, D) => {
        const s = sets[k], dir = _p.set(1, 0, 0).applyMatrix4(s.R).clone();
        for (let j = 0; j < s.n; j++) {
          const d = s.n > 1 ? j * Math.max(0, D - s.len) / (s.n - 1) : 0, w = (s.W - s.st * j) / s.W, h = (s.h - s.st * j) / s.h;
          _q.copy(s.R).scale(_s.set(s.len / len0, w, h)).setPosition(x + dir.x * d, y + dir.y * d, z + dir.z * d);
          ms.forEach((m) => { m.setMatrixAt(s.at + j, _q); m.instanceMatrix.needsUpdate = true; });
        }
      };
    }
    const rot = (a) => new THREE.Matrix4().makeRotationZ(a);
    const down = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0));
    const tx = telescope(stage(XC.W, XC.h, XC.ridge, XC.len), XC.len, [Math.PI, 0].map((a) => ({ R: rot(a), n: XC.n, len: XC.len, W: XC.W, h: XC.h, st: XC.st })));
    const ty = telescope(stage(YC.W, YC.h, YC.ridge, 120), 120, [{ R: rot(-Math.PI / 2), n: 6, len: 112 }, { R: rot(Math.PI / 2), n: 5, len: 150 }].map((s) => Object.assign(s, { W: YC.W, h: YC.h, st: YC.st })));
    const tz = telescope(stage(248, 22, 0, 200), 200, [{ R: down, n: 4, len: 236, st: 2.4 }, { R: down, n: 5, len: 158, st: 1.8 }].map((s) => Object.assign(s, { W: 248, h: 22 })));

    // カバーと一緒に外れる板：コラムの足の覆いと前の板、X カバーの端、サドルの囲い、Y カバーの端
    const skirt = (W, h, r, z, d) => [[-W - d, z], [W + d, z], [W + d, z + h - r + d], [0, z + h + d], [-W - d, z + h - r + d]];
    const alongX = (parent, a, b, d, m) => {
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(skirt(XC.W, XC.h, XC.ridge, XC.z, d).map((q) => new THREE.Vector2(q[0], q[1]))), { depth: b - a, bevelEnabled: false }).applyMatrix4(new THREE.Matrix4().set(0, 0, 1, a, 1, 0, 0, XC.y, 0, 1, 0, 0, 0, 0, 0, 1));
      const q = edge(mk(g, m)); parent.add(q); return q;
    };
    const teleF = new THREE.Group(); tele.add(teleF);
    alongX(teleC, -FOOT - 4, FOOT + 4, 4, cover);
    for (const x of [-300, -100, 100, 300]) teleC.add(mk(cyl(7, 6, 'y', 6), bolt, [x, XC.y - XC.W - 6, 570]));
    boxAt(teleC, [-262, 552, 640], [262, 568, 905], cover, 0x3a4248);
    for (const x of [-240, 240]) for (const z of [670, 860]) teleC.add(mk(cyl(7, 6, 'y', 6), bolt, [x, 550, z]));
    for (const s of [-1, 1]) { alongX(teleF, s * XEND - 4, s * XEND + 4, 1, cover); for (const y of [-280, 0, 280]) teleF.add(mk(cyl(7, 6, 'x', 6), bolt, [s * (XEND + 6), XC.y + y, 560])); }
    profY(teleS, skirt(YC.W, YC.h, YC.ridge, YC.z, 5), -S - 2, S + 2, cover);
    for (const x of [-380, -200, 200, 380]) teleS.add(mk(cyl(7, 6, 'y', 6), bolt, [x, -S - 5, 560]));
    profY(teleF, skirt(YC.W, YC.h, YC.ridge, YC.z, 2), -509, -502, cover);
    for (const x of [-360, 0, 360]) teleF.add(mk(cyl(7, 6, 'y', 6), bolt, [x, -511, 535]));
    [teleC, teleS, teleF].forEach((g) => pack(g));

    let key = '';
    /** ox = コラムのずれ、oy = サドルのずれ、zh・zu = 主軸頭のサドルの下端・上端。show = カバーを付けるか。変わったら true */
    function set(ox, oy, zh, zu, show) {
      const k = `${ox},${oy},${zh},${show}`; if (k === key) return false; key = k;
      tele.visible = teleC.visible = teleS.visible = show; inF.visible = inS.visible = inC.visible = !show;
      if (!show) return true;
      tx(0, ox - FOOT, XC.y, XC.z, XEND - FOOT + ox); tx(1, ox + FOOT, XC.y, XC.z, XEND - FOOT - ox);
      ty(0, 0, oy - S, YC.z, oy - S + 505); ty(1, 0, oy + S, YC.z, YREAR - oy - S);
      tz(0, ox, 566, zh, zh - 880); tz(1, ox, 566, 2420, 2420 - zu);
      return true;
    }

    // ================= クーラントの膜：斜面・溝を流れる薄い液 =================
    const tex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
      g.fillStyle = 'rgba(255,255,255,0.42)'; g.fillRect(0, 0, 256, 256);
      let sd = 7; const r = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 170; i++) {
        const x = r() * 256, y = r() * 256, L = 30 + r() * 110, w = 1 + r() * 4;
        g.strokeStyle = `rgba(255,255,255,${0.12 + r() * 0.5})`; g.lineWidth = w; g.lineCap = 'round';
        for (const dx of [-256, 0, 256]) for (const dy of [-256, 0, 256]) { g.beginPath(); g.moveTo(x + dx, y + dy); g.quadraticCurveTo(x + dx + r() * 6 - 3, y + dy + L / 2, x + dx, y + dy + L); g.stroke(); }
      }
      const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t;
    })();
    const filmM = new THREE.MeshStandardMaterial({ color: 0xe6f1f2, roughness: 0.06, metalness: 0.15, envMap: env, envMapIntensity: 1.1, map: tex, transparent: true, opacity: 0, vertexColors: true, depthWrite: false, side: THREE.DoubleSide });
    const film = (() => {
      const P = [], U = [], C = [], I = [];
      /** f(u, v) → [x, y, z, 濃さ]。u = 流れと直角、v = 流れの向き（0 = 上流） */
      const patch = (nu, nv, lu, lv, f) => {
        const b = P.length / 3;
        for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const q = f(i / nu, j / nv); P.push(q[0], q[1], q[2]); C.push(1, 1, 1, q[3]); U.push(i / nu * lu / 260, -j / nv * lv / 260); }
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = b + j * (nu + 1) + i, c = a + nu + 1; I.push(a, a + 1, c, a + 1, c + 1, c); }
      };
      const G = (y) => Math.exp(-Math.pow((y - 0) / 330, 2)), sm = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); }, H = y1 - y0;
      for (const s of [-1, 1]) {
        patch(28, 4, yr - y0, 530, (u, v) => { const y = y0 + (yr - 4 - y0) * u, ax = xb + 8 + (xi - xb - 8) * v; return [s * ax, y, slopeZ(ax, y) + 5, G(y) * (0.55 + 0.45 * v)]; });
        patch(48, 3, H, 340, (u, v) => { const y = y0 + H * u, ax = xw - 56 - (xw - 56 - xo) * v; return [s * ax, y, outZ(ax) + 5, (0.25 + 0.45 * Math.pow(Math.abs(Math.cos((y + 400) / 300 * Math.PI)), 6)) * sm(v * 4 + 0.3)]; });
        patch(3, 26, xo - xi, yc - y0, (u, v) => { const y = y0 + (yc - y0) * v; return [s * (xi + 3 + (xo - xi - 6) * u), y, troughZ(y) + 14, 0.35 + 0.65 * sm((y + 380) / 500)]; });
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 4)); g.setIndex(I); g.computeVertexNormals();
      const m = new THREE.Mesh(g, filmM); m.receiveShadow = true; m.visible = false; m.renderOrder = 1; scene.add(m); return m;
    })();
    let wet = 0;
    /** on = クーラントが出ている。流れている間は true（描き直しが要る） */
    function flow(on, dt) {
      wet = on ? Math.min(1, wet + dt / 1.5) : Math.max(0, wet - dt / 4);   // 出し始めは 1.5 秒で広がり、止めると 4 秒かけて引く
      film.visible = wet > 0; if (!wet) return false;
      filmM.opacity = 0.8 * wet; tex.offset.y = (tex.offset.y + dt * 1.5) % 1;
      if (on) for (const c of coils) c.rotation.y += dt * 2.2;   // ＋の向きで、らせんが奥へ進む
      return true;
    }
    return { set, flow, floorAt: (x, y, oy) => floorAt(x, y, oy, !tele.visible), drift, keepS: [inS, teleS], keepC: [inC, teleC] };
  }
  global.MCBED = { create };
})(window);
