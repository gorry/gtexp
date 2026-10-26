import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './tx';
import { localIso } from './db';

// 移動の記録がない移動を、記録と記録の間から推定して移動に加える（activities の estimated = 1）。
//
// タイムラインは、移動手段が分からない移動を「移動」として記録しないことがある（飛行機の移動がまるごと抜けたり、
// 経路の点だけが残っていたりする）。そのままだと移動距離の合計などに入らないので、ある記録（滞在・移動）の終わりの
// 位置と、次の記録の始まりの位置が MIN_M 以上離れていて、その間に移動の記録がなければ、その間を「推定の移動」にする。
//
// - 距離：その間の経路の点のうち、ありえる速さでたどれる点をたどった距離（pathDistance。点がなければ 2 地点の直線距離）
// - 手段：直線で FLIGHT_M を超えれば「飛行機（推定）」（ESTIMATED_FLYING）、それ以外は「移動手段不明（推定）」
//   （ESTIMATED_UNKNOWN）。速さから手段を当てるのは、待ち時間が混じるので確実ではないためしない
// - 時差：始まりは前の記録が終わったときの時差、終わりは次の記録が始まったときの時差
//
// 取り込みのたびと「今すぐ照合する」で、推定の立ち寄り（labelstops.ts）を作ったあとに全部を作り直す（areas.ts の runAssign）。
// 前の版から使っている DB は、開いたときに 1 回作る（db.ts の openUserDb）。

/** 推定の移動にする、前後の記録の位置の離れ方の下限（m） */
const MIN_M = 1000;
/** 飛行機（推定）にする直線距離（m） */
const FLIGHT_M = 300_000;

export const ESTIMATED_FLYING = 'ESTIMATED_FLYING';
export const ESTIMATED_UNKNOWN = 'ESTIMATED_UNKNOWN';

/** 2 地点の距離（m。大圏距離。日付変更線をまたいでもよい） */
export function greatCircleM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = Math.PI / 180;
  const x = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** 記録の時刻文字列の時差（分） */
