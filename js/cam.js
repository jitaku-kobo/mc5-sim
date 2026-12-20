/* 簡易 CAM：形と寸法から同時 5 軸の NC（G43.4 工具先端点制御）を作る。画面や three.js に依存しない
   出力の座標：X Y Z = ワーク座標（G54）の刃先、A C = テーブルの角度（工具の向き u から逆算）
   工具の向き u = 刃先からシャンクへの向き（ワークから見た向き）。T(a,c)·u = +Z になる A・C を、経路全体で同じ解の側に揃えて求める */
(function (global) {
  'use strict';
  const D = Math.PI / 180;
  const f3 = (v) => { v = Math.round(v * 1000) / 1000; if (Object.is(v, -0) || Math.abs(v) < 5e-4) v = 0; return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '.'); };
  const norm = (v) => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
  const add = (a, b, k = 1) => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });

  /** 工具の向き u → A・C。s = 解の側（−1: A ≤ 0、+1: A ≥ 0）、prevC = 前の C（同じ向きの角度で一番近いものにする） */
  function axisToAC(u, s, prevC) {
    const r = Math.hypot(u.x, u.y);
    if (r < 1e-9) return { a: 0, c: prevC };
    const t = Math.atan2(r, u.z) / D, b = Math.atan2(u.y, u.x) / D;
    let c = s < 0 ? b - 90 : b + 90;
    while (c - prevC > 180) c -= 360;
    while (c - prevC < -180) c += 360;
    return { a: s * t, c };
  }
  /** 点列 [{ p, u }] に A・C を付ける。A の範囲に収まる解の側を選ぶ（両方だめなら err） */
  function solvePath(pts, aLim) {
    // 工具が真上を向く点は C が決まらない：前後で一番近い、傾いている点の向き（XY）を借りる（C が途中で急に回らないように）
    const dirs = pts.map((q) => (Math.hypot(q.u.x, q.u.y) > 1e-6 ? q.u : null));
    let k = dirs.findIndex(Boolean);
    if (k < 0) k = 0;
    for (let i = 0; i < dirs.length; i++) if (!dirs[i]) { let j = i + 1; while (j < dirs.length && !dirs[j]) j++; dirs[i] = dirs[j] || dirs[i - 1] || null; }
    const hint = (i) => dirs[i] ? { x: dirs[i].x, y: dirs[i].y, z: 0 } : null;
    // まず経路全体を同じ解の側でたどってみる：範囲に入り、切削中に C が急に回らない（90° 以上）なら、動きの少ない方を使う
    const whole = [-1, 1].map((sg) => {
      let c = 0, ok = true, mv = 0, jump = false; const o = [];
      for (let i = 0; i < pts.length; i++) {
        const q = pts[i], vert = Math.hypot(q.u.x, q.u.y) <= 1e-6;
        const r = vert && hint(i) ? { a: 0, c: axisToAC(norm({ ...hint(i), z: 1e3 }), sg, c).c } : axisToAC(q.u, sg, c);
        if (r.a < aLim[0] - 1e-6 || r.a > aLim[1] + 1e-6) { ok = false; break; }
        if (i && !q.rapid && Math.abs(r.c - c) > 90) jump = true;
        mv += i ? Math.abs(r.c - c) + Math.abs(r.a - o[i - 1].a) : 0;
        c = r.c; o.push({ ...q, a: r.a, c: r.c });
      }
      return ok && !jump ? { o, mv } : null;
    }).filter(Boolean).sort((p, q) => p.mv - q.mv);
    if (whole.length) return whole[0].o;
    // 点ごとに 2 つの解（A ≤ 0 / A ≥ 0）のうち、A の範囲に入り、前の点から C・A の動きが少ない方を選ぶ
    // （傾きの正負が入れ替わる所でも、C を半回転させずに A の符号を変えて通れる）
    let c = 0, a = 0, first = true;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i], vert = Math.hypot(q.u.x, q.u.y) <= 1e-6;
      const cands = [-1, 1].map((s) => (vert && hint(i) ? { a: 0, c: axisToAC(norm({ ...hint(i), z: 1e3 }), s, c).c } : axisToAC(q.u, s, c)))
        .filter((r) => r.a >= aLim[0] - 1e-6 && r.a <= aLim[1] + 1e-6);
      if (!cands.length) return null;
      cands.sort((p, r) => (first ? Math.abs(p.c) - Math.abs(r.c) : Math.abs(p.c - c) + Math.abs(p.a - a) - Math.abs(r.c - c) - Math.abs(r.a - a)));
      c = cands[0].c; a = cands[0].a; first = false;
      out.push({ ...q, a, c });
    }
    return out;
  }

  // ================= 加工の種類 =================
  const OPS = {
    swarf: {
      name: 'ねじれた壁の側面加工（工具の横で削る）',
      about: '角材の手前に、傾きが左から右へ少しずつ変わる壁を作ります。エンドミルを壁に沿って傾け、刃の横（側面）で削ります（スワーフ加工）。A が経路の途中で連続して変わります。傾きは ＋ で奥へ倒れる（抜き勾配）、− で手前へかぶさる（逆テーパ）。',
      stock: { shape: 'box', x: 100, y: 80, z: 40, grip: 6 },
      o: 6001,
      fields: [
        { k: 'h', label: '壁の深さ', unit: 'mm', v: 20, min: 5, max: 30 },
        { k: 't1', label: '左端の傾き', unit: '°', v: 0, min: -30, max: 30 },
        { k: 't2', label: '右端の傾き', unit: '°', v: 25, min: -30, max: 30 },
        { k: 'y0', label: '壁の下端（手前の面から）', unit: 'mm', v: 15, min: 5, max: 30 },
        { k: 'st', label: '1 回に寄せる量（手前から壁へ）', unit: 'mm', v: 4, min: 1, max: 8 },
        { k: 'T', label: '工具（フラットエンドミル）', unit: 'T', v: 1, min: 1, max: 99 },
        { k: 'S', label: '主軸回転数', unit: 'min⁻¹', v: 3000, min: 100, max: 12000 },
        { k: 'F', label: '送り（刃先）', unit: 'mm/min', v: 500, min: 10, max: 5000 },
      ],
    },
    dome: {
      name: 'ドーム（半球）の仕上げ（ボールエンドミルを傾けて）',
      about: '丸棒の先を半球にします。ボールエンドミルの向きを面に合わせて傾けたまま、C を回し続けてらせん状に上から下へ削ります。工具の向きは面の法線から上へ「傾けを戻す角度」だけ起こします。',
      stock: { shape: 'round', x: 60, z: 60, grip: 12 },
      o: 6002,
      fields: [
        { k: 'pick', label: 'ピッチ（1 周で下がる量、面に沿って）', unit: 'mm', v: 1.5, min: 0.3, max: 5 },
        { k: 'lean', label: '傾けを戻す角度', unit: '°', v: 15, min: 0, max: 45 },
        { k: 'T', label: '工具（ボールエンドミル）', unit: 'T', v: 2, min: 1, max: 99 },
        { k: 'S', label: '主軸回転数', unit: 'min⁻¹', v: 6000, min: 100, max: 12000 },
        { k: 'F', label: '送り（刃先）', unit: 'mm/min', v: 1200, min: 10, max: 5000 },
      ],
    },
    helix: {
      name: '丸棒のらせん溝（C を回し続けて）',
      about: '丸棒の外周に、ねじのようならせん溝を彫ります。テーブルを A−90° に寝かせて丸棒を横にし、C を回し続けながら工具を棒の軸の方向へ送ります（旋盤の回転工具のような動き）。',
      stock: { shape: 'round', x: 50, z: 100, grip: 12 },
      o: 6003,
      fields: [
        { k: 'dep', label: '溝の深さ', unit: 'mm', v: 2, min: 0.5, max: 6 },
        { k: 'lead', label: 'リード（1 周で進む量）', unit: 'mm', v: 15, min: 5, max: 60 },
        { k: 'turns', label: '巻き数', unit: '周', v: 3, min: 0.5, max: 6 },
        { k: 'zs', label: '始まり（上面から）', unit: 'mm', v: 8, min: 3, max: 40 },
        { k: 'T', label: '工具（エンドミル）', unit: 'T', v: 6, min: 1, max: 99 },
        { k: 'S', label: '主軸回転数', unit: 'min⁻¹', v: 6000, min: 100, max: 12000 },
        { k: 'F', label: '送り（刃先）', unit: 'mm/min', v: 400, min: 10, max: 5000 },
      ],
    },
  };

  /** 共通の頭と終わりを付けて NC にする。path = [{ p, u, rapid? }]（最初が近づく点、最後が逃げる点） */
  function toNC(op, P, title, notes, path, aLim) {
    const sol = solvePath(path, aLim);
    if (!sol) return { err: 'A 軸の範囲（' + aLim[0] + '〜' + aLim[1] + '°）に収まる工具の向きがありません（傾きを小さくしてください）' };
    const L = [];
    L.push('%', `O${op.o} (${title})`);
    for (const n of notes) L.push(`(${n})`);
    L.push('(同時 5 軸：G43.4 中は X Y Z = ワーク座標の刃先、A C = テーブルの角度。CNC がテーブルの回転を計算する)');
    L.push('G21 G17 G40 G49 G80 G90 G69', 'G91 G28 Z0.', 'G90 G0 A0 C0', `T${P.T} M6`, `S${Math.round(P.S)} M3`, 'G54 G90');
    const s0 = sol[0];
    L.push('(主軸を上げたまま、最初の向きへ回す)', `G0 A${f3(s0.a)} C${f3(s0.c)}`);
    L.push(`G43.4 H${P.T}`, `G0 X${f3(s0.p.x)} Y${f3(s0.p.y)} Z${f3(s0.p.z)}`, 'M8');
    let fed = false, aMin = 1e9, aMax = -1e9, cMin = 1e9, cMax = -1e9;
    for (let i = 1; i < sol.length; i++) {
      const q = sol[i];
      aMin = Math.min(aMin, q.a); aMax = Math.max(aMax, q.a); cMin = Math.min(cMin, q.c); cMax = Math.max(cMax, q.c);
      if (q.rapid) { L.push(`G0 X${f3(q.p.x)} Y${f3(q.p.y)} Z${f3(q.p.z)} A${f3(q.a)} C${f3(q.c)}`); fed = false; continue; }
      L.push(`${fed ? '' : 'G1 '}X${f3(q.p.x)} Y${f3(q.p.y)} Z${f3(q.p.z)} A${f3(q.a)} C${f3(q.c)}${fed ? '' : ' F' + Math.round(P.F)}`);
      fed = true;
    }
    L.push('M9', 'G49', 'G91 G28 Z0.', 'G90 G0 A0 C0', 'M5', 'M30', '%');
    return { text: L.join('\n'), lines: L.length, aMin, aMax, cMin, cMax };
  }

  /**
   * @param key 加工の種類、P 入力値、ctx = { tool(T) → {type,dia,len}, aLim }
   * @returns { text, stock, lines, aMin.., warns[] } または { err }
   */
  function generate(key, P, ctx) {
    const op = OPS[key], warns = [];
    const tool = ctx.tool(P.T);
    if (!tool) return { err: `T${P.T} は工具表にありません` };
    const r = tool.dia / 2;
    const want = key === 'dome' ? 'ball' : 'flat';
    if (tool.type !== want && !(key === 'helix' && tool.type === 'ball')) warns.push(`T${P.T} は ${tool.type} です（この加工は ${want === 'ball' ? 'ボール' : 'フラット'}エンドミルのつもり）`);
    let res;
    if (key === 'swarf') {
      const st = op.stock, sx = st.x, h = P.h, path = [];
      const th = (x) => (P.t1 + (P.t2 - P.t1) * Math.max(0, Math.min(1, x / sx))) * D;
      const xs = -r - 4, xe = sx + r + 4, nx = Math.ceil((xe - xs) / 2);
      const tip = (x, d) => {
        const t = th(x), u = { x: 0, y: Math.sin(t), z: Math.cos(t) }, n = { x: 0, y: -Math.cos(t), z: Math.sin(t) };   // u = 壁に沿う工具の向き、n = 壁から手前（空気側）
        return { p: add(add({ x, y: P.y0, z: -h }, n, r), { x: 0, y: -d, z: 0 }), u };
      };
      // 手前の材料が残らないよう、いちばん手前の回は「壁の上の端（傾いた分だけ奥）」から手前の面まで工具が届く所から始める
      const tmax = Math.max(0, Math.max(P.t1, P.t2)) * D, dmax = P.y0 + h * Math.tan(tmax) + 1;
      const stp = Math.min(P.st, r * 1.6), np = Math.max(1, Math.ceil(dmax / stp));
      const ds = []; for (let k = np; k >= 0; k--) ds.push((dmax * k) / np);
      const tmin = Math.min(P.t1, P.t2) * D;   // − の傾き：平底の遠い側の角が壁の下端より 2r·sin だけ下がる
      if (tmin < 0 && h + 2 * r * Math.sin(-tmin) > st.z - st.grip - 2) warns.push('手前へかぶさる傾きが大きく、工具の底の角が口金の高さまで下がります（深さか傾きを小さく）');
      ds.forEach((d, j) => {
        const fw = j % 2 === 0;
        const first = tip(fw ? xs : xe, d);
        const up = { p: add(first.p, first.u, 30), u: first.u };
        path.push(j === 0 ? up : { ...up, rapid: true });                       // 工具の軸の方向に 30 離れた所（最初は G43.4 の後の位置決め）
        path.push({ p: add(first.p, first.u, 3), u: first.u, rapid: true });   // 3 手前まで早送り
        path.push(first);                                                       // 切削送りで深さへ
        for (let i = 1; i <= nx; i++) { const x = fw ? xs + ((xe - xs) * i) / nx : xe - ((xe - xs) * i) / nx; path.push(tip(x, d)); }
        const last = path[path.length - 1];
        path.push({ p: add(last.p, last.u, 30), u: last.u, rapid: true });   // 軸の方向に逃げる
      });
      res = toNC(op, P, 'SWARF WALL', [
        '簡易 CAM：ねじれた壁の側面加工（スワーフ）',
        `素材 角材 ${sx}x${st.y}x${st.z} / G54 = 素材の左手前の上面`,
        `壁 深さ ${h} 傾き 左 ${P.t1}° → 右 ${P.t2}°、下端は手前の面から ${P.y0} / ${ds.length} 回（${stp.toFixed(1)} ずつ）で近づく`,
      ], path, ctx.aLim);
    } else if (key === 'dome') {
      const st = op.stock, R = st.x / 2, path = [];
      const lean = P.lean * D, dphi = P.pick / R;   // 1 周で下がる角度
      const pt = (phi, psi) => {
        const n = { x: Math.sin(phi) * Math.cos(psi), y: Math.sin(phi) * Math.sin(psi), z: Math.cos(phi) };
        const surf = { x: R * n.x, y: R * n.y, z: -R + R * n.z };
        const pu = Math.max(0, phi - lean), u = { x: Math.sin(pu) * Math.cos(psi), y: Math.sin(pu) * Math.sin(psi), z: Math.cos(pu) };
        const cb = add(surf, n, r);
        return { p: add(cb, u, -r), u };
      };
      const phi0 = Math.min(dphi, 3 * D), phiE = 90 * D, step = 4 * D;
      const tot = ((phiE - phi0) / dphi) * Math.PI * 2;
      const s0 = pt(phi0, 0);
      path.push({ p: add(s0.p, s0.u, 30), u: s0.u });
      path.push({ p: add(s0.p, s0.u, 3), u: s0.u, rapid: true });
      for (let psi = 0; psi <= tot + 1e-9; psi += step) path.push(pt(phi0 + (dphi * psi) / (Math.PI * 2), psi));
      const e = pt(phiE, tot); path.push(e);
      path.push({ p: add(e.p, e.u, 30), u: e.u, rapid: true });
      res = toNC(op, P, 'DOME FINISH', [
        '簡易 CAM：ドーム（半球）の仕上げ。ボールエンドミルを面に合わせて傾け、C を回し続けてらせん状に',
        `素材 丸棒 φ${st.x}x${st.z} / G54 = 丸棒の上面の中心 / 球の半径 ${R}（中心は Z${-R}）`,
        `ピッチ ${P.pick} / 傾けを戻す角度 ${P.lean}°`,
      ], path, ctx.aLim);
    } else {
      const st = op.stock, R = st.x / 2, path = [];
      const tot = P.turns * Math.PI * 2, step = 5 * D;
      const pt = (psi, rr) => { const e = { x: Math.cos(psi), y: Math.sin(psi), z: 0 }; return { p: { x: rr * e.x, y: rr * e.y, z: -P.zs - (P.lead * psi) / (Math.PI * 2) }, u: e }; };
      const zEnd = P.zs + P.lead * P.turns + r;
      if (zEnd > st.z - st.grip - 3) warns.push('溝の下の端がチャックの爪に近すぎます（巻き数かリードを小さく）');
      else if ((ctx.chuckH || 62) + st.z - zEnd < 105) warns.push('溝の下の端がテーブルに近く、寝かせたとき主軸端（半径 96）が円テーブルに当たるおそれがあります（巻き数かリードを小さく）');
      const a0 = pt(0, R + 30);
      path.push(a0, { ...pt(0, R + 3), rapid: true }, pt(0, R - P.dep));
      for (let psi = step; psi <= tot + 1e-9; psi += step) path.push(pt(psi, R - P.dep));
      if (Math.abs(tot % step) > 1e-9) path.push(pt(tot, R - P.dep));
      path.push({ ...pt(tot, R + 30), rapid: true });
      res = toNC(op, P, 'HELIX GROOVE', [
        '簡易 CAM：丸棒のらせん溝。A-90° に寝かせて C を回し続け、工具は棒の外から中心へ向ける',
        `素材 丸棒 φ${st.x}x${st.z} / G54 = 丸棒の上面の中心`,
        `深さ ${P.dep} / リード ${P.lead} / ${P.turns} 周 / 上面から ${P.zs} の所から`,
      ], path, ctx.aLim);
    }
    if (res.err) return res;
    return { ...res, stock: { ...op.stock }, warns, o: op.o };
  }

  global.CAM = { OPS, generate, solvePath, axisToAC };
})(typeof window !== 'undefined' ? window : globalThis);
