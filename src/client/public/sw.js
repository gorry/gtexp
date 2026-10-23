// G Timeline Explorer (gtexp) の Service Worker
// 役目は「共有」で送られてきたものを受け取ることだけ。エクスポートファイルは取り込み画面に渡し、
// Google マップなどから共有された地点（店名と URL のテキスト）は、その名前で場所の一覧を探す。
// それ以外のリクエストには手を出さない（データは常にサーバーから取る）。

const SHARE_CACHE = 'gtexp-share';
const SHARE_KEY = '/shared-file';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.pathname !== '/share-target') return;
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const file = form.get('file');
        const title = String(form.get('title') ?? '');
        let text = String(form.get('text') ?? '');
        // 地点の共有がテキストのファイルとして届くことがある（受け取るファイルの種類にテキストを入れているため）。
        // エクスポートファイル（JSON・gzip・zip）でない小さなファイルは、中身を地点の共有のテキストとして読む
        const placeFile = file instanceof File && (await isPlaceText(file));
        if (placeFile) text = `${text}\n${await file.text()}`;
        if (!(file instanceof File) || placeFile) {
          // 地点の共有：名前が取れれば、その名前で場所の一覧（地図の範囲で絞らない）を開く
          let name = sharedPlaceName(title, text);
          // Google マップの短縮 URL だけが届いたときは、サーバーに転送先から名前を取ってもらう
          const link = findMapsShortLink(`${title}\n${text}\n${String(form.get('url') ?? '')}`);
          if (!name && link) name = await resolveMapsShortLink(link);
          if (name) return Response.redirect(`/#/places?q=${encodeURIComponent(name)}&area=0&shared=1`, 303);
          if (link) return Response.redirect('/#/places?area=0&shared=noname', 303);
          throw new Error('no file');
        }
        const cache = await caches.open(SHARE_CACHE);
        await cache.put(
          SHARE_KEY,
          new Response(file, { headers: { 'X-File-Name': encodeURIComponent(file.name || 'shared.json') } }),
        );
        return Response.redirect('/#/import?shared=1', 303);
      } catch {
        return Response.redirect('/#/import?share=failed', 303);
      }
    })(),
  );
});

/**
 * 共有された地点の名前。Google マップの共有は「店名（改行）住所（改行）https://maps.app.goo.gl/…」のようなテキストなので、
 * 題名があればそれを、なければ URL を除いた最初の行を使う（サーバーの main.ts の sharedPlaceName と同じ決め方）
 */
function sharedPlaceName(title, text) {
  const clean = (s) => s.replace(/https?:\/\/\S+/g, '').replace(/^[\s「『"']+|[\s」』"']+$/g, '').trim();
  for (const line of [title, ...text.split(/\r?\n/)]) {
    const name = clean(line);
    if (name) return name.slice(0, 100);
  }
  return '';
}

/** 共有のテキストに含まれる Google マップの短縮 URL（サーバーの mapslink.ts の findMapsShortLink と同じ書き方） */
function findMapsShortLink(text) {
  return /https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]+(?:\?[^\s]*)?/.exec(text)?.[0] ?? '';
}

/** 短縮 URL の転送先から、地点の名前を取る（取れなければ空） */
async function resolveMapsShortLink(link) {
  try {
    const res = await fetch(`/api/maps-link?url=${encodeURIComponent(link)}`, { credentials: 'same-origin' });
    if (!res.ok) return '';
    const { name } = await res.json();
    return typeof name === 'string' ? name.slice(0, 100) : '';
  } catch {
    return '';
  }
}

/** 共有された地点のテキストのファイルか：小さく（64KB 未満）、先頭が JSON（{・[）・gzip・zip のどれでもない */
async function isPlaceText(file) {
  if (file.size === 0 || file.size >= 64 * 1024) return false;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head[0] === 0x1f && head[1] === 0x8b) return false; // gzip
  if (head[0] === 0x50 && head[1] === 0x4b) return false; // zip（PK）
  const start = (await file.slice(0, 64).text()).replace(/^\uFEFF/, '').trimStart();
  return !(start.startsWith('{') || start.startsWith('['));
}