function offsetMin(local: string): number {
  const m = /([+-])(\d{2}):(\d{2})$/.exec(local ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** 地上の移動でありえる速さの上限（m/秒。時速 300km） */
const GROUND_MPS = 300_000 / 3600;
/** 飛行機でありえる速さの上限（m/秒。時速 1,000km） */
const FLIGHT_MPS = 1_000_000 / 3600;
/** 速さを見るときに、位置のぶれとして許す距離（m） */
const SLACK_M = 500;
/** 行って戻る点を見る、飛びの距離の下限（m） */
const BACK_JUMP_M = 3000;
/** 次の点が、飛ぶ前の位置からこの割合（飛びの距離に対して）か BACK_MIN_M 以内に戻っていれば、行って戻ったとみなす */
const BACK_RATIO = 0.2;
const BACK_MIN_M = 1000;

type Pt = { t: number; lat: number; lng: number };

/**
 * 移動の距離を、経路の点をたどって求める。始まりの位置から、ありえる速さ（maxMps）で行ける点だけを時刻順に拾ってたどり、
 * 最後に終わりの位置までを足す。行けない点は飛ばす（位置の飛び（外れた点）や、移動していない別の端末の位置が混ざった
 * 点。古いデータには、持ち歩いた端末と家に置いた端末の位置が交互に入っていることがある）。
 * 遠く（BACK_JUMP_M 以上）へ飛んだ点の次の点が、飛ぶ前の位置の近くに戻っていれば、その遠い点も飛ばす（点の間が長いと、
 * 交互に入った 2 か所の間も「ありえる速さ」になってしまうため）。
 * 距離は、その時間にその速さで行ける距離までにする。直線距離より短くはしない
 */
function pathDistance(points: Pt[], from: Pt, to: Pt, maxMps: number): number {
  const straight = greatCircleM(from.lat, from.lng, to.lat, to.lng);
  let distance = 0;
  let at = from;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const d = greatCircleM(at.lat, at.lng, p.lat, p.lng);
    if (d > maxMps * Math.max(0, (p.t - at.t) / 1000) + SLACK_M) continue;
    if (d >= BACK_JUMP_M) {
      const next = points[i + 1] ?? to;
      if (greatCircleM(at.lat, at.lng, next.lat, next.lng) <= Math.max(BACK_MIN_M, d * BACK_RATIO)) continue;
    }
    distance += d;
    at = p;
  }
  distance += greatCircleM(at.lat, at.lng, to.lat, to.lng);
  const cap = maxMps * Math.max(0, (to.t - from.t) / 1000);
  return Math.max(Math.min(distance, cap), straight);
}

/** 距離を補う、記録された距離が直線距離に足りない割合（これより短ければ補う） */
const SHORT_RATIO = 0.9;
/** 記録された距離が短いときに補う、直線距離の下限（m。近い所は位置のぶれで直線距離が長めに出るため） */
const SHORT_MIN_M = 1000;

/**
 * 移動の距離が 0（またはありえないほど短い）ものに、距離を補う（activities の distance_estimated = 1）。
 * タイムラインの移動は、距離が 0 で記録されていることがある（電車で 100km 以上動いた移動や、飛行機の移動でも）。
 * その移動の時間の経路の点のうち、ありえる速さでたどれる点を、始まりの位置から終わりの位置までたどった距離にする
 * （pathDistance。点がなければ直線距離。短くても直線距離）。
 * 記録された距離が直線距離の SHORT_RATIO より短いもの（直線距離が SHORT_MIN_M 以上のとき）も同じように補う。
 * 取り込みのたびと「今すぐ照合する」で、推定の移動を作る前に行う（取り込み直した移動は、元の距離に戻ってから補われる）
 */
export function fillMissingDistances(db: DatabaseSync): number {
  let count = 0;
  transaction(db, () => {
    const points = db.prepare('SELECT t_ms AS t, lat, lng FROM path_points WHERE t_ms >= ? AND t_ms <= ? ORDER BY t_ms');
    const up = db.prepare('UPDATE activities SET distance_m = ?, distance_estimated = 1 WHERE id = ?');
    type R = { id: number; s: number; e: number; m: number; filled: number; type: string; slat: number; slng: number; elat: number; elng: number };
    // 前に補ったもの（distance_estimated = 1）も、補い方を変えたときのために計算し直す（元の距離は 0 か直線距離より短いので使わない）
    const rows = db
      .prepare(
        `SELECT id, start_ms AS s, end_ms AS e, distance_m AS m, distance_estimated AS filled, type,
           start_lat AS slat, start_lng AS slng, end_lat AS elat, end_lng AS elng
         FROM activities WHERE estimated = 0`,
      )
      .all() as R[];
    for (const r of rows) {
      const straight = greatCircleM(r.slat, r.slng, r.elat, r.elng);
      const missing = r.filled || (r.m <= 0 ? straight > 0 : straight >= SHORT_MIN_M && r.m < straight * SHORT_RATIO);
      if (!missing) continue;
      const distance = pathDistance(
        points.all(r.s, r.e) as Pt[],
        { t: r.s, lat: r.slat, lng: r.slng },
        { t: r.e, lat: r.elat, lng: r.elng },
        r.type === 'FLYING' || straight > FLIGHT_M ? FLIGHT_MPS : GROUND_MPS,
      );
      up.run(r.filled ? distance : Math.max(distance, r.m), r.id);
      count++;
    }
  });
  return count;
}

/** 推定の移動を作り直す（前に作った分は消す）。作った数を返す */
export function rebuildEstimatedMoves(db: DatabaseSync): number {
  let count = 0;
  transaction(db, () => {
    db.exec('DELETE FROM activities WHERE estimated = 1');
    // 記録（主な滞在と移動）を始まりの順に。推定の立ち寄りも位置の手がかりとして使う
    type R = { s: number; e: number; sl: string; el: string; slat: number; slng: number; elat: number; elng: number };
    const rows = db
      .prepare(
        `SELECT start_ms AS s, end_ms AS e, start_local AS sl, end_local AS el, lat AS slat, lng AS slng, lat AS elat, lng AS elng
         FROM visits WHERE hierarchy_level = 0
         UNION ALL SELECT start_ms, end_ms, start_local, end_local, start_lat, start_lng, end_lat, end_lng FROM activities
         ORDER BY s`,
      )
      .all() as R[];
    const points = db.prepare('SELECT t_ms AS t, lat, lng FROM path_points WHERE t_ms >= ? AND t_ms <= ? ORDER BY t_ms');
    const ins = db.prepare(
      `INSERT INTO activities (start_ms, end_ms, start_local, end_local, local_date, utc_offset_min, type, distance_m,
         probability, type_probability, start_lat, start_lng, end_lat, end_lng, estimated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, 1)`,
    );
    let prev: R | null = null;
    for (const r of rows) {
      // 前の記録（いちばん遅く終わるもの）が終わったあとに始まった記録だけを見る（重なっている記録の間は移動していない）
      if (prev && r.s >= prev.e) {
        const straight = greatCircleM(prev.elat, prev.elng, r.slat, r.slng);
        if (straight >= MIN_M) {
          const flying = straight > FLIGHT_M;
          const distance = pathDistance(
            points.all(prev.e, r.s) as Pt[],
            { t: prev.e, lat: prev.elat, lng: prev.elng },
            { t: r.s, lat: r.slat, lng: r.slng },
            flying ? FLIGHT_MPS : GROUND_MPS,
          );
          const so = offsetMin(prev.el);
          const eo = offsetMin(r.sl);
          const startLocal = localIso(prev.e, so * 60_000);
          ins.run(prev.e, r.s, startLocal, localIso(r.s, eo * 60_000), startLocal.slice(0, 10), so,
            flying ? ESTIMATED_FLYING : ESTIMATED_UNKNOWN, distance,
            prev.elat, prev.elng, r.slat, r.slng);
          count++;
        }
      }
      if (!prev || r.e > prev.e) prev = r;
    }
  });
  return count;
}
