// Google マップの共有リンク（https://maps.app.goo.gl/…）から、地点の名前を取る。
// Android の Google マップで地点を共有すると、短縮 URL だけが届くことがある。短縮 URL は、名前を含む地図の URL
// （/maps/place/店名/@… や ?q=店名,住所）へ転送されるので、転送先の URL だけを見て名前を取り出す（ページの中身は読まない）。
// 任意の URL をサーバーに取りに行かせないよう、問い合わせるのは maps.app.goo.gl の短縮 URL と、その転送先の Google の地図の URL だけ

/** 短縮 URL の書き方（共有のテキストから探す） */
const SHORT_LINK = /https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]+(?:\?[^\s]*)?/;
/** たどる転送の回数の上限 */
const MAX_HOPS = 4;
/** 1 回の問い合わせの待ち時間の上限 */
const TIMEOUT_MS = 5000;

/** 共有のテキストに含まれる Google マップの短縮 URL（なければ空） */
export function findMapsShortLink(text: string): string {
  return SHORT_LINK.exec(text)?.[0] ?? '';
}

/** 転送をたどってよい URL か：https で、短縮 URL か Google の地図 */
function allowed(u: URL): boolean {
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  if (u.hostname === 'maps.app.goo.gl') return true;
  return /^(?:www\.|maps\.)?google\.(?:com|co\.jp|[a-z]{2,3}|com?\.[a-z]{2})$/.test(u.hostname) && (u.hostname.startsWith('maps.') || u.pathname.startsWith('/maps'));
}

/** 名前として使えない値（座標や place_id など） */
function usable(s: string): string {
  const name = s.trim();
  if (!name || /^[-+\d.,\s]+$/.test(name) || /^place_id:/i.test(name)) return '';
  return name.slice(0, 100);
}

/** 地図の URL から地点の名前を取る（取れなければ空）。/maps/place/名前/…・/maps/search/名前/…・?q=名前,住所 の形 */
export function placeNameFromMapsUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return '';
  }
  const m = /^\/maps\/(?:place|search)\/([^/]+)/.exec(u.pathname);
  if (m) {
    try {
      const name = usable(decodeURIComponent(m[1].replace(/\+/g, ' ')));
      if (name) return name;
    } catch {
      // 壊れた % の並びは無視して、ほかの書き方を見る
    }
  }
  // ?q= は「店名, 住所」のことが多いので、最初の区切りまでを名前にする
  for (const key of ['q', 'query']) {
    const q = usable(u.searchParams.get(key) ?? '');
    const name = q && usable(q.split(/[,，、]/)[0]);
    if (name) return name;
  }
  return '';
}

/** 短縮 URL の転送をたどって、地点の名前を取る（取れなければ空。失敗しても例外は投げない） */
export async function resolveMapsShortLink(link: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return '';
  }
  if (url.hostname !== 'maps.app.goo.gl' || !allowed(url)) return '';
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    let location: string | null;
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      await res.body?.cancel();
      location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    } catch {
      return '';
    }
    if (!location) return '';
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return '';
    }
    const name = placeNameFromMapsUrl(next.href);
    if (name) return name;
    if (!allowed(next)) return '';
    url = next;
  }
  return '';
}
