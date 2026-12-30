/* 素材（ボクセル）：どの向きからでも削れる。
   格子点ごとに「面までの距離」（材料の中が −、外が ＋、mm）を持ち、工具の形で削る（max(素材, −工具)）。
   表示は Surface Nets（格子の目ごとに 1 点、面をまたぐ辺ごとに四角形）で、16 目のかたまり（チャンク）ごとに作り直す。
   座標は素材の座標：左手前・上面が原点、x 0〜sx、y 0〜sy、z −sz〜0（Z 上）。three.js の Mesh もこの座標のまま。 */
(function (global) {
  'use strict';
  const CH = 16;   // チャンクの大きさ（目）
  const BL = 4;    // まとめて描くチャンクの数（1 辺）

  // 先のとがった工具（ドリル・センタードリル）の断面（軸方向 hh・半径 rho の平面）での符号付き距離。
  // 断面 = 先端 (0,0) → 肩 (tipLen, r) → 上 (len, r) → (len, 0) の凸な形。中は辺までの距離の最大、外は辺（線分）までの最短距離
  function segD(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - ax - dx * t, py - ay - dy * t);
  }
  function coneSD(hh, rho, ta, ca, tipLen, r, len) {
    const d1 = (rho - hh * ta) * ca, d2 = rho - r, d3 = hh - len;   // ca = 1/√(1+ta²)
    if (d1 <= 0 && d2 <= 0 && d3 <= 0) return Math.max(d1, d2, d3);
    return Math.min(segD(hh, rho, 0, 0, tipLen, r), segD(hh, rho, tipLen, r, len, r), segD(hh, rho, len, r, len, 0));
  }

  class VoxelStock {
    constructor(sx, sy, sz, cell, shape = 'box') {
      this.shape = shape;   // 'box' = 角材、'round' = 丸棒（直径 sx、中心は (sx/2, sy/2)、Z 方向に立てる）
      this.sx = sx; this.sy = sy; this.sz = sz;
      this.nx = Math.max(2, Math.round(sx / cell)); this.ny = Math.max(2, Math.round(sy / cell)); this.nz = Math.max(2, Math.round(sz / cell));
      this.hx = sx / this.nx; this.hy = sy / this.ny; this.hz = sz / this.nz;
      this.cell = Math.max(this.hx, this.hy, this.hz);
      // 格子点は素材の外に 1 点ずつ余分に持つ（面を閉じるため）。i = 0 が x = −hx
      this.NX = this.nx + 3; this.NY = this.ny + 3; this.NZ = this.nz + 3;
      this.CL = 3 * this.cell;   // 距離の上限（これより遠い所は形に関係しない）
      const N = this.NX * this.NY * this.NZ;
      this.s = new Float32Array(N);
      this.cut = new Uint8Array(N);   // 削った点（色を変える）
      this.vol0 = shape === 'round' ? Math.PI * (sx / 2) * (sx / 2) * sz : sx * sy * sz;
      this.removed = 0;
      // 初期値：箱までの距離
      for (let k = 0; k < this.NZ; k++) {
        const z = this.pz(k);
        for (let j = 0; j < this.NY; j++) {
          const y = this.py(j);
          for (let i = 0; i < this.NX; i++) {
            const x = this.px(i);
            let dx, dy;
            if (shape === 'round') { dx = Math.hypot(x - sx / 2, y - sy / 2) - sx / 2; dy = -1e9; }   // 円柱：横は軸からの距離
            else { dx = Math.max(-x, x - sx); dy = Math.max(-y, y - sy); }
            const dz = Math.max(-sz - z, z);
            const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0)), inn = Math.min(Math.max(dx, dy, dz), 0);
            this.s[this.id(i, j, k)] = Math.max(-this.CL, Math.min(this.CL, out + inn));
          }
        }
      }
      // チャンク（格子点 i の CH 個ごと）
      this.CX = Math.ceil(this.NX / CH); this.CY = Math.ceil(this.NY / CH); this.CZ = Math.ceil(this.NZ / CH);
      this.dirty = new Uint8Array(this.CX * this.CY * this.CZ).fill(1);
      this.ndirty = this.dirty.length;
      this.chunks = new Array(this.dirty.length).fill(null);
      // 表示のかたまり：しばらく削られていないチャンクは BL×BL×BL 個を 1 つにまとめて描く（描く回数を減らす。形と計算は変わらない）
      this.BX = Math.ceil(this.CX / BL); this.BY = Math.ceil(this.CY / BL);
      this.blocks = Array.from({ length: this.BX * this.BY * Math.ceil(this.CZ / BL) }, () => ({ qs: [], mesh: null, t: 0, done: true }));
      for (let q = 0; q < this.chunks.length; q++) this.blocks[this.blockOf(q)].qs.push(q);
      const T = global.THREE;
      this.group = T ? new T.Group() : null;
      this.mat = T ? new T.MeshStandardMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.55 }) : null;
    }
    blockOf(q) {
      const a = q % this.CX, b = Math.floor(q / this.CX) % this.CY, c = Math.floor(q / (this.CX * this.CY));
      return (Math.floor(c / BL) * this.BY + Math.floor(b / BL)) * this.BX + Math.floor(a / BL);
    }
    /** まとめた形を外して、細かいチャンクの表示に戻す（チャンクを作り直したとき） */
    loosen(q) {
      const b = this.blocks[this.blockOf(q)];
      b.t = performance.now(); b.done = false;
      if (!b.mesh) return;
      this.group.remove(b.mesh); b.mesh.geometry.dispose(); b.mesh = null;
      for (const k of b.qs) if (this.chunks[k]) this.chunks[k].visible = true;
    }
    /** 0.8 秒変わっていないかたまりを 1 コマに 1 つずつまとめる */
    gather() {
      const now = performance.now(), b = this.blocks.find((o) => !o.done && now - o.t > 800 && !o.qs.some((q) => this.dirty[q]));
      if (!b) return;
      b.done = true;
      const ms = b.qs.map((q) => this.chunks[q]).filter(Boolean);
      if (ms.length < 2) return;
      const T = global.THREE, g = new T.BufferGeometry(), nv = ms.reduce((n, m) => n + m.geometry.attributes.position.count, 0), ni = ms.reduce((n, m) => n + m.geometry.index.count, 0);
      for (const a of ['position', 'normal', 'color']) {
        const arr = new Float32Array(nv * 3); let at = 0;
        for (const m of ms) { const src = m.geometry.attributes[a].array; arr.set(src, at); at += src.length; }
        g.setAttribute(a, new T.BufferAttribute(arr, 3));
      }
      const idx = new Uint32Array(ni); let at = 0, base = 0;
      for (const m of ms) { const src = m.geometry.index.array; for (let i = 0; i < src.length; i++) idx[at++] = src[i] + base; base += m.geometry.attributes.position.count; m.visible = false; }
      g.setIndex(new T.BufferAttribute(idx, 1));
      b.mesh = new T.Mesh(g, this.mat); b.mesh.castShadow = b.mesh.receiveShadow = true; this.group.add(b.mesh);
    }
    px(i) { return (i - 1) * this.hx; }
    py(j) { return (j - 1) * this.hy; }
    pz(k) { return -this.sz + (k - 1) * this.hz; }
    id(i, j, k) { return (k * this.NY + j) * this.NX + i; }

    /** 位置 p（素材の座標）での距離（格子の外は空気） */
    sdf(x, y, z) {
      const fi = x / this.hx + 1, fj = y / this.hy + 1, fk = (z + this.sz) / this.hz + 1;
      if (fi < 0 || fj < 0 || fk < 0 || fi >= this.NX - 1 || fj >= this.NY - 1 || fk >= this.NZ - 1) return this.CL;
      const i = Math.floor(fi), j = Math.floor(fj), k = Math.floor(fk), u = fi - i, v = fj - j, w = fk - k, s = this.s;
      const a = this.id(i, j, k), NX = this.NX, NXY = NX * this.NY;
      const c00 = s[a] * (1 - u) + s[a + 1] * u, c10 = s[a + NX] * (1 - u) + s[a + NX + 1] * u;
      const c01 = s[a + NXY] * (1 - u) + s[a + NXY + 1] * u, c11 = s[a + NXY + NX] * (1 - u) + s[a + NXY + NX + 1] * u;
      return (c00 * (1 - v) + c10 * v) * (1 - w) + (c01 * (1 - v) + c11 * v) * w;
    }

    /**
     * 工具で削る。tip = 刃先（素材の座標）、u = 工具の軸（刃先からシャンクへ、単位ベクトル）、tool = { type, dia, len }
     * 戻り値 = 削った体積 mm³（格子の中の占有率の変化で数える）
     */
    carve(tip, u, tool) {
      const r = tool.dia / 2, len = tool.len, type = tool.type;
      const ex = this.CL, eb = r + ex;   // ex = 距離を書き直す幅（持っている距離の上限まで。狭いと穴の近くに古い深い値が残り、プローブが早く当たる）、eb = 箱の余裕
      // 工具の線分 tip → tip + u·len を r だけ太らせた箱
      const ax = tip.x + u.x * len, ay = tip.y + u.y * len, az = tip.z + u.z * len;
      const i0 = Math.max(0, Math.floor((Math.min(tip.x, ax) - eb) / this.hx + 1)), i1 = Math.min(this.NX - 1, Math.ceil((Math.max(tip.x, ax) + eb) / this.hx + 1));
      const j0 = Math.max(0, Math.floor((Math.min(tip.y, ay) - eb) / this.hy + 1)), j1 = Math.min(this.NY - 1, Math.ceil((Math.max(tip.y, ay) + eb) / this.hy + 1));
      const k0 = Math.max(0, Math.floor((Math.min(tip.z, az) - eb + this.sz) / this.hz + 1)), k1 = Math.min(this.NZ - 1, Math.ceil((Math.max(tip.z, az) + eb + this.sz) / this.hz + 1));
      if (i0 > i1 || j0 > j1 || k0 > k1) return 0;
      const s = this.s, CL = this.CL, h = this.cell, cv = this.hx * this.hy * this.hz;
      const ta = type === 'spot' ? Math.tan(Math.PI / 4) : (type === 'drill' || type === 'tap') ? Math.tan((59 * Math.PI) / 180) : 0;
      const ca = ta ? Math.cos(Math.atan(ta)) : 1, tipLen = ta ? r / ta : 0;
      const ball = type === 'ball';
      const occ = (v) => (v <= -0.5 * h ? 1 : v >= 0.5 * h ? 0 : 0.5 - v / h);
      let rem = 0, touched = false;
      const RR = (r + ex) * (r + ex), a2 = 1 - u.x * u.x;
      for (let k = k0; k <= k1; k++) {
        const z = this.pz(k), vz = z - tip.z;
        for (let j = j0; j <= j1; j++) {
          const y = this.py(j), vy = y - tip.y;
          // この行（x 方向）で工具の太い円柱に入る範囲だけ回す：ρ² = a2·vx² − 2·ux·C·vx + B − C² ≤ RR、hh = ux·vx + C
          const C = vy * u.y + vz * u.z, B = vy * vy + vz * vz;
          let lo = -Infinity, hi = Infinity;
          if (a2 > 1e-9) {
            const b1 = -u.x * C, c0 = B - C * C - RR, disc = b1 * b1 - a2 * c0;
            if (disc < 0) continue;
            const sq = Math.sqrt(disc);
            lo = (-b1 - sq) / a2; hi = (-b1 + sq) / a2;
          } else if (B - C * C > RR) continue;
          if (Math.abs(u.x) > 1e-9) {
            const e0 = (-ex - C) / u.x, e1 = (len + ex - C) / u.x;
            lo = Math.max(lo, Math.min(e0, e1)); hi = Math.min(hi, Math.max(e0, e1));
          } else if (C < -ex || C > len + ex) continue;
          const ia = Math.max(i0, Math.floor((tip.x + lo) / this.hx + 1)), ib = Math.min(i1, Math.ceil((tip.x + hi) / this.hx + 1));
          let idx = this.id(ia, j, k);
          for (let i = ia; i <= ib; i++, idx++) {
            const old = s[idx];
            if (old >= CL) continue;   // もう遠くまで空気
            const vx = this.px(i) - tip.x;
            const hh = vx * u.x + vy * u.y + vz * u.z;
            if (hh < -ex || hh > len + ex) continue;
            const rho = Math.sqrt(Math.max(0, vx * vx + vy * vy + vz * vz - hh * hh));
            if (rho > r + ex) continue;
            let d;
            if (ball) {
              if (hh < r) d = Math.sqrt(rho * rho + (hh - r) * (hh - r)) - r;
              else d = Math.max(rho - r, hh - len);
            } else if (ta) {
              d = coneSD(hh, rho, ta, ca, tipLen, r, len);
            } else {
              const dr = rho - r, dh = Math.max(-hh, hh - len);
              d = dr > 0 && dh > 0 ? Math.hypot(dr, dh) : Math.max(dr, dh);
            }
            const nv = -d;
            if (nv <= old) continue;
            const v = nv > CL ? CL : nv;
            s[idx] = v;
            const dv = occ(old) - occ(v);
            if (dv > 0) { rem += dv; this.cut[idx] = 1; }
            touched = true;
          }
        }
      }
      if (touched) this.markBox(i0, i1, j0, j1, k0, k1);
      rem *= cv;
      this.removed += rem;
      return rem;
    }
    markBox(i0, i1, j0, j1, k0, k1) {
      // 点 i の変化は目 i−1・i の頂点に効き、その頂点は辺の始点 i−1〜i+1 の四角形で使う
      const a0 = Math.max(0, Math.floor((i0 - 1) / CH)), a1 = Math.min(this.CX - 1, Math.floor((i1 + 1) / CH));
      const b0 = Math.max(0, Math.floor((j0 - 1) / CH)), b1 = Math.min(this.CY - 1, Math.floor((j1 + 1) / CH));
      const c0 = Math.max(0, Math.floor((k0 - 1) / CH)), c1 = Math.min(this.CZ - 1, Math.floor((k1 + 1) / CH));
      for (let c = c0; c <= c1; c++) for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
        const q = (c * this.CY + b) * this.CX + a;
        if (!this.dirty[q]) { this.dirty[q] = 1; this.ndirty++; }
      }
    }

    /** 球（中心 c、半径 r、素材の座標）が材料に食い込むか。タッチプローブ用に、面までの距離を細かく出す */
    ballHits(c, r) { return this.surfDist(c, r + this.cell) < r; }
    /**
     * 点 c から材料の面までの距離（c が材料の中なら負）。lim より遠い所は lim を返す。
     * 空気側の格子点の値は「削った刃の面まで」の距離で材料までではないので使わない。面をまたぐ辺の交点と、そこでの面の向き（勾配）から
     * 「その点を通る平面」までの距離を出す（平らな面なら誤差 0、曲面は格子の大きさの 2 乗程度）
     */
    surfDist(c, lim) {
      const d0 = this.sdf(c.x, c.y, c.z);
      if (d0 < 0) return d0;
      const ex = lim + this.cell;
      const i0 = Math.max(0, Math.floor((c.x - ex) / this.hx + 1)), i1 = Math.min(this.NX - 2, Math.ceil((c.x + ex) / this.hx + 1));
      const j0 = Math.max(0, Math.floor((c.y - ex) / this.hy + 1)), j1 = Math.min(this.NY - 2, Math.ceil((c.y + ex) / this.hy + 1));
      const k0 = Math.max(0, Math.floor((c.z - ex + this.sz) / this.hz + 1)), k1 = Math.min(this.NZ - 2, Math.ceil((c.z + ex + this.sz) / this.hz + 1));
      const s = this.s, NX = this.NX, NXY = NX * this.NY, h = this.cell, e = h * 0.25;
      let best = lim;
      const cand = (px, py, pz) => {
        const dd = Math.hypot(px - c.x, py - c.y, pz - c.z);
        if (dd - h > best) return;
        // 交点での面の向き（距離の勾配）
        const gx = this.sdf(px + e, py, pz) - this.sdf(px - e, py, pz), gy = this.sdf(px, py + e, pz) - this.sdf(px, py - e, pz), gz = this.sdf(px, py, pz + e) - this.sdf(px, py, pz - e);
        const gl = Math.hypot(gx, gy, gz);
        let d = dd;
        if (gl > 1e-9) {
          const nx = gx / gl, ny = gy / gl, nz = gz / gl, dp = (c.x - px) * nx + (c.y - py) * ny + (c.z - pz) * nz;
          const lat = Math.hypot(c.x - nx * dp - px, c.y - ny * dp - py, c.z - nz * dp - pz);
          if (dp >= 0 && lat <= h * 0.75) d = dp;   // 足が交点のすぐ近く：その平面までの距離
        }
        if (d < best) best = d;
      };
      for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
        let o = this.id(i0, j, k);
        for (let i = i0; i <= i1; i++, o++) {
          const v = s[o];
          const x = this.px(i), y = this.py(j), z = this.pz(k);
          for (const [w, ax] of [[s[o + 1], 0], [s[o + NX], 1], [s[o + NXY], 2]]) {
            if ((v < 0) === (w < 0)) continue;
            const t = v / (v - w);
            cand(ax === 0 ? x + t * this.hx : x, ax === 1 ? y + t * this.hy : y, ax === 2 ? z + t * this.hz : z);
          }
        }
      }
      return best;
    }
    /**
     * 切り離された材料を落とす：つかんでいる部分（底から anchorH mm）とつながっていない材料の塊を消す。
     * 2×2×2 点を 1 目にまとめた粗い格子で調べる（どれか 1 点でも材料なら材料＝つながりを広めに見るので、細くつながっている物は消さない）
     * 戻り値 = { vol: 落ちた体積 mm³, n: 塊の数 }
     */
    dropIslands(anchorH) {
      const NX = this.NX, NY = this.NY, NZ = this.NZ, s = this.s;
      const cx = Math.ceil(NX / 2), cy = Math.ceil(NY / 2), cz = Math.ceil(NZ / 2), NC = cx * cy * cz;
      const solid = new Uint8Array(NC), seen = new Uint8Array(NC);
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) {
        let o = this.id(0, j, k); const rb = ((k >> 1) * cy + (j >> 1)) * cx;
        for (let i = 0; i < NX; i++, o++) if (s[o] < 0) solid[rb + (i >> 1)] = 1;
      }
      const q = new Int32Array(NC); let t = 0;
      const ka = Math.max(1, Math.ceil((anchorH / this.hz + 2) / 2));   // つかんでいる高さまでの粗い層
      for (let k = 0; k < Math.min(cz, ka); k++) for (let c = k * cx * cy; c < (k + 1) * cx * cy; c++) if (solid[c]) { seen[c] = 1; q[t++] = c; }
      for (let h = 0; h < t; h++) {
        const c = q[h], i = c % cx, j = ((c / cx) | 0) % cy, k = (c / (cx * cy)) | 0;
        if (i > 0 && solid[c - 1] && !seen[c - 1]) { seen[c - 1] = 1; q[t++] = c - 1; }
        if (i < cx - 1 && solid[c + 1] && !seen[c + 1]) { seen[c + 1] = 1; q[t++] = c + 1; }
        if (j > 0 && solid[c - cx] && !seen[c - cx]) { seen[c - cx] = 1; q[t++] = c - cx; }
        if (j < cy - 1 && solid[c + cx] && !seen[c + cx]) { seen[c + cx] = 1; q[t++] = c + cx; }
        const L = cx * cy;
        if (k > 0 && solid[c - L] && !seen[c - L]) { seen[c - L] = 1; q[t++] = c - L; }
        if (k < cz - 1 && solid[c + L] && !seen[c + L]) { seen[c + L] = 1; q[t++] = c + L; }
      }
      let cells = 0;
      for (let c = 0; c < NC; c++) if (solid[c] && !seen[c]) cells++;
      if (!cells) return { vol: 0, n: 0 };
      // 落ちる塊の点を空気にする
      const h = this.cell, cv = this.hx * this.hy * this.hz, occ = (v) => (v <= -0.5 * h ? 1 : v >= 0.5 * h ? 0 : 0.5 - v / h);
      let vol = 0, i0 = 1e9, i1 = -1, j0 = 1e9, j1 = -1, k0 = 1e9, k1 = -1;
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) {
        let o = this.id(0, j, k); const rb = ((k >> 1) * cy + (j >> 1)) * cx;
        for (let i = 0; i < NX; i++, o++) {
          const c = rb + (i >> 1);
          if (!solid[c] || seen[c] || s[o] >= this.CL) continue;
          vol += occ(s[o]) * cv; s[o] = this.CL;
          if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; if (k < k0) k0 = k; if (k > k1) k1 = k;
        }
      }
      if (i1 >= 0) this.markBox(i0, i1, j0, j1, k0, k1);
      this.removed += vol;
      return { vol, n: cells };
    }
    /**
     * 削った面とできあがりの形の差：面をまたぐ辺の交点（削った所だけ）で形の距離 fn（G54）を見る。off = 丸棒の半径（G54 は中心）
     * 戻り値 { n, mean, p95, over（削りすぎ＝最も負）, left（削り残し＝最も正）, within(0.3mm 以内の割合) }
     */
    compare(fn, off = 0) {
      const s = this.s, NX = this.NX, NXY = NX * this.NY, ds = [], bad = [];
      for (let k = 0; k < this.NZ - 1; k++) for (let j = 0; j < this.NY - 1; j++) {
        let o = this.id(0, j, k);
        for (let i = 0; i < NX - 1; i++, o++) {
          const v = s[o];
          for (const [w, ax] of [[s[o + 1], 0], [s[o + NX], 1], [s[o + NXY], 2]]) {
            if ((v < 0) === (w < 0)) continue;
            const q = ax === 0 ? o + 1 : ax === 1 ? o + NX : o + NXY;
            if (!this.cut[o] && !this.cut[q]) continue;
            const t = v / (v - w);
            const x = this.px(i) + (ax === 0 ? t * this.hx : 0), y = this.py(j) + (ax === 1 ? t * this.hy : 0), z = this.pz(k) + (ax === 2 ? t * this.hz : 0);
            const dd = fn({ x: x - off, y: y - off, z }); ds.push(dd); if (dd < -0.3 || dd > 0.3) bad.push([+(x - off).toFixed(1), +(y - off).toFixed(1), +z.toFixed(1), +dd.toFixed(2)]);
          }
        }
      }
      if (!ds.length) return { n: 0 };
      const a = ds.map(Math.abs).sort((p, q) => p - q);
      return { n: ds.length, mean: a.reduce((p, q) => p + q, 0) / a.length, p95: a[Math.floor(a.length * 0.95)], over: ds.reduce((p, q) => (q < p ? q : p), Infinity), left: ds.reduce((p, q) => (q > p ? q : p), -Infinity), within: ds.filter((d) => Math.abs(d) <= 0.3).length / ds.length, bad: bad.sort((p, q) => Math.abs(q[3]) - Math.abs(p[3])).filter((v, i) => i % Math.max(1, Math.floor(bad.length / 12)) === 0).slice(0, 12), nbad: bad.length };
    }
    /** 形を関数 fn(p)（素材の座標での符号付き距離）で入れ直す（CAM のできあがりの形の表示用） */
    fillFrom(fn) {
      for (let k = 0; k < this.NZ; k++) { const z = this.pz(k); for (let j = 0; j < this.NY; j++) { const y = this.py(j); let o = this.id(0, j, k); for (let i = 0; i < this.NX; i++, o++) { const v = fn(this.px(i), y, z); this.s[o] = v > this.CL ? this.CL : v < -this.CL ? -this.CL : v; } } }
      this.cut.fill(0); this.dirty.fill(1); this.ndirty = this.dirty.length;
    }
    /** 点 p（素材の座標）が材料の中か（余裕 m） */
    inside(p, m = 0) { return this.sdf(p.x, p.y, p.z) < -m; }
    /** 残っている体積の目安 mm³ */
    get volume() { return this.vol0 - this.removed; }

    // ================= 表示（Surface Nets） =================
    /** 変わったチャンクの形を作り直す（budget ms まで）。戻り値 = 残りの数 */
    update(budget = 10) {
      if (this.group) this.gather();
      if (!this.ndirty || !this.group) return this.ndirty;
      const t0 = performance.now();
      for (let q = 0; q < this.dirty.length && this.ndirty; q++) {
        if (!this.dirty[q]) continue;
        this.dirty[q] = 0; this.ndirty--;
        this.buildChunk(q);
        if (performance.now() - t0 > budget) break;
      }
      return this.ndirty;
    }
    buildAll() { while (this.ndirty) this.update(1e9); }
    buildChunk(q) {
      const T = global.THREE;
      const a = q % this.CX, b = Math.floor(q / this.CX) % this.CY, c = Math.floor(q / (this.CX * this.CY));
      // このチャンクが受け持つ辺：始点の格子点 (i,j,k) が [i0,i1)×[j0,j1)×[k0,k1)
      const i0 = a * CH, i1 = Math.min(this.NX - 1, i0 + CH), j0 = b * CH, j1 = Math.min(this.NY - 1, j0 + CH), k0 = c * CH, k1 = Math.min(this.NZ - 1, k0 + CH);
      const s = this.s, NX = this.NX, NXY = NX * this.NY;
      // 目（cell）は格子点 (i,j,k)〜(i+1,j+1,k+1)。必要な目は i0−1 〜 i1−1
      const W = i1 - i0 + 1, Hh = j1 - j0 + 1, vmap = new Int32Array(W * Hh * (k1 - k0 + 1)).fill(-1);
      const pos = [], nor = [], col = [], idx = [];
      const hx = this.hx, hy = this.hy, hz = this.hz;
      const cellVert = (ci, cj, ck) => {
        if (ci < 0 || cj < 0 || ck < 0 || ci >= this.NX - 1 || cj >= this.NY - 1 || ck >= this.NZ - 1) return -1;
        const m = ((ck - (k0 - 1)) * Hh + (cj - (j0 - 1))) * W + (ci - (i0 - 1));
        if (vmap[m] !== -1) return vmap[m];
        const o = this.id(ci, cj, ck);
        const v = [s[o], s[o + 1], s[o + NX], s[o + NX + 1], s[o + NXY], s[o + NXY + 1], s[o + NXY + NX], s[o + NXY + NX + 1]];
        let sx = 0, sy = 0, sz = 0, n = 0;
        // 12 本の辺（角の番号 = x + 2y + 4z）
        const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
        for (const [p0, p1] of E) {
          const s0 = v[p0], s1 = v[p1];
          if ((s0 < 0) === (s1 < 0)) continue;
          const t = s0 / (s0 - s1);
          sx += (p0 & 1) + ((p1 & 1) - (p0 & 1)) * t; sy += ((p0 >> 1) & 1) + (((p1 >> 1) & 1) - ((p0 >> 1) & 1)) * t; sz += (p0 >> 2) + ((p1 >> 2) - (p0 >> 2)) * t;
          n++;
        }
        if (!n) { vmap[m] = -2; return -2; }
        const fx = sx / n, fy = sy / n, fz = sz / n;
        const X = this.px(ci) + fx * hx, Y = this.py(cj) + fy * hy, Z = this.pz(ck) + fz * hz;
        pos.push(X, Y, Z);
        // 法線＝距離の勾配（外向き）
        let gx = (v[1] - v[0]) * (1 - fy) * (1 - fz) + (v[3] - v[2]) * fy * (1 - fz) + (v[5] - v[4]) * (1 - fy) * fz + (v[7] - v[6]) * fy * fz;
        let gy = (v[2] - v[0]) * (1 - fx) * (1 - fz) + (v[3] - v[1]) * fx * (1 - fz) + (v[6] - v[4]) * (1 - fx) * fz + (v[7] - v[5]) * fx * fz;
        let gz = (v[4] - v[0]) * (1 - fx) * (1 - fy) + (v[5] - v[1]) * fx * (1 - fy) + (v[6] - v[2]) * (1 - fx) * fy + (v[7] - v[3]) * fx * fy;
        gx /= hx; gy /= hy; gz /= hz;
        const gl = Math.hypot(gx, gy, gz) || 1;
        nor.push(gx / gl, gy / gl, gz / gl);
        const cu = this.cut[o] | this.cut[o + 1] | this.cut[o + NX] | this.cut[o + NX + 1] | this.cut[o + NXY] | this.cut[o + NXY + 1] | this.cut[o + NXY + NX] | this.cut[o + NXY + NX + 1];
        if (cu) {   // 削った面：明るい金属色。元の面から深い所ほど暗く（穴・ポケットの深さが分かるように）
          const dIn = Math.max(0, Math.min(X, this.sx - X, Y, this.sy - Y, Z + this.sz, -Z));
          const k = 1 - Math.min(0.62, dIn / 24);
          col.push(0.92 * k, 0.95 * k, 0.98 * k);
        } else col.push(0.70, 0.73, 0.76);
        vmap[m] = pos.length / 3 - 1;
        return vmap[m];
      };
      const quad = (A, B, C, Dd, flip) => {
        if (A < 0 || B < 0 || C < 0 || Dd < 0) return;
        if (flip) idx.push(A, C, B, A, Dd, C); else idx.push(A, B, C, A, C, Dd);
      };
      for (let k = k0; k < k1; k++) for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
        const o = this.id(i, j, k), s0 = s[o], in0 = s0 < 0;
        if (i + 1 < this.NX && in0 !== (s[o + 1] < 0)) {            // x 方向の辺：まわりの目 (i, j−1..j, k−1..k)
          quad(cellVert(i, j - 1, k - 1), cellVert(i, j, k - 1), cellVert(i, j, k), cellVert(i, j - 1, k), !in0);
        }
        if (j + 1 < this.NY && in0 !== (s[o + NX] < 0)) {           // y 方向の辺：(i−1..i, j, k−1..k)、面は z-x
          quad(cellVert(i - 1, j, k - 1), cellVert(i - 1, j, k), cellVert(i, j, k), cellVert(i, j, k - 1), !in0);
        }
        if (k + 1 < this.NZ && in0 !== (s[o + NXY] < 0)) {          // z 方向の辺：(i−1..i, j−1..j, k)
          quad(cellVert(i - 1, j - 1, k), cellVert(i, j - 1, k), cellVert(i, j, k), cellVert(i - 1, j, k), !in0);
        }
      }
      let mesh = this.chunks[q];
      if (mesh || idx.length) this.loosen(q);
      if (!idx.length) { if (mesh) { this.group.remove(mesh); mesh.geometry.dispose(); this.chunks[q] = null; } return; }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      if (mesh) { mesh.geometry.dispose(); mesh.geometry = g; }
      else {
        mesh = new T.Mesh(g, this.mat); mesh.castShadow = true; mesh.receiveShadow = true;
        this.group.add(mesh); this.chunks[q] = mesh;
      }
    }
    dispose() {
      if (!this.group) return;
      for (const m of this.chunks) if (m) m.geometry.dispose();
      for (const b of this.blocks) if (b.mesh) b.mesh.geometry.dispose();
      if (this.group.parent) this.group.parent.remove(this.group);
    }
  }
  global.VoxelStock = VoxelStock;
})(typeof window !== 'undefined' ? window : globalThis);
