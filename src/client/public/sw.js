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
        if (!(file instanceof File)) {
          // 地点の共有：名前が取れれば、その名前で場所の一覧（地図の範囲で絞らない）を開く
          const name = sharedPlaceName(String(form.get('title') ?? ''), String(form.get('text') ?? ''));
          if (!name) throw new Error('no file');
          return Response.redirect(`/#/places?q=${encodeURIComponent(name)}&area=0&shared=1`, 303);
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
