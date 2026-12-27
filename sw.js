/* Service Worker —— 让 App 离线也能用
   策略：安装时把静态文件全部缓存；页面导航网络优先（更新更不容易卡），
   带版本号的静态文件缓存优先（离线仍能开）。 */
var CACHE = "fitness-v112";
var ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=112",
  "./auth.js?v=112",
  "./auth-ui.js?v=112",
  "./app.js?v=112",
  "./exercise-index.js?v=112",
  "./body-paths.js?v=112",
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
      })).then(function () {
        /* App 壳是必须的。只要有一个没缓存成功，就不要激活新 SW、
           也不要删旧缓存 —— 否则断网/弱网时可能只剩一个空壳。 */
        var critical = ["./", "./index.html", "./style.css?v=112", "./app.js?v=112",
          "./exercise-index.js?v=112", "./body-paths.js?v=112"];
        return Promise.all(critical.map(function (u) { return c.match(u); })).then(function (hits) {
          for (var i = 0; i < hits.length; i++) if (!hits[i]) throw new Error("critical cache missing");
        });
      });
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

  /* v110：3D 解剖模型（anatomy.glb 25MB + skeleton.glb 9.8MB）与 three.js 不走 SW ——
     不在 Cache Storage 里 clone / 存大文件（iOS Safari 的配额与流式 clone 容易把大请求卡住），
     直接交给浏览器网络 + HTTP 缓存。 */
  if (url.pathname.indexOf("/3d/") >= 0) return;

  /* 以前这里有一条给 AI 大文件（tf.min.js + weights.bin，共 17.7MB）专用的分支。
     拍照识别已经去掉了，那两个文件不再用，分支一并删掉。
     （GitHub 上要是还留着它们，也不会再被下载。） */

  /* 页面本身（导航）走「网络优先」：有网时永远拿最新 index.html，
     断网再退回缓存。避免旧缓存把整个 App 卡在“正在加载”。
     带版本号的 app.js / style.css 仍然缓存优先，离线也能开。 */
  if (req.mode === "navigate") {
    /* 页面导航改为「缓存优先 + 后台更新」：切回 App 重载时秒开缓存壳，不再等网络白屏 */
    e.respondWith(
      caches.match("./index.html").then(function (hit) {
        var net = fetch(req).then(function (res) {
          if (res && res.ok && res.type === "basic") {
            var copy = res.clone();
            caches.open(CACHE).then(function (c) { c.put("./index.html", copy); });
          }
          return res;
        }).catch(function () { return hit; });
        return hit || net;
      })
    );
    return;
  }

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
