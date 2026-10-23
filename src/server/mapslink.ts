// 共有された地点の URL（Google マップ・Apple のマップ）から、地点の手がかり（名前・住所の文字と座標）を取る。
// - Google マップの短縮 URL（https://maps.app.goo.gl/…）は、地図の URL へ転送されるので、転送先の URL だけを見る（ページの中身は読まない）。
//   転送先は ?q=〒郵便番号 住所 店名（区切りは空白だけ）・?q=緯度,経度・/maps/place/名前/@緯度,経度 などの形
// - Apple のマップ（https://maps.apple.com/place?name=…&address=…&coordinate=…）は、URL に全部入っているので問い合わせない
// 任意の URL をサーバーに取りに行かせないよう、問い合わせるのは maps.app.goo.gl の短縮 URL と、その転送先の Google の地図の URL だけ

/** 共有の文字から探す、地点の URL の書き方 */
const MAPS_LINK = /https:\/\/(?:maps\.app\.goo\.gl\/[A-Za-z0-9_-]+|maps\.apple\.com\/|(?:www\.)?google\.[a-z.]{2,6}\/maps|maps\.google\.[a-z.]{2,6}\/)[^\s]*/;
/** たどる転送の回数の上限 */
const MAX_HOPS = 4;
/** 1 回の問い合わせの待ち時間の上限 */
const TIMEOUT_MS = 5000;

/** URL から分かった地点の手がかり */
export interface MapsLinkInfo {
  /** 地点の名前（確かなもの。Apple のマップの施設名、Google の /maps/place/名前/） */
  name: string;
  /** 名前を含む文字（Google の ?q= の「住所 店名」、Apple の住所など）。記録にある場所の名前が含まれているかで探す */
  text: string;
  lat: number | null;
  lng: number | null;
}

const EMPTY: MapsLinkInfo = { name: '', text: '', lat: null, lng: null };

/** 共有の文字に含まれる地点の URL（なければ空） */
export function findMapsLink(text: string): string {
  return MAPS_LINK.exec(text)?.[0] ?? '';
}

/** 転送をたどってよい URL か：https で、短縮 URL か Google の地図 */
function allowed(u: URL): boolean {
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  if (u.hostname === 'maps.app.goo.gl') return true;
  return /^(?:www\.|maps\.)?google\.(?:com|co\.jp|[a-z]{2,3}|com?\.[a-z]{2})$/.test(u.hostname) && (u.hostname.startsWith('maps.') || u.pathname.startsWith('/maps'));
}

/** 「緯度,経度」の文字なら座標 */
function coords(s: string): { lat: number; lng: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(s);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** 名前として使える文字か（place_id や数字だけのものは使わない） */
function usable(s: string): string {
  const name = s.trim();
  if (!name || /^[-+\d.,\s]+$/.test(name) || /^place_id:/i.test(name)) return '';
  return name.slice(0, 200);
}

/** 地図の URL（Google・Apple）から、地点の手がかりを取る */
export function parseMapsUrl(raw: string): MapsLinkInfo {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return EMPTY;
  }
  const info: MapsLinkInfo = { ...EMPTY };
  const q = u.searchParams;
  if (u.hostname === 'maps.apple.com') {
    const at = coords(q.get('coordinate') ?? q.get('ll') ?? '');
    if (at) Object.assign(info, at);
    // 座標を共有したときも name に地域名（「太平洋」など）が入るので、施設（住所か place-id がある）のときだけ名前にする
    const place = q.has('address') || q.has('place-id') || q.has('auid');
    if (place) info.name = usable(q.get('name') ?? q.get('q') ?? '');
    info.text = [info.name, q.get('address') ?? ''].filter(Boolean).join(' ');
    return info;
  }
  const at = /\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(u.pathname);
  if (at) Object.assign(info, coords(`${at[1]},${at[2]}`) ?? {});
  const m = /^\/maps\/(?:place|search)\/([^/]+)/.exec(u.pathname);
  if (m) {
    try {
      const name = decodeURIComponent(m[1].replace(/\+/g, ' '));
      const c = coords(name);
      if (c) Object.assign(info, c);
      else info.name = usable(name);
    } catch {
      // 壊れた % の並びは無視する
    }
  }
  for (const key of ['q', 'query']) {
    const v = q.get(key) ?? '';
    const c = coords(v);
    if (c) Object.assign(info, c);
    else if (usable(v)) info.text = usable(v);
  }
  if (!info.text) info.text = info.name;
  return info;
}

/** 手がかりが何か取れたか */
function found(info: MapsLinkInfo): boolean {
  return !!(info.name || info.text || info.lat !== null);
}

/** 地点の URL から手がかりを取る。短縮 URL は転送をたどる（失敗しても例外は投げず、空を返す） */
export async function resolveMapsLink(link: string): Promise<MapsLinkInfo> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return EMPTY;
  }
  if (url.hostname !== 'maps.app.goo.gl') return parseMapsUrl(url.href);
  if (!allowed(url)) return EMPTY;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    let location: string | null;
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      await res.body?.cancel();
      location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    } catch {
      return EMPTY;
    }
    if (!location) return EMPTY;
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return EMPTY;
    }
    if (!allowed(next)) return EMPTY;
    const info = parseMapsUrl(next.href);
    if (found(info)) return info;
    url = next;
  }
  return EMPTY;
}

/** 名前を比べるときの形（全角・半角や空白の違いを無視する） */
export function nameKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[\s・･]/g, '');
}
