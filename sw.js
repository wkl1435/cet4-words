/* 四级词汇 · 49 天 — Service Worker
 * 策略：
 *   - 页面导航：网络优先，断网回落到缓存的 index.html（保证总能拿到新版）
 *   - 图标 / manifest：缓存优先 + 后台更新
 *   - audio/ 下的 mp3：按需缓存（播放过才存），最多 300 条
 *   - 有道发音（dict.youdao.com）：按需缓存，最多 TTS_LIMIT 条，
 *     同一单词第二次点击直接命中缓存，不回网络
 *   - 其它第三方请求：交给网络，不缓存
 */
const CORE = 'cet4-core-v1';
const AUDIO = 'cet4-audio-v1';
const TTS = 'cet4-tts-v1';
const AUDIO_LIMIT = 300;
const TTS_LIMIT = 400;
const TTS_HOST = 'dict.youdao.com';

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const scope = self.registration.scope;
    const files = [scope, scope + 'index.html', scope + 'manifest.json',
      scope + 'icon-192.png', scope + 'icon-512.png'];
    const c = await caches.open(CORE);
    /* 逐个 add，单个失败不影响整体安装 */
    await Promise.all(files.map(u => c.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(k => k !== CORE && k !== AUDIO && k !== TTS)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (err) { return; }

  /* 有道发音：缓存优先（opaque response 也能命中，状态码为 200 即可）
   * 音乐播放器发起的请求是 no-cors，response 不可读但可缓存复用。 */
  if (url.hostname === TTS_HOST) {
    e.respondWith((async () => {
      const c = await caches.open(TTS);
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.status === 200) {
          await trimCache(c, TTS_LIMIT);
          c.put(req, res.clone());
        }
        return res;
      } catch (err) {
        return new Response('', { status: 504 });
      }
    })());
    return;
  }

  if (url.origin !== location.origin) return; /* 其它第三方直连 */

  /* 音频：缓存优先 */
  if (url.pathname.indexOf('/audio/') !== -1) {
    e.respondWith((async () => {
      const c = await caches.open(AUDIO);
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          await trimCache(c, AUDIO_LIMIT);
          c.put(req, res.clone());
        }
        return res;
      } catch (err) {
        return new Response('', { status: 504 });
      }
    })());
    return;
  }

  /* 页面导航：网络优先 */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const c = await caches.open(CORE);
      try {
        const res = await fetch(req);
        if (res && res.ok) c.put(self.registration.scope + 'index.html', res.clone());
        return res;
      } catch (err) {
        const cached = (await c.match(self.registration.scope + 'index.html'))
          || (await c.match(self.registration.scope))
          || (await c.match(req));
        return cached || new Response('当前离线，请联网后打开一次。', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  /* 其它同源静态资源：缓存优先 + 后台更新 */
  e.respondWith((async () => {
    const c = await caches.open(CORE);
    const hit = await c.match(req);
    const net = fetch(req).then(res => {
      if (res && res.ok) c.put(req, res.clone());
      return res;
    }).catch(() => null);
    return hit || (await net) || new Response('', { status: 504 });
  })());
});

async function trimCache(cache, limit) {
  const keys = await cache.keys();
  if (keys.length <= limit) return;
  const drop = keys.slice(0, keys.length - limit);
  await Promise.all(drop.map(k => cache.delete(k)));
}
