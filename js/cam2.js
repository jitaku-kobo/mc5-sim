/* CAM（形の型 → 工程 → 工具経路 → NC 出力）。画面や three.js に依存しない
   座標はすべて G54（ワーク座標）：角材は左手前・上面が原点（x 0〜sx、y 0〜sy、z −sz〜0）、丸棒は上面の中心が原点（z −L〜0）
   - 形の型（SHAPES）：寸法から「できあがりの形」の符号付き距離 sdf(p)（材料の中が −）と、工程に要る幾何（壁の母線・球・穴・らせん）を出す
   - 加工方法（METHODS）：工具経路 [{ p, u, rapid?, arc? }]（u = 工具の向き：刃先からシャンクへ）と NC の行を作る
   - post()：工程を並べて NC にする（3 軸 = G43、3+2 = G68.2/G53.1、同時 5 軸 = G43.4） */
(function (global) {
  'use strict';
  const D = Math.PI / 180;
  const f3 = (v) => { v = Math.round(v * 1000) / 1000; if (Math.abs(v) < 5e-4) v = 0; return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '.'); };
  const V = (x, y, z) => ({ x, y, z });
  const add = (a, b, k = 1) => V(a.x + b.x * k, a.y + b.y * k, a.z + b.z * k);
  const sub = (a, b) => V(a.x - b.x, a.y - b.y, a.z - b.z);
  const len = (a) => Math.hypot(a.x, a.y, a.z);
  const norm = (a) => { const l = len(a) || 1; return V(a.x / l, a.y / l, a.z / l); };
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const Z = V(0, 0, 1);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---- 素材の距離 ----
  function stockSdf(st) {
    if (st.shape === 'round') {
      const R = st.x / 2;
      return (p) => { const dr = Math.hypot(p.x, p.y) - R, dz = Math.max(-st.z - p.z, p.z); return Math.hypot(Math.max(dr, 0), Math.max(dz, 0)) + Math.min(Math.max(dr, dz), 0); };
    }
    return (p) => {
      const dx = Math.max(-p.x, p.x - st.x), dy = Math.max(-p.y, p.y - st.y), dz = Math.max(-st.z - p.z, p.z);
      return Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dy, dz), 0);
    };
  }
  const sdRoundRect = (x, y, hx, hy, rc) => {   // 角 R の長方形（中心が原点）の 2D 距離
    const qx = Math.abs(x) - hx + rc, qy = Math.abs(y) - hy + rc;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rc;
  };

  // ================= 形の型 =================
  // fields: k・label・unit・v・min・max・dim（図の記号）。stock(P) で素材、sdf(P) でできあがり
  const SHAPES = {
    dome: {
      name: 'ドーム（丸棒の先を半球に）',
      about: '丸棒の先を半球にします。荒取りで角を落とし、ボールエンドミルを面に合わせて傾けたまま、C を回し続けて仕上げます。',
      fields: [
        { k: 'D', label: '丸棒の直径', unit: 'mm', v: 60, min: 20, max: 110, dim: 'D' },
        { k: 'L', label: '丸棒の長さ', unit: 'mm', v: 60, min: 30, max: 110, dim: 'L' },
        { k: 'Rs', label: 'ドームの半径（丸棒の半径以下）', unit: 'mm', v: 30, min: 8, max: 55, dim: 'R' },
      ],
      stock: (P) => ({ shape: 'round', x: P.D, z: P.L, grip: 12 }),
      check: (P) => (P.Rs > P.D / 2 + 1e-9 ? 'ドームの半径は丸棒の半径以下にしてください' : P.Rs > P.L - 20 ? '丸棒が短すぎます（ドームの下に 20mm 以上）' : ''),
      sdf: (P) => {
        const R = P.D / 2, Rs = P.Rs, cyl = stockSdf({ shape: 'round', x: P.D, z: P.L });
        return (p) => {
          const sph = Math.hypot(p.x, p.y, p.z + Rs) - Rs, below = p.z + Rs;   // 球・肩より下
          return Math.max(cyl(p), Math.min(sph, below));
        };
      },
      zmin: (P) => -P.Rs,
      sphere: (P) => ({ c: V(0, 0, -P.Rs), R: P.Rs }),
      ops: (P) => (P && P.Rs < P.D / 2 - 0.5 ? [{ m: 'rough' }, { m: 'floor' }, { m: 'surface' }] : [{ m: 'rough' }, { m: 'surface' }]),   // 肩があれば底（肩の面）も仕上げる
    },
    wall: {
      name: '傾いた壁・ねじれた壁（角材の手前）',
      about: '角材の手前に、傾きが左から右へ変わる壁を作ります。荒取り・底の仕上げのあと、エンドミルを壁に沿って傾け、刃の横（側面）で壁を仕上げます（スワーフ）。傾き ＋ で奥へ倒れる（抜き勾配）。',
      fields: [
        { k: 'sx', label: '角材の幅 X', unit: 'mm', v: 100, min: 40, max: 150, dim: 'X' },
        { k: 'sy', label: '角材の奥行 Y', unit: 'mm', v: 80, min: 40, max: 150, dim: 'Y' },
        { k: 'sz', label: '角材の高さ Z', unit: 'mm', v: 40, min: 20, max: 80, dim: 'Z' },
        { k: 'h', label: '壁の深さ', unit: 'mm', v: 20, min: 5, max: 30, dim: 'h' },
        { k: 'y0', label: '壁の下の端（手前の面から）', unit: 'mm', v: 15, min: 5, max: 40, dim: 'e' },
        { k: 't1', label: '左端の傾き', unit: '°', v: 0, min: 0, max: 30, dim: 'θ1' },
        { k: 't2', label: '右端の傾き', unit: '°', v: 25, min: 0, max: 30, dim: 'θ2' },
      ],
      stock: (P) => ({ shape: 'box', x: P.sx, y: P.sy, z: P.sz, grip: 6 }),
      check: (P) => (P.h > P.sz - 10 ? '壁が深すぎます（口金に近い）' : P.y0 + P.h * Math.tan(Math.max(P.t1, P.t2) * D) > P.sy - 10 ? '壁の上の端が奥の面に近すぎます' : ''),
      th: (P) => (x) => (P.t1 + (P.t2 - P.t1) * clamp(x / P.sx, 0, 1)) * D,
      sdf: (P) => {
        const box = stockSdf({ shape: 'box', x: P.sx, y: P.sy, z: P.sz }), th = SHAPES.wall.th(P);
        return (p) => {
          const t = th(p.x), yw = P.y0 + (clamp(p.z, -P.h, 0) + P.h) * Math.tan(t);
          const wall = -(p.y - yw) * Math.cos(t), floor = p.z + P.h;
          return Math.max(box(p), Math.min(wall, floor));
        };
      },
      zmin: (P) => -P.h,
      // 壁の母線：x での下の点 B、上への向き u、空気側の法線 n
      ruling: (P) => (x) => {
        const t = SHAPES.wall.th(P)(x);
        return { B: V(x, P.y0, -P.h), u: V(0, Math.sin(t), Math.cos(t)), n: V(0, -Math.cos(t), Math.sin(t)) };
      },
      xRange: (P) => [0, P.sx],
      ops: () => [{ m: 'rough', M: { dir: 2 } }, { m: 'floor', M: { dir: 2 } }, { m: 'swarf' }],
    },
    pocket: {
      name: 'ポケット（角材の上面、角・丸）',
      about: '上面に、角に R の付いた四角いポケット（または丸いポケット）を掘ります。斜めに入りながら（ランピング）等高線で荒取りし、底と側面を仕上げます（3 軸）。',
      fields: [
        { k: 'sx', label: '角材の幅 X', unit: 'mm', v: 100, min: 40, max: 150, dim: 'X' },
        { k: 'sy', label: '角材の奥行 Y', unit: 'mm', v: 80, min: 40, max: 150, dim: 'Y' },
        { k: 'sz', label: '角材の高さ Z', unit: 'mm', v: 40, min: 20, max: 80, dim: 'Z' },
        { k: 'w', label: 'ポケットの幅（X）', unit: 'mm', v: 56, min: 12, max: 130, dim: 'a' },
        { k: 'l', label: 'ポケットの長さ（Y）', unit: 'mm', v: 40, min: 12, max: 130, dim: 'b' },
        { k: 'rc', label: '角の R（幅の半分で丸いポケット）', unit: 'mm', v: 8, min: 3, max: 65, dim: 'r' },
        { k: 'd', label: '深さ', unit: 'mm', v: 12, min: 2, max: 30, dim: 'd' },
      ],
      stock: (P) => ({ shape: 'box', x: P.sx, y: P.sy, z: P.sz, grip: 6 }),
      check: (P) => (P.w > P.sx - 10 || P.l > P.sy - 10 ? 'ポケットが素材からはみ出します' : P.rc > Math.min(P.w, P.l) / 2 ? '角の R は短い辺の半分以下にしてください' : P.d > P.sz - 10 ? 'ポケットが深すぎます' : ''),
      sdf: (P) => {
        const box = stockSdf({ shape: 'box', x: P.sx, y: P.sy, z: P.sz }), cx = P.sx / 2, cy = P.sy / 2;
        return (p) => {
          const r2 = sdRoundRect(p.x - cx, p.y - cy, P.w / 2, P.l / 2, P.rc), pk = Math.max(r2, -P.d - p.z);   // ポケットの中が −
          return Math.max(box(p), -pk);
        };
      },
      zmin: (P) => -P.d,
      contour: (P) => ({ cx: P.sx / 2, cy: P.sy / 2, hx: P.w / 2, hy: P.l / 2, rc: P.rc, depth: P.d }),
      ops: () => [{ m: 'rough' }, { m: 'floor' }, { m: 'contour' }],
    },
    holes: {
      name: '斜めの穴（角材の上面、座ぐり付き）',
      about: '上面の中心の線に、手前へ傾けた穴を並べます。穴ごとに傾斜面（G68.2）を決めてテーブルを割り出し（3+2）、エンドミルで座ぐり（ヘリカル）→ ドリル（G83）の順にあけます。',
      fields: [
        { k: 'sx', label: '角材の幅 X', unit: 'mm', v: 100, min: 40, max: 150, dim: 'X' },
        { k: 'sy', label: '角材の奥行 Y', unit: 'mm', v: 80, min: 40, max: 150, dim: 'Y' },
        { k: 'sz', label: '角材の高さ Z', unit: 'mm', v: 40, min: 20, max: 80, dim: 'Z' },
        { k: 'n', label: '穴の数', unit: '個', v: 3, min: 1, max: 6, dim: 'n' },
        { k: 'pit', label: '穴の間隔（X）', unit: 'mm', v: 25, min: 12, max: 60, dim: 'p' },
        { k: 'tilt', label: '傾き（手前へ）', unit: '°', v: 30, min: 0, max: 60, dim: 'θ' },
        { k: 'dh', label: '穴の径', unit: 'mm', v: 8, min: 3, max: 16, dim: 'φd' },
        { k: 'dep', label: '穴の深さ（座ぐりの底から）', unit: 'mm', v: 20, min: 3, max: 40, dim: 'L' },
        { k: 'dc', label: '座ぐりの径', unit: 'mm', v: 14, min: 6, max: 30, dim: 'φD' },
      ],
      stock: (P) => ({ shape: 'box', x: P.sx, y: P.sy, z: P.sz, grip: 6 }),
      check: (P) => {
        const t = P.tilt * D, tc = (P.dc / 2) * Math.tan(t) + 0.5, L = tc + P.dep;   // 穴の先までの長さ（上面の点から）
        if ((P.n - 1) * P.pit + P.dc > P.sx - 10) return '穴が素材からはみ出します（数か間隔を小さく）';
        if (P.dc < P.dh) return '座ぐりの径は穴の径以上にしてください';
        if (L * Math.cos(t) > P.sz - 6 - 2) return '穴が深すぎて、素材の底（つかみ代・口金）まで届きます';
        if (P.sy / 2 + L * Math.sin(t) + P.dh / 2 > P.sy - 1) return '穴が深すぎて、奥の面を抜けます（傾き・深さを小さく）';
        return '';
      },
      // 穴：上面の点 p0、穴の向き n（外向き）、座ぐりの深さ t（傾いた入口が平らになるまで）
      list: (P) => {
        const t = P.tilt * D, n = V(0, -Math.sin(t), Math.cos(t)), out = [];
        const tc = (P.dc / 2) * Math.tan(t) + 0.5;   // 座ぐり：入口の高い側まで平らにする深さ
        for (let i = 0; i < P.n; i++) {
          const x = P.sx / 2 + (i - (P.n - 1) / 2) * P.pit;
          out.push({ p0: V(x, P.sy / 2, 0), n, tc, dep: P.dep, dh: P.dh, dc: P.dc });
        }
        return out;
      },
      sdf: (P) => {
        const box = stockSdf({ shape: 'box', x: P.sx, y: P.sy, z: P.sz }), hs = SHAPES.holes.list(P);
        return (p) => {
          let d = box(p);
          for (const h of hs) {   // 座ぐり（円柱：p0 から −n へ tc＋上へ長く）と穴（円柱 ＋ 先 118°）
            const v = sub(p, h.p0), a = dot(v, h.n), rho = Math.sqrt(Math.max(0, dot(v, v) - a * a));
            const cb = Math.max(rho - h.dc / 2, -a - h.tc);
            const b = -a - h.tc;   // 座ぐりの底から下へ。ドリルの先（118°）の頂点が深さ dep
            const hl = Math.max(rho - h.dh / 2, (rho - (h.dep - b) * Math.tan(59 * D)) * Math.cos(59 * D), -b - 50);
            d = Math.max(d, -Math.min(cb, hl));
          }
          return d;
        };
      },
      zmin: (P) => -P.sz,
      ops: () => [{ m: 'spot' }, { m: 'drill' }],
    },
    helix: {
      name: 'らせん溝（丸棒の外周）',
      about: '丸棒の外周に、ねじのようならせん溝を彫ります。テーブルを A−90° に寝かせ、C を回し続けながら工具を棒の軸の方向へ送ります（巻き付け加工）。',
      fields: [
        { k: 'D', label: '丸棒の直径', unit: 'mm', v: 50, min: 20, max: 100, dim: 'D' },
        { k: 'L', label: '丸棒の長さ', unit: 'mm', v: 100, min: 50, max: 120, dim: 'L' },
        { k: 'dep', label: '溝の深さ', unit: 'mm', v: 2.5, min: 0.5, max: 6, dim: 't' },
        { k: 'lead', label: 'リード（1 周で進む量）', unit: 'mm', v: 15, min: 5, max: 60, dim: 'P' },
        { k: 'turns', label: '巻き数', unit: '周', v: 2.5, min: 0.5, max: 6, dim: 'n' },
        { k: 'zs', label: '始まり（上面から）', unit: 'mm', v: 8, min: 3, max: 40, dim: 's' },
      ],
      stock: (P) => ({ shape: 'round', x: P.D, z: P.L, grip: 12 }),
      check: (P) => (P.zs + P.lead * P.turns + 6 > P.L - 12 - 3 ? '溝の下の端がチャックの爪に近すぎます' : 62 + P.L - (P.zs + P.lead * P.turns + 6) < 105 ? '溝の下の端がテーブルに近く、寝かせたとき主軸端が当たるおそれ（巻き数かリードを小さく）' : ''),
      // 溝はボールエンドミルの半径 rg の管（中心は軸から R − dep + rg）
      groove: (P, rg) => ({ R: P.D / 2, rc: P.D / 2 - P.dep + rg, rg, zs: P.zs, lead: P.lead, turns: P.turns }),
      sdf: (P, ctx) => {
        const rg = (ctx && ctx.grooveR) || 3, g = SHAPES.helix.groove(P, rg), cyl = stockSdf({ shape: 'round', x: P.D, z: P.L });
        const tot = g.turns * Math.PI * 2;
        const hp = (t) => V(g.rc * Math.cos(t), g.rc * Math.sin(t), -g.zs - (g.lead * t) / (Math.PI * 2));
        return (p) => {
          // らせんまでの距離：角度から近い周の t を選び、数回だけ詰める
          const a = Math.atan2(p.y, p.x), zt = (-p.z - g.zs) / g.lead * Math.PI * 2;
          let best = 1e9;
          for (let k = -1; k <= 1; k++) {
            let t = a + Math.round((zt - a) / (Math.PI * 2) + k) * Math.PI * 2;
            t = clamp(t, 0, tot);
            for (let it = 0; it < 3; it++) {   // 1 次元の詰め（接線方向の成分を 0 に）
              const q = hp(t), tg = V(-g.rc * Math.sin(t), g.rc * Math.cos(t), -g.lead / (Math.PI * 2));
              t = clamp(t + dot(sub(p, q), tg) / dot(tg, tg), 0, tot);
            }
            best = Math.min(best, len(sub(p, hp(t))));
          }
          return Math.max(cyl(p), -(best - g.rg));
        };
      },
      zmin: (P) => -(P.zs + P.lead * P.turns + 6),
      ops: () => [{ m: 'wrap' }],
    },
  };

  // ================= 加工方法 =================
  const TOOLF = (k, label, v, min, max, unit) => ({ k, label, v, min, max, unit });
  const METHODS = {
    rough: {
      name: '荒取り（等高線・3 軸）', kind: '3ax',
      about: '一定の深さずつ下げながら、ジグザグに削って形の外側の材料を取ります。材料の中から始めるときは斜めに入ります（ランピング）。形のまわりに取り代を残します。',
      fields: [TOOLF('T', '工具（フラットエンドミル）', 1, 1, 99, 'T'), TOOLF('S', '主軸回転数', 3000, 100, 12000, 'min⁻¹'), TOOLF('F', '送り', 1200, 10, 5000, 'mm/min'),
        TOOLF('ap', '1 段の深さ（切込み）', 4, 0.5, 10, 'mm'), TOOLF('ae', 'ピッチ（工具径の %）', 60, 20, 90, '%'), TOOLF('aS', '取り代（横）', 0.5, 0, 3, 'mm'), TOOLF('aB', '取り代（底）', 0.5, 0, 3, 'mm'), TOOLF('ramp', '斜めに入る角度', 6, 2, 30, '°'), TOOLF('dir', '走る向き', 1, 1, 2, '')],
    },
    floor: {
      name: '底の仕上げ（3 軸）', kind: '3ax',
      about: '荒取りで残した底の取り代を、いちばん下の 1 段だけジグザグに削って仕上げます。壁ぎわまで削ります（工具の角が壁に当たらない所まで）。往復の向きは壁と直角にします（壁と平行だと、いちばん壁寄りの線と壁の間が残ることがある）。',
      fields: [TOOLF('T', '工具（フラットエンドミル）', 1, 1, 99, 'T'), TOOLF('S', '主軸回転数', 3500, 100, 12000, 'min⁻¹'), TOOLF('F', '送り', 600, 10, 5000, 'mm/min'),
        TOOLF('ae', 'ピッチ（工具径の %）', 50, 20, 90, '%'), TOOLF('aS', '取り代（横）', 0, 0, 3, 'mm'), TOOLF('dir', '走る向き', 1, 1, 2, '')],
    },
    contour: {
      name: '側面の仕上げ（輪郭・3 軸）', kind: '3ax',
      about: 'ポケットの側面に沿って一周し、取り代を削って仕上げます（下向き削り：反時計回り）。深いときは何段かに分けます。',
      fields: [TOOLF('T', '工具（フラットエンドミル）', 1, 1, 99, 'T'), TOOLF('S', '主軸回転数', 3500, 100, 12000, 'min⁻¹'), TOOLF('F', '送り', 500, 10, 5000, 'mm/min'), TOOLF('ap', '1 段の深さ', 6, 1, 30, 'mm')],
    },
    spot: {
      name: '座ぐり（3+2・ヘリカル）', kind: '32',
      about: '穴ごとに傾斜面（G68.2）を決め、G53.1 でテーブルを穴の向きに割り出してから、エンドミルでらせん状に下りて、傾いた入口を平らにします。',
      fields: [TOOLF('T', '工具（フラットエンドミル）', 1, 1, 99, 'T'), TOOLF('S', '主軸回転数', 3000, 100, 12000, 'min⁻¹'), TOOLF('F', '送り', 300, 10, 5000, 'mm/min'), TOOLF('pz', '1 周で下りる量', 1, 0.2, 5, 'mm')],
    },
    drill: {
      name: '穴あけ（3+2・G83）', kind: '32',
      about: '穴ごとに割り出して、ドリルで深穴サイクル（G83：Q ずつ下りては戻る）であけます。',
      fields: [TOOLF('T', '工具（ドリル）', 3, 1, 99, 'T'), TOOLF('S', '主軸回転数', 1200, 100, 12000, 'min⁻¹'), TOOLF('F', '送り', 120, 10, 2000, 'mm/min'), TOOLF('Q', '1 回の切込み Q', 5, 0.5, 20, 'mm')],
    },
    swarf: {
      name: '側面で削る（同時 5 軸・スワーフ）', kind: '5ax',
      about: 'エンドミルを壁の母線に沿って傾け、刃の横（側面）で壁を一気に仕上げます。壁の傾きに合わせて A が連続して変わります。',
      fields: [TOOLF('T', '工具（フラットエンドミル）', 1, 1, 99, 'T'), TOOLF('S', '主軸回転数', 3000, 100, 12000, 'min⁻¹'), TOOLF('F', '送り（刃先）', 500, 10, 5000, 'mm/min'), TOOLF('np', '回数（取り代を何回で）', 2, 1, 4, '回')],
    },
    surface: {
      name: '面に沿って（同時 5 軸・ボール）', kind: '5ax',
      about: 'ボールエンドミルの向きを面の法線に合わせ、そこから「起こす角度」だけ上へ起こしたまま、C を回し続けてらせん状に上から下へ仕上げます。',
      fields: [TOOLF('T', '工具（ボールエンドミル）', 2, 1, 99, 'T'), TOOLF('S', '主軸回転数', 6000, 100, 12000, 'min⁻¹'), TOOLF('F', '送り（刃先）', 1200, 10, 5000, 'mm/min'),
        TOOLF('pick', 'ピッチ（面に沿って 1 周ごと）', 1.2, 0.2, 5, 'mm'), TOOLF('lean', '起こす角度', 15, 0, 45, '°')],
    },
    wrap: {
      name: '巻き付け（同時 5 軸・らせん）', kind: '5ax',
      about: 'テーブルを A−90° に寝かせ、工具を棒の外から軸へ向けたまま、C を回し続けて溝をらせんに彫ります。深いときは何回かに分けます。',
      fields: [TOOLF('T', '工具（ボールエンドミル）', 2, 1, 99, 'T'), TOOLF('S', '主軸回転数', 6000, 100, 12000, 'min⁻¹'), TOOLF('F', '送り（刃先）', 400, 10, 5000, 'mm/min'), TOOLF('ap', '1 回の深さ', 1.5, 0.3, 6, 'mm')],
    },
  };
  // 形ごとに使える加工方法（追加のメニュー用）
  const ALLOWED = { dome: ['rough', 'floor', 'surface'], wall: ['rough', 'floor', 'swarf'], pocket: ['rough', 'floor', 'contour'], holes: ['spot', 'drill'], helix: ['wrap'] };

  function defaults(fields) { const o = {}; for (const f of fields) o[f.k] = f.v; return o; }

  // ================= 経路を作る =================
  /**
   * 3 軸の等高線荒取り（rough）と底の仕上げ（floor）。
   * 工具の中心（刃先）を格子で調べ、「形に食い込まない」かつ「素材にかかる」所をジグザグにつなぐ。
   * 食い込まないかは、工具の軸の上の点（刃先から r 上）で形までの距離が r＋取り代 以上か、で見る（底は段の高さで決める）
   */
  function genRough(ctx, M, onlyFloor) {
    if ((M.dir || 1) === 2) {   // Y 方向に走る：x と y を入れ替えて計算し、点を戻す
      const sw = (p) => V(p.y, p.x, p.z), st0 = ctx.st;
      const c2 = { ...ctx, st: st0.shape === 'round' ? st0 : { ...st0, x: st0.y, y: st0.x }, part: (p) => ctx.part(sw(p)) };
      const r = genRough(c2, { ...M, dir: 1 }, onlyFloor);
      for (const q of r.path) q.p = sw(q.p);
      return r;
    }
    const { P, shape, st, part, tool } = ctx;
    const r = tool.dia / 2, aS = M.aS, aB = onlyFloor ? 0 : M.aB, ae = Math.max(0.3, (tool.dia * M.ae) / 100);
    const stk = stockSdf(st), zmin = shape.zmin(P);
    const top = 0, safe = 2;
    const bb = st.shape === 'round' ? [-st.x / 2 - r - 2, st.x / 2 + r + 2, -st.x / 2 - r - 2, st.x / 2 + r + 2] : [-r - 2, st.x + r + 2, -r - 2, st.y + r + 2];
    const levels = [];
    if (onlyFloor) levels.push(zmin + aB);
    else { for (let z = top - M.ap; z > zmin + aB + 1e-6; z -= M.ap) levels.push(z); levels.push(zmin + aB); }
    const lift = Math.max(0, aS - aB);
    const aMin = Math.min(aS, aB);
    const ok = (x, y, z) => {
      // 軸の上（刃先から r 上より上）：横の壁・上の張り出しまで r＋取り代
      for (let h = z + r + lift; h <= top + r + 0.5; h += Math.min(2, Math.max(0.5, M.ap || 2))) if (part(V(x, y, h)) < r + aS - 1e-6) return false;
      // 底の円の周り（刃の角）：奥へ倒れた壁などに角が先に当たらないか
      if (part(V(x, y, z + 0.05)) < aMin - 1e-6) return false;
      for (let k = 0; k < 16; k++) { const t = (k / 16) * Math.PI * 2; if (part(V(x + r * Math.cos(t), y + r * Math.sin(t), z + 0.05)) < aMin - 1e-6) return false; }
      return true;
    };
    const useful = (x, y, z) => stk(V(x, y, z + 0.01)) < r - 0.05 && part(V(x, y, z + 0.2)) > 0.1;   // 少し上で見る（底の面の上は削る所）
    const path = [], warns = [];
    const dx = 0.5;
    let cur = null;   // 今の位置（null = 安全な高さ）
    const goSafe = () => { if (cur && cur.z < safe) { path.push({ p: V(cur.x, cur.y, safe), u: Z, rapid: true }); cur = V(cur.x, cur.y, safe); } };
    let zPrev = top;
    for (const z of levels) {
      const ys = []; for (let y = bb[2]; y <= bb[3] + 1e-9; y += ae) ys.push(y);
      let flip = false;
      for (const y of ys) {
        // この線で削れる区間：食い込まない所が続く範囲のうち、素材にかかる所（空気が 3r 以上続いたら区切る）
        const xsArr = []; for (let x = bb[0]; x <= bb[1] + 1e-9; x += dx) xsArr.push(x);
        const G = xsArr.map((x) => ok(x, y, z)), U = xsArr.map((x, k) => G[k] && useful(x, y, z));
        const iv = [];
        let k = 0;
        while (k < xsArr.length) {
          if (!U[k]) { k++; continue; }
          let a = k, b = k, gap = 0;
          for (let m = k + 1; m < xsArr.length && G[m]; m++) {
            if (U[m]) { b = m; gap = 0; } else if (++gap * dx > 3 * r) break;
          }
          // 区間の端は工具が素材から少し出るまで伸ばす（削り残しを作らない）
          while (a > 0 && G[a - 1] && (xsArr[k] - xsArr[a - 1]) <= r) a--;
          const lastU = b; while (b < xsArr.length - 1 && G[b + 1] && (xsArr[b + 1] - xsArr[lastU]) <= r) b++;
          iv.push([xsArr[a], xsArr[b]]);
          k = b + 1;
        }
        if (!iv.length) continue;
        const list = flip ? iv.map(([a, b]) => [b, a]).reverse() : iv;
        flip = !flip;
        for (const [xa, xb] of list) {
          const A = V(xa, y, z), B = V(xb, y, z);
          // つなぐ：前の位置から同じ高さで真っすぐ行けて、間が全部削ってよい所なら G1、ダメなら上がって移る
          let linked = false;
          if (cur && Math.abs(cur.z - z) < 1e-9) {
            const n = Math.max(1, Math.ceil(len(sub(A, cur)) / dx)); linked = true;
            for (let k = 1; k < n; k++) { const q = add(cur, sub(A, cur), k / n); if (!ok(q.x, q.y, z)) { linked = false; break; } }
            if (linked && len(sub(A, cur)) > 4 * ae + 2 * r) linked = false;
          }
          if (linked) path.push({ p: A, u: Z });
          else {
            goSafe();
            const inAir = stk(V(xa, y, z)) > r + 0.5 && stk(V(xa, y, Math.min(zPrev, z + (M.ap || 0)))) > r + 0.5;
            if (inAir) {
              path.push({ p: V(xa, y, safe), u: Z, rapid: true });
              path.push({ p: V(xa, y, z + 1), u: Z, rapid: true });
              path.push({ p: A, u: Z, plunge: true });
            } else if (onlyFloor) {   // 底の仕上げ：荒取りで空いた所へ、上から送りで下りる（早送りで壁をかすらない）
              path.push({ p: V(xa, y, safe), u: Z, rapid: true });
              path.push({ p: A, u: Z, plunge: true });
            } else {
              // ランピング：区間の上を行ったり来たりしながら、前の段の高さから斜めに下りる
              // 行ったり来たりは削ってよい区間の中だけ（短い区間は傾きが急になる。0.5mm より短ければ送りで真下へ）
              const zs = Math.min(top, zPrev) + 0.5, Lr = (zs - z) / Math.tan(M.ramp * D), span = Math.abs(xb - xa);
              if (span < 0.5) { path.push({ p: V(xa, y, safe), u: Z, rapid: true }, { p: V(xa, y, zs), u: Z, rapid: true }, { p: A, u: Z, plunge: true }); path.push({ p: B, u: Z }); cur = B; continue; }
              path.push({ p: V(xa, y, safe), u: Z, rapid: true });
              path.push({ p: V(xa, y, zs), u: Z, rapid: true });
              let done = 0, dir = Math.sign(xb - xa) || 1, x = xa;
              while (done < Lr - 1e-6) {
                const step = Math.min(span, Lr - done); const xn = x + dir * step;
                done += step; path.push({ p: V(xn, y, zs - (zs - z) * (done / Lr)), u: Z, ramp: true });
                x = xn; dir = -dir;
              }
              if (Math.abs(x - xa) > 1e-6) path.push({ p: A, u: Z });
            }
          }
          path.push({ p: B, u: Z });
          cur = B;
        }
      }
      zPrev = z;
    }
    goSafe();
    if (!path.length) warns.push('削る所がありません（取り代や工具が大きすぎるかも）');
    return { path, warns };
  }

  /** 側面の輪郭仕上げ（ポケット）：取り代 0 で一周（反時計回り）。角は円弧（G3）で */
  function genContour(ctx, M) {
    const { P, shape, tool } = ctx, c = shape.contour(P), r = tool.dia / 2, path = [], warns = [];
    const hx = c.hx - r, hy = c.hy - r, rc = c.rc - r;
    if (hx < 0.05 || hy < 0.05) return { path: [], warns: [], err: `工具（φ${tool.dia}）がポケット（${(c.hx * 2).toFixed(1)}×${(c.hy * 2).toFixed(1)}）より太くて、側面を仕上げられません` };
    if (rc < -1e-9) warns.push(`角の R（${c.rc}）が工具の半径（${r}）より小さく、角が削り残ります`);
    const R = Math.max(0, rc), safe = 2;
    const levels = []; for (let z = -M.ap; z > -c.depth + 1e-6; z -= M.ap) levels.push(z); levels.push(-c.depth);
    // 一周の点列（中心まわり、右の辺の真ん中から反時計回り）。円弧は arc: { c, cw:false } で NC に
    const loop = () => {
      const pts = [], cx = c.cx, cy = c.cy;
      const corners = [[hx - R, hy - R, 0], [-(hx - R), hy - R, 90], [-(hx - R), -(hy - R), 180], [hx - R, -(hy - R), 270]];
      pts.push({ x: cx + hx, y: cy });
      for (const [ox, oy, a0] of corners) {
        const sx = cx + ox + R * Math.cos(a0 * D), sy = cy + oy + R * Math.sin(a0 * D);
        pts.push({ x: sx, y: sy });
        if (R > 1e-6) pts.push({ x: cx + ox + R * Math.cos((a0 + 90) * D), y: cy + oy + R * Math.sin((a0 + 90) * D), arc: { cx: cx + ox, cy: cy + oy } });
      }
      pts.push({ x: cx + hx, y: cy });
      return pts;
    };
    const L = loop();
    path.push({ p: V(c.cx, c.cy, safe), u: Z, rapid: true });
    for (const z of levels) {
      path.push({ p: V(c.cx, c.cy, z), u: Z, plunge: true });   // 真ん中（荒取りで空いている）へ下りる
      for (const q of L) path.push({ p: V(q.x, q.y, z), u: Z, arc: q.arc ? { c: V(q.arc.cx, q.arc.cy, z), cw: false } : null });
      path.push({ p: V(c.cx, c.cy, z), u: Z });
    }
    path.push({ p: V(c.cx, c.cy, safe), u: Z, rapid: true });
    return { path, warns };
  }

  /** 3+2 の座ぐり・穴あけ：穴ごとの割り出し（G68.2 のオイラー角）と、傾斜面の座標での動き */
  const eulerOf = (n) => ({ I: Math.atan2(n.x, -n.y) / D, J: Math.acos(clamp(n.z, -1, 1)) / D, K: 0 });
  function gen32(ctx, M, kind) {
    const { P, shape, tool } = ctx, hs = shape.list(P), r = tool.dia / 2, out = [], warns = [], prev = [];
    for (const h of hs) {
      const e = eulerOf(h.n), Mx = global.Kin.euler(e.I, e.J, e.K);
      const toW = (q) => add(h.p0, global.Kin.mv(Mx, q));   // 傾斜面の座標 → G54
      const pv = [];
      if (kind === 'spot') {
        const rb = h.dc / 2 - r;
        if (rb < -1e-6) warns.push(`座ぐりの径（φ${h.dc}）が工具（φ${tool.dia}）より小さい`);
        const R0 = Math.max(rb, 0.01), zb = -h.tc;
        // 傾斜面の座標では、元の上面は工具の円の上で最大 (座ぐり径/2)·tanθ だけ高い → そこより上から下りる
        const z0 = (h.dc / 2) * Math.tan(Math.acos(clamp(h.n.z, -1, 1))) + 0.5, turns = Math.max(1, Math.ceil((z0 - zb) / M.pz));
        // 内側の円：工具の径が足りないときは、半径を 1.5r ずつ小さくした円も、同じようにらせんで下りる（真ん中を残さない）
        const rings = [R0]; for (let q = R0 - 1.5 * r; q > r * 0.9; q -= 1.5 * r) rings.push(q); if (R0 > r) rings.push(Math.min(r * 0.9, R0));
        for (const q of rings) {
          pv.push({ q: V(q, 0, z0 + 3), rapid: true }, { q: V(q, 0, z0) });
          for (let k = 1; k <= turns; k++) for (let j = 1; j <= 24; j++) { const t = (j / 24) * Math.PI * 2; pv.push({ q: V(q * Math.cos(t), q * Math.sin(t), z0 + (zb - z0) * ((k - 1 + j / 24) / turns)) }); }
          for (let j = 1; j <= 24; j++) { const t = (j / 24) * Math.PI * 2; pv.push({ q: V(q * Math.cos(t), q * Math.sin(t), zb) }); }
        }
        pv.push({ q: V(0, 0, zb) }, { q: V(0, 0, 30), rapid: true });
        out.push({ hole: h, e, R0, zb, z0, turns, rings, pts: pv.map((o) => ({ p: toW(o.q), u: h.n, rapid: o.rapid })) });
      } else {
        if (Math.abs(tool.dia - h.dh) > 0.05) warns.push(`ドリルの径（φ${tool.dia}）が穴の径（φ${h.dh}）と違います（工具表に合うドリルを足して選んでください）`);
        const zb = -h.tc - h.dep, Rz = (tool.dia / 2) * Math.tan(Math.acos(clamp(h.n.z, -1, 1))) + 3;   // R 点：ドリルの円の上の元の上面より 3 上
        pv.push({ q: V(0, 0, 30), rapid: true }, { q: V(0, 0, Rz), rapid: true }, { q: V(0, 0, zb) }, { q: V(0, 0, 30), rapid: true });
        out.push({ hole: h, e, zb, R: Rz, pts: pv.map((o) => ({ p: toW(o.q), u: h.n, rapid: o.rapid })) });
      }
      void prev;
    }
    const path = []; for (const o of out) path.push(...o.pts);
    return { path, holes: out, warns: [...new Set(warns)] };
  }

  /** スワーフ：壁の母線に沿って工具を傾け、側面で削る（取り代を np 回で） */
  function genSwarf(ctx, M) {
    const { P, shape, tool } = ctx, r = tool.dia / 2, rule = shape.ruling(P), [x0, x1] = shape.xRange(P), path = [];
    const xs = x0 - r - 4, xe = x1 + r + 4, nx = Math.ceil((xe - xs) / 2);
    const tip = (x, d) => { const g = rule(x); return { p: add(add(g.B, g.n, r), V(0, -d, 0)), u: g.u }; };
    // ねじれが強いと、刃の側面が母線の両隣で壁に少し食い込む（見積もり (h·sec²θ·dθ/dx)²·r/2）
    const warns = [];
    for (let x = x0; x < x1; x += 2) { const t0 = Math.atan(rule(x).u.y / rule(x).u.z), t1 = Math.atan(rule(x + 2).u.y / rule(x + 2).u.z), sec2 = 1 / Math.cos(t0) ** 2, e = ((P.h || 0) * sec2 * Math.abs(t1 - t0) / 2) ** 2 * r / 2; if (e > 0.1) { warns.push(`壁のねじれが強く、工具の側面が壁に約 ${e.toFixed(2)}mm 食い込みます（傾きの差を小さく、幅を広く、工具を細く）`); break; } }
    const ds = []; for (let k = M.np - 1; k >= 0; k--) ds.push(k * 0.4);
    ds.forEach((d, j) => {
      const fw = j % 2 === 0, first = tip(fw ? xs : xe, d);
      path.push({ p: add(first.p, first.u, 30), u: first.u, rapid: true });
      path.push({ p: add(first.p, first.u, 3), u: first.u, rapid: true });
      path.push(first);
      for (let i = 1; i <= nx; i++) { const x = fw ? xs + ((xe - xs) * i) / nx : xe - ((xe - xs) * i) / nx; path.push(tip(x, d)); }
      const last = path[path.length - 1];
      path.push({ p: add(last.p, last.u, 30), u: last.u, rapid: true });
    });
    return { path, warns };
  }

  /** 面に沿って：球の面をらせん状に（ボール、法線から起こす角度） */
  function genSurface(ctx, M) {
    const { P, shape, tool } = ctx, r = tool.dia / 2, s = shape.sphere(P), path = [];
    const lean = M.lean * D, dphi = M.pick / s.R;
    const pt = (phi, psi) => {
      const n = V(Math.sin(phi) * Math.cos(psi), Math.sin(phi) * Math.sin(psi), Math.cos(phi));
      const surf = add(s.c, n, s.R), pu = Math.max(0, phi - lean);
      const u = V(Math.sin(pu) * Math.cos(psi), Math.sin(pu) * Math.sin(psi), Math.cos(pu));
      return { p: add(add(surf, n, r), u, -r), u };
    };
    // 球の下に肩（平らな面）があるとき：ボールの中心の高さ − r が肩より上の所まで（肩には触れない）
    const shoulder = s.R < P.D / 2 - 0.5, phiE = shoulder ? Math.acos(r / (s.R + r)) : 90 * D;
    const phi0 = Math.min(dphi, 3 * D), step = 4 * D, tot = ((phiE - phi0) / dphi) * Math.PI * 2;
    const s0 = pt(phi0, 0);
    const warns = shoulder ? [`ドームの下の肩の角（半径 ${s.R} の所）は、ボールの半径ぶん削り残ります（肩の面に触れないように止めるため）`] : [];
    path.push({ p: add(s0.p, s0.u, 30), u: s0.u, rapid: true }, { p: add(s0.p, s0.u, 3), u: s0.u, rapid: true });
    for (let psi = 0; psi <= tot + 1e-9; psi += step) path.push(pt(phi0 + (dphi * psi) / (Math.PI * 2), psi));
    const e = pt(phiE, tot); path.push(e, { p: add(e.p, e.u, 30), u: e.u, rapid: true });
    return { path, warns };
  }

  /** 巻き付け：らせん溝（工具は外から軸へ、深さを ap ずつ） */
  function genWrap(ctx, M) {
    const { P, shape, tool } = ctx, r = tool.dia / 2, g = shape.groove(P, r), path = [];
    const tot = g.turns * Math.PI * 2, step = 5 * D;
    const depths = []; for (let d = M.ap; d < P.dep - 1e-6; d += M.ap) depths.push(d); depths.push(P.dep);
    const pt = (psi, rr) => { const e = V(Math.cos(psi), Math.sin(psi), 0); return { p: V(rr * e.x, rr * e.y, -g.zs - (g.lead * psi) / (Math.PI * 2)), u: e }; };
    depths.forEach((d, j) => {
      const fw = j % 2 === 0, rr = g.R - d, p0 = fw ? 0 : tot;
      path.push({ ...pt(p0, g.R + 30), rapid: true }, { ...pt(p0, g.R + 3), rapid: true }, pt(p0, rr));
      for (let k = 1; ; k++) { const ps = fw ? k * step : tot - k * step; if (fw ? ps >= tot - 1e-9 : ps <= 1e-9) break; path.push(pt(ps, rr)); }
      path.push(pt(fw ? tot : 0, rr), { ...pt(fw ? tot : 0, g.R + 30), rapid: true });
    });
    return { path, warns: [] };
  }

  const GEN = { rough: (c, M) => genRough(c, M, false), floor: (c, M) => genRough(c, M, true), contour: genContour, spot: (c, M) => gen32(c, M, 'spot'), drill: (c, M) => gen32(c, M, 'drill'), swarf: genSwarf, surface: genSurface, wrap: genWrap };

  /**
   * 計算：job = { shape: キー, P: 形の値, ops: [{ m: 加工方法, M: 値 }] }、env = { tool(T), aLim }
   * 戻り値：{ stock, part(sdf), ops: [{ ..., path, warns, time, len, err }], warns }
   */
  /** 入力の値を欄の範囲に収める（0 や負・空で計算が止まらないように）。足りない欄は既定 */
  function sane(fields, o) {
    const r = {};
    for (const f of fields) { const v = +o[f.k]; r[f.k] = Number.isFinite(v) ? clamp(v, f.min, f.max) : f.v; }
    return r;
  }
  function sanitize(job) {
    const shape = SHAPES[job && job.shape] ? job.shape : 'dome';
    return { shape, P: sane(SHAPES[shape].fields, (job && job.P) || {}), ops: ((job && job.ops) || []).filter((o) => o && METHODS[o.m]).map((o) => ({ m: o.m, M: sane(METHODS[o.m].fields, o.M || {}) })) };
  }
  function compute(job0, env) {
    const job = sanitize(job0), shape = SHAPES[job.shape], P = job.P, st = shape.stock(P), warns = [];
    const chk = shape.check ? shape.check(P) : '';
    if (chk) warns.push(chk);
    if (job.shape === 'dome' && P.Rs < P.D / 2 - 0.5 && !job.ops.some((o) => o.m === 'floor')) warns.push('ドームの下の肩（平らな面）は荒取りの取り代が残ります（工程に［底の仕上げ］を足すと仕上がります）');
    const res = { stock: st, ops: [], warns };
    for (const op of job.ops) {
      const meth = METHODS[op.m], M = op.M, tool = env.tool(M.T);
      const o = { m: op.m, name: meth.name, kind: meth.kind, M, tool, path: [], warns: [] };
      if (!tool) { o.err = `T${M.T} が工具表にありません`; res.ops.push(o); continue; }
      const part = shape.sdf(P, { grooveR: tool.dia / 2 });
      const ctx = { P, shape, st, part, tool, env };
      try { Object.assign(o, GEN[op.m](ctx, M)); } catch (e) { o.err = String(e.message || e); }
      // 時間の目安と長さ
      let t = 0, L = 0, prev = null;
      for (const q of o.path) {
        if (prev) { const d = len(sub(q.p, prev)); if (q.rapid) t += d / (36000 / 60); else { t += d / (M.F / 60); L += d; } }
        prev = q.p;
      }
      o.time = t; o.len = L;
      res.ops.push(o);
    }
    res.part = shape.sdf(P, { grooveR: (() => { const w = job.ops.find((x) => x.m === 'wrap'); const tl = w && env.tool(w.M.T); return tl ? tl.dia / 2 : 3; })() });
    return res;
  }

  // ================= NC にする（ポスト） =================
  function post(job0, res, env) {
    const job = sanitize(job0);
    const shape = SHAPES[job.shape], st = res.stock, L = [], warns = [];
    const oNo = env.o || 7001;
    L.push('%', `O${oNo} (CAM ${job.shape.toUpperCase()})`);
    L.push(`(CAM の出力：${shape.name})`);
    L.push(st.shape === 'round' ? `(素材 丸棒 φ${st.x}x${st.z} / G54 = 上面の中心)` : `(素材 角材 ${st.x}x${st.y}x${st.z} / G54 = 左手前の上面)`);
    res.ops.forEach((o, i) => L.push(`(工程 ${i + 1}: ${o.name} / T${o.M.T} φ${o.tool ? o.tool.dia : '?'})`));
    L.push('G21 G17 G40 G49 G80 G90 G69', 'G91 G28 Z0.', 'G90 G0 A0 C0');
    let aMin = 0, aMax = 0, cMin = 0, cMax = 0, curT = 0;
    const xyz = (p) => `X${f3(p.x)} Y${f3(p.y)} Z${f3(p.z)}`;
    res.ops.forEach((o, i) => {
      if (o.err || !o.path.length) { warns.push(`工程 ${i + 1}: ${o.err || '経路がありません'}`); return; }
      const M = o.M;
      L.push(`(--- 工程 ${i + 1}: ${o.name} ---)`);
      if (curT !== M.T) { L.push(`T${M.T} M6`); curT = M.T; }
      L.push(`S${Math.round(M.S)} M3`, 'G54 G90');
      if (o.kind === '3ax') {
        const p0 = o.path[0].p;
        L.push('G0 A0 C0', `G0 X${f3(p0.x)} Y${f3(p0.y)}`, `G43 H${M.T} Z30.`, 'M8');
        let mode = '', lastF = -1, lastP = o.path[0].p;
        for (const q of o.path) {
          if (q.rapid) { L.push(`G0 ${xyz(q.p)}`); mode = 'G0'; lastP = q.p; continue; }
          const F = q.plunge || q.ramp ? Math.round(M.F * 0.4) : Math.round(M.F);
          if (q.arc) {
            L.push(`G3 ${xyz(q.p)} I${f3(q.arc.c.x - lastP.x)} J${f3(q.arc.c.y - lastP.y)}${F !== lastF ? ' F' + F : ''}`); mode = 'G3'; lastF = F;
          } else { L.push(`${mode === 'G1' ? '' : 'G1 '}${xyz(q.p)}${F !== lastF ? ' F' + F : ''}`); mode = 'G1'; lastF = F; }
          lastP = q.p;
        }
        L.push('G0 Z30.', 'M9', 'G91 G28 Z0.', 'G90');
      } else if (o.kind === '32') {
        for (const h of o.holes) {
          const e = h.e;
          L.push(`G68.2 X${f3(h.hole.p0.x)} Y${f3(h.hole.p0.y)} Z${f3(h.hole.p0.z)} I${f3(e.I)} J${f3(e.J)} K0`, 'G53.1', 'G0 X0 Y0', `G43 H${M.T} Z30.`, 'M8');
          if (o.m === 'spot') {
            const dz = (h.zb - h.z0) / h.turns;
            h.rings.forEach((q, ri) => {
              L.push(`G0 X${f3(q)} Y0 Z${f3(h.z0 + 3)}`, `G1 Z${f3(h.z0)} F${Math.round(M.F)}`);
              for (let k = 1; k <= h.turns; k++) L.push(`G3 X${f3(q)} Y0 Z${f3(h.z0 + dz * k)} I${f3(-q)} J0`);
              L.push(`G3 X${f3(q)} Y0 I${f3(-q)} J0`);
              if (ri < h.rings.length - 1) L.push(`G0 Z${f3(h.z0 + 3)}`);
            });
            L.push('G1 X0 Y0', 'G0 Z30.');
          } else {
            L.push(`G99 G83 X0 Y0 Z${f3(h.zb)} R${f3(h.R)} Q${f3(M.Q)} F${Math.round(M.F)}`, 'G80', 'G0 Z30.');
          }
          L.push('M9', 'G69', 'G91 G28 Z0.', 'G90');
          const ac = global.Kin.solveAxis(h.hole.n, { a: 0, c: 0 }, env.aLim);
          if (!ac.err) { aMin = Math.min(aMin, ac.a); aMax = Math.max(aMax, ac.a); cMin = Math.min(cMin, ac.c); cMax = Math.max(cMax, ac.c); }
        }
      } else {
        const sol = global.CAM.solvePath(o.path, env.aLim);
        if (!sol) { warns.push(`工程 ${i + 1}: A 軸の範囲に収まる工具の向きがありません`); return; }
        const s0 = sol[0];
        L.push(`G0 A${f3(s0.a)} C${f3(s0.c)}`, `G43.4 H${M.T}`, `G0 ${xyz(s0.p)}`, 'M8');
        let fed = false;
        for (let k = 1; k < sol.length; k++) {
          const q = sol[k];
          aMin = Math.min(aMin, q.a); aMax = Math.max(aMax, q.a); cMin = Math.min(cMin, q.c); cMax = Math.max(cMax, q.c);
          if (q.rapid) { L.push(`G0 ${xyz(q.p)} A${f3(q.a)} C${f3(q.c)}`); fed = false; continue; }
          L.push(`${fed ? '' : 'G1 '}${xyz(q.p)} A${f3(q.a)} C${f3(q.c)}${fed ? '' : ' F' + Math.round(M.F)}`); fed = true;
        }
        L.push('M9', 'G49', 'G91 G28 Z0.', 'G90 G0 A0 C0');
      }
    });
    L.push('M5', 'G91 G28 Z0.', 'G90 G0 A0 C0', 'M30', '%');
    return { text: L.join('\n'), lines: L.length, aMin, aMax, cMin, cMax, warns };
  }

  /** 型の既定の工程（工具は工具表から合うものを探す） */
  const WANT = { rough: ['flat', 10], floor: ['flat', 10], contour: ['flat', 10], spot: ['flat', 10], drill: ['drill', 8], swarf: ['flat', 10], surface: ['ball', 6], wrap: ['ball', 6] };
  /** 1 つの工程の既定（型の値に合う工具を工具表から選ぶ） */
  function defaultOp(m, key, P, tools) {
    const M = defaults(METHODS[m].fields), w = WANT[m], dia = m === 'drill' && P.dh ? P.dh : w[1];
    const c = tools.filter((t) => t.type === w[0]).sort((a, b) => Math.abs(a.dia - dia) - Math.abs(b.dia - dia));
    if (c.length) M.T = c[0].t;
    const so = SHAPES[key].ops(P).find((o) => o.m === m);
    if (so && so.M) Object.assign(M, so.M);
    if (key === 'wall' && (m === 'rough' || m === 'floor')) M.dir = 2;
    return { m, M };
  }
  function defaultJob(key, tools, Pover) {
    const sh = SHAPES[key], P = Object.assign(defaults(sh.fields), Pover || {});
    const pick = (type, dia) => { const c = tools.filter((t) => t.type === type).sort((a, b) => Math.abs(a.dia - dia) - Math.abs(b.dia - dia)); return c.length ? c[0].t : null; };
    const ops = sh.ops(P).map((o) => {
      const M = defaults(METHODS[o.m].fields);
      const want = { rough: ['flat', 10], floor: ['flat', 10], contour: ['flat', 10], spot: ['flat', 10], drill: ['drill', P.dh || 8], swarf: ['flat', 10], surface: ['ball', 6], wrap: ['ball', 6] }[o.m];
      const t = pick(want[0], want[1]); if (t) M.T = t;
      Object.assign(M, o.M || {});   // 型ごとの既定（走る向きなど）
      return { m: o.m, M };
    });
    return { shape: key, P, ops };
  }

  global.CAM2 = { SHAPES, METHODS, ALLOWED, defaults, compute, post, defaultJob, defaultOp, sanitize, stockSdf };
})(typeof window !== 'undefined' ? window : globalThis);
