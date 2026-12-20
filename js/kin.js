/* 5 軸（トラニオン A/C）の座標計算。画面や three.js に依存しない（gcode.js・app.js・machine.js で共通）
   - 機械座標 x,y,z は「テーブルから見た主軸ゲージラインの位置」(mm)、a,c は回転軸の角度(°)
   - テーブルに固定された点 q0（A0 C0 のときの機械座標）は、回すと q = P + T(a,c)(q0 − P)
     T(a,c) = Rx(−a)·Rz(−c)（C テーブルは A のゆりかごの上。テーブル側の回転軸なので、向きは工具側の回転の逆）
   - P = A 軸と C 軸の交点（回転中心）の機械座標
   - G68.2 の傾斜面：ワーク座標 p_w = o + M·p_f、M = Rz(I)·Rx(J)·Rz(K)（ZXZ のオイラー角） */
(function (global) {
  'use strict';
  const D = Math.PI / 180;
  const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  function rx(t) { const c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, c, -s, 0, s, c]; }
  function rz(t) { const c = Math.cos(t), s = Math.sin(t); return [c, -s, 0, s, c, 0, 0, 0, 1]; }
  function mm(A, B) {
    const R = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    return R;
  }
  const mv = (M, v) => ({ x: M[0] * v.x + M[1] * v.y + M[2] * v.z, y: M[3] * v.x + M[4] * v.y + M[5] * v.z, z: M[6] * v.x + M[7] * v.y + M[8] * v.z });
  const mtv = (M, v) => ({ x: M[0] * v.x + M[3] * v.y + M[6] * v.z, y: M[1] * v.x + M[4] * v.y + M[7] * v.z, z: M[2] * v.x + M[5] * v.y + M[8] * v.z });
  const tr = (M) => [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]];

  /** テーブルの回転（テーブルに固定された向き → 機械の向き） */
  const table = (a, c) => mm(rx(-(a || 0) * D), rz(-(c || 0) * D));
  /** G68.2 のオイラー角 I J K（°）→ 傾斜面の座標の向き（傾斜面 → ワーク） */
  const euler = (I, J, K) => mm(mm(rz(I * D), rx(J * D)), rz(K * D));

  /**
   * ワーク（またはプログラム）の座標 → 機械座標の写像 { x,y,z: 平行移動, R?: 3×3 }。R が無ければ足すだけ
   * W = ワーク原点（G54〜 + G52）、Hz = 工具長補正、tw = G68.2 { o, M } または null、a,c = 今の回転軸、P = 回転中心
   */
  function offset(W, Hz, tw, a, c, P) {
    if (!tw) return { x: W.x, y: W.y, z: W.z + Hz };
    const T = table(a, c);
    const d = mv(T, { x: W.x + tw.o.x - P.x, y: W.y + tw.o.y - P.y, z: W.z + tw.o.z - P.z });
    return { x: P.x + d.x, y: P.y + d.y, z: P.z + d.z + Hz, R: mm(T, tw.M) };
  }
  const apply = (o, p) => (o.R ? { x: o.R[0] * p.x + o.R[1] * p.y + o.R[2] * p.z + o.x, y: o.R[3] * p.x + o.R[4] * p.y + o.R[5] * p.z + o.y, z: o.R[6] * p.x + o.R[7] * p.y + o.R[8] * p.z + o.z }
    : { x: p.x + o.x, y: p.y + o.y, z: p.z + o.z });
  const inv = (o, m) => (o.R ? mtv(o.R, { x: m.x - o.x, y: m.y - o.y, z: m.z - o.z }) : { x: m.x - o.x, y: m.y - o.y, z: m.z - o.z });

  /** 機械の点 m（回転後）→ テーブルに固定された点（A0 C0 のときの機械座標） */
  function toTable(m, a, c, P) {
    const q = mtv(table(a, c), { x: m.x - P.x, y: m.y - P.y, z: m.z - P.z });
    return { x: q.x + P.x, y: q.y + P.y, z: q.z + P.z };
  }
  /** テーブルに固定された点 → 機械の点 */
  function fromTable(q0, a, c, P) {
    const q = mv(table(a, c), { x: q0.x - P.x, y: q0.y - P.y, z: q0.z - P.z });
    return { x: q.x + P.x, y: q.y + P.y, z: q.z + P.z };
  }
  /** 工具の軸（機械の +Z）をテーブルの向きで見たもの */
  const toolAxis = (a, c) => mtv(table(a, c), { x: 0, y: 0, z: 1 });

  /**
   * G53.1：傾斜面の Z（ワークの向き n）が主軸と平行（機械の +Z）になる A・C。
   * 2 通りの解のうち A の範囲に入るものを選び、C は今の値に近い回し方（同じ向きの角度で最短）にする。
   * @returns {{a,c}|{err}}
   */
  function solveAxis(n, cur, aLim) {
    const r = Math.hypot(n.x, n.y);
    const near = (c) => { let v = c; while (v - cur.c > 180) v -= 360; while (v - cur.c < -180) v += 360; return v; };
    const cands = [];
    if (r < 1e-9) cands.push({ a: n.z > 0 ? 0 : 180, c: cur.c });
    else {
      const t = Math.atan2(r, n.z) / D, b = Math.atan2(n.y, n.x) / D;
      cands.push({ a: -t, c: near(b - 90) }, { a: t, c: near(b + 90) });
    }
    const ok = cands.filter((s) => s.a >= aLim[0] - 1e-6 && s.a <= aLim[1] + 1e-6);
    if (!ok.length) return { err: true, need: cands[0].a };
    ok.sort((p, q) => Math.abs(p.c - cur.c) + Math.abs(p.a - cur.a) - (Math.abs(q.c - cur.c) + Math.abs(q.a - cur.a)));
    const s = ok[0];
    const rd = (v) => Math.round(v * 1e4) / 1e4;
    return { a: rd(s.a) + 0, c: rd(s.c) + 0 };
  }

  /** 自己テスト：G53.1 の解でワークの向き n が機械の +Z になるか */
  function selfTest() {
    let bad = 0;
    for (let k = 0; k < 500; k++) {
      const I = Math.random() * 360 - 180, J = Math.random() * 120, K = Math.random() * 360;
      const n = mv(euler(I, J, K), { x: 0, y: 0, z: 1 });
      const s = solveAxis(n, { a: 0, c: 0 }, [-120, 30]);
      if (s.err) { if (J <= 120 - 1e-6) bad++; continue; }
      const z = mv(table(s.a, s.c), n);
      if (Math.abs(z.z - 1) > 1e-6) bad++;
      const o = offset({ x: 10, y: 20, z: 30 }, 50, { o: { x: 1, y: 2, z: 3 }, M: euler(I, J, K) }, s.a, s.c, { x: -250, y: -225, z: -560 });
      const p = { x: Math.random() * 50, y: Math.random() * 50, z: -Math.random() * 20 };
      const b = inv(o, apply(o, p));
      if (Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z) > 1e-9) bad++;
    }
    return bad;
  }

  // G43.4（工具先端点制御）の写像：傾斜面なしで、テーブルの回転だけをかける（offset の tw に渡す）
  const TCP = { o: { x: 0, y: 0, z: 0 }, M: I3 };

  global.Kin = { D, I3, TCP, mm, mv, mtv, tr, rx, rz, table, euler, offset, apply, inv, toTable, fromTable, toolAxis, solveAxis, selfTest };
})(typeof window !== 'undefined' ? window : globalThis);
