// App shell cache — bump this string to ship an update.
const CACHE = "jinkaku-sns-v255";
// Stable cache for the large CDN libraries. Kept across app updates so React
// is downloaded only once, not on every version bump.
const LIB_CACHE = "jinkaku-libs-v1";

const APP_ASSETS = [
  "./index.html",
  "./manifest.json",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png"
];

const LIB_ASSETS = [
  "https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js"
];

// 起動に必要なもの（HTMLとライブラリ）が全部そろったときだけインストール完了とする。
// 1つでも取得に失敗したら中止し、今までのSWとキャッシュをそのまま使い続ける。
self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const libs = await caches.open(LIB_CACHE);
    await Promise.all(LIB_ASSETS.map(async url => { if (!(await libs.match(url))) await libs.add(url); }));
    const c = await caches.open(CACHE);
    const res = await fetch(new Request("./index.html", { cache: "reload" }));
    if (res.status !== 200) throw new Error("index.html " + res.status);
    // 転送を経た返事はそのままだとオフライン起動に使えないため、中身だけを詰め直す
    await c.put("./index.html", res.redirected ? new Response(await res.blob(), { headers: { "Content-Type": "text/html; charset=utf-8" } }) : res);
    await Promise.allSettled(APP_ASSETS.filter(a => a !== "./index.html").map(a => c.add(a)));
    await self.skipWaiting();
  })());
});

// 消すのは人格メモの古いキャッシュだけ。同じドメインにあるほかのアプリの分には触らない。
self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => (k.startsWith("jinkaku-sns-") && k !== CACHE) || (k.startsWith("jinkaku-libs-") && k !== LIB_CACHE)).map(k => caches.delete(k))
      ))
      // v4.4まで使っていた変換用ライブラリ（約2.8MB）の控えを片付ける
      .then(() => caches.open(LIB_CACHE))
      .then(c => c.delete("https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.23.2/babel.min.js"))
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", e => {
  if (e.data === "skipWaiting") self.skipWaiting();
});

// アプリ本体のURL（このフォルダの / と index.html）だけを対象にする
function isAppHtml(req) {
  const url = new URL(req.url), scope = new URL(self.registration.scope);
  return url.origin === scope.origin && (url.pathname === scope.pathname || url.pathname === scope.pathname + "index.html");
}

const APP_FILES = APP_ASSETS.map(a => new URL(a, self.location.href).href);
const HTML_WAIT_MS = 3000; // 回線が遅いとき、この時間を過ぎたら控えで起動する

// 新しいHTMLを取りに行く。間に合わなければ控えを返し、届いた分は次回のために控えておく
async function serveAppHtml(e) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match("./index.html");
  // no-cache: ブラウザ側に残った古いHTMLを使わず、毎回サーバーに新しいものがないか確認する
  const fresh = new Request(e.request.url, { cache: "no-cache", redirect: "manual", credentials: "same-origin" });
  const network = fetch(fresh).then(async res => {
    if (res.status === 200) await cache.put("./index.html", res.clone()).catch(() => {});
    return res;
  });
  if (!cached) return network;
  e.waitUntil(network.catch(() => {}));
  const timer = new Promise(r => setTimeout(() => r(null), HTML_WAIT_MS));
  const res = await Promise.race([network.catch(() => null), timer]);
  // 転送以外で200でない返事（404や500など）のときは、控えで起動できるようにする
  return res && (res.status === 200 || res.type === "opaqueredirect") ? res : cached;
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  if (isAppHtml(req)) { e.respondWith(serveAppHtml(e)); return; }
  // 扱うのは、このアプリのアイコンなどとライブラリだけ。ほかのページやほかのアプリの通信には関わらない
  const isLib = LIB_ASSETS.includes(req.url);
  if (req.mode === "navigate" || !(isLib || APP_FILES.includes(req.url))) return;
  e.respondWith((async () => {
    // 自分のキャッシュだけを見る（同じドメインのほかのアプリが保存した分は使わない）
    const cache = await caches.open(isLib ? LIB_CACHE : CACHE);
    const cached = await cache.match(req.url);
    if (cached) return cached;
    // ライブラリはcorsで取り直す（通常のscriptの取得では中身を確かめられず、控えに残せないため）
    const res = await fetch(isLib ? new Request(req.url, { mode: "cors", credentials: "omit" }) : req);
    if (res.status === 200 && (res.type === "basic" || res.type === "cors")) e.waitUntil(cache.put(req.url, res.clone()).catch(() => {}));
    return res;
  })());
});
