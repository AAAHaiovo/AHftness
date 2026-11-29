/* Service Worker —— 让 App 离线也能用
   策略：安装时把静态文件全部缓存；之后优先走缓存，后台悄悄更新。 */
var CACHE = "fitness-v29";
var ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=29",
  "./app.js?v=29",
  "./exercise-index.js?v=29",
  "./body-paths.js?v=29",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./ex-gifs/0314.gif",
  "./ex-gifs/0171.gif",
  "./ex-gifs/0025.gif",
  "./ex-gifs/0251.gif",
  "./ex-gifs/0651.gif",
  "./ex-gifs/3563.gif",
  "./ex-gifs/0027.gif",
  "./ex-gifs/0861.gif",
  "./ex-gifs/0238.gif",
  "./ex-gifs/1641.gif",
  "./ex-gifs/0334.gif",
  "./ex-gifs/0602.gif",
  "./ex-gifs/0085.gif",
  "./ex-gifs/0043.gif",
  "./ex-gifs/0472.gif",
  "./ex-gifs/2133.gif",
  "./ex-gifs/0175.gif",
  "./ex-gifs/0688.gif",
  "./ex-gifs/0047.gif",
  "./ex-gifs/0276.gif"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(ASSETS.map(function (u) {
        return c.add(new Request(u, { cache: "reload" })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (ks) {
      return Promise.all(ks.map(function (k) { if (k !== CACHE) return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* 以前这里有一条给 AI 大文件（tf.min.js + weights.bin，共 17.7MB）专用的分支。
     拍照识别已经去掉了，那两个文件不再用，分支一并删掉。
     （GitHub 上要是还留着它们，也不会再被下载。） */

  e.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.status === 200 && res.type === "basic") {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () {
        return hit || caches.match("./index.html");
      });
      return hit || net;
    })
  );
});
