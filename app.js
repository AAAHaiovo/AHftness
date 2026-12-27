/* ============================================================
   健身 App —— 单页应用
   数据全部存在手机本地（IndexedDB），不上传任何服务器
   ============================================================ */
(function () {
"use strict";

/* ============================================================
   0. 小工具
   ============================================================ */
var $ = function (s, r) { return (r || document).querySelector(s); };
function p2(n) { return (n < 10 ? "0" : "") + n; }
function ds(d) { d = d || new Date(); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); }
function parseD(s) { var a = s.split("-"); return new Date(+a[0], +a[1] - 1, +a[2]); }
function addD(s, n) { var d = parseD(s); d.setDate(d.getDate() + n); return ds(d); }
function daysBetween(a, b) { return Math.round((parseD(b) - parseD(a)) / 86400000); }
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]; }); }
function num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }
function fmt(v, d) { d = d == null ? 1 : d; var n = +v; return (Math.round(n * Math.pow(10, d)) / Math.pow(10, d)).toString(); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
/* v95 clarify：全中文界面不再混入 DAY —— 计划里的 "DAY 1" / "DAY 3A" 显示成「第 1 天」「第 3A 天」 */
function dayTabCN(tab) {
  var s = String(tab == null ? "" : tab);
  var m = s.match(/^DAY\s*(.+)$/i);
  return m ? "第 " + m[1] + " 天" : s;
}
/* 允许动作要点里使用 <b> 高亮，其余标签一律转义 */
function rich(s) { return esc(s).replace(/&lt;b&gt;/g, "<b>").replace(/&lt;\/b&gt;/g, "</b>"); }

var WD = ["日", "一", "二", "三", "四", "五", "六"];
var MON = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];

/* ============================================================
   1. 存储
   首选 IndexedDB（能存照片，容量大）。
   万一浏览器禁用 / 卡住 / 报错，自动降级到 localStorage，
   保证 App 至少能用（此时照片功能会不可用）。
   ============================================================ */
var Store = (function () {
  var dbp = null, broken = false, LS = "fitkv:";

  function lsGet(k) { try { var v = localStorage.getItem(LS + k); return v == null ? undefined : JSON.parse(v); } catch (e) { return undefined; } }
  function lsSet(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function lsDel(k) { try { localStorage.removeItem(LS + k); } catch (e) {} }
  function lsKeys() {
    var o = [];
    try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(LS) === 0) o.push(k.slice(LS.length)); } } catch (e) {}
    return o;
  }

  function open() {
    if (broken) return Promise.reject(new Error("idb off"));
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error("no idb")); return; }
      var done = false;
      /* 有些环境 open() 的回调永远不触发（比如 file:// 协议），加超时兜底 */
      var timer = setTimeout(function () { if (!done) { done = true; rej(new Error("idb timeout")); } }, 2000);
      var r;
      try { r = indexedDB.open("fitness-app", 1); } catch (e) { clearTimeout(timer); rej(e); return; }
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv"); };
      r.onsuccess = function () { if (done) return; done = true; clearTimeout(timer); res(r.result); };
      r.onerror = function () { if (done) return; done = true; clearTimeout(timer); rej(r.error || new Error("idb error")); };
      r.onblocked = function () { if (done) return; done = true; clearTimeout(timer); rej(new Error("idb blocked")); };
    }).catch(function (e) { broken = true; throw e; });
    return dbp;
  }

  function run(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction("kv", mode), st = t.objectStore("kv"), req = fn(st);
        t.oncomplete = function () { res(req ? req.result : undefined); };
        t.onerror = function () { rej(t.error); };
        t.onabort = function () { rej(t.error); };
      });
    });
  }

  return {
    ok: function () { return !broken; },
    get: function (k) {
      return run("readonly", function (s) { return s.get(k); }).catch(function () { return lsGet(k); });
    },
    set: function (k, v) {
      return run("readwrite", function (s) { return s.put(v, k); }).catch(function (e) {
        if (broken) {
          /* 降级模式：照片（Blob）存不进 localStorage */
          if (typeof Blob !== "undefined" && v instanceof Blob) return;
          if (!lsSet(k, v)) throw e;
          return;
        }
        throw e;
      });
    },
    del: function (k) {
      return run("readwrite", function (s) { return s.delete(k); }).catch(function () { lsDel(k); });
    },
    keys: function () {
      return run("readonly", function (s) { return s.getAllKeys(); }).catch(function () { return lsKeys(); });
    }
  };
})();

/* ============================================================
   2. 默认计划
   ============================================================ */
function EX(id, n, mg, s, r, c, b, rest) { return { id: id, n: n, mg: mg, s: s, r: r, c: c, b: b || "", rest: rest || 90 }; }

var DEFAULT_PLAN = {
  /* 计划换代号。手机上已经存了旧计划时，靠它决定要不要用新版覆盖。
     只改结构不改这个号，老用户永远看不到新计划。 */
  ver: 5,
  split: "三分化",
  splitPicked: true,
  /* 热身分五组：common = 每次必做（治体态）；d1–d4 = 当天专项（练哪就热哪）；
     ramp = 递增热身组（正式组之前的轻重量组）；after = 训练后静态拉伸。
     静态拉伸原来排在训练前 —— 会轻微掉力量，2026-10-16 挪到训练后了。 */
  warmup: {
    common: [
      "泡沫轴滚胸椎|10 次",
      "靠墙天使|2 × 10　激活下斜方",
      "单臂弹力带下拉|2 × 15　只做左侧 —— 左肩高，把它拉下来",
      "右侧耸肩|2 × 15　只做右侧 —— 右肩低，把它提起来",
      "下巴回收|2 × 10（停 3 秒）",
      "俯卧 Y-T-W|每个字母 × 10"
    ],
    d1: [
      "弹力带肩外旋|2 × 15 / 侧　肩袖预热，左肩弹响必做",
      "四点跪姿胸椎旋转|每侧 8 次",
      "肩胛俯卧撑（或推墙加一）|2 × 10　唤醒前锯肌",
      "空杆上斜卧推|2 × 10　过一遍沉肩压凳、肘 45°"
    ],
    d2: [
      "弹力带直臂下压|2 × 15　预演「背阔肌发力」",
      "肩胛引体 / 悬垂沉肩|2 × 8　专练「先把肩往下压」",
      "弹力带下拉|2 × 12",
      "悬垂放松|30 秒"
    ],
    d3: [
      "弹力带肩外旋|2 × 15 / 侧",
      "哑铃侧平举|1 × 15　用 4–5kg 只找「沉肩 + 肘带」",
      "面拉|1 × 15　用最轻重量只找「肘高 + 顶点外旋」"
    ],
    d4: [
      "髋绕环 / 90-90 转髋|每侧 8 次",
      "臀桥|2 × 15　先夹臀再顶",
      "蚌式|2 × 15 / 侧　臀中肌，防膝盖内扣",
      "靠墙踝背屈|每侧 10 次",
      "空杆深蹲 + 空杆 RDL|2 × 8 / 2 × 10　过一遍动作模式",
      "弹力带肩外旋|2 × 15 / 侧　这天后面还有实力推，肩袖要先热开"
    ],
    ramp: [
      "递增热身组|空杆/最轻 ×10 → 50% ×8 → 70% ×5 → 85% ×2 → 歇 2 分钟开练。只做当天第一个动作"
    ],
    after: [
      "门框胸大肌 / 胸小肌拉伸|每侧 30 秒 × 2",
      "上斜方拉伸|左 3 组 / 右 2 组 × 30 秒　左肩高，左边多拉",
      "肩胛提肌拉伸|左 3 组 / 右 2 组 × 30 秒　左肩高，左边多拉"
    ]
  },
  days: [
    {
      id: "d1", tab: "DAY 1", title: "胸 + 三头", short: "胸",
      hint: "弱点优先：上胸（动作 1、2 排最前，就因为它）",
      ex: [
        EX("e1", "上斜哑铃卧推", "胸", 4, "6–8", "对握 · 凳 30–40° · 肘 45° · <b>沉肩压凳</b>", "瓦氏呼吸", 150),
        EX("e2", "上斜绳索夹胸", "胸", 4, "12–15", "龙门架<b>低位</b>滑轮 · 肘角固定 · 往<b>下巴方向</b>夹 · 顶点双手<b>交叉过中线</b> · 夹紧 1 秒", "常规呼吸", 75),
        EX("e3", "平板杠铃卧推", "胸", 3, "6–8", "前臂垂直 · 触胸乳线 · 拇指绕杠", "瓦氏呼吸", 180),
        EX("e4", "双杠臂屈伸", "胸", 3, "8–10", "负 10kg · 略前倾 · <b>上臂平行即停</b>", "常规呼吸", 120),
        EX("e5", "绳索下压 / 碎颅者", "三头", 3, "10–12", "二选一 · <b>上臂固定不动</b>", "常规呼吸", 75)
      ]
    },
    {
      id: "d2", tab: "DAY 2", title: "背 + 二头", short: "背",
      hint: "先沉肩再屈肘（用肘尖往后扎）· 划船先送肩 · 下巴微收<br>单手的动作<b>先做右侧</b>（低的那侧），左边只做同样次数 —— 别让左肩抢戏",
      ex: [
        EX("e6", "引体向上", "背", 4, "6–10", "对握 · 1.5 倍肩宽 · <b>先沉肩再拉</b> · 5 秒下放", "吸一口就拉，顶点吐气", 150),
        EX("e7", "单手绳索下拉", "背", 4, "10–12/侧", "左右<b>交替</b>做 · 单手柄 · 肘<b>贴着身侧往下</b> · 拉到髋旁 · 顶点停 1 秒", "下拉呼气", 90),
        EX("e8", "杠铃划船", "背", 4, "6–8", "前倾 45° · <b>拉向肚脐</b> · 肘贴身", "瓦氏呼吸", 150),
        EX("e9", "坐姿绳索划船", "背", 3, "10–12", "V 把窄握 · <b>先送肩再拉</b> · 肘过躯干 · 停 1 秒", "常规呼吸", 90),
        EX("e10", "直臂下压", "背", 3, "12–15", "肘角不变 · 轻重量<b>找背阔肌感觉</b>", "常规呼吸", 60),
        EX("e11", "坐姿绳索二头弯举", "二头", 3, "8–12", "反握 / 对握<b>轮换</b> · 上臂贴死不摆", "常规呼吸", 60)
      ]
    },
    {
      id: "d3", tab: "DAY 3A", title: "肩 + 腹部", short: "肩",
      hint: "三天里的最后一天。练完这套<b>明天休息</b>，休息完从胸重新开始。",
      ex: [
        EX("e12", "哑铃侧平举", "肩", 4, "12–15", "倒水式 · <b>不过肩高</b> · 沉肩 · 用肘尖够天花板", "常规呼吸", 60),
        EX("e13", "面拉", "肩", 4, "15–20", "用<b>长绳</b> · 绳索<b>额头高</b> · 肘与肩同高 · <b>先拉开再外旋</b> · 停 1 秒", "常规呼吸", 60),
        EX("e14", "反向蝴蝶机", "肩", 3, "12–15", "胸贴垫 · <b>别耸肩</b> · 停 1 秒", "常规呼吸", 60),
        EX("e15", "实力推", "肩", 3, "6–8", "前臂垂直 · <b>核心收紧不许后仰</b>", "瓦氏呼吸", 150),
        EX("e22", "绳索卷腹", "核心", 3, "12–15", "含胸弓背 · <b>用腹肌把肘拉向膝盖</b> · 不是手臂在拉", "呼气发力，回来吸气", 60),
        EX("e20", "悬挂举腿", "核心", 3, "10", "<b>骨盆后倾</b>，不是单纯抬腿", "常规呼吸", 60),
        EX("e21", "农夫行走", "核心", 3, "40m", "沉肩 · 不摇晃 · <b>别让左肩往上顶</b> · 别憋气", "自然呼吸", 90)
      ]
    },
    {
      id: "d4", tab: "DAY 3B", title: "肩 + 腿 + 臀", short: "腿",
      hint: "和「DAY 3A · 肩 + 腹部」隔一轮轮着练。练完这套<b>明天休息</b>，休息完从胸重新开始。<br><b>肩在前、腿和臀在后</b> —— 肩练累了不妨碍腿蹬，反过来腿练到发抖再托举就很危险。",
      ex: [
        /* 肩的三个用新 id（e23–e25），不复用 d3 的 e12/e13/e15。
           findEx() 全计划找第一个同 id 的动作，两天共用一个 id 会让
           「那天几组」读到另一天的定义 —— 所以宁可拆成两套，各记各的历史。
           顺序跟 DAY 3A 保持一致：侧平举 → 面拉 → 反向蝴蝶机 → 实力推。
           四个都要有 —— DAY 3A 是四个，这里是同一套肩，不能少一个。 */
        EX("e23", "哑铃侧平举", "肩", 4, "12–15", "倒水式 · <b>不过肩高</b> · 沉肩 · 用肘尖够天花板", "常规呼吸", 60),
        EX("e24", "面拉", "肩", 4, "15–20", "用<b>长绳</b> · 绳索<b>额头高</b> · 肘与肩同高 · <b>先拉开再外旋</b> · 停 1 秒", "常规呼吸", 60),
        EX("e26", "反向蝴蝶机", "肩", 3, "12–15", "胸贴垫 · <b>别耸肩</b> · 停 1 秒", "常规呼吸", 60),
        EX("e25", "实力推", "肩", 3, "6–8", "前臂垂直 · <b>核心收紧不许后仰</b>", "瓦氏呼吸", 150),
        EX("e16", "杠铃臀推", "臀", 3, "12", "顶点<b>夹臀 2 秒</b> · 别顶过头", "常规呼吸", 90),
        EX("e17", "保加利亚分腿蹲", "腿", 3, "10/侧", "<b>左腿先做</b> · 躯干略前倾（偏臀）", "常规呼吸", 90),
        EX("e18", "罗马尼亚硬拉", "腿", 3, "10", "<b>双正握 + 助力带</b> · 膝角不变 · 髋往后推", "瓦氏呼吸", 150),
        EX("e19", "全幅度深蹲", "腿", 3, "8", "<b>高杠</b> · 大腿低于水平", "瓦氏呼吸", 180)
      ]
    }
  ],
  /* 轮转顺序。这里同时管「练哪天」和「哪天休息」——
     days 只放训练日，「休息」不是一天的动作表，所以单独写成这个序列。
     胸 → 背 → 肩+腹 → 休息 → 胸 → 背 → 肩+腿+臀 → 休息 → 循环（8 天一轮） */
  cycle: ["d1", "d2", "d3", "rest", "d1", "d2", "d4", "rest"]
};

/* 热身分组。第三个是弹层里分段控件用的短名（七个按钮挤不下长名字）。 */
var WARM_GROUPS = [
  ["common", "热身 · 每次必做", "每次"],
  ["d1", "热身 · DAY 1 胸+三头", "胸"],
  ["d2", "热身 · DAY 2 背+二头", "背"],
  ["d3", "热身 · DAY 3A 肩+腹", "肩"],
  ["d4", "热身 · DAY 3B 肩+腿+臀", "腿"],
  ["ramp", "热身 · 递增热身组", "递增"],
  ["after", "训练后拉伸", "训练后"]
];
/* 老版本的热身是一个整体数组（不分天）。手机上存过老计划时别让它炸 —— 当「每次必做」读。 */
function warmArr(k) {
  var w = D.plan && D.plan.warmup;
  if (!w) return [];
  if (Object.prototype.toString.call(w) === "[object Array]") return k === "common" ? w : [];
  return w[k] || [];
}
/* 写入前先确保这一组存在。warmArr 在「这一组还没建过」时会返回一个临时空数组，
   往它里面 push 是白 push —— 所以改动一律走这个。 */
function warmEnsure(k) {
  var w = D.plan.warmup;
  if (!w || Object.prototype.toString.call(w) === "[object Array]") {
    D.plan.warmup = { common: w || [] };
    w = D.plan.warmup;
  }
  if (!w[k]) w[k] = [];
  return w[k];
}
function warmRowHTML(w, big) {
  var p = w.split("|");
  return '<div class="row" data-warm="' + esc(p[0]) + '" role="button" tabindex="0"><div class="rl"><div class="rt"' + (big ? ' style="font-size:16px"' : "") + ">" +
    esc(p[0]) + '</div><div class="rs">' + esc(p[1] || "") + '</div></div><span class="chev" aria-hidden="true">›</span></div>';
}
function warmDesc(name) {
  var keys = ["common", "d1", "d2", "d3", "d4", "ramp", "after"];
  for (var i = 0; i < keys.length; i++) {
    var arr = warmArr(keys[i]);
    for (var j = 0; j < arr.length; j++) {
      var p = arr[j].split("|");
      if (p[0] === name) return p[1] || "";
    }
  }
  return "";
}
function openWarmDetail(name) {
  var wd = warmInfo(name);
  var hasDetail = !!wd;
  if (!wd) wd = { body: false };
  var desc = warmDesc(name);
  var h = "";
  h += '<div class="card"><div class="card-pad warm-head"><h2>' + esc(name) + "</h2>" +
    (desc ? '<div class="sub">' + esc(desc) + "</div>" : "") +
    (wd.tags && wd.tags.length ? '<div class="ex-tags">' + wd.tags.map(function (t, i) {
      return '<span class="ex-tag' + (i === 0 ? " on" : "") + '">' + esc(t) + "</span>";
    }).join("") + "</div>" : "") +
    "</div></div>";
  if (!hasDetail) h += '<div class="note">这个热身还没有内置的肌肉 / 功能性说明；演示可以手动加。</div>';

  var gif = warmGifInfo(name, wd);
  if (gif) {
    h += '<div class="ex-demo">' +
      '<div class="ex-demo-tile">' +
        (gif.local
          ? '<img id="exGifImg" src="' + gif.local + '" alt="' + esc(name) + ' 演示" loading="lazy">'
          : '<div class="ex-demo-loading ld" id="exGifLoading">正在加载演示…</div><img id="exGifImg" alt="' + esc(name) + ' 演示" hidden>') +
      '</div>' +
      '<span class="ex-demo-badge">3D 动画演示</span><span class="ex-demo-loop">循环</span>' +
      '<div class="ex-demo-cap"><span>红色 = 本次主要发力肌群</span><span>© Gym visual</span></div></div>';
    if (wd.demoNote) h += '<div class="note" style="margin-top:10px">' + esc(wd.demoNote) + "</div>";
    if (gif.manual) {
      h += '<div class="ex-demo-tools"><button data-warmgifchange="1">更换演示</button><button data-warmgifremove="1">移除</button></div>';
    }
  } else {
    h += '<div class="sec" style="margin-top:14px"><div class="note">这个热身还没有演示；需要的话可以手动选一个完全对应的，先看预览、确认后才加上。</div>' +
      '<div class="pad" style="margin-top:8px"><button class="btn sec sm" data-warmaddgif="1">添加演示动作</button></div></div>';
  }

  if (wd.body !== false) {
    h += '<div class="sec" style="margin-top:16px"><div class="sec-t">练哪里</div>' +
      '<div class="ex-muscle">' +
        '<div class="ex-body-map">' + bodyMapSVG(wd.view, wd.primary, wd.secondary) + '</div>' +
        '<div class="ex-muscle-info">' +
          '<div class="em-row"><span class="em-dot p"></span><div><small>主要</small><b>' + esc(wd.p) + '</b></div></div>' +
          '<div class="em-row"><span class="em-dot s"></span><div><small>协同</small><b>' + esc(wd.s) + '</b></div></div>' +
        '</div>' +
      '</div></div>';
  }

  /* 功能性放在步骤前面：先知道“练它有什么用”，再看怎么动 */
  if (wd.rehab && wd.rehab.length) {
    h += '<div class="sec" style="margin-top:16px"><div class="ex-rehab">' +
      '<div class="ex-rehab-h"><span class="ex-rehab-badge">功能性 / 适用</span><b>可以改善</b></div><ul>' +
      wd.rehab.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + '</ul></div></div>';
  }

  if (wd.steps && wd.steps.length) {
    h += '<div class="sec" style="margin-top:16px"><div class="sec-t">动作步骤</div>' +
      '<div class="card steps-card">' +
      wd.steps.map(function (s, i) {
        return '<div class="step"><span class="step-n">' + (i + 1) + '</span><p>' + esc(s) + "</p></div>";
      }).join("") +
      '<div class="steps-foot">热身 / 拉伸动作慢一点，有疼痛就停。</div></div></div>';
  }

  h += '<div class="ex-source">' + (gif ? "动作演示 © Gym visual · 数据集 hasaneyldrm/exercises-dataset；" : "") +
    (hasDetail
      ? "部位示意图来自 react-native-body-highlighter（MIT）。<br>肌肉与功能性按运动解剖 / 康复与体能资料（Physiopedia、ACE、JOSPT、Mount Sinai 等）整理。"
      : "这个热身项目前只有名称和说明。") + "</div>";
  openSheet("热身详情", h, null, "关闭");
  if (gif && gif.remote) loadRemoteGif(gif.id, gif.file);
  if (!gif || gif.manual) {
    $("#sheetBody").onclick = function (e) {
      if (e.target.closest("[data-warmaddgif]") || e.target.closest("[data-warmgifchange]")) {
        openWarmGifPicker(name); return;
      }
      if (e.target.closest("[data-warmgifremove]")) {
        if (D.plan.warmGifs) delete D.plan.warmGifs[name];
        save("plan");
        openWarmDetail(name);
      }
    };
  }
}

var MUSCLES = ["胸", "背", "肩", "三头", "二头", "腿", "臀", "核心"];

var DEFAULT_SETTINGS = {
  /* 身体数据 + 目标：设置里的「目标」窗口用 Mifflin-St Jeor 自动算。
     181cm / 70kg / 20 岁 / 中度活动 → BMR 1736，TDEE 2691；
     减脂 −400 → 目标 2291，训练日 2391、休息日 2191；蛋白 1.8g/kg = 126g。
     （只影响新装 / 清空数据后的默认值；已经存过的设置不会被覆盖，
       要改得自己去「设置 → 目标」里改。）*/
  sex: "male",          // male / female
  bodyHeight: 181,      // cm
  bodyWeight: 70,       // kg（算 BMR 用）
  bodyAge: 20,
  bodyWaist: 0,         // cm（选填）
  bodyChest: 0,         // cm（选填）
  bodyHip: 0,           // cm（选填）
  activity: 1.55,       // 1.2 / 1.375 / 1.55 / 1.725 / 1.9
  phase: "cut",         // cut / maintain / bulk
  phaseAdjust: 400,     // 减脂缺口或增肌盈余的绝对值
  proteinTarget: 126,   // g
  tdee: 2691,           // 每日总消耗 kcal（基础代谢 + 日常活动 + 训练）
  deficitTrain: 300,    // 训练日热量缺口；增肌时为负数（盈余）
  deficitRest: 500,     // 休息日热量缺口；增肌时为负数（盈余）
  weightTarget: 78,     // kg
  defaultRest: 90,      // 秒
  /* RIR（还能再做几次）那一列。默认关 —— 大部分人不用，
     留着白占一列、每组还多一个要跳过的框。设置里能开回来。
     已经填过的 RIR 数据不会丢，开了就还能看见。 */
  showRir: false,
  /* 训练反馈开关 */
  haptic: true,
  sound: true,
  voice: true,
  /* PR 个人纪录独立开关 */
  prAnim: true,
  prSound: false,
  prVibrate: true
};
/* 摄入目标不再固定填，改成按当天消耗倒推：消耗 − 缺口 */

/* ============================================================
   2b. 常吃清单（预置，第一次运行写进本机，之后你自己增删改）
   一份 = 一个常见份量（一碗 / 一盘 / 一个），不按克 —— 你不用称重。
   热量和蛋白都是估算值，觉得不对在 App 里点开就能改。
   ============================================================ */
var FOOD_CATS = [
  ["staple", "主食"], ["meat", "肉蛋豆"], ["veg", "蔬菜"], ["soup", "汤"],
  ["milk", "奶豆"], ["fruit", "水果"], ["snack", "点心加餐"]
];
function F(id, n, u, k, p, cat) { return { id: id, n: n, u: u, k: k, p: p, cat: cat, last: 0 }; }
var DEFAULT_FOODS = [
  /* 主食 */
  F("rice", "米饭", "碗", 230, 4, "staple"),
  F("congee", "粥", "碗", 90, 2, "staple"),
  F("mantou", "馒头", "个", 220, 7, "staple"),
  F("baozi", "包子", "个", 200, 6, "staple"),
  F("noodle", "面条", "碗", 280, 9, "staple"),
  F("dumpling", "饺子", "10个", 400, 15, "staple"),
  F("bread", "全麦面包", "片", 75, 3, "staple"),
  F("sweetpotato", "红薯", "个", 150, 2, "staple"),
  F("corn", "玉米", "根", 110, 3, "staple"),
  F("youtiao", "油条", "根", 230, 4, "staple"),
  /* 肉蛋豆 */
  F("chicken", "鸡胸肉", "份", 165, 31, "meat"),
  F("chickenleg", "煎鸡腿", "个", 220, 22, "meat"),
  F("egg", "鸡蛋", "个", 70, 6, "meat"),
  F("tomatoegg", "番茄炒蛋", "盘", 180, 10, "meat"),
  F("hongshao", "红烧肉", "份", 380, 12, "meat"),
  F("huiguo", "回锅肉", "份", 350, 12, "meat"),
  F("qinjiao", "青椒炒肉", "份", 220, 13, "meat"),
  F("pork", "猪肉", "份", 250, 18, "meat"),
  F("beef", "牛肉", "份", 200, 26, "meat"),
  F("fish_st", "清蒸鱼", "份", 180, 25, "meat"),
  F("fish_br", "红烧鱼", "份", 230, 24, "meat"),
  F("shrimp", "虾", "份", 100, 20, "meat"),
  F("tofu", "豆腐", "份", 120, 10, "meat"),
  F("mapo", "麻婆豆腐", "份", 240, 12, "meat"),
  F("ribs", "排骨", "份", 320, 18, "meat"),
  F("sausage", "香肠", "根", 130, 6, "meat"),
  /* 蔬菜 */
  F("greens", "炒青菜", "盘", 90, 3, "veg"),
  F("veggie", "清炒时蔬", "盘", 80, 3, "veg"),
  F("bean", "干煸豆角", "盘", 150, 4, "veg"),
  F("disanxian", "地三鲜", "盘", 220, 4, "veg"),
  F("cucumber", "凉拌黄瓜", "盘", 40, 1, "veg"),
  F("tomato_cold", "凉拌番茄", "盘", 50, 1, "veg"),
  /* 汤 */
  F("soup_seaweed", "紫菜蛋花汤", "碗", 60, 4, "soup"),
  F("soup_tomato", "番茄蛋汤", "碗", 70, 4, "soup"),
  F("soup_rib", "排骨汤", "碗", 120, 6, "soup"),
  F("soup_winter", "冬瓜汤", "碗", 50, 2, "soup"),
  /* 奶豆 */
  F("milk", "牛奶", "盒", 160, 8, "milk"),
  F("soymilk", "豆浆", "杯", 120, 7, "milk"),
  F("yogurt", "酸奶", "杯", 120, 5, "milk"),
  /* 水果 */
  F("apple", "苹果", "个", 90, 0, "fruit"),
  F("banana", "香蕉", "根", 105, 1, "fruit"),
  F("orange", "橙子", "个", 60, 1, "fruit"),
  /* 点心加餐 */
  F("nuts", "坚果", "把", 180, 5, "snack"),
  F("jianbing", "煎饼果子", "个", 400, 12, "snack"),
  F("milktea", "奶茶", "杯", 350, 3, "snack"),
  F("cake", "蛋糕", "块", 300, 4, "snack"),
  F("chips", "薯片", "包", 300, 3, "snack")
];

/* ============================================================
   3. 状态
   ============================================================ */
var D = {                       // 数据（持久化）
  plan: null,
  logs: {},                     // "2026-10-15" -> {dayId, start, end, ex:{eid:[{w,r,rir,d}]}, note}
  weight: {},                   // "2026-10-15" -> 70.2
  body: {},                     // "2026-10-15" -> {waist: 80, chest: 98, hip: 92}（围度历史，单位 cm）
  nutri: {},                    // "2026-10-15" -> {p: 130, k: 2600}
  settings: null,
  photoMeta: [],                // [{id, date, pose}]
  foods: [],                    // 常吃清单 [{id,n,u,k,p,cat,last}]
  meals: [],                    // 每顿流水 [{id,date,meal,foods:[…],k,p}]
  pr: null                      // 个人纪录：{ seeded, recs:{eid:{weight,reps,e1rm,volume}}, log:[…], goals:{date:phase} }
};

var U = {                       // 界面状态（不持久化）
  tab: "train",
  bodySeg: "weight",
  measureTab: "waist",          // 身体页「围度」里当前画的指标：waist / chest / hip
  calSeg: "month",
  calMonth: null,               // Date，当月第一天
  selDate: ds(),
  focus: null,                  // {eid, si}
  delArm: null,                 // 待确认删除的动作 id（第一次点 ✕ 只是上膛）
  urls: [],                     // 照片 objectURL 缓存
  mealDraft: null,              // 「记一顿」的草稿，来回切层不丢已选的东西
  foodCat: "all",               // 「全部食物」里选中的分类（all = 全部）
  planDay: null,                // 计划页顶部选中的那一天（d1–d4 / rest）
  pickedDay: null,              // 「换一天」选的训练日；还没真正开始训练时不写 logs
  calPickYear: null,            // 日历长按年月时，选择器里的年份
  warmOpen: false,              // 训练页「热身与拉伸」是否展开（看详情回来还保持展开）
  endArmed: false,              // v96：底部「结束今天的训练」已点过一次，正等着再点一次确认
  foodQ: "",                    // 「记一顿」搜索框里的字（切分类/点菜都不清空）
  focusPick: false,             // 专注模式里是否开着「换动作」面板
  trainSeg: "plan",             // 训练页顶部：plan = 计划 / lib = 动作库
  libPart: "all",               // 动作库左栏选中的部位
  libQ: "",                     // 动作库左栏搜索框里的字（只搜名称）
  libLimit: 60,                 // 动作库右栏当前显示多少条
  planEdit: false               // 计划页左栏是否处于「批量改训练日名称」编辑态
};

var READY = false;

/* v96（F10）：结束训练不再一触即发。第一次点底部大按钮 → 变成「再点一次 · 确认结束训练」，
   4 秒内再点一次才真正结束；期间点了别的控件 / 切页 / 超时都会自动取消（只写回按钮本身，不重绘整页）。 */
var endArmT = null;
function disarmEnd() {
  clearTimeout(endArmT);
  if (!U.endArmed) return;
  U.endArmed = false;
  var b = document.querySelector('.pad [data-act="end"]');
  if (b) { b.className = "btn"; b.textContent = "结束今天的训练"; }
}

/* ---------- 读写 ---------- */
function loadAll() {
  return Promise.all([
    Store.get("plan"), Store.get("logs"), Store.get("weight"),
    Store.get("nutri"), Store.get("settings"), Store.get("photoMeta"),
    Store.get("foods"), Store.get("meals"), Store.get("pr"), Store.get("body")
  ]).then(function (r) {
    /* 老计划没有 ver（当 1 看），比新版旧就整体换成新版。
       训练记录按动作 id 存，跟计划结构无关，所以换计划不会丢历史。 */
    var storedPlan = r[0];
    if (!storedPlan || (storedPlan.ver || 1) < DEFAULT_PLAN.ver) {
      D.plan = JSON.parse(JSON.stringify(DEFAULT_PLAN));
      if (storedPlan) save("plan");
    } else {
      D.plan = storedPlan;
    }
    D.logs = r[1] || {};
    D.weight = r[2] || {};
    /* 已有身体体重记录时，以身体页最新体重为准同步档案体重 */
    (function () {
      var lw = latestBodyWeight();
      if (lw != null) syncProfileWeight(lw);
    })();
    D.nutri = r[3] || {};
    D.settings = Object.assign({}, DEFAULT_SETTINGS, r[4] || {});
    (function () {
      var lwS = latestBodyWeight();
      if (lwS != null && num(D.settings.bodyWeight) !== lwS) {
        D.settings.bodyWeight = lwS;
        save("settings");
      }
    })();
    /* 老数据没有 tdeeAuto：用设置里的体重推断它是不是自动算的。
       设置里的体重就是目标页填的那个，不会被每日体重覆盖。 */
    if (typeof D.settings.tdeeAuto !== "boolean") {
      var oldW = num(D.settings.bodyWeight) || 70;
      D.settings.tdeeAuto = Math.abs(num(D.settings.tdee) - autoTdeeForWeight(oldW)) <= 30;
      save("settings");
    }
    D.photoMeta = r[5] || [];
    /* r[6] 为 null 才是「从没存过」→ 播种预置清单。
       你自己把它删光了会是 []，那种情况不再播种，免得删一个回来一个。 */
    D.foods = r[6] == null ? JSON.parse(JSON.stringify(DEFAULT_FOODS)) : r[6];
    if (r[6] == null) save("foods");
    D.meals = r[7] || [];
    D.pr = r[8] || null;
    D.body = (r[9] && typeof r[9] === "object") ? r[9] : {};
    /* 老用户的历史训练记录先跑一遍，生成各动作的历史最好成绩（不写 logs、不改历史） */
    try { prSeedFromLogs(); } catch (e) { console.warn("pr seed failed", e); }
    U.calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    READY = true;
  });
}
var saveWarned = false;
function save(k) {
  return Store.set(k, D[k]).catch(function (e) {
    if (e && e.name === "QuotaExceededError") {
      if (!saveWarned) { saveWarned = true; toast("手机存储满了，删几张照片或导出备份"); }
    }
  });
}

/* ---------- 查询 ---------- */
function allEx() {
  var out = [];
  D.plan.days.forEach(function (d) { d.ex.forEach(function (e) { out.push(e); }); });
  return out;
}
function findEx(id) {
  var a = allEx();
  for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i];
  return null;
}
function findDay(id) {
  for (var i = 0; i < D.plan.days.length; i++) if (D.plan.days[i].id === id) return D.plan.days[i];
  return null;
}
/* 最近一次训练日期（含今天之前） */
function lastLogDate(before) {
  var ks = Object.keys(D.logs).filter(function (d) { return D.logs[d] && D.logs[d].dayId; }).sort();
  for (var i = ks.length - 1; i >= 0; i--) if (!before || ks[i] < before) return ks[i];
  return null;
}
/* 轮转序列。老计划里没有 cycle 这个字段，退回「一天接一天、没有休息」的老算法，
   免得读旧数据时炸掉。 */
function planCycle() {
  var c = D.plan && D.plan.cycle;
  if (c && c.length) return c;
  return D.plan.days.map(function (d) { return d.id; });
}
/* 今天停在循环的第几格。
   今天有记录就按记录；否则拿上次训练在循环里的位置，往后推「隔了几天」。
   关键：推的是日历天数，不是「练了几次」—— 因为休息日不产生记录，
   按次数推的话第二天会卡在休息这一格出不去。
   休息日要用这个下标算「下一次练哪天」—— 循环里有两个「休息」，
   不能拿 indexOf("rest") 去猜是哪一格。 */
function todayCycleIndex() {
  var t = ds();
  var cyc = planCycle();
  if (!cyc.length) return 0;
  if (D.logs[t] && D.logs[t].dayId) {
    var i0 = cyc.indexOf(D.logs[t].dayId);
    return i0 < 0 ? 0 : i0;
  }
  var prev = lastLogDate(t);
  if (!prev) return 0;
  var pos = cyc.indexOf(D.logs[prev].dayId);
  if (pos < 0) return 0;             /* 上次那天不在循环里（换过计划/手选过）→ 从头上算 */
  var gap = daysBetween(prev, t);
  if (gap < 1) gap = 1;
  return (pos + gap) % cyc.length;
}
/* 今天该练哪天（或「休息」） */
function todayDayId() {
  var t = ds();
  if (D.logs[t] && D.logs[t].dayId) return D.logs[t].dayId;
  if (U.pickedDay && findDay(U.pickedDay)) return U.pickedDay;
  return planCycle()[todayCycleIndex()];
}
/* 该动作上一次的记录 */
function lastRecord(eid, beforeDate) {
  var ks = Object.keys(D.logs).sort();
  for (var i = ks.length - 1; i >= 0; i--) {
    var d = ks[i];
    if (beforeDate && d >= beforeDate) continue;
    var lg = D.logs[d];
    if (!lg || !lg.ex || !lg.ex[eid]) continue;
    var sets = lg.ex[eid].filter(function (s) { return (s.w || s.r) && !isWarmupSet(s); });
    if (sets.length) return { date: d, sets: sets };
  }
  return null;
}
/* 上次第 i 组；上次没做到那么多组，就沿用上次最后一组。
   灰字预填和「点 ✓ 直接记」都走这一条，保证格子写的是什么、点下去记的就是什么。 */
function lastSetSrc(last, i) {
  if (!last || !last.sets || !last.sets.length) return null;
  return last.sets[i] || last.sets[last.sets.length - 1];
}
/* 历史最好 e1RM（Epley） */
function bestE1RM(eid, excludeDate) {
  var best = 0;
  Object.keys(D.logs).forEach(function (d) {
    if (d === excludeDate) return;
    var lg = D.logs[d];
    if (!lg || !lg.ex || !lg.ex[eid]) return;
    lg.ex[eid].forEach(function (s) {
      if (isWarmupSet(s)) return;
      var w = num(s.w), r = parseInt(s.r, 10);
      if (w > 0 && r > 0) best = Math.max(best, w * (1 + r / 30));
    });
  });
  return best;
}
function logSets(lg, eid) { return (lg.ex && lg.ex[eid]) || []; }
function sessionVolume(lg) {
  var v = 0;
  Object.keys(lg.ex || {}).forEach(function (eid) {
    lg.ex[eid].forEach(function (s) { if (s.d && !isWarmupSet(s)) v += num(s.w) * parseInt(s.r, 10) || 0; });
  });
  return v;
}
function sessionSets(lg) {
  var n = 0;
  Object.keys(lg.ex || {}).forEach(function (eid) {
    lg.ex[eid].forEach(function (s) { if (s.d && !isWarmupSet(s)) n++; });
  });
  return n;
}
/* 7 日均线 */
function weightMA() {
  var ks = Object.keys(D.weight).sort();
  var out = [];
  for (var i = 0; i < ks.length; i++) {
    var from = addD(ks[i], -6), sum = 0, c = 0;
    for (var j = 0; j < ks.length; j++) {
      if (ks[j] >= from && ks[j] <= ks[i]) { sum += D.weight[ks[j]]; c++; }
    }
    out.push({ x: ks[i], y: sum / c });
  }
  return out;
}

/* ---------- 部位配色 / 当天热量 ---------- */
/* 部位名 → CSS 类名后缀。中文直接当类名能用，但映射一次更保险。 */
var MG_KEY = { "胸": "chest", "背": "back", "肩": "shoulder", "三头": "tri", "二头": "bi", "腿": "leg", "臀": "glute", "核心": "core" };
function mgKey(mg) { return MG_KEY[mg] || "other"; }
/* 某个部位在这天练几组 */
function dayMuscles(day) {
  var out = [], map = {};
  day.ex.forEach(function (e) {
    if (!map[e.mg]) { map[e.mg] = { mg: e.mg, n: 0, sets: 0 }; out.push(map[e.mg]); }
    map[e.mg].n++; map[e.mg].sets += e.s;
  });
  return out;
}
function mgChipsHTML(list) {
  return list.map(function (m) {
    return '<span class="mg-chip ' + mgKey(m.mg) + '">' + esc(m.mg) + "<s>" + m.n + "</s></span>";
  }).join("");
}

/* 某一天算训练日还是休息日。
   1) 用户自己切过 → 听用户的（这是唯一能覆盖自动判断的口子）
   2) 那天有训练记录 → 训练日
   3) 就是今天 → 直接问循环。所以早上还没点「开始」的时候，
      饮食页就已经按「今天练还是今天休」给目标了，
      不会出现「今天要练、饮食页却按休息日 −500 算」这种对不上的情况。
   4) 其它（过去某天、没记录）→ 当休息日 */
function dayMode(date) {
  var n = D.nutri[date];
  if (n && (n.mode === "train" || n.mode === "rest")) return n.mode;
  if (D.logs[date]) return "train";
  if (date === ds()) {
    var did = todayDayId();
    if (did === "rest") return "rest";
    if (findDay(did)) return "train";
  }
  return "rest";
}
/* 当天的体重：今天填了就用今天的；没填就用今天之前最近的一次；
   一次都没填才退回设置里的体重。 */
function weightForDate(date) {
  var d = date || ds();
  var w = D.weight || {};
  var exact = num(w[d]);
  if (exact > 0) return exact;
  var best = null;
  Object.keys(w).forEach(function (k) {
    if (k <= d && num(w[k]) > 0 && (!best || k > best)) best = k;
  });
  if (best) return num(w[best]);
  return num(D.settings && D.settings.bodyWeight) || 70;
}
function autoTdeeForWeight(weight) {
  var s = D.settings || {};
  var w = num(weight) || 70;
  var h = num(s.bodyHeight) || 181;
  var age = num(s.bodyAge) || 20;
  var act = num(s.activity) || 1.55;
  var bmr = 10 * w + 6.25 * h - 5 * age + (s.sex === "female" ? -161 : 5);
  return bmr * act;
}
/* 高级里手动改过 TDEE 的，就按手动的；否则跟着体重自动算。
   老数据没有 tdeeAuto 标记：跟按体重算出来的值差得不多就当自动。 */
function tdeeAutoOn() {
  var s = D.settings || {};
  if (s.tdeeAuto === true) return true;
  if (s.tdeeAuto === false) return false;
  var auto = autoTdeeForWeight(num(s.bodyWeight) || 70);
  return Math.abs(num(s.tdee) - auto) <= 30;
}
function tdeeForDate(date) {
  if (!tdeeAutoOn()) return num(D.settings.tdee) || DEFAULT_SETTINGS.tdee;
  return autoTdeeForWeight(weightForDate(date));
}
/* 当天摄入目标 = 每日总消耗（按体重自动算）− 当天缺口 */
function kcalTargetFor(date) {
  var s = D.settings;
  var t = tdeeForDate(date) - (dayMode(date) === "train" ? num(s.deficitTrain) : num(s.deficitRest));
  return Math.round(Math.max(800, t));   /* 缺口填得比消耗还大时兜一下，别出现负数 */
}
/* 缺口为正显示「−300」，增肌负数显示「+400」 */
function deficitTxt(n) {
  n = num(n);
  if (n > 0) return "−" + Math.round(n);
  if (n < 0) return "+" + Math.round(-n);
  return "0";
}

/* 动作要点按「·」拆成小药丸，居中整齐分布，不再是一长条左对齐的灰字 */
function cueChips(s) {
  var parts = String(s == null ? "" : s).split("·").map(function (p) { return p.trim(); }).filter(Boolean);
  if (!parts.length) return "";
  return '<div class="cue-chips">' + parts.map(function (p) {
    return '<span class="cue-chip">' + rich(p) + "</span>";
  }).join('<span class="cue-dot">·</span>') + "</div>";
}

/* ---------- 训练记录 ---------- */
function ensureLog(date, dayId) {
  if (!D.logs[date]) {
    /* 「休息」不是一天的动作表，绝不能当成训练记录存下来 ——
       否则日历里会出现一条显示成 "rest" 的训练。真从休息日误触进来，
       退到循环里的第一个训练日。 */
    var id = dayId || todayDayId();
    if (id === "rest") id = planCycle()[0];
    D.logs[date] = { dayId: id, start: Date.now(), end: null, ex: {}, note: "" };
  }
  return D.logs[date];
}
function ensureSets(date, ex) {
  var lg = D.logs[date];
  if (!lg.ex[ex.id]) lg.ex[ex.id] = [];
  var arr = lg.ex[ex.id];
  while (arr.length < ex.s) arr.push({ w: "", r: "", rir: "", d: false });
  while (arr.length > ex.s) arr.pop();
  return arr;
}

/* ============================================================
   4. 图表（纯 SVG）
   ============================================================ */
function svgLine(series, opt) {
  opt = opt || {};
  var W = 340, H = opt.h || 168, PL = 34, PR = 10, PT = 14, PB = 24;
  var all = [];
  series.forEach(function (s) { s.vals.forEach(function (v) { all.push(v); }); });
  if (all.length < 1) return "";
  var xs = all.map(function (v) { return v.x; }), ys = all.map(function (v) { return v.y; });
  var x0 = xs.reduce(function (a, b) { return a < b ? a : b; });
  var x1 = xs.reduce(function (a, b) { return a > b ? a : b; });
  var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  var pad = (y1 - y0) * 0.15; y0 -= pad; y1 += pad;
  var iw = W - PL - PR, ih = H - PT - PB;
  function X(x) { return PL + (x - x0) / ((x1 - x0) || 1) * iw; }
  function Y(y) { return H - PB - (y - y0) / (y1 - y0) * ih; }

  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">';
  for (var i = 0; i <= 3; i++) {
    var yy = PT + i * ih / 3, val = y1 - i * (y1 - y0) / 3;
    s += '<line class="chart-grid" x1="' + PL + '" y1="' + yy.toFixed(1) + '" x2="' + (W - PR) + '" y2="' + yy.toFixed(1) + '" stroke-width="1"/>';
    s += '<text class="chart-axis" x="' + (PL - 6) + '" y="' + (yy + 3.5).toFixed(1) + '" font-size="9.5" text-anchor="end">' + fmt(val, val > 100 ? 0 : 1) + '</text>';
  }
  series.forEach(function (ser) {
    if (!ser.vals.length) return;
    var pts = ser.vals.map(function (v) { return X(v.x).toFixed(1) + "," + Y(v.y).toFixed(1); });
    if (ser.fill && ser.vals.length > 1) {
      var f = "M" + PL + "," + (H - PB) + "L" + pts.join("L") + "L" + X(ser.vals[ser.vals.length - 1].x).toFixed(1) + "," + (H - PB) + "Z";
      s += '<path d="' + f + '" style="fill:' + (ser.color || "var(--blue)") + '" opacity="0.10"/>';
    }
    if (ser.vals.length === 1) {
      s += '<circle cx="' + X(ser.vals[0].x).toFixed(1) + '" cy="' + Y(ser.vals[0].y).toFixed(1) + '" r="3.5" style="fill:' + (ser.color || "var(--blue)") + '"/>';
    } else {
      s += '<polyline points="' + pts.join(" ") + '" fill="none" style="stroke:' + (ser.color || "var(--blue)") + '" stroke-width="' + (ser.w || 2) + '" stroke-linejoin="round" stroke-linecap="round"' + (ser.dash ? ' stroke-dasharray="4 3"' : '') + '/>';
      var last = ser.vals[ser.vals.length - 1];
      if (ser.dot !== false) s += '<circle cx="' + X(last.x).toFixed(1) + '" cy="' + Y(last.y).toFixed(1) + '" r="3.2" style="fill:' + (ser.color || "var(--blue)") + '"/>';
    }
  });
  /* X 轴标签：首 / 中 / 尾 */
  var ticks = [0, Math.floor((x1 - x0) / 2), x1];
  var seen = {};
  ticks.forEach(function (t, i) {
    if (seen[t]) return; seen[t] = 1;
    var d = parseD(tStr(t));
    var lb = (d.getMonth() + 1) + "/" + d.getDate();
    var anc = i === 0 ? "start" : (i === 2 ? "end" : "middle");
    var xx = clamp(X(t), PL, W - PR);
    s += '<text class="chart-axis" x="' + xx.toFixed(1) + '" y="' + (H - 7) + '" font-size="9.5" text-anchor="' + anc + '">' + lb + '</text>';
  });
  function tStr(n) {
    /* x 轴存的是「第几天」的序号，这里换算回日期 */
    return ds(new Date(opt.baseTime + n * 86400000));
  }
  return s + "</svg>";
}

/* 环形进度 */
function svgRing(pct, color, size) {
  size = size || 104;
  var r = size / 2 - 8, c = 2 * Math.PI * r;
  pct = clamp(num(pct), 0, 1);   /* NaN 过 clamp 还是 NaN，会让 dashoffset 变成非法值，圆环被画满 */
  /* 用「整圈 dasharray + 变化的 dashoffset」画弧：
     百分比变化时只改 dashoffset，CSS 就能把彩色圆弧平滑地拉长 / 缩短。
     pct = 0 时也保留这个圆（整圈偏移出视野），方便从 0 开始长出颜色。 */
  var fill = '<circle class="ring-fill" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none"' +
    ' style="stroke:' + color + ';stroke-dasharray:' + c.toFixed(1) + ';stroke-dashoffset:' + (c * (1 - pct)).toFixed(1) + '"' +
    ' stroke-width="9" stroke-linecap="round"/>';
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' +
    '<circle class="ring-track" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke-width="9"/>' +
    fill + '</svg>';
}

/* ============================================================
   5. 休息倒计时
   ============================================================ */
/* 锁屏 / 灵动岛实时倒计时：通过 iOS 原生壳的 live 消息桥驱动 ActivityKit。
   浏览器 / PWA 里没有这个 handler，post 是空操作，不影响任何功能。 */
var LiveAct = {
  post: function (msg) {
    try {
      var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.live;
      if (h) h.postMessage(msg);
    } catch (e) {}
  },
  start: function (sec, exercise, setLabel) {
    this.post({ action: "start", restTotal: sec, endAt: Date.now() + sec * 1000, exercise: exercise || "组间休息", setLabel: setLabel || "" });
  },
  update: function (sec, endAt, exercise, setLabel) {
    this.post({ action: "update", restTotal: sec, endAt: endAt || (Date.now() + sec * 1000), exercise: exercise || "组间休息", setLabel: setLabel || "" });
  },
  stop: function () { this.post({ action: "end" }); }
};

var Rest = (function () {
  var endAt = 0, total = 0, tick = null, wakeLock = null, liveLabel = "", liveSet = "", lastSec = -1;
  function el() { return $("#restBar"); }
  /* 计时条是 fixed 的，会盖住页面最后几十像素。body 上挂个类把底部留白撑开，
     否则最后一组的输入框永远被压在半透明黑条下面。 */
  function postNativeResting(on) {
    try {
      var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ui;
      if (h) h.postMessage({ type: "resting", on: !!on });
    } catch (e) {}
  }
  function show(on) {
    el().hidden = !on;
    if (!on) el().classList.remove("ending");
    document.body.classList.toggle("resting", on);
    postNativeResting(on);
    syncViewScroll();
  }
  function start(sec, label) {
    total = sec; endAt = Date.now() + sec * 1000; lastSec = -1;
    liveLabel = label || "组间休息"; liveSet = "";
    $("#restLabel").textContent = liveLabel;
    show(true); paint();
    if (tick) clearInterval(tick);
    tick = setInterval(paint, 200);
    keepAwake(true);
    LiveAct.start(sec, liveLabel, liveSet);
  }
  function paint() {
    var left = Math.max(0, Math.round((endAt - Date.now()) / 1000));
    if (left !== lastSec) {
      lastSec = left;
      if (left <= 3 && left > 0) tickSound();
    }
    var m = Math.floor(left / 60), s = left % 60;
    $("#restTime").textContent = m + ":" + p2(s);
    var rbar = el(); if (rbar) rbar.classList.toggle("ending", left > 0 && left <= 10);
    var pct = total ? clamp(1 - left / total, 0, 1) : 0;
    $("#restFill").style.width = (pct * 100) + "%";
    if (left <= 0) { finish(); }
  }
  function finish() {
    if (tick) { clearInterval(tick); tick = null; }
    beep(); vibrate([120, 60, 120]);
    speak("休息结束，准备下一组");
    toast("休息结束，下一组！");
    stop();
  }
  function stop() {
    if (tick) { clearInterval(tick); tick = null; }
    show(false);
    keepAwake(false);
    LiveAct.stop();
  }
  function add(sec) { endAt += sec * 1000; total += sec; paint(); LiveAct.update(total, endAt, liveLabel, liveSet); }
  function keepAwake(on) {
    try {
      if (on && "wakeLock" in navigator && !wakeLock) {
        navigator.wakeLock.request("screen").then(function (w) { wakeLock = w; w.addEventListener("release", function () { wakeLock = null; }); }).catch(function () {});
      } else if (!on && wakeLock) { wakeLock.release().catch(function () {}); wakeLock = null; }
    } catch (e) {}
  }
  /* 系统在 App 退到后台时会自动把「屏幕常亮」放掉（iOS 尤其如此），
     切回来不会自己恢复 —— 结果就是休息到一半屏幕自己黑了。
     所以每次回到前台，只要计时还在跑，就重新申请一次，并立刻补画一遍
     （补画还会顺手处理「计时其实早就结束了」：paint() 里到点就 finish()）。*/
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && tick) { keepAwake(true); paint(); }
  });
  return { start: start, stop: stop, add: add, keepAwake: keepAwake };
})();

var audioCtx = null;
function beep() {
  if (D.settings && D.settings.sound === false) return;
  /* 有原生桥时交给 TrainingSFX（AVAudioSession mixWithOthers），提示音与 Apple Music 同时响 */
  if (window.AHMusic && AHMusic.sfx && AHMusic.sfx("beep", 0.8)) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    var t = audioCtx.currentTime;
    [0, 0.18, 0.36].forEach(function (off, i) {
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = i === 2 ? 1180 : 880;
      g.gain.setValueAtTime(0, t + off);
      g.gain.linearRampToValueAtTime(0.32, t + off + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.15);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t + off); o.stop(t + off + 0.17);
    });
  } catch (e) {}
}
/* 休息最后 3 秒的轻滴答 */
function tickSound() {
  if (D.settings && D.settings.sound === false) return;
  if (window.AHMusic && AHMusic.sfx && AHMusic.sfx("tick", 0.45)) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    var t = audioCtx.currentTime;
    var o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = "sine"; o.frequency.value = 1320;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.12, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + 0.07);
  } catch (e) {}
}
function vibrate(p) {
  if (D.settings && D.settings.haptic === false) return;
  try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) {}
}
function speak(txt) {
  if (D.settings && D.settings.voice === false) return;
  try {
    if (!("speechSynthesis" in window) || !window.SpeechSynthesisUtterance) return;
    var u = new SpeechSynthesisUtterance(txt);
    u.lang = "zh-CN"; u.rate = 1.06; u.volume = .85;
    window.speechSynthesis.speak(u);
  } catch (e) {}
}

/* 休息倒计时响铃时，距离你上次点屏幕可能已经过去两分钟了。
   iOS 不允许在「没有用户操作」的时候启动音频，所以必须趁你第一次点屏幕
   就把音频通道打开，否则倒计时结束那一下是哑的。 */
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    /* iOS 要真播过一个声音才算解锁，放一段静音 */
    var b = audioCtx.createBuffer(1, 1, 22050);
    var s = audioCtx.createBufferSource();
    s.buffer = b; s.connect(audioCtx.destination); s.start(0);
  } catch (e) {}
}
["pointerdown", "touchstart", "click", "keydown"].forEach(function (ev) {
  document.addEventListener(ev, unlockAudio, { once: true, passive: true });
});

/* ============================================================
   6. 轻提示
   ============================================================ */
var toastT = null;
function toast(msg, cls, action) {
  var t = $("#toast");
  clearTimeout(toastT);
  if (action) {
    t.innerHTML = '<span class="tx">' + esc(msg) + '</span><button class="toast-act-btn" id="toastAct">' +
      esc(action.label) + "</button>";
    t.className = "toast toast-act" + (cls ? " " + cls : "");
    t.hidden = false;
    var b = $("#toastAct");
    if (b) b.onclick = function () {
      t.hidden = true;
      clearTimeout(toastT);
      if (action.onClick) action.onClick();
    };
    toastT = setTimeout(function () { t.hidden = true; }, action.duration || 5200);
    return;
  }
  t.textContent = msg;
  t.className = "toast" + (cls ? " " + cls : "");
  t.hidden = false;
  toastT = setTimeout(function () { t.hidden = true; }, 2200);
}

/* ============================================================
   7. 弹层
   ============================================================ */
var sheetOnDone = null;
/* 顶部「取消」的替身：预览演示时点取消 = 退回动作库，而不是直接关掉整个弹层。 */
var sheetOnCancel = null;
/* 弹层内部原地重绘用的。加/删/排序动作后要刷新列表，但不想把弹层关掉重开。 */
var sheetRefresh = null;
/* 关闭时有一段 300ms 的等待（等下滑动画走完再清空内容）。
   如果这 300ms 里又打开了下一层（比如「选演示」选完立刻回到动作详情），
   那个旧的定时器会把新弹层的内容清掉 —— 所以开新层时要先把它取消。 */
var sheetCloseT = null;
function refreshSheet() {
  if (!sheetRefresh) return;
  var sb = $("#sheetBody"), y = sb.scrollTop;   /* 记住滚到哪了…… */
  sb.innerHTML = sheetRefresh();
  initSegIndicators();
  sb.scrollTop = y;                             /* ……重绘完还回去，别弹回顶部 */
}

function openSheet(title, bodyHTML, onDone, doneLabel, opts) {
  var w = $("#sheetWrap");
  /* 记一顿用的全屏变体：头尾固定、只有列表滚。
     其他调用方不传 opts → 修饰类被摘掉 → 行为不变。 */
  $("#sheet").classList.toggle("sheet-full", !!(opts && opts.full));
  if (sheetCloseT) { clearTimeout(sheetCloseT); sheetCloseT = null; }
  var wasOpen = !w.hidden && w.classList.contains("on");
  $("#sheetTitle").textContent = title || "";
  var sb = $("#sheetBody");
  sb.onclick = null;          /* 清掉上一个弹层挂的处理函数，避免串台 */
  sb.oninput = null;          /* 同理。营养弹层用 oninput 做实时预览，不清会跟到下一个弹层 */
  sheetRefresh = null;        /* 同理，别让上一个弹层的重绘函数跟过来 */
  sheetOnCancel = null;
  sb.scrollTop = 0;
  sb.innerHTML = bodyHTML;
  initSegIndicators();
  /* 已经从底部弹着的时候再开一层（比如记一顿 → 编辑常吃），
     内容轻轻换过去；从关闭状态打开则交给弹层自己的上滑动画。 */
  if (wasOpen) {
    sb.classList.remove("sheet-swap");
    void sb.offsetWidth;
    sb.classList.add("sheet-swap");
  }
  /* 上一次弹层可能把顶栏改过（比如记录体重的圆形 ✕），这里全部复位 */
  var cb0 = $("#sheetCancel"), db0 = $("#sheetDone");
  if (cb0) { cb0.style.visibility = ""; cb0.textContent = "取消"; } /* v97：文案也复位，防止上一个只读详情改的「关闭」串过来 */
  if (db0) { db0.classList.remove("sheet-x"); db0.style.width = ""; db0.style.height = ""; db0.style.minWidth = ""; db0.style.padding = ""; }
  $("#sheetDone").textContent = doneLabel || "完成";
  $("#sheetDone").style.visibility = onDone ? "visible" : "hidden";
  sheetOnDone = onDone;
  w.hidden = false;
  requestAnimationFrame(function () { w.classList.add("on"); });
  $("#sheetBody").scrollTop = 0;
}
function closeSheet() {
  var w = $("#sheetWrap");
  w.classList.remove("on");
  if (sheetCloseT) clearTimeout(sheetCloseT);
  sheetCloseT = setTimeout(function () {
    sheetCloseT = null;
    w.hidden = true;
    $("#sheetBody").innerHTML = "";
  }, 300);
  sheetOnDone = null;
  sheetOnCancel = null;
  /* 关弹层时保留当前页面的滚动位置：
     比如在训练页看热身详情，关掉后还在原来那一截，不会跳回顶部。 */
  var v = $("#view"), y = v ? v.scrollTop : 0;
  render();
  if (v) v.scrollTop = y;
  /* 「我的」页面还开着时（例如从偏好小弹层返回），同步刷新里面的摘要文字 */
  if (typeof meOpen !== "undefined" && meOpen) meRender();
}
function lightbox(src) {
  $("#lbImg").src = src;
  $("#lightbox").hidden = false;
}

/* ============================================================
   8. 导航
   ============================================================ */
var TABS = [
  { id: "train", t: "训练", ic: '<path d="M4 9.5v5M7 6.5v11M17 6.5v11M20 9.5v5M7 12h10"/>' },
  { id: "cal", t: "日历", ic: '<rect x="3" y="5" width="18" height="16" rx="3.5"/><path d="M3 10h18M8 3v4M16 3v4"/>' },
  { id: "diet", t: "饮食", ic: '<path d="M6 3v7a2.5 2.5 0 0 0 5 0V3M8.5 10v11M17.5 3c-1.4 1.5-2 3.4-2 5.5s.7 3 2 3.5v9"/>' },
  { id: "body", t: "身体", ic: '<circle cx="12" cy="6" r="3.2"/><path d="M5.5 21v-3.5a6.5 6.5 0 0 1 13 0V21"/>' },
  { id: "plan", t: "计划", ic: '<rect x="4.8" y="4.6" width="14.4" height="16.2" rx="3.4"/><path d="M9.2 4.6V3.4h5.6v1.2"/><path d="M8.8 11.2h6.4M8.8 15.2h4.2"/>' }
];

var justPressedTab = "";
function buildTabs() {
  $("#tabs").innerHTML = TABS.map(function (t) {
    return '<button data-tab="' + t.id + '" class="' + (U.tab === t.id ? "on" : "") + (justPressedTab === t.id ? " tab-bounce" : "") + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + t.ic + '</svg>' +
      "<span>" + t.t + "</span></button>";
  }).join("");
  if (justPressedTab) {
    var jp = justPressedTab;
    setTimeout(function () { if (justPressedTab === jp) justPressedTab = ""; }, 340);
  }
}
/* 底部导航按下：先缩小再弹回 */
document.addEventListener("pointerdown", function (e) {
  var b = e.target.closest("#tabs button");
  if (!b) return;
  justPressedTab = b.getAttribute("data-tab") || "";
  b.classList.add("press");
}, true);
function clearTabPress() {
  Array.prototype.forEach.call(document.querySelectorAll("#tabs button.press"), function (b) { b.classList.remove("press"); });
}
document.addEventListener("pointerup", clearTabPress, true);
document.addEventListener("pointercancel", clearTabPress, true);


/* ============================================================
   交互体验：分段滑块 / 数字脉冲 / 完成一组轻提示 / 数字滚动 / 按键轻震
   统一遵循系统「减少动态效果」与设置里的触觉反馈开关
   ============================================================ */
function initSegIndicators() {
  Array.prototype.forEach.call(document.querySelectorAll(".seg"), function (seg) {
    var btns = Array.prototype.filter.call(seg.children, function (el) { return el.tagName === "BUTTON"; });
    if (btns.length < 2) return;
    seg.classList.add("has-thumb");
    var thumb = seg.querySelector(".seg-thumb");
    if (!thumb) {
      thumb = document.createElement("span");
      thumb.className = "seg-thumb";
      thumb.setAttribute("aria-hidden", "true");
      seg.insertBefore(thumb, seg.firstChild);
    }
    var idx = 0;
    btns.forEach(function (b, i) { if (b.classList.contains("on")) idx = i; });
    /* 初次摆放不要走过渡：避免每次重绘时滑块从 0 滑到当前项造成闪烁 */
    thumb.style.transition = "none";
    thumb.style.width = "calc((100% - 6px) / " + btns.length + ")";
    thumb.style.transform = "translateX(" + (idx * 100) + "%)";
    requestAnimationFrame(function () { thumb.style.transition = ""; });
  });
  bindSegDrag();
}

/* 分段控件支持按住滑块左右拖动切换 */
function bindSegDrag() {
  if (bindSegDrag.done) return;
  bindSegDrag.done = true;
  var drag = null;
  document.addEventListener("pointerdown", function (e) {
    var seg = e.target.closest(".seg");
    if (!seg) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    var btns = Array.prototype.filter.call(seg.children, function (el) { return el.tagName === "BUTTON"; });
    if (btns.length < 2) return;
    var cur = 0;
    btns.forEach(function (b, i) { if (b.classList.contains("on")) cur = i; });
    drag = { seg: seg, btns: btns, startX: e.clientX, cur: cur, rect: seg.getBoundingClientRect(), pos: cur, moved: false, id: e.pointerId, target: e.target };
  });
  document.addEventListener("pointermove", function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) < 5) return;
      drag.moved = true;
      drag.seg.classList.add("dragging");
      try { drag.seg.setPointerCapture(e.pointerId); } catch (err) {}
    }
    var trackW = Math.max(1, drag.rect.width - 6);
    var frac = Math.max(0, Math.min(1, (e.clientX - drag.rect.left - 3) / trackW));
    drag.pos = frac * (drag.btns.length - 1);
    var th = drag.seg.querySelector(".seg-thumb");
    if (th) th.style.transform = "translateX(" + (drag.pos * 100) + "%)";
    e.preventDefault();
  }, { passive: false });
  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    var d = drag; drag = null;
    d.seg.classList.remove("dragging");
    if (!d.moved) return;
    var idx = Math.max(0, Math.min(d.btns.length - 1, Math.round(d.pos)));
    d.seg._justDragged = true;
    setTimeout(function () {
      d.seg._justDragged = false;
      if (idx !== d.cur) {
        d.btns[idx].click();
      } else {
        var th = d.seg.querySelector(".seg-thumb");
        if (th) {
          th.style.transition = "";
          th.style.transform = "translateX(" + (d.cur * 100) + "%)";
        }
      }
    }, 0);
  }
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
  document.addEventListener("click", function (e) {
    var seg = e.target.closest(".seg");
    if (seg && seg._justDragged) {
      e.preventDefault();
      e.stopPropagation();
      seg._justDragged = false;
    }
  }, true);
}
/* 分段切换点击瞬间先把滑块移过去（面板随后才重绘） */
document.addEventListener("click", function (e) {
  var b = e.target.closest(".seg > button");
  if (!b) return;
  var seg = b.parentNode;
  var btns = Array.prototype.filter.call(seg.children, function (el) { return el.tagName === "BUTTON"; });
  var idx = btns.indexOf(b);
  var thumb = seg.querySelector(".seg-thumb");
  if (thumb && idx >= 0) thumb.style.transform = "translateX(" + (idx * 100) + "%)";
}, true);

function pulseEl(el) {
  if (!el || prReduceMotion()) return;
  el.classList.remove("num-pop");
  void el.offsetWidth;
  el.classList.add("num-pop");
  setTimeout(function () { el.classList.remove("num-pop"); }, 260);
}
function showSetFlash(text) {
  if (prReduceMotion()) return;
  var old = document.querySelector(".set-flash");
  if (old) old.remove();
  var d = document.createElement("div");
  d.className = "set-flash";
  d.innerHTML = '<span class="sf-check">✓</span><span>' + esc(text) + "</span>";
  document.body.appendChild(d);
  setTimeout(function () { if (d.parentNode) d.classList.add("out"); }, 520);
  setTimeout(function () { try { d.remove(); } catch (e) {} }, 820);
}
function runCountUps(root) {
  if (!root || prReduceMotion()) return;
  var els = root.querySelectorAll("[data-count]");
  Array.prototype.forEach.call(els, function (el) {
    var target = parseFloat(el.getAttribute("data-count"));
    if (!(target > 0)) return;
    var dec = parseInt(el.getAttribute("data-dec") || "0", 10);
    var start = performance.now(), dur = 520;
    function tick(now) {
      var p = Math.min(1, (now - start) / dur);
      var e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmt(target * e, dec);
      if (p < 1) requestAnimationFrame(tick);
      else el.textContent = fmt(target, dec);
    }
    requestAnimationFrame(tick);
  });
}
/* 轻触震动已取消：只在完成一组、休息结束、破纪录等关键节点保留震动，避免点什么都震 */

/* ============================================================
   9. 屏幕渲染
   ============================================================ */
function renderCurrentTab() {
  if (!READY) return;
  if (calPopEl) closeCalPicker(true);   /* 换页 / 换月时，年月下拉不该浮在上面 */
  U.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
  U.urls = [];
  /* 在换掉饮食页之前记下两个圈当前的百分比；
     换完以后如果数值变了，就让彩色圆弧自己伸缩过去。 */
  var ringP = null, ringK = null;
  if (U.tab === "diet") {
    ringP = ringPct("dietRingP");
    ringK = ringPct("dietRingK");
  }
  var html;
  if (U.tab === "train") html = viewTrain();
  else if (U.tab === "cal") html = viewCal();
  else if (U.tab === "diet") html = viewDiet();
  else if (U.tab === "body") html = viewBody();
  else if (U.tab === "music") html = viewMusic();
  else html = viewPlan();
  var enteringPlan = U.tab === "plan" && lastAnimTab !== "plan";
  var leavingMusic = document.body.classList.contains("in-music") && U.tab !== "music";
  var oldBar = document.querySelector("body > .plan-daybar");
  if (oldBar) oldBar.remove();
  $("#view").innerHTML = '<div class="view-inner" id="viewInner">' + html + "</div>";
  /* 计划页底部训练日切换条挂到 body 下，避免被页面切换动画的 transform 影响导致 fixed 定位先出现在屏幕中间 */
  var newBar = document.querySelector("#viewInner .plan-daybar");
  if (newBar) {
    document.body.appendChild(newBar);
    if (enteringPlan) {
      newBar.classList.add("bloom");
      setTimeout(function () { if (newBar.parentNode) newBar.classList.remove("bloom"); }, 760);
    }
  }
  document.body.classList.toggle("in-music", U.tab === "music");
  if (U.tab === "cal" && U.calSeg === "month") calSyncHeight(false);
  if (U.tab === "plan" && U.trainSeg === "lib") scheduleThumbScan();
  setHeader();
  document.body.classList.toggle("on-plan-tab", U.tab === "plan");
  initSegIndicators();
  if (U.tab === "plan" && U.trainSeg !== "lib") syncPlanDayBar();
  if (U.tab === "music" && window.AHMusic && AHMusic.view) AHMusic.view();
  else if (leavingMusic && window.AHMusic && AHMusic.leave) AHMusic.leave();
  if (U.tab === "train") restoreFocus();
  if (U.tab === "diet") {
    var nextP = ringPct("dietRingP"), nextK = ringPct("dietRingK");
    if (ringP != null && nextP != null) animateRingArc("dietRingP", ringP, nextP);
    if (ringK != null && nextK != null) animateRingArc("dietRingK", ringK, nextK);
  }
  syncViewScroll();
}

/* 内容不足一屏时锁住滚动：休息日这种短页面向下滑，
   整块界面不会再跟着 iOS 回弹。 */
function syncViewScroll() {
  var v = $("#view");
  if (!v) return;
  v.classList.toggle("no-scroll", v.scrollHeight <= v.clientHeight + 1);
}
var lastAnimTab = "";
function render() {
  if (!READY) return;
  buildTabs();
  renderCurrentTab();
  if (U.tab !== lastAnimTab) {
    lastAnimTab = U.tab;
    var vi = document.getElementById("viewInner");
    if (vi) { vi.classList.remove("tab-in"); void vi.offsetWidth; vi.classList.add("tab-in"); }
  }
}

/* 轻量入场动画：给元素加上起始类，下一帧去掉，走 CSS 过渡。 */
function animateInById(id, cls) {
  var el = document.getElementById(id);
  if (!el) return;
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) return;
  el.classList.add(cls);
  void el.offsetWidth;
  requestAnimationFrame(function () { el.classList.remove(cls); });
}

function tabIndex(id) {
  for (var i = 0; i < TABS.length; i++) if (TABS[i].id === id) return i;
  return 0;
}

function ringPct(wrapId) {
  var fill = document.querySelector("#" + wrapId + " .ring-fill");
  if (!fill) return null;
  var r = (fill.r && fill.r.baseVal) ? fill.r.baseVal.value : 44;
  var c = 2 * Math.PI * r;
  var off = parseFloat(getComputedStyle(fill).strokeDashoffset);
  if (isNaN(off)) off = parseFloat(fill.style.strokeDashoffset) || 0;
  return clamp(1 - off / c, 0, 1);
}

/* 只让圆环里的彩色圆弧动：把新的圆弧先按旧百分比画出来，
   再在下一帧改到新百分比，CSS 过渡会把弧拉长 / 缩短。 */
function animateRingArc(wrapId, fromPct, toPct) {
  var fill = document.querySelector("#" + wrapId + " .ring-fill");
  if (!fill) return;
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  fromPct = clamp(num(fromPct), 0, 1);
  toPct = clamp(num(toPct), 0, 1);
  if (reduce || Math.abs(fromPct - toPct) < 0.001) return;
  var r = (fill.r && fill.r.baseVal) ? fill.r.baseVal.value : 44;
  var c = 2 * Math.PI * r;
  /* 先把新圆环退到旧百分比，并且这一帧不要过渡；
     等它真正画到屏幕上之后，下一帧再改到新百分比，
     CSS 就会把蓝色 / 橙色那段弧从旧长度拉到新长度。 */
  fill.style.transition = "none";
  fill.style.strokeDashoffset = (c * (1 - fromPct)).toFixed(1);
  void fill.getBoundingClientRect();
  fill.style.transition = "";
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      fill.style.strokeDashoffset = (c * (1 - toPct)).toFixed(1);
    });
  });
}

/* 底部标签切换：新页面从标签顺序的方向轻轻滑入 + 淡入。
   只动 transform / opacity，长列表也走合成层，不会卡。 */
function switchTab(next) {
  if (!next) return;
  var scroller = $("#view");
  if (next === U.tab) {
    if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  var dir;
  if (next === "music") dir = 1;
  else if (U.tab === "music") dir = -1;
  else dir = tabIndex(next) > tabIndex(U.tab) ? 1 : -1;
  U.tab = next;
  try { history.replaceState(null, "", "#" + next); } catch (e) {}
  if (scroller) scroller.scrollTop = 0;
  render();
  var inner = document.getElementById("viewInner");
  if (inner) {
    inner.style.setProperty("--tab-dir", dir);
    inner.classList.add("view-enter");
    void inner.offsetWidth;
    requestAnimationFrame(function () { inner.classList.remove("view-enter"); });
  }
  animateInById("hdrTitle", "hdr-swap");
}

function setHeader() {
  var t = "";
  if (U.tab === "train") {
    var did = todayDayId(), d = findDay(did);
    t = d ? d.title : (did === "rest" ? "休息日" : "训练");
  } else if (U.tab === "cal") { t = "日历"; }
  else if (U.tab === "diet") { t = "饮食"; }
  else if (U.tab === "body") { t = "身体"; }
  else if (U.tab === "music") { t = "音乐"; }
  else { t = "计划"; }
  $("#hdrTitle").textContent = t;
  mePaintEntry();
}
function latestWeightTxt() {
  var ks = Object.keys(D.weight).sort();
  return ks.length ? fmt(D.weight[ks[ks.length - 1]], 1) + " kg" : "未记录";
}
/* 身体页每日体重 D.weight[日期] 是唯一数据源；
   「我的」档案里的 ah_profile.weight 与它双向保持一致。 */
function latestBodyWeight() {
  var ks = Object.keys(D.weight || {}).sort();
  if (!ks.length) return null;
  var v = num(D.weight[ks[ks.length - 1]]);
  return v > 0 ? v : null;
}
function meEffectiveWeight(p) {
  var w = latestBodyWeight();
  if (w != null) return w;
  var pw = p && p.weight != null ? parseFloat(p.weight) : NaN;
  return isNaN(pw) ? null : pw;
}
function syncProfileWeight(w) {
  w = parseFloat(w);
  if (!(w > 0)) return;
  var p = null;
  try { p = JSON.parse(localStorage.getItem("ah_profile") || "null"); } catch (e) {}
  if (!p) return;
  var v = Math.round(w * 10) / 10;
  if (parseFloat(p.weight) === v) return;
  p.weight = v;
  try { localStorage.setItem("ah_profile", JSON.stringify(p)); } catch (e) {}
}

/* 日历 / 部位频率、体重 / 照片这类分段切换：
   先把旧内容轻轻淡出，换内容后从下方淡入，并让高度一起过渡，
   不再「啪」一下整块换掉。 */
var segSwitching = false;
function switchSegPanel(apply) {
  var p = document.getElementById("segPanel");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (segSwitching) return;
  if (!p || reduce) { apply(); render(); return; }

  segSwitching = true;
  var oldH = p.offsetHeight;
  p.classList.add("seg-leave");

  setTimeout(function () {
    apply();
    render();
    var np = document.getElementById("segPanel");
    if (!np) { segSwitching = false; return; }

    var newH = np.scrollHeight;
    np.style.height = oldH + "px";
    np.style.overflow = "hidden";
    np.classList.add("seg-enter");
    void np.offsetHeight;

    requestAnimationFrame(function () {
      np.classList.remove("seg-enter");
      np.style.height = newH + "px";
      setTimeout(function () {
        np.style.height = "";
        np.style.overflow = "";
        segSwitching = false;
      }, 280);
    });
  }, 130);
}

/* ---------------- 训练 ---------------- */
/* ============================================================
   9b. 训练页顶部：计划 / 动作库（左右分栏，可左右滑动切换）
   ------------------------------------------------------------
   数据全部复用现有 D.plan / D.logs 与 exercise-index.js；
   底部「计划」tab 仍读写同一份 D.plan。
   ============================================================ */
var PLAN_SPLITS = {
  "五分化": ["胸", "背", "肩", "腿", "手臂"],
  "四分化": ["胸 + 三头", "背 + 二头", "肩 + 腹部", "腿 + 臀"],
  "三分化": ["胸 + 三头", "背 + 二头", "肩 + 腿 + 臀"],
  "自定义": []
};
var LIB_PARTS = [
  ["all", "全部"], ["胸", "胸部"], ["背", "背部"], ["肩", "肩部"],
  ["三头", "三头"], ["二头", "二头"], ["前臂", "前臂"],
  ["腿", "腿部"], ["臀", "臀部"], ["核心", "核心"], ["有氧", "有氧"]
];

function dayShort(nm) {
  var s = String(nm || "").replace(/\s+/g, "");
  return s.slice(0, 5) || "训练";
}
function planSplitOf() {
  var p = D.plan || {};
  if (p.split && PLAN_SPLITS[p.split]) return p.split;
  var n = (p.days || []).length;
  if (!n) return "";
  if (n === 5) return "五分化";
  if (n === 4) return ((p.ver || 5) >= 5 && p.cycle && p.cycle.indexOf("d4") >= 0) ? "三分化" : "四分化";
  if (n === 3) return "三分化";
  return "自定义";
}
function planSelDay() {
  var days = (D.plan && D.plan.days) || [];
  var ids = days.map(function (d) { return d.id; });
  if (!U.planDay || ids.indexOf(U.planDay) < 0) {
    var td = todayDayId();
    U.planDay = ids.indexOf(td) >= 0 ? td : (ids[0] || null);
  }
  return U.planDay ? findDay(U.planDay) : null;
}

/* 训练页（底部第 1 个 tab）：保持最初的「今日训练」页面 */
function viewTrain() {
  return viewTodayHTML();
}

/* 计划页（底部「计划」tab）：计划 / 动作库左右分栏 */
function viewPlanSplit() {
  var seg = U.trainSeg === "lib" ? "lib" : "plan";
  var h = '<div class="seg tr-seg">' +
    '<button data-act="trainSeg" data-v="plan" class="' + (seg === "plan" ? "on" : "") + '">计划</button>' +
    '<button data-act="trainSeg" data-v="lib" class="' + (seg === "lib" ? "on" : "") + '">动作库</button></div>';
  h += '<div class="tr-pane seg-panel" id="trPane">' + (seg === "lib" ? trainLibHTML() : trainPlanHTML()) + "</div>";
  return h;
}

function switchTrainSeg(seg, dir) {
  if (seg !== "plan" && seg !== "lib") return;
  if (U.trainSeg === seg) return;
  var isClick = dir == null;
  if (dir == null) dir = seg === "lib" ? 1 : -1;
  function finish() {
    U.planEdit = false;
    U.trainSeg = seg;
    render();
    var sc = $("#view"); if (sc) sc.scrollTop = 0;
    var pane = document.getElementById("trPane");
    if (pane) {
      var cls = dir > 0 ? "tr-enter-r" : "tr-enter-l";
      pane.classList.add(cls);
      void pane.offsetWidth;
      requestAnimationFrame(function () { pane.classList.remove(cls); });
    }
  }
  var pane0 = document.getElementById("trPane");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (isClick && pane0 && !reduce && !segSwitching) {
    segSwitching = true;
    pane0.classList.add("seg-leave");
    setTimeout(function () { finish(); segSwitching = false; }, 170);
    return;
  }
  finish();
}

/* ---------- 计划面板 ---------- */
function trainPlanHTML() {
  var days = (D.plan && D.plan.days) || [];
  var split = planSplitOf();
  var cur = planSelDay();
  var needPick = !days.length && !(D.plan && D.plan.splitPicked);

  if (needPick) {
    return '<div class="tr-pick-start">' +
      '<div class="tr-lbl tr-lbl-pick">选择分化类型</div>' +
      '<div class="tr-splits tr-splits-pick">' + ["五分化", "四分化", "三分化", "自定义"].map(function (s) {
        return '<button class="tr-split' + (split === s ? " on" : "") + '" data-act="planSplit" data-v="' + s + '">' + s + "</button>";
      }).join("") + "</div>" +
      '<div class="note" style="text-align:center">选好后再在每一天里添加动作</div></div>';
  }
  if (!days.length) {
    return '<div class="tr-pick-start"><div class="tr-empty" style="padding:26px 12px">还没有训练日</div>' +
      '<button class="tr-add" data-act="planAddDay" style="max-width:240px;margin:0 auto">+ 添加训练日</button></div>';
  }
  if (!cur) return '<div class="tr-empty">在下方选择一天</div>';

  var totalSets = cur.ex.reduce(function (a, e) { return a + e.s; }, 0);
  /* v101：与训练页同一套估算（组数 × 3.2 分钟），不再一个说 54 一个说 55 */
  var mins = Math.max(20, Math.round(totalSets * 3.2));
  var h = '<div class="plan-page">';
  h += '<div class="plan-daymeta"><span>' + esc(dayTabCN(cur.tab)) + " · " + cur.ex.length + " 个动作 · " + totalSets + ' 组</span><button class="plan-change-btn" data-act="planChangeSplit">更换计划类型</button></div>';
  h += '<div class="plan-card">';
  h += '<div class="plan-h"><span class="plan-ht"><b>' + esc(cur.title) + '</b>' +
    '<button class="plan-name-btn" data-act="planRenameDay" data-v="' + cur.id + '" aria-label="修改名称">✎</button></span>' +
    '<span class="plan-min">约 ' + mins + ' 分钟</span>' +
    '<button class="plan-edit" data-act="openDay" data-day="' + cur.id + '">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20z"/><path d="M13.5 7.5l3.5 3.5"/></svg>编辑</button></div>';
  if (!cur.ex.length) h += '<div class="plan-empty-ex">这一天还没有动作<br>点下面从动作库添加</div>';
  var prevMg = null;
  cur.ex.forEach(function (ex, i) {
    if (ex.mg !== prevMg) {
      var mk = mgKey(ex.mg);
      var bar = (mk && mk !== "other") ? ' style="--bar:var(--mb-' + mk + ')"' : "";
      h += '<div class="plan-g"' + bar + '>' + esc(ex.mg) + "</div>";
      prevMg = ex.mg;
    }
    h += '<div class="plan-row" data-act="exInfo" data-ex="' + ex.id + '" data-longpress="ex" role="button" tabindex="0" aria-label="' + esc(ex.n) + "，" + ex.s + " 组 " + esc(ex.r) + " 次，休息 " + ex.rest + ' 秒，查看动作详情">' +
      '<span class="plan-n">' + (i + 1) + "</span>" +
      '<div class="plan-i"><b>' + esc(ex.n) + "</b><small>" + ex.s + " × " + esc(ex.r) + " · 休息 " + ex.rest + " 秒</small></div>" +
      '<span class="chev">›</span></div>';
  });
  h += "</div>";
  h += '<button class="tr-add plan-addbtn" data-act="planAddEx" data-day="' + cur.id + '">+ 添加动作</button>';
  h += "</div>";

  /* 底部训练日切换条：可左右滑动 / 点按 */
  h += '<div class="plan-daybar"><div class="plan-daybar-in" id="planDayBar">' +
    days.map(function (d, i) {
      return '<button class="plan-daychip' + (cur && cur.id === d.id ? " on" : "") + '" data-act="planSelDay" data-v="' + d.id + '">' + esc(d.title) + "</button>";
    }).join("") +
    (split === "自定义" ? '<button class="plan-daychip add" data-act="planAddDay">+ 添加</button>' : "") +
    "</div></div>";
  return h;
}

function syncPlanDayBar() {
  var bar = document.getElementById("planDayBar");
  if (!bar) return;
  /* 按每天名字的字数分配宽度权重，所有训练日平均铺满整条栏（改名后重算） */
  var chips = Array.prototype.slice.call(bar.querySelectorAll(".plan-daychip"));
  chips.forEach(function (c) {
    var t = (c.textContent || "").trim();
    var w = Math.max(2, t.length + 1);
    if (t.charAt(0) === "+") w = 3;
    c.style.flex = w + " 1 0";
    c.style.minWidth = "0";
  });
  var on = bar.querySelector(".plan-daychip.on");
  if (on && bar.scrollWidth > bar.clientWidth) {
    var left = on.offsetLeft - bar.clientWidth / 2 + on.offsetWidth / 2;
    try { bar.scrollTo({ left: Math.max(0, left), behavior: "smooth" }); } catch (e) { bar.scrollLeft = Math.max(0, left); }
  }
}

function planChangeSheet() {
  var cur = planSplitOf();
  var h = '<div class="note keep">更换分化类型会按模板重建训练日和名称，已添加的动作需要重新添加；历史训练记录全部保留。</div>' +
    '<div class="tr-splits tr-splits-pick" style="margin-top:14px">' +
    ["五分化", "四分化", "三分化", "自定义"].map(function (s) {
      return '<button class="tr-split' + (cur === s ? " on" : "") + '" data-plan-pick="' + s + '">' + s + "</button>";
    }).join("") + "</div>";
  openSheet("更换计划类型", h, null, "关闭");
  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("[data-plan-pick]"); if (!b) return;
    var name = b.getAttribute("data-plan-pick");
    if (name === cur) { toast("当前已经是「" + name + "」"); return; }
    choosePlanSplit(name);
  };
}

function choosePlanSplit(name) {
  if (!PLAN_SPLITS[name]) return;
  var cur = planSplitOf();
  if (cur === name) {
    if (name === "自定义") toast("当前已经是自定义计划");
    return;
  }
  var hasDays = D.plan.days && D.plan.days.length;
  if (!hasDays) { applyPlanSplit(name); return; }
  var names = PLAN_SPLITS[name];
  var h = '<div class="note keep">切换到「' + name + "」会把计划重建为模板天数" +
    (names.length ? "（" + names.map(esc).join(" / ") + "）" : "（空白，自己逐天添加）") +
    "，动作列表需要重新添加。<br>已有训练记录不受影响，全部保留。</div>" +
    '<div class="tr-confirm-btns"><button class="btn sec" data-confirm-split="cancel">取消</button>' +
    '<button class="btn" data-confirm-split="ok">确定切换</button></div>';
  openSheet("切换为" + name, h, null, "关闭");
  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("[data-confirm-split]"); if (!b) return;
    if (b.getAttribute("data-confirm-split") === "ok") {
      applyPlanSplit(name);
      closeSheet();
    } else closeSheet();
  };
}

function applyPlanSplit(name) {
  var names = PLAN_SPLITS[name] || [];
  var prev = D.plan || {};
  var stamp = Date.now().toString(36);
  var days = names.map(function (nm, i) {
    return { id: "p" + stamp + i, tab: "DAY " + (i + 1), title: nm, short: dayShort(nm), hint: "", ex: [] };
  });
  var cycle = days.map(function (d) { return d.id; });
  if (name !== "自定义" && cycle.length) cycle.push("rest");
  D.plan = {
    ver: prev.ver || DEFAULT_PLAN.ver,
    split: name,
    splitPicked: true,
    warmup: prev.warmup || JSON.parse(JSON.stringify(DEFAULT_PLAN.warmup)),
    warmGifs: prev.warmGifs || {},
    archived: prev.archived || [],
    days: days,
    cycle: cycle
  };
  U.planDay = days.length ? days[0].id : null;
  save("plan");
  render();
  toast(name === "自定义" ? "自定义计划：在左边添加训练日" : "已切换为" + name + "，从右边添加动作");
}

function planAddDaySheet() {
  var h = '<div class="fld"><label>训练日名称</label>' +
    '<input id="planDayTitle" type="text" autocomplete="off" placeholder="比如：胸 + 三头"></div>' +
    '<div class="note">只建天数名称，动作之后在右边添加。</div>';
  openSheet("添加训练日", h, function () {
    var nm = $("#planDayTitle").value.trim();
    if (!nm) { toast("给这一天起个名字"); return "keep"; }
    addPlanDay(nm);
  }, "添加");
  setTimeout(function () { var el = $("#planDayTitle"); if (el) el.focus(); }, 350);
}
function addPlanDay(nm) {
  var days = D.plan.days;
  var n = days.length;
  var d = { id: "p" + Date.now().toString(36) + n, tab: "DAY " + (n + 1), title: nm, short: dayShort(nm), hint: "", ex: [] };
  days.push(d);
  if (!D.plan.cycle || !(D.plan.cycle instanceof Array)) D.plan.cycle = [];
  if (D.plan.cycle.indexOf(d.id) < 0) D.plan.cycle.push(d.id);
  if (!D.plan.split) D.plan.split = "自定义";
  save("plan");
  U.planDay = d.id;
  render();
  toast("已添加训练日「" + nm + "」");
}
function planDayNameSheet(dayId) {
  var d = findDay(dayId); if (!d) return;
  var isCustom = planSplitOf() === "自定义";
  var hasLogs = Object.keys(D.logs || {}).some(function (k) { return D.logs[k] && D.logs[k].dayId === dayId; });
  var h = '<div class="fld"><label>训练日名称</label>' +
    '<input id="planDayTitle" type="text" autocomplete="off" value="' + esc(d.title) + '"></div>';
  if (isCustom) {
    h += '<div class="note keep">' + (hasLogs ? "这一天已有训练记录，不能删除。" : "自定义计划里可以删除这个训练日。") + "</div>";
    if (!hasLogs) h += '<div class="pad" style="margin-top:12px"><button class="btn sec sm" data-planrmday="' + dayId + '" style="color:var(--red)">删除这一天</button></div>';
  }
  openSheet("修改训练日名称", h, function () {
    var nm = $("#planDayTitle").value.trim();
    if (!nm) { toast("名称不能为空"); return "keep"; }
    d.title = nm; d.short = dayShort(nm);
    save("plan");
    render();
    toast("已改名为「" + nm + "」");
  }, "保存");
  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("[data-planrmday]"); if (!b) return;
    if (b.getAttribute("data-arm") !== "1") { b.setAttribute("data-arm", "1"); b.textContent = "再点一次确认删除"; return; }
    removePlanDay(dayId);
    closeSheet();
  };
  setTimeout(function () { var el = $("#planDayTitle"); if (el) el.focus(); }, 350);
}
function removePlanDay(dayId) {
  D.plan.days = D.plan.days.filter(function (d) { return d.id !== dayId; });
  D.plan.cycle = (D.plan.cycle || []).filter(function (id) { return id !== dayId; });
  if (!D.plan.cycle.length) D.plan.cycle = D.plan.days.map(function (d) { return d.id; });
  if (U.planDay === dayId) U.planDay = D.plan.days.length ? D.plan.days[0].id : null;
  save("plan");
  render();
  toast("已删除训练日");
}

/* ---------- 动作库筛选（只按名称搜索） ---------- */
function libPartHit(rec, part) {
  if (!part || part === "all") return true;
  if (part === "胸") return rec.b === "chest";
  if (part === "背") return rec.b === "back";
  if (part === "肩") return rec.b === "shoulders";
  if (part === "三头") return rec.b === "upper arms" && rec.t === "triceps";
  if (part === "二头") return rec.b === "upper arms" && rec.t === "biceps";
  if (part === "前臂") return rec.b === "lower arms";
  if (part === "臀") return rec.b === "upper legs" && rec.t === "glutes";
  if (part === "腿") return (rec.b === "upper legs" && rec.t !== "glutes") || rec.b === "lower legs";
  if (part === "核心") return rec.b === "waist";
  if (part === "有氧") return rec.b === "cardio";
  return true;
}
function libFilter(q, part, limit) {
  var list = window.EX_INDEX || [];
  var raw = String(q == null ? "" : q).trim().toLowerCase();
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (!libPartHit(r, part)) continue;
    if (raw) {
      var zn = String(r.z || "").toLowerCase(), en = String(r.n || "").toLowerCase();
      if (zn.indexOf(raw) < 0 && en.indexOf(raw) < 0) continue;
    }
    out.push(r);
  }
  return { total: out.length, list: out.slice(0, limit || 60) };
}
function libRecMg(rec) {
  if (rec.b === "chest") return "胸";
  if (rec.b === "back") return "背";
  if (rec.b === "shoulders") return "肩";
  if (rec.b === "upper arms") return rec.t === "biceps" ? "二头" : rec.t === "triceps" ? "三头" : "三头";
  if (rec.b === "lower arms") return "二头";
  if (rec.b === "upper legs") return rec.t === "glutes" ? "臀" : "腿";
  if (rec.b === "lower legs") return "腿";
  if (rec.b === "waist") return "核心";
  return "核心";
}

/* 动作库照片：优先 CDN 直链 + 懒加载；失败时再走 GitHub API 取原图并缓存在本机 */
/* v97：缩略图占位 —— 图还在路上或两个来源都取不到时显示哑铃线稿，不再是空白灰块 */
var THUMB_PH_SVG = '<svg class="tr-thumb-ph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 7v10M17.5 7v10M4 9.5v5M20 9.5v5M6.5 12h11"/></svg>';
function libThumbHTML(rec) {
  if (!rec || !rec.m) return '<span class="tr-thumb">' + THUMB_PH_SVG + "</span>";
  var src = EX_CDN + "images/" + encodeURIComponent(rec.m);
  return '<span class="tr-thumb">' + THUMB_PH_SVG + '<img data-thumb="' + esc(rec.m) + '" src="' + esc(src) + '" loading="lazy" alt=""></span>';
}
var thumbApiOff = false, thumbQueue = [], thumbBusy = 0;
function applyThumb(img, url) {
  if (!img || !img.isConnected) return;
  img.style.opacity = "1";
  if (url) img.src = url;
}
function runThumbQueue() {
  while (thumbBusy < 2 && thumbQueue.length && !thumbApiOff) {
    var job = thumbQueue.shift();
    thumbBusy++;
    (function (job) {
      Store.get("thumb:" + job.m).then(function (cached) {
        if (typeof cached === "string" && cached.indexOf("data:image") === 0) { applyThumb(job.img, cached); return null; }
        return fetch("https://api.github.com/repos/hasaneyldrm/exercises-dataset/contents/images/" +
          encodeURIComponent(job.m), { headers: { "Accept": "application/vnd.github.raw" } })
          .then(function (r) {
            if (r.status === 403 || r.status === 429) { thumbApiOff = true; throw new Error("rate"); }
            if (!r.ok) throw new Error("thumb " + r.status);
            return r.blob();
          })
          .then(function (blob) { return blobToDataURL(new Blob([blob], { type: "image/jpeg" })); })
          .then(function (dataUrl) {
            if (dataUrl) {
              Store.set("thumb:" + job.m, dataUrl).catch(function () {});
              applyThumb(job.img, dataUrl);
            }
          });
      }).catch(function () {}).then(function () { thumbBusy--; runThumbQueue(); });
    })(job);
  }
}
/* CDN 失败/超时后的第二来源：github.com 的 raw 直链（不占 API 次数） */
var GH_IMG_BASE = "https://github.com/hasaneyldrm/exercises-dataset/raw/main/images/";
function queueThumbApi(img) {
  if (!img || img.getAttribute("data-api-tried")) return;
  img.setAttribute("data-api-tried", "1");
  if (thumbApiOff) return;
  thumbQueue.push({ img: img, m: img.getAttribute("data-thumb") });
  runThumbQueue();
}
function queueThumbFallback(img) {
  if (!img || img.getAttribute("data-tried")) return;
  img.setAttribute("data-tried", "1");
  img.style.opacity = "0";
  img.addEventListener("load", function () { img.style.opacity = "1"; }, { once: true });
  img.src = GH_IMG_BASE + encodeURIComponent(img.getAttribute("data-thumb"));
}
/* CDN 可能很慢或一直挂着不报错：在视口附近的图超过约 2 秒还没出来，就走备用地址 */
var thumbScanT = null;
function scanStalledThumbs() {
  var imgs = document.querySelectorAll(".tr-thumb img");
  var vh = window.innerHeight || 800;
  Array.prototype.forEach.call(imgs, function (img) {
    if (img.getAttribute("data-tried")) return;
    if (img.complete && img.naturalWidth > 0) return;
    var r = img.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    if (r.top < vh + 200 && r.bottom > -200) queueThumbFallback(img);
  });
}
function scheduleThumbScan(delay) {
  clearTimeout(thumbScanT);
  thumbScanT = setTimeout(scanStalledThumbs, delay == null ? 1800 : delay);
}
/* 图片加载失败不冒泡，用捕获阶段接住：第一备用地址也失败时，最后再走 GitHub API */
document.addEventListener("error", function (e) {
  var img = e.target;
  if (!img || img.tagName !== "IMG" || !img.hasAttribute("data-thumb")) return;
  if (!img.getAttribute("data-tried")) queueThumbFallback(img);
  else queueThumbApi(img);
}, true);
/* v97：图片真正加载出来才淡入；没出来 / 失败就一直露着下面的哑铃占位 */
document.addEventListener("load", function (e) {
  var img = e.target;
  if (!img || img.tagName !== "IMG" || !img.hasAttribute("data-thumb")) return;
  img.classList.add("ok");
}, true);

/* ---------- 动作库面板 ---------- */
function libRowsHTML() {
  var res = libFilter(U.libQ, U.libPart || "all", U.libLimit || 60);
  var h = res.total ? "" : '<div class="tr-libhint">没有匹配的动作，换个关键词试试</div>';
  if (res.list.length) {
    h += res.list.map(function (r) {
      return '<button class="tr-librow" data-act="libInfo" data-rec="' + r.i + '">' +
        libThumbHTML(r) +
        '<span class="tr-libtxt"><b>' + esc(r.z || r.n) + "</b>" +
        "<small>" + esc(r.n) + " · " + esc(EX_EQ_ZH[r.e] || r.e || "") + "</small></span></button>";
    }).join("");
  }
  if (res.total > res.list.length) h += '<button class="tr-libmore" data-act="libMore">加载更多</button>';
  return h;
}
function paintLibList() {
  var el = document.getElementById("libList");
  if (el) el.innerHTML = libRowsHTML();
  scheduleThumbScan();
}
function trainLibHTML() {
  var part = U.libPart || "all";
  var h = '<div class="tr-split-wrap">';
  h += '<div class="tr-left tr-lib-left">' +
    '<div class="tr-searchbox"><input id="libSearch" type="search" autocomplete="off" aria-label="搜索动作名称" placeholder="搜索动作名称" value="' + esc(U.libQ || "") + '"></div>' +
    '<div class="tr-cats">' + LIB_PARTS.map(function (p) {
      return '<button class="tr-cat' + (p[0] === part ? " on" : "") + '" data-act="libPart" data-v="' + p[0] + '">' + p[1] + "</button>";
    }).join("") + "</div></div>";
  h += '<div class="tr-right" id="libList">' + libRowsHTML() + "</div>";
  h += "</div>";
  return h;
}

/* 动作库条目详情：用数据集 id 临时构造一个只读动作对象，复用现成详情页 */
function libTempEx(rec) {
  return {
    id: rec.i, n: rec.z || rec.n, mg: libRecMg(rec),
    s: 3, r: "8–12", c: "", b: "", rest: 90,
    gifId: rec.i, gifFile: rec.g, gifName: rec.n
  };
}
function libExInfoSheet(rec) {
  if (!rec) return;
  exInfoSheet(rec.i, libTempEx(rec), { library: true, rec: rec });
}

/* ---------- 从动作库往某一天加动作 ---------- */
function planAddExSheet(dayId) {
  var day = findDay(dayId); if (!day) return;
  var st = { q: "", part: "all" };
  var h = '<div class="tr-pick">' +
    '<div class="tr-searchbox"><input id="planExSearch" type="search" autocomplete="off" aria-label="搜索动作名称" placeholder="搜索动作名称"></div>' +
    '<div class="tr-pickparts" id="planExParts">' + LIB_PARTS.map(function (p) {
      return '<button class="tr-pickpart' + (p[0] === st.part ? " on" : "") + '" data-pickpart="' + p[0] + '">' + p[1] + "</button>";
    }).join("") + "</div>" +
    '<div class="tr-pickhint" id="planExHint"></div>' +
    '<div class="tr-picklist" id="planExResults"></div>' +
    "</div>";
  openSheet("添加动作 · " + day.title, h, null, "关闭");
  function paint() {
    var res = libFilter(st.q, st.part, 60);
    var hint = document.getElementById("planExHint");
    if (hint) {
      hint.style.display = res.total ? "none" : "";
      hint.textContent = res.total ? "" : "没有匹配的动作，换个关键词试试";
    }
    var box = document.getElementById("planExResults");
    if (!box) return;
    box.innerHTML = res.list.map(function (r) {
      var added = day.ex.some(function (x) { return x.libId === r.i; });
      return '<button class="tr-librow' + (added ? " added" : "") + '" data-pickadd="' + r.i + '"' + (added ? " disabled" : "") + ">" +
        libThumbHTML(r) +
        '<span class="tr-libtxt"><b>' + esc(r.z || r.n) + (added ? " · 已添加" : "") + "</b>" +
        "<small>" + esc(r.n) + " · " + esc(EX_EQ_ZH[r.e] || r.e || "") + "</small></span></button>";
    }).join("");
  }
  paint();
  scheduleThumbScan();
  $("#sheetBody").oninput = function (e) {
    if (e.target.id === "planExSearch") { st.q = e.target.value; paint(); }
  };
  $("#sheetBody").onclick = function (e) {
    var pp = e.target.closest("[data-pickpart]");
    if (pp) {
      st.part = pp.getAttribute("data-pickpart");
      paint();
      var parts = document.querySelectorAll("#planExParts .tr-pickpart");
      Array.prototype.forEach.call(parts, function (b) { b.classList.toggle("on", b === pp); });
      return;
    }
    var row = e.target.closest("[data-pickadd]");
    if (!row || row.disabled) return;
    var rec = exRec(row.getAttribute("data-pickadd"));
    if (!rec) return;
    if (day.ex.some(function (x) { return x.libId === rec.i; })) { toast("这一天已经有这个动作了"); return; }
    day.ex.push({
      id: "l" + rec.i + "_" + Date.now().toString(36) + Math.floor(Math.random() * 1e3).toString(36),
      n: rec.z || rec.n, mg: libRecMg(rec), s: 3, r: "8–12", c: "", b: "", rest: 90,
      libId: rec.i, gifId: rec.i, gifFile: rec.g, gifName: rec.n
    });
    save("plan");
    toast("已添加「" + (rec.z || rec.n) + "」");
    render();
    paint();
  };
}

function startDayWorkout(dayId) {
  var day = findDay(dayId); if (!day) return;
  if (!day.ex.length) { toast("先给这一天添加动作"); return; }
  var t = ds(), lg = D.logs[t];
  if (lg) {
    if (lg.dayId !== dayId) {
      var hasData = Object.keys(lg.ex || {}).some(function (eid) {
        return (lg.ex[eid] || []).some(function (s) { return s.d || s.w || s.r; });
      });
      if (hasData) { toast("今天已有训练记录，先在专注页结束当前训练"); return; }
      lg.dayId = dayId; save("logs");
    }
  } else {
    ensureLog(t, dayId); save("logs");
  }
  U.pickedDay = null;
  U.planDay = dayId;
  render();
  Focus.enter(null, null, document.querySelector(".tr-start") || null);
}

/* 旧的「今日训练」页面保留为独立函数（不放到主导航里；
   训练页现在由上面的计划 / 动作库两部分组成）。 */
function viewTodayHTML() {
  var today = ds();
  var did = todayDayId(), day = findDay(did);
  if (did === "rest") return viewRest();
  if (!day) return '<div class="empty"><div class="t">计划是空的</div><div class="d">去「计划」页加几个动作</div></div>';
  if (!day.ex || !day.ex.length) {
    return '<div class="empty"><div class="ic">' + EMPTY_IC.gym + '</div><div class="t">这一天还没有动作</div><div class="d">先去「计划」页点「+ 添加动作」</div></div>';
  }

  var h = "";
  var isToday = !!D.logs[today];
  var lg = D.logs[today];
  var ended = !!(lg && lg.end);
  var hh = new Date().getHours();
  var greet = hh < 11 ? "早上好" : hh < 14 ? "中午好" : hh < 18 ? "下午好" : "晚上好";
  var totalSets = day.ex.reduce(function (a, e) { return a + e.s; }, 0);
  var doneSets = 0;
  if (lg) {
    day.ex.forEach(function (e) {
      doneSets += ((lg.ex[e.id] || []).filter(function (s) { return s.d; }).length);
    });
  }
  var pct = totalSets ? Math.round(doneSets / totalSets * 100) : 0;
  var estimate = Math.max(20, Math.round(totalSets * 3.2));

  h += '<div class="train-topline"><span class="tt-date">' + greet + " · " +
    (parseD(today).getMonth() + 1) + "月" + parseD(today).getDate() + "日</span>" +
    '<button class="qb" data-act="pickDay" style="height:32px">换一天</button></div>';

  /* 黑色主卡：当天最重要的一件事 + 唯一主操作 */
  h += '<div class="train-hero">';
  h += '<div class="th-top"><span>' + esc(dayTabCN(day.tab)) + " · 训练日</span><span>" +
    (isToday ? doneSets + " / " + totalSets + " 组" : "已安排") + "</span></div>";
  h += "<h2>" + (ended ? "训练已结束" : isToday ? "继续训练" : "今天的训练") + "</h2>";
  h += '<div class="th-meta">' + day.ex.length + " 个动作 · " + totalSets + " 组 · 约 " + estimate + " 分钟</div>";
  /* v96（F6）：没开练时没有进度可言，空进度条只会占一条分割线 —— 开练后才显示 */
  if (isToday) h += '<div class="th-bar"><i style="width:' + pct + '%"></i></div>';
  if (!isToday) {
    h += '<button class="th-btn" data-act="start">开始训练 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button>';
  } else if (ended) {
    h += '<button class="th-btn ghost" data-act="scrollTable">查看全部组 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M6 9l6 6 6-6"/></svg></button>';
    h += '<div class="th-sub"><span>已结束 · 下面可以继续补充记录</span></div>';
  } else {
    /* v93 distill：主卡里只留唯一主操作「继续专注训练」；
       「结束训练」只保留页面底部那一颗大按钮，避免收起手机时误触小字。 */
    h += '<button class="th-btn" data-act="focus">继续专注训练 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button>';
  }
  h += "</div>";

  /* 热身与拉伸（v94 layout）：原来「热身」「训练后拉伸」两个折叠标题占掉两整行，
     合并成一条紧凑的可展开行 —— 默认只看一行「热身与拉伸 · 共 N 项」，
     展开后才按组显示；开练后也保留同一个入口，随时能翻热身和拉伸动作。 */
  var wGroups = [
    { t: "每次必做", items: warmArr("common") },
    { t: "今天的专项 · " + dayTabCN(day.tab), items: warmArr(day.id) },
    { t: "正式组之前", items: warmArr("ramp") },
    { t: "训练后拉伸", items: warmArr("after") }
  ].filter(function (g) { return g.items.length; });
  var wTotal = wGroups.reduce(function (a, g) { return a + g.items.length; }, 0);
  if (wTotal) {
    h += '<div class="sec warm-sec"><div class="card warm-box' + (U.warmOpen ? " open" : "") + '" id="warmBox">' +
      '<button class="warm-hd" data-act="togWarm" id="warmTog" aria-expanded="' + (U.warmOpen ? "true" : "false") + '" aria-controls="warmBody">' +
        '<span class="warm-ttl">热身与拉伸</span><span class="warm-cnt">共 ' + wTotal + ' 项</span>' +
        '<svg class="warm-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>' +
      '</button>' +
      '<div class="warm-body" id="warmBody"' + (U.warmOpen ? "" : " hidden") + '>' +
        wGroups.map(function (g) {
          return '<div class="warm-grp">' + esc(g.t) + '</div>' +
            g.items.map(function (w) { return warmRowHTML(w); }).join("");
        }).join("") +
      "</div></div></div>";
  }

  /* v93 distill：开练后「今天照上次填好」从整行工具栏收进「今日动作」标题右侧的小文字操作 */
  h += '<div class="sec" id="trainListWrap"><div class="sec-t">今日动作' +
    (isToday ? '<button class="r" data-act="fillDay">照上次补齐空格</button>' : "") + "</div>";
  if (day.hint) h += '<div class="note" style="padding-bottom:8px">' + rich(day.hint) + "</div>";

  if (!isToday) {
    h += '<div class="train-list">';
    day.ex.forEach(function (ex, i) {
      h += '<div class="tl-row" data-act="exInfo" data-ex="' + ex.id + '" data-longpress="ex" role="button" tabindex="0" aria-label="' + esc(ex.n) + "，" + ex.s + " 组 " + esc(ex.r) + " 次，休息 " + ex.rest + ' 秒，查看动作详情">' +
        '<span class="tl-n">' + (i + 1) + "</span>" +
        '<div class="tl-i"><b>' + esc(ex.n) + "</b></div>" +
        '<div class="tl-r">' + ex.s + "×" + esc(ex.r) + "<small>" + ex.rest + " 秒</small></div>" +
        '<span class="chev">›</span></div>';
    });
    h += "</div>";
  } else {
    day.ex.forEach(function (ex, i) {
      h += exCard(ex, i + 1, true);
    });
  }
  h += "</div>";

  /* 结束按钮 */
  if (isToday) {
    var vol = sessionVolume(lg), ns = sessionSets(lg);
    h += '<div class="pad"><div class="stats" style="margin-bottom:12px">' +
      '<div class="stat"><div class="v">' + fmt(vol, 0) + '<small>kg</small></div><div class="l">总容量</div></div>' +
      '<div class="stat"><div class="v">' + ns + '</div><div class="l">已完成组</div></div>' +
      "</div>";
    if (lg.end) h += '<button class="btn gray" data-act="reopen">已结束 · 点此继续记录</button>';
    else if (U.endArmed) h += '<button class="btn end-armed" data-act="end">再点一次 · 确认结束训练</button>';
    else h += '<button class="btn" data-act="end">结束今天的训练</button>';
    h += "</div>";
  }
  return h;
}

/* ---------------- 休息日 ----------------
   循环轮到「休息」这一格时显示。休息日不写任何记录，
   完全靠 todayDayId() 按日历天数推出来。 */
function viewRest() {
  var today = ds();
  var hh = new Date().getHours();
  var greet = hh < 11 ? "早上好" : hh < 14 ? "中午好" : hh < 18 ? "下午好" : "晚上好";
  var prev = lastLogDate(today);
  var pd = prev ? findDay(D.logs[prev].dayId) : null;
  var cyc = planCycle();
  var nextDay = findDay(cyc[(todayCycleIndex() + 1) % cyc.length]);

  var h = '<div class="train-topline"><span class="tt-date">' + greet + " · " +
    (parseD(today).getMonth() + 1) + "月" + parseD(today).getDate() + "日</span><span>休息日</span></div>";
  h += '<div class="train-hero">';
  h += '<div class="th-top"><span>循环 · 练三天休一天</span><span>休息</span></div>';
  h += "<h2>今天休息</h2>";
  h += '<div class="th-meta">肌肉是今天长出来的 · 不用练，也别自责</div>';
  h += '<button class="th-btn ghost" data-act="pickDay">今天还是想练</button>';
  h += '<div class="th-sub"><span>' + (pd ? "上次练「" + esc(pd.title) + "」" : "") +
    (nextDay ? " · 下次「" + esc(nextDay.title) + "」" : "") + "</span></div>";
  h += "</div>";

  h += '<div class="sec"><div class="sec-t">今天可以做</div><div class="card">';
  [
    ["走路 20–30 分钟", "散步就行，别当成有氧训练去做"],
    ["把练后拉伸再来一遍", "门框胸大肌、上斜方、肩胛提肌 —— 计划页能翻到"],
    ["睡够 7–8 小时", "这一条比上面两条加起来都重要"],
    ["蛋白照样吃够", "休息日也在修复，别今天就不吃了"]
  ].forEach(function (x) {
    h += '<div class="row" style="padding:11px 16px"><div class="rl">' +
      '<div class="rt" style="font-size:15px">' + x[0] + "</div>" +
      '<div class="rs">' + x[1] + "</div></div></div>";
  });
  h += "</div></div>";

  h += '<div class="foot">循环：胸 → 背 → 肩+腹 → 休息 → 胸 → 背 → 肩+腿+臀 → 休息</div>';
  return h;
}

function exCard(ex, n, active) {
  var today = ds();
  var lg = D.logs[today];
  var sets = lg ? ensureSets(today, ex) : [];
  var doneN = sets.filter(function (s) { return s.d; }).length;
  var allDone = sets.length && doneN === sets.length;
  var last = lastRecord(ex.id, today);
  var best = bestE1RM(ex.id, today);
  /* RIR 列默认藏起来 —— 大部分人不用它，白占一列还不好按。
     设置里能开回来。 */
  var showRir = !!D.settings.showRir;

  /* 灰字预填：空格子里用浅灰显示上次同一组的数。
     它只是「提示」，不是真数据 —— 点 ✓ 才会写进记录，所以不会污染历史。
     好处是你看得见该上多少，不用回忆；坏处是看灰字时别误以为已经记过了。 */
  function ph(i, f) {
    var src = lastSetSrc(last, i);
    var v = src ? src[f] : "";
    return (v === 0 || v) ? String(v) : "—";
  }

  var h = '<div class="ex' + (allDone ? " done" : "") + '" data-ex="' + ex.id + '">';
  h += '<div class="ex-hd" data-act="exInfo" data-ex="' + ex.id + '" data-longpress="ex" role="button" tabindex="0" aria-label="' + esc(ex.n) + "，" + ex.s + " 组 " + esc(ex.r) + ' 次，查看动作详情">';
  h += '<span class="ex-i" data-n="' + n + '">' + (allDone ? "✓" : n) + "</span>";
  h += '<span class="ex-nm">' + esc(ex.n) + '<span class="badge ' + mgKey(ex.mg) + '" style="margin-left:6px;vertical-align:3px">' + esc(ex.mg) + "</span></span>";
  h += '<span class="ex-set">' + ex.s + " × " + esc(ex.r) + "</span>";
  h += "</div>";

  if (active) {
    h += '<div class="quick">';
    h += '<button class="qb" data-act="bump" data-ex="' + ex.id + '" data-v="2.5">+2.5kg</button>';
    h += '<button class="qb" data-act="bump" data-ex="' + ex.id + '" data-v="-2.5">−2.5kg</button>';
    h += '<button class="qb gray" data-act="copyPrev" data-ex="' + ex.id + '" data-longpress="copyAll">复制上一组</button>';
    h += '<button class="qb gray" data-act="rest" data-ex="' + ex.id + '">休息 ' + ex.rest + " 秒</button>";
    h += "</div>";
  }

  h += '<table class="sets" aria-label="' + esc(ex.n) + ' 组数记录"><thead><tr><th scope="col">组</th><th scope="col">重量 kg</th><th scope="col">次数</th>' +
    (showRir ? '<th scope="col">RIR</th>' : "") + "</tr></thead><tbody>";
  for (var i = 0; i < ex.s; i++) {
    var s = sets[i] || { w: "", r: "", rir: "", d: false };
    h += "<tr>";
    h += '<td><button class="sn' + (s.d ? " on" : "") + '" data-act="tog" data-ex="' + ex.id + '" data-si="' + i + '" aria-label="第 ' + (i + 1) + ' 组" aria-pressed="' + (s.d ? "true" : "false") + '">' + (s.d ? "✓" : i + 1) + "</button></td>";
    if (active) {
      h += '<td><input class="cell' + (s.d ? " on" : "") + '" inputmode="decimal" aria-label="第 ' + (i + 1) + ' 组 重量（kg）" placeholder="' + esc(ph(i, "w")) + '" value="' + esc(s.w) + '" data-in="w" data-ex="' + ex.id + '" data-si="' + i + '"></td>';
      h += '<td><input class="cell' + (s.d ? " on" : "") + '" inputmode="numeric" aria-label="第 ' + (i + 1) + ' 组 次数" placeholder="' + esc(ph(i, "r")) + '" value="' + esc(s.r) + '" data-in="r" data-ex="' + ex.id + '" data-si="' + i + '"></td>';
      if (showRir) h += '<td><input class="cell rir' + (s.d ? " on" : "") + '" inputmode="numeric" aria-label="第 ' + (i + 1) + ' 组 RIR" placeholder="' + esc(ph(i, "rir")) + '" value="' + esc(s.rir) + '" data-in="rir" data-ex="' + ex.id + '" data-si="' + i + '"></td>';
    } else {
      h += '<td style="color:var(--tx3)"><span aria-hidden="true">—</span><span class="sr-only">未记录</span></td><td style="color:var(--tx3)"><span aria-hidden="true">—</span><span class="sr-only">未记录</span></td>' + (showRir ? '<td style="color:var(--tx3)"><span aria-hidden="true">—</span><span class="sr-only">未记录</span></td>' : "");
    }
    h += "</tr>";
  }
  h += '</tbody></table><div style="height:14px"></div></div>';
  return h;
}

/* 输入框保持焦点 */
var focusSel = null;
function restoreFocus() {
  if (!focusSel) return;
  var e = document.querySelector(focusSel);
  if (e && e.tagName === "INPUT") { e.focus(); try { e.setSelectionRange(e.value.length, e.value.length); } catch (x) {} }
  focusSel = null;
}

/* ---------------- 日历 ---------------- */
var calBusy = false, calBusyT = null;
var calPopEl = null, calPopMask = null, calPopY = null;

function calTrackEl() { return document.getElementById("calTrack"); }

/* 日历卡片高度跟随「当前月」实际周数（4 / 5 / 6 行）。
   三页轨道是 flex 并排的，默认高度会被最高的那页（6 行）撑开，
   5 行的月份底部就会多出一整行空白。这里把 .cal 的高度显式设成当前页高度。 */
function calPageBoxH(page) {
  var track = page && page.parentNode;
  var cal = track && track.parentNode;
  if (!cal) return 0;
  var cs = getComputedStyle(cal);
  var pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  return Math.ceil(page.offsetHeight + pad);
}
function calSyncHeight(animate) {
  var track = calTrackEl();
  if (!track) return;
  var cal = track.parentNode, cur = track.children[1];
  if (!cal || !cur) return;
  var h = calPageBoxH(cur) + "px";
  cal.style.transition = animate ? "height .36s cubic-bezier(.32,.72,0,1), background .3s ease" : "none";
  cal.style.height = h;
}

/* 目标月份（含上下限）。越界返回 null。 */
function calNextDate(dir) {
  var m = U.calMonth;
  var next = new Date(m.getFullYear(), m.getMonth() + dir, 1);
  var now = new Date(), cur = new Date(now.getFullYear(), now.getMonth(), 1);
  if (next > cur) return null;
  if (next.getFullYear() < 2000) return null;
  return next;
}

/* 轨道滑到相邻那一页，动画结束再真的换月份重绘。
   因为三页是连在一起的一条轨道，看起来就是日历纸往左 / 往右滑走。 */
function calAnimateCommit(dir, next) {
  var track = calTrackEl();
  if (!track) { U.calMonth = next; U.calPickYear = next.getFullYear(); render(); return; }
  calBusy = true;
  track.style.transition = "transform .36s cubic-bezier(.32,.72,0,1)";
  track.style.transform = "translateX(" + (-(1 + dir) * 33.3333).toFixed(4) + "%)";
  /* 卡片高度同步过渡到目标月份的行数，避免滑过去时底下留白或跳一下 */
  var targetPage = track.children[1 + dir], calBox = track.parentNode;
  if (targetPage && calBox) {
    calBox.style.transition = "height .36s cubic-bezier(.32,.72,0,1), background .3s ease";
    calBox.style.height = calPageBoxH(targetPage) + "px";
  }
  clearTimeout(calBusyT);
  calBusyT = setTimeout(function () {
    calBusy = false;
    U.calMonth = next;
    U.calPickYear = next.getFullYear();
    refreshCalendarMonth();
  }, 370);
}

/* 已经到头了（比如当前月再往后）—— 拉一下再弹回来。 */
function calBounce(dir) {
  var track = calTrackEl();
  if (!track) return;
  var w = (track.parentNode.clientWidth || 320);
  track.style.transition = "transform .18s cubic-bezier(.32,.72,0,1)";
  track.style.transform = "translateX(calc(-33.3333% + " + (-dir * w * 0.05).toFixed(1) + "px))";
  setTimeout(function () {
    if (calTrackEl() !== track) return;
    track.style.transition = "transform .3s cubic-bezier(.32,.72,0,1)";
    track.style.transform = "translateX(-33.3333%)";
  }, 160);
}

function calShift(delta) {
  if (U.tab !== "cal" || U.calSeg !== "month" || calBusy) return;
  var next = calNextDate(delta);
  if (!next) { calBounce(delta); return; }
  calAnimateCommit(delta, next);
}

/* 年月下拉：一个浮在标题下方的小窗，不再从底部弹整屏。 */
function closeCalPicker(instant) {
  var p = calPopEl, mk = calPopMask;
  calPopEl = null; calPopMask = null;
  if (mk && mk.parentNode) mk.parentNode.removeChild(mk);
  if (!p) return;
  p.classList.remove("on");
  if (instant) { if (p.parentNode) p.parentNode.removeChild(p); }
  else setTimeout(function () { if (p.parentNode) p.parentNode.removeChild(p); }, 200);
}

function renderCalPop() {
  var pop = calPopEl;
  if (!pop) return;
  var now = new Date(), curY = now.getFullYear(), curM = now.getMonth();
  var y = calPopY;
  pop.innerHTML = '<div class="cal-pop-y">' +
    '<button data-cpy="-1"' + (y <= 2000 ? " disabled" : "") + ' aria-label="上一年">‹</button>' +
    '<b>' + y + " 年</b>" +
    '<button data-cpy="1"' + (y >= curY ? " disabled" : "") + ' aria-label="下一年">›</button>' +
    '</div><div class="cal-pop-grid">' +
    MON.map(function (m, i) {
      var future = (y > curY) || (y === curY && i > curM);
      var on = (U.calMonth.getFullYear() === y && U.calMonth.getMonth() === i);
      return '<button data-cpm="' + i + '" class="' + (on ? "on" : "") + '"' +
        (future ? " disabled" : "") + ">" + m + "</button>";
    }).join("") + "</div>";
  pop.onclick = function (e) {
    var yb = e.target.closest("[data-cpy]");
    if (yb && !yb.disabled) {
      calPopY = clamp(calPopY + (parseInt(yb.getAttribute("data-cpy"), 10) || 0), 2000, curY);
      renderCalPop();
      positionCalPop();
      return;
    }
    var mb = e.target.closest("[data-cpm]");
    if (!mb || mb.disabled) return;
    var mm = parseInt(mb.getAttribute("data-cpm"), 10) || 0;
    var nm = new Date(calPopY, mm, 1);
    closeCalPicker();
    if (nm.getTime() !== U.calMonth.getTime()) {
      U.calMonth = nm;
      U.calPickYear = nm.getFullYear();
      refreshCalendarMonth();
    }
  };
}

function positionCalPop() {
  var pop = calPopEl;
  if (!pop) return;
  var pad = 12;
  var w = Math.min(288, window.innerWidth - pad * 2);
  var anchor = document.querySelector(".cal-m");
  var top = 70, left = (window.innerWidth - w) / 2;
  if (anchor) {
    var r = anchor.getBoundingClientRect();
    top = r.bottom + 8;
    left = r.left - 6;
  }
  left = clamp(left, pad, Math.max(pad, window.innerWidth - w - pad));
  pop.style.width = w + "px";
  pop.style.left = left + "px";
  var hgt = pop.offsetHeight || 240;
  if (top + hgt > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - hgt - pad);
  pop.style.top = top + "px";
}

function openCalPicker() {
  if (U.tab !== "cal" || U.calSeg !== "month") return;
  closeCalPicker(true);
  calPopY = U.calMonth.getFullYear();
  var mk = document.createElement("div");
  mk.className = "cal-pop-mask";
  mk.addEventListener("click", function () { closeCalPicker(); });
  document.body.appendChild(mk);
  calPopMask = mk;
  var pop = document.createElement("div");
  pop.className = "cal-pop";
  document.body.appendChild(pop);
  calPopEl = pop;
  renderCalPop();
  positionCalPop();
  requestAnimationFrame(function () { if (calPopEl === pop) pop.classList.add("on"); });
}
function viewCal() {
  var h = "";
  h += '<div class="seg">' +
    '<button data-act="calSeg" data-v="month" class="' + (U.calSeg === "month" ? "on" : "") + '">月历</button>' +
    '<button data-act="calSeg" data-v="freq" class="' + (U.calSeg === "freq" ? "on" : "") + '">部位频率</button></div>';
  h += '<div class="seg-panel" id="segPanel">';
  if (U.calSeg === "month") h += calMonthHTML();
  else h += heatHTML();
  h += "</div>";

  var s = calStatsHTML();
  h += s;
  return h;
}

/* 单独一个月的「星期表头 + 日期格」，放在轨道的某一页里 */
function calPageHTML(y, m) {
  var first = new Date(y, m, 1), startWd = first.getDay();
  var daysIn = new Date(y, m + 1, 0).getDate();
  var prevDays = new Date(y, m, 0).getDate();
  var today = ds();
  var h = '<div class="cal-page"><div class="cal-wk">' +
    WD.map(function (w) { return "<div>" + w + "</div>"; }).join("") + "</div>";
  h += '<div class="cal-grid">';
  for (var i = startWd - 1; i >= 0; i--) h += '<div class="cal-d pad">' + (prevDays - i) + "</div>";
  for (var dd = 1; dd <= daysIn; dd++) {
    var dateStr = y + "-" + p2(m + 1) + "-" + p2(dd);
    var lg = D.logs[dateStr];
    var cls = "cal-d";
    var isSel = dateStr === U.selDate;
    if (dateStr === today) cls += " today";
    if (isSel) cls += " sel";
    if (lg && lg.dayId) cls += " workout";
    var cdot = (lg && lg.dayId) ? '<span class="cdot" aria-hidden="true"></span>' : "";
    /* v107：每一天是真正的按钮，读屏能听到日期、星期、有没有训练、是否选中 */
    var dlabel = (m + 1) + "月" + dd + "日 周" + WD[new Date(y, m, dd).getDay()] + (lg && lg.dayId ? "，有训练记录" : "");
    h += '<div class="' + cls + '" data-act="pickDate" data-d="' + dateStr + '" role="button" tabindex="0" aria-pressed="' + (isSel ? "true" : "false") + '" aria-label="' + dlabel + '">' + dd + cdot + "</div>";
  }
  var tail = (7 - ((startWd + daysIn) % 7)) % 7;
  for (var t = 1; t <= tail; t++) h += '<div class="cal-d pad">' + t + "</div>";
  h += "</div></div>";
  return h;
}

function calMonthHTML() {
  var d = U.calMonth, y = d.getFullYear(), m = d.getMonth();
  var now = new Date();
  var canNext = !(y === now.getFullYear() && m === now.getMonth());
  var prev = new Date(y, m - 1, 1), next = new Date(y, m + 1, 1);

  var h = '<div class="cal-hd">' +
    '<button class="cal-m" data-act="calPickOpen" aria-label="选择年月">' + y + "年" + (m + 1) + "月" +
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10l5 5 5-5"/></svg></button>' +
    '<div class="cal-nav"><button data-act="calPrev" aria-label="上个月">‹</button>' +
    '<button data-act="calNext"' + (canNext ? "" : " disabled") + ' aria-label="下个月">›</button></div></div>';

  /* 三页连成一条轨道：上个月 / 本月 / 下个月 */
  h += '<div class="cal"><div class="cal-track" id="calTrack">';
  h += calPageHTML(prev.getFullYear(), prev.getMonth());
  h += calPageHTML(y, m);
  h += calPageHTML(next.getFullYear(), next.getMonth());
  h += "</div></div>";

  /* 选中日详情 */
  h += '<div class="day-detail-wrap" id="dayDetail">' + dayDetailHTML(U.selDate) + "</div>";
  return h;
}

/* 只刷新日历月历区域，不重建顶部分段控件（避免「月历」二字闪烁） */
function refreshCalendarMonth() {
  if (U.tab !== "cal" || U.calSeg !== "month") { render(); return; }
  var p = document.getElementById("segPanel");
  if (!p) { render(); return; }
  p.innerHTML = calMonthHTML();
  calSyncHeight(false);
  try { syncViewScroll(); } catch (e) {}
}

function dayDetailHTML(date) {
  var lg = D.logs[date];
  var d = parseD(date);
  var head = (d.getMonth() + 1) + "月" + d.getDate() + "日 周" + WD[d.getDay()];
  if (!lg || !lg.dayId) {
    return '<div class="sec" style="margin-top:20px"><div class="sec-t">' + head + "</div>" +
      '<div class="card"><div class="card-pad" style="text-align:center;padding:26px 16px;color:var(--tx2);font-size:15px">这天没有训练记录</div></div></div>';
  }
  var dy = findDay(lg.dayId);
  var vol = sessionVolume(lg), ns = sessionSets(lg);
  var h = '<div class="sec" style="margin-top:20px"><div class="sec-t">' + head + "</div>";
  h += '<div class="card"><div class="card-pad">';
  h += '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">';
  h += '<div style="font-size:19px;font-weight:700;flex:1">' + esc(dy ? dy.title : lg.dayId) + "</div>";
  h += '<span class="badge g">' + ns + " 组 · " + fmt(vol, 0) + " kg</span></div>";
  (dy ? dy.ex : []).forEach(function (ex) {
    var sets = logSets(lg, ex.id).filter(function (s) { return s.w || s.r; });
    if (!sets.length) return;
    h += '<div style="padding:7px 0;border-top:.5px solid var(--line)">';
    h += '<div style="font-size:15px;font-weight:600">' + esc(ex.n) + "</div>";
    h += '<div style="font-size:13px;color:var(--tx2);margin-top:2px">' + sets.map(function (s) {
      return (s.w ? s.w + " kg" : "—") + " × " + (s.r || "—") + (s.rir !== "" && s.rir != null ? " @" + s.rir : "");
    }).join("　") + "</div>";
    h += "</div>";
  });
  if (lg.note) h += '<div style="padding:10px 0 2px;border-top:.5px solid var(--line);font-size:14px;color:var(--tx2)">' + esc(lg.note) + "</div>";
  h += "</div></div>";
  h += '<div class="pad" style="margin-top:10px"><button class="btn gray sm" data-act="delLog" data-d="' + date + '">删除这天的记录</button></div>';
  h += "</div>";
  return h;
}

function heatHTML() {
  /* 每个肌群最近 12 次训练的组数 */
  var dates = Object.keys(D.logs).filter(function (d) { return D.logs[d] && D.logs[d].dayId; }).sort().slice(-12);
  if (!dates.length) return '<div class="empty"><div class="ic">' + EMPTY_IC.chart + '</div><div class="t">还没有训练数据</div><div class="d">练几次之后这里会显示各部位的训练频率</div></div>';

  var h = '<div class="card" style="padding:14px 12px 6px"><div class="chart-t" style="padding:0 0 12px">各部位训练频率</div>';
  h += '<div style="font-size:12px;color:var(--tx2);padding:0 0 10px">每根柱 = 一次训练，越蓝组数越多</div>';

  var maxSets = 1;
  var grid = {};
  MUSCLES.forEach(function (mg) {
    grid[mg] = dates.map(function (d) { return countSets(d, mg); });
    grid[mg].forEach(function (v) { if (v > maxSets) maxSets = v; });
  });

  MUSCLES.forEach(function (mg) {
    var vals = grid[mg];
    var lastIdx = -1;
    for (var i = vals.length - 1; i >= 0; i--) if (vals[i] > 0) { lastIdx = i; break; }
    var ago = lastIdx >= 0 ? daysBetween(dates[lastIdx], ds()) : null;
    var total = vals.reduce(function (a, b) { return a + b; }, 0);
    h += '<div class="heat-row"><div class="heat-lb">' + mg + "</div><div class=\"heat-bars\">";
    vals.forEach(function (v) {
      var cls = v === 0 ? "" : (v / maxSets < 0.34 ? "h1" : v / maxSets < 0.67 ? "h2" : "h3");
      h += '<div class="heat-b ' + cls + '" title="' + v + ' 组"></div>';
    });
    h += '</div><div class="heat-n">' + (ago === null ? '<b class="none">没练</b>' : ago === 0 ? "<b>今天</b>" : ago + " 天前") +
      '<div style="font-size:11px;color:var(--tx3)">共 ' + total + " 组</div></div></div>";
  });
  h += "</div>";
  return h;
}
function countSets(date, mg) {
  var lg = D.logs[date];
  if (!lg) return 0;
  var n = 0;
  Object.keys(lg.ex || {}).forEach(function (eid) {
    var ex = findEx(eid);
    if (ex && ex.mg === mg) n += lg.ex[eid].filter(function (s) { return s.d; }).length;
  });
  return n;
}

function calStatsHTML() {
  var today = ds();
  /* 本周 */
  var d = new Date(), wd = (d.getDay() + 6) % 7;   // 周一为 0
  var monday = addD(today, -wd);
  var weekN = 0;
  for (var i = 0; i < 7; i++) { var x = addD(monday, i); if (D.logs[x] && D.logs[x].dayId) weekN++; }
  /* 本月 */
  var ms = today.slice(0, 7), monN = 0;
  Object.keys(D.logs).forEach(function (k) { if (k.slice(0, 7) === ms && D.logs[k].dayId) monN++; });
  /* 总计 */
  var totN = Object.keys(D.logs).filter(function (k) { return D.logs[k].dayId; }).length;

  return '<div class="sec" style="margin-top:20px"><div class="sec-t">统计</div><div class="stats">' +
    '<div class="stat"><div class="v">' + weekN + '<small>次</small></div><div class="l">本周</div></div>' +
    '<div class="stat"><div class="v">' + monN + '<small>次</small></div><div class="l">本月</div></div>' +
    '<div class="stat"><div class="v">' + totN + '<small>次</small></div><div class="l">累计</div></div>' +
    "</div></div>";
}

/* ---------------- 饮食 ---------------- */
function viewDiet() {
  var today = ds();
  var n = D.nutri[today] || { p: 0, k: 0 };
  var st = D.settings;
  var tp = num(st.proteinTarget) || DEFAULT_SETTINGS.proteinTarget;
  var mode = dayMode(today);
  var tk = kcalTargetFor(today);
  /* 一律过 num()：以前切训练日/休息日会存下只有 mode、没有 p/k 的对象，
     直接取 n.p 是 undefined，算出来是 NaN（数字显示 NaN，圆环的
     stroke-dashoffset 拿到 NaN 被判非法，退回默认值就画成一个满圈）。 */
  var np = num(n.p), nk = num(n.k);
  var h = "";

  /* 训练日 / 休息日：App 先自己猜，猜错了点一下就能改 */
  h += '<div class="seg">' +
    '<button data-act="nutMode" data-v="train" class="' + (mode === "train" ? "on" : "") + '">训练日 ' + deficitTxt(st.deficitTrain) + "</button>" +
    '<button data-act="nutMode" data-v="rest" class="' + (mode === "rest" ? "on" : "") + '">休息日 ' + deficitTxt(st.deficitRest) + "</button></div>";
  h += '<div class="seg-panel" id="segPanel">';

  var pLeft = tp - np, kLeft = tk - nk;
  var pTxt = pLeft > 0 ? "还差 " + Math.round(pLeft) + " g" : "已达标";
  var kTxt = kLeft > 0 ? "还可吃 " + Math.round(kLeft) : "超出 " + Math.round(-kLeft) + " kcal";
  h += '<div class="diet-rings">';
  h += '<div class="diet-ring-card" data-act="editP"><div class="diet-ring-inner" id="dietRingP">' +
    '<div class="ring">' + svgRing(np / tp, "var(--blue)") + '<div class="rv"><b>' + Math.round(np) + '</b></div></div>' +
    '<div class="diet-ring-label">/ ' + tp + ' g 蛋白 · ' + pTxt + '</div></div></div>';
  h += '<div class="diet-ring-card" data-act="editK"><div class="diet-ring-inner" id="dietRingK">' +
    '<div class="ring">' + svgRing(nk / tk, "var(--orange)") + '<div class="rv"><b>' + Math.round(nk) + '</b></div></div>' +
    '<div class="diet-ring-label">/ ' + tk + ' kcal · ' + kTxt + '</div></div></div>';
  h += "</div>";

  /* 记一顿：点几样常吃的 → 自动算出这顿多少热量和蛋白 → 加进今天 */
  h += '<div class="sec" style="margin-top:14px"><div class="sec-t">这顿吃了什么</div>';
  h += '<div class="pad" style="padding-bottom:8px"><button class="btn" data-act="mealSheet">记一顿</button></div>';
  h += '<div class="card">' + mealRowsHTML(today) + "</div></div>";

  /* 最近 7 天 */
  var rows = "";
  for (var i = 0; i < 7; i++) {
    var d = addD(today, -i);
    var v = D.nutri[d];
    var m = dayMode(d), tgt = kcalTargetFor(d);
    var lb = i === 0 ? "今天" : i === 1 ? "昨天" : (parseD(d).getMonth() + 1) + "/" + parseD(d).getDate();
    /* 判断「记没记过」看数值，不看对象在不在：只切过一次模式的日子
       也会留下一个对象，按以前那样判断就会显示成「NaNg · NaN」。 */
    var vp = v ? num(v.p) : 0, vk = v ? num(v.k) : 0, has = vp || vk;
    rows += '<div class="row" data-act="editP" data-d="' + d + '">' +
      '<div class="rl"><div class="rt">' + lb + "</div></div>" +
      '<span class="mode-chip ' + m + '">' + (m === "train" ? "练" : "休") + "</span>" +
      '<div class="rv meal-num">' + (has ? Math.round(vp) + "g · " + Math.round(vk) : "—") +
        '<s class="rv-t">/' + tgt + "</s></div>" +
      '<span class="chev">›</span></div>';
  }
  h += '<div class="sec"><div class="sec-t">最近 7 天</div><div class="card">' + rows + "</div></div>";

  h += '<div class="foot">蛋白目标 ' + tp + "g 是按设置里 " + fmt(num(st.bodyWeight) || 70, 1) + "kg 体重的 1.8 g/kg 算的（建议 1.6–2.2）。<br>热量目标 = 每日总消耗（按身体页最近一次体重自动算）− 当天缺口（增肌时缺口为负，等于多吃）；目标参数在「设置 → 目标」里改。</div>";
  h += "</div>";
  return h;
}

/* ---------------- 身体 ---------------- */
function viewBody() {
  if (U.bodySeg !== "weight" && U.bodySeg !== "measure" && U.bodySeg !== "photo") U.bodySeg = "weight";
  var h = '<div class="seg">' +
    '<button data-act="bodySeg" data-v="weight" class="' + (U.bodySeg === "weight" ? "on" : "") + '">体重</button>' +
    '<button data-act="bodySeg" data-v="measure" class="' + (U.bodySeg === "measure" ? "on" : "") + '">围度</button>' +
    '<button data-act="bodySeg" data-v="photo" class="' + (U.bodySeg === "photo" ? "on" : "") + '">照片</button></div>';
  var panel = U.bodySeg === "weight" ? weightHTML() : U.bodySeg === "measure" ? measureHTML() : photoHTML();
  return h + '<div class="seg-panel" id="segPanel">' + panel + "</div>";
}

/* ---------- 围度（腰 / 胸 / 臀）历史与趋势 ---------- */
var MEASURE_META = {
  waist: { n: "腰围", s: "bodyWaist", c: "var(--orange)" },
  chest: { n: "胸围", s: "bodyChest", c: "var(--blue)" },
  hip: { n: "臀围", s: "bodyHip", c: "var(--green)" }
};
function latestBodyMetric(k) {
  var meta = MEASURE_META[k];
  if (!meta) return 0;
  var ks = Object.keys(D.body || {}).sort();
  for (var i = ks.length - 1; i >= 0; i--) {
    var v = num(D.body[ks[i]] && D.body[ks[i]][k]);
    if (v > 0) return Math.round(v * 10) / 10;
  }
  return Math.round((num(D.settings && D.settings[meta.s]) || 0) * 10) / 10;
}
function bodyMetricSeries(k) {
  return Object.keys(D.body || {}).sort().filter(function (d) {
    return num(D.body[d] && D.body[d][k]) > 0;
  }).map(function (d) { return { d: d, v: num(D.body[d][k]) }; });
}
/* 把当天围度写进历史，并把 settings 里的当前值同步成「各指标最新一次」 */
function saveBodyMeasures(rec) {
  var t = ds();
  var cur = {};
  ["waist", "chest", "hip"].forEach(function (k) {
    var v = rec ? num(rec[k]) : 0;
    if (v > 0) cur[k] = Math.round(v * 10) / 10;
  });
  if (Object.keys(cur).length) D.body[t] = cur; else delete D.body[t];
  save("body");
  if (D.settings) {
    ["waist", "chest", "hip"].forEach(function (k) {
      D.settings[MEASURE_META[k].s] = latestBodyMetric(k);
    });
    save("settings");
  }
}
function measureHTML() {
  var h = "";
  var tabs = ["waist", "chest", "hip"];
  var tab = MEASURE_META[U.measureTab] ? U.measureTab : "waist";
  h += '<div class="stats" style="margin-bottom:14px">';
  tabs.forEach(function (k) {
    var v = latestBodyMetric(k);
    h += '<div class="stat"><div class="v">' + (v > 0 ? fmt(v, 1) : "—") + '<small>cm</small></div><div class="l">' + MEASURE_META[k].n + '</div></div>';
  });
  h += "</div>";
  h += '<div class="pad" style="padding-bottom:14px"><button class="btn" data-act="addMeasure">记录今天的围度</button></div>';

  var ser = bodyMetricSeries(tab);
  var meta = MEASURE_META[tab];
  h += '<div class="chart"><div class="chart-t">围度趋势 <span class="v">' + (ser.length ? fmt(ser[ser.length - 1].v, 1) + " cm" : "") + "</span></div>";
  h += '<div class="seg measure-seg">';
  tabs.forEach(function (k) {
    h += '<button data-act="measureTab" data-v="' + k + '" class="' + (k === tab ? "on" : "") + '">' + MEASURE_META[k].n + "</button>";
  });
  h += "</div>";
  if (ser.length >= 2) {
    var from = addD(ds(), -365);
    var pts = ser.filter(function (p) { return p.d >= from; });
    if (pts.length < 2) pts = ser.slice(-30);
    var base = parseD(pts[0].d).getTime();
    var vals = pts.map(function (p) { return { x: daysBetween(pts[0].d, p.d), y: p.v }; });
    var dif = ser[ser.length - 1].v - ser[0].v;
    h += svgLine([{ name: tab, vals: vals, color: meta.c, w: 2.4, fill: true }], { h: 178, baseTime: base });
    h += '<div class="lg"><span><i style="background:' + meta.c + '"></i>' + meta.n + '</span><span>近 ' + ser.length + ' 次记录 · 累计 ' + (dif > 0 ? "+" : "") + fmt(dif, 1) + ' cm</span></div>';
  } else if (ser.length === 1) {
    h += '<div class="empty"><div class="ic">' + EMPTY_IC.ruler + '</div><div class="t">再记一次就能看到变化</div><div class="d">建议固定在早上、空腹、放松状态下量，位置保持一致</div></div>';
  } else {
    h += '<div class="empty"><div class="ic">' + EMPTY_IC.ruler + '</div><div class="t">还没有' + meta.n + '记录</div><div class="d">点上面「记录今天的围度」，腰围 / 胸围 / 臀围可以只填其中几个</div></div>';
  }
  h += "</div>";

  /* 历史记录列表 */
  var ks = Object.keys(D.body || {}).filter(function (d) {
    var r = D.body[d]; return r && (num(r.waist) > 0 || num(r.chest) > 0 || num(r.hip) > 0);
  }).sort();
  if (ks.length) {
    var rows = ks.slice(-20).reverse().map(function (d) {
      var r = D.body[d];
      var parts = tabs.filter(function (k) { return num(r[k]) > 0; }).map(function (k) {
        return MEASURE_META[k].n.slice(0, 1) + " " + fmt(num(r[k]), 1);
      });
      return '<div class="row"><div class="rl"><div class="rt">' + d.slice(5).replace("-", "月") + "日</div></div>" +
        '<div class="rv" style="font-size:12.5px">' + parts.join(" · ") + " cm</div></div>";
    }).join("");
    h += '<div class="sec" style="margin-top:20px"><div class="sec-t">围度记录</div><div class="card">' + rows + "</div></div>";
  }
  h += '<div class="foot">围度只在「身体 → 围度」「身体数据」里记录，和体重一样保存在本机，会一起进备份。</div>';
  return h;
}
function measureSheet() {
  var t = ds();
  var today = D.body[t] || {};
  function fld(label, id, k) {
    var val = num(today[k]) > 0 ? num(today[k]) : latestBodyMetric(k);
    return '<div class="fld"><label for="' + id + '">' + label + "</label>" +
      '<input class="num" type="number" inputmode="decimal" id="' + id + '" value="' + (val > 0 ? val : "") + '" step="0.5" placeholder="选填">' +
      '<span class="goal-unit">cm</span></div>';
  }
  var d = parseD(t);
  var h = '<div class="card">' +
    '<div class="rs" style="padding:12px var(--gap) 4px;font-size:12px;color:var(--tx3)">今天 · ' + (d.getMonth() + 1) + "月" + d.getDate() + "日</div>" +
    fld("腰围", "bmWaist", "waist") +
    fld("胸围", "bmChest", "chest") +
    fld("臀围", "bmHip", "hip") +
    "</div>" +
    '<div class="note" style="margin-top:12px">建议固定在早上、空腹、放松状态下量；软尺水平贴合皮肤，不要勒紧。</div>';
  openSheet("记录围度", h, function () {
    function val(id) {
      var raw = $(id).value.trim();
      if (raw === "") return 0;
      var v = parseFloat(raw);
      if (isNaN(v) || v < 20 || v > 250) return NaN;
      return Math.round(v * 10) / 10;
    }
    var w = val("#bmWaist"), c = val("#bmChest"), hh = val("#bmHip");
    if (isNaN(w) || isNaN(c) || isNaN(hh)) { toast("围度填 20–250 cm 之间的数字"); return "keep"; }
    if (!w && !c && !hh) { saveBodyMeasures(null); toast("已清除今天的围度记录"); closeSheet(); return "keep"; }
    saveBodyMeasures({ waist: w, chest: c, hip: hh });
    toast("围度已记录");
    closeSheet();
    return "keep";
  }, "保存");
  setTimeout(function () { var el = $("#bmWaist"); if (el) el.focus(); }, 350);
}

function weightHTML() {
  var ks = Object.keys(D.weight).sort();
  var h = "";
  var cur = ks.length ? D.weight[ks[ks.length - 1]] : null;
  var ma = weightMA();
  var maCur = ma.length ? ma[ma.length - 1].y : null;

  h += '<div class="stats" style="margin-bottom:14px">';
  h += '<div class="stat"><div class="v">' + (cur == null ? "—" : fmt(cur, 1)) + '<small>kg</small></div><div class="l">最新</div></div>';
  h += '<div class="stat"><div class="v">' + (maCur == null ? "—" : fmt(maCur, 1)) + '<small>kg</small></div><div class="l">7日均线</div></div>';
  var goal = D.settings.weightTarget;
  h += '<div class="stat"><div class="v">' + (cur == null ? "—" : fmt(goal - cur, 1)) + '<small>kg</small></div><div class="l">距目标 ' + goal + "</div></div>";
  h += "</div>";

  h += '<div class="pad" style="padding-bottom:14px"><button class="btn" data-act="addWeight">记录今天的体重</button></div>';

  if (ks.length >= 2) {
    /* 只画最近 180 天 */
    var from = addD(ds(), -180);
    var pts = ks.filter(function (k) { return k >= from; });
    var base = parseD(pts[0]).getTime();
    var sRaw = pts.map(function (k) { return { x: daysBetween(pts[0], k), y: D.weight[k] }; });
    var maMap = {}; ma.forEach(function (p) { maMap[p.x] = p.y; });
    var sMA2 = pts.filter(function (k) { return maMap[k] != null; })
                  .map(function (k) { return { x: daysBetween(pts[0], k), y: maMap[k] }; });

    h += '<div class="chart"><div class="chart-t">体重趋势 <span class="v">' + (cur == null ? "" : fmt(cur, 1) + " kg") + "</span></div>";
    h += svgLine([
      { name: "daily", vals: sRaw, color: "var(--tx3)", w: 1.4, dot: false, fill: true },
      { name: "ma", vals: sMA2, color: "var(--blue)", w: 2.4 }
    ], { h: 178, baseTime: base });
    h += '<div class="lg"><span><i style="background:var(--blue)"></i>7日均线</span><span><i style="background:var(--tx3)"></i>每日</span></div>';
    h += "</div>";
    h += '<div class="note">看均线，别看单日。体重一天上下浮动 1kg 很正常。</div>';
  } else {
    h += '<div class="empty"><div class="ic">' + EMPTY_IC.scale + '</div><div class="t">记两次以上才能画曲线</div><div class="d">每天起床后、上厕所后、饭前称，条件一致才准</div></div>';
  }

  /* 记录列表 */
  if (ks.length) {
    var rows = ks.slice(-14).reverse().map(function (k, i) {
      var prev = ks[ks.indexOf(k) - 1];
      var dif = prev != null ? D.weight[k] - D.weight[prev] : null;
      var dtxt = dif == null ? "" : (dif > 0 ? "+" : "") + fmt(dif, 1);
      var col = dif == null ? "var(--tx2)" : dif > 0 ? "var(--green)" : dif < 0 ? "var(--red)" : "var(--tx2)";
      return '<div class="row"><div class="rl"><div class="rt">' + k.slice(5).replace("-", "月") + "日</div></div>" +
        '<div class="rv" style="color:' + col + '">' + dtxt + "</div>" +
        '<div style="font-weight:600;min-width:66px;text-align:right">' + fmt(D.weight[k], 1) + " kg</div></div>";
    }).join("");
    h += '<div class="sec" style="margin-top:20px"><div class="sec-t">记录</div><div class="card">' + rows + "</div></div>";
  }
  return h;
}

function photoHTML() {
  var h = "";
  /* v108：照片是这一页的主角 —— 「添加照片」在上；AI 体态分析降为一条紧凑入口行（白卡，不再用渐变营销卡） */
  h += '<div class="pad" style="padding-bottom:12px"><button class="btn" data-act="addPhoto">添加照片</button></div>';
  h += '<button class="posture-entry" data-act="postureOpen" aria-label="AI 体态分析：选择正面、侧面、背面三张照片，生成骨骼与肌肉 3D 体态报告">' +
    '<span class="pe-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7.4" r="2.5"/><path d="M7.4 19.6c.4-3 2.2-4.9 4.6-4.9s4.2 1.9 4.6 4.9"/><path d="M4.6 6V4.4a1.8 1.8 0 0 1 1.8-1.8H8M19.4 6V4.4a1.8 1.8 0 0 0-1.8-1.8H16M4.6 18v1.6a1.8 1.8 0 0 0 1.8 1.8H8M19.4 18v1.6a1.8 1.8 0 0 1-1.8 1.8H16"/></svg></span>' +
    '<span class="pe-txt"><b>AI 体态分析</b><small>正 · 侧 · 背三张照片 → 骨骼 + 肌肉 3D 报告</small></span>' +
    '<span class="chev" aria-hidden="true">›</span></button>';
  if (!D.photoMeta.length) {
    h += '<div class="empty"><div class="ic">' + EMPTY_IC.camera + '</div><div class="t">还没有照片</div><div class="d">建议每月固定一天，同样光线、同样距离<br>拍正面 / 侧面 / 背面三张</div></div>';
    return h;
  }
  /* 按月分组 */
  var bym = {};
  D.photoMeta.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (p) {
    var m = p.date.slice(0, 7);
    (bym[m] = bym[m] || []).push(p);
  });
  Object.keys(bym).sort().reverse().forEach(function (m) {
    var arr = bym[m];
    h += '<div class="ph-month"><b>' + m.slice(0, 4) + "年" + (+m.slice(5, 7)) + "月</b><s>" + arr.length + " 张</s></div>";
    h += '<div class="ph-grid">';
    arr.sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (p) {
      h += '<div class="ph" data-act="viewPhoto" data-id="' + p.id + '"><div class="ph-wait ld">加载中</div>' +
        '<button class="del" data-act="delPhoto" data-id="' + p.id + '" aria-label="删除照片">✕</button>' +
        '<span class="lb">' + esc(p.pose) + "</span></div>";
    });
    h += "</div>";
  });
  h += '<div class="foot">照片只存在这台手机里，不会上传到任何地方。</div>';
  /* 异步填图 */
  setTimeout(fillPhotos, 0);
  return h;
}
function fillPhotos() {
  var nodes = document.querySelectorAll(".ph[data-id]");
  Array.prototype.forEach.call(nodes, function (n) {
    var id = n.getAttribute("data-id");
    Store.get("photo:" + id).then(function (blob) {
      if (!blob) { n.querySelector("div").textContent = "已丢失"; return; }
      var url = URL.createObjectURL(blob);
      U.urls.push(url);
      var img = document.createElement("img");
      img.src = url;
      img.alt = "";
      var first = n.firstChild;
      n.replaceChild(img, first);
    });
  });
}

/* ---------------- 计划 ---------------- */
function planLabel(d) {
  var map = { d1: "胸/三头", d2: "背/二头", d3: "肩/腹", d4: "肩/腿" };
  return map[d.id] || d.short || d.title;
}
function viewPlan() {
  return viewPlanSplit();
}

/* 旧版「计划」总览页（保留代码，不再作为主导航渲染） */
function viewPlanLegacy() {
  if (!D.plan.days || !D.plan.days.length) {
    return '<div class="empty"><div class="ic">' + EMPTY_IC.plan + '</div><div class="t">计划是空的</div><div class="d">去「训练」页选择分化类型，或添加训练日</div></div>';
  }
  var ids = D.plan.days.map(function (d) { return d.id; });
  if (!U.planDay || (U.planDay !== "rest" && ids.indexOf(U.planDay) < 0)) {
    var td = todayDayId();
    U.planDay = (td === "rest" || ids.indexOf(td) >= 0) ? td : (ids[0] || "d1");
  }

  var h = '<div class="seg">';
  D.plan.days.forEach(function (d) {
    h += '<button data-act="planSeg" data-v="' + d.id + '" class="' + (U.planDay === d.id ? "on" : "") + '">' + planLabel(d) + '</button>';
  });
  h += '<button data-act="planSeg" data-v="rest" class="' + (U.planDay === "rest" ? "on" : "") + '">休息</button></div>';

  h += '<div class="seg-panel" id="segPanel">';
  if (U.planDay === "rest") {
    h += '<div class="sec"><div class="card"><div class="card-pad" style="text-align:center;padding:30px 16px">' +
      '<div style="font-size:26px;font-weight:700;letter-spacing:-.5px">休息日</div>' +
      '<div style="font-size:13.5px;color:var(--tx2);margin-top:8px;line-height:1.7">练三天休一天。休息也是计划的一部分。</div>' +
      '</div></div></div>';
  } else {
    var d = findDay(U.planDay);
    if (!d) return h + "</div>";
    var totalSets = d.ex.reduce(function (a, e) { return a + e.s; }, 0);
    var mins = Math.max(20, Math.round(totalSets * 3.2));
    h += '<div class="sec"><div class="sec-t">' + esc(dayTabCN(d.tab)) + ' <span class="r" style="color:var(--tx2)">' + d.ex.length + " 个动作 · " + totalSets + " 组</span></div>";
    h += '<div class="plan-card">';
    h += '<div class="plan-h"><b>' + esc(d.title) + '</b><span>约 ' + mins + ' 分钟</span>' +
      '<button class="plan-edit" data-act="editPlan">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20z"/><path d="M13.5 7.5l3.5 3.5"/></svg>编辑</button></div>';
    var prevMg = null;
    d.ex.forEach(function (ex, i) {
      if (ex.mg !== prevMg) {
        var mk = mgKey(ex.mg);
        var bar = (mk && mk !== "other") ? ' style="--bar:var(--mb-' + mk + ')"' : "";
        h += '<div class="plan-g"' + bar + '>' + esc(ex.mg) + '</div>';
        prevMg = ex.mg;
      }
      h += '<div class="plan-row" data-act="exInfo" data-ex="' + ex.id + '" data-longpress="ex" role="button" tabindex="0" aria-label="' + esc(ex.n) + "，" + ex.s + " 组 " + esc(ex.r) + " 次，休息 " + ex.rest + ' 秒，查看动作详情">' +
        '<span class="plan-n">' + (i + 1) + '</span>' +
        '<div class="plan-i"><b>' + esc(ex.n) + '</b><small>' + ex.s + ' × ' + esc(ex.r) + ' · 休息 ' + ex.rest + ' 秒</small></div>' +
        '<span class="chev">›</span></div>';
    });
    h += "</div></div>";
  }

  h += '<div class="sec"><div class="sec-t">热身与拉伸</div><div class="card">' +
    '<div class="row" data-act="editWarm"><div class="rl"><div class="rt">编辑热身与拉伸</div></div><span class="chev">›</span></div>' +
    "</div></div>";

  if (archList().length) {
    h += '<div class="sec"><div class="sec-t">动作档案</div><div class="card">' +
      '<div class="row" data-act="openArch"><div class="rl"><div class="rt">已删除的动作</div>' +
      '<div class="rs">' + archList().length + ' 个 · 记录还在，可以查看或恢复</div></div><span class="chev">›</span></div>' +
      "</div></div>";
  }

  h += '<div class="foot" style="text-align:left;padding:8px var(--gap) 24px">循环：' +
    planCycle().map(function (id) {
      if (id === "rest") return "休息";
      var dd = findDay(id);
      return dd ? esc(dd.short) : "?";
    }).join(" → ") + "</div>";
  h += "</div>";
  return h;
}

/* ============================================================
   10. 事件
   ============================================================ */
var suppressClickUntil = 0;
var lpTimer = null, lpEl = null, lpStart = null;
document.addEventListener("pointerdown", function (e) {
  var el = e.target.closest("[data-longpress]");
  if (!el) return;
  lpEl = el; lpStart = { x: e.clientX, y: e.clientY };
  clearTimeout(lpTimer);
  lpTimer = setTimeout(function () {
    if (!lpEl) return;
    var kind = lpEl.getAttribute("data-longpress");
    var eid = lpEl.getAttribute("data-ex");
    if (kind === "copyAll" && eid) copyAll(eid);
    else if (kind === "calPick") openCalPicker();
    else if (kind === "ex" && eid) openCtxMenu(lpEl, eid);
    else if (kind === "food") {
      var fidLp = lpEl.getAttribute("data-fid");
      if (fidLp) {
        var keepLp = { q: U.foodQ, cat: U.foodCat, top: ($("#mealList") ? $("#mealList").scrollTop : 0) };
        foodEditSheet(fidLp, function (f2) {
          var d = U.mealDraft;
          if (!d) return;
          if (!f2) d.items = d.items.filter(function (it) { return it.fid !== fidLp; });
          else d.items.forEach(function (it) {
            if (it.fid === fidLp) { it.n = f2.n; it.u = f2.u; it.k = num(f2.k); it.p = num(f2.p); }
          });
          U.foodQ = keepLp.q; U.foodCat = keepLp.cat;
          mealSheet(d.date, true);
          var l = $("#mealList"); if (l) l.scrollTop = keepLp.top;
        });
      }
    }
    suppressClickUntil = Date.now() + 300;
    vibrate(15);
    lpEl = null;
  }, 550);
}, { passive: true });
document.addEventListener("pointermove", function (e) {
  if (!lpEl || !lpStart) return;
  if (Math.abs(e.clientX - lpStart.x) > 8 || Math.abs(e.clientY - lpStart.y) > 8) {
    clearTimeout(lpTimer); lpEl = null;
  }
}, { passive: true });
["pointerup", "pointercancel"].forEach(function (ev) {
  document.addEventListener(ev, function () {
    clearTimeout(lpTimer); lpEl = null; lpStart = null;
  }, { passive: true });
});

/* 日历左右滑动：手指按住时轨道跟着走，松手后接到相邻那一页。
   纵向滑动照常滚页面（一开始判断是上下就立刻放手，不抢手势）。 */
var calSwipe = null;
document.addEventListener("touchstart", function (e) {
  if (U.tab !== "cal" || U.calSeg !== "month" || calBusy) return;
  if (!e.target.closest(".cal") || e.touches.length !== 1) return;
  var track = calTrackEl();
  if (!track) return;
  calSwipe = {
    x: e.touches[0].clientX, y: e.touches[0].clientY,
    track: track, w: track.parentNode.clientWidth || 320,
    horiz: false, moved: false
  };
}, { passive: true });

document.addEventListener("touchmove", function (e) {
  if (!calSwipe) return;
  if (e.touches.length > 1) {
    /* 第二根手指落下 = 想捏合缩放：取消翻月、把轨道复位，让给系统缩放 */
    if (calSwipe.track) { calSwipe.track.style.transition = "transform .2s ease"; calSwipe.track.style.transform = "translateX(-33.3333%)"; }
    calSwipe = null;
    return;
  }
  var t = e.touches[0];
  if (!t) { calSwipe = null; return; }
  var dx = t.clientX - calSwipe.x, dy = t.clientY - calSwipe.y;
  if (!calSwipe.horiz) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
    if (Math.abs(dx) <= Math.abs(dy) * 1.15) { calSwipe = null; return; } /* 纵向：还给页面滚动 */
    calSwipe.horiz = true;
    calSwipe.track.style.transition = "none";
  }
  if (e.cancelable) e.preventDefault();
  calSwipe.moved = true;
  var d = dx;
  /* 到边界（当前月再往后 / 更早于 2000 年）时加阻尼，滑不动但能感觉到 */
  if ((d < 0 && !calNextDate(1)) || (d > 0 && !calNextDate(-1))) d *= 0.32;
  calSwipe.track.style.transform = "translateX(calc(-33.3333% + " + d.toFixed(1) + "px))";
}, { passive: false });

document.addEventListener("touchend", function (e) {
  if (!calSwipe) return;
  var sw = calSwipe;
  calSwipe = null;
  var t = e.changedTouches[0];
  var dx = t.clientX - sw.x, dy = t.clientY - sw.y;
  if (!sw.horiz) return;
  suppressClickUntil = Date.now() + 300;
  var threshold = Math.min(48, sw.w * 0.16);
  if (Math.abs(dx) < threshold) {
    sw.track.style.transition = "transform .38s cubic-bezier(.32,.72,0,1)";
    sw.track.style.transform = "translateX(-33.3333%)";
    return;
  }
  var dir = dx < 0 ? 1 : -1;
  var next = calNextDate(dir);
  if (!next) { calBounce(dir); return; }
  calAnimateCommit(dir, next);
}, { passive: true });

/* 训练页左右滑动：在「计划 / 动作库」之间切换。
   纵向滑动照常滚页面；输入框里的横向操作（选字）不抢。 */
var trainSwipe = null;
document.addEventListener("touchstart", function (e) {
  if (U.tab !== "plan" || Focus.on || e.touches.length !== 1) return;
  if (!e.target.closest(".tr-pane") && !e.target.closest(".tr-seg")) return;
  if (e.target.closest("input,textarea,select,.seg")) return;
  trainSwipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, horiz: false };
}, { passive: true });
document.addEventListener("touchmove", function (e) {
  if (!trainSwipe) return;
  if (e.touches.length > 1) { trainSwipe = null; return; } /* 双指 = 缩放，不抢 */
  var t = e.touches[0];
  if (!t) { trainSwipe = null; return; }
  var dx = t.clientX - trainSwipe.x, dy = t.clientY - trainSwipe.y;
  if (!trainSwipe.horiz) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    if (Math.abs(dx) <= Math.abs(dy) * 1.25) { trainSwipe = null; return; }
    trainSwipe.horiz = true;
  }
  if (e.cancelable) e.preventDefault();
}, { passive: false });
document.addEventListener("touchend", function (e) {
  if (!trainSwipe) return;
  var sw = trainSwipe;
  trainSwipe = null;
  if (!sw.horiz) return;
  var t = e.changedTouches[0];
  var dx = t.clientX - sw.x;
  if (Math.abs(dx) < 48) return;
  suppressClickUntil = Date.now() + 320;
  var next = dx < 0 ? "lib" : "plan";
  if (U.trainSeg !== next) switchTrainSeg(next, dx < 0 ? 1 : -1);
}, { passive: true });

/* 动作库搜索框：只更新右栏列表，不重绘整页（避免丢焦点） */
document.addEventListener("input", function (e) {
  if (e.target && e.target.id === "libSearch") {
    U.libQ = e.target.value;
    U.libLimit = 60;
    paintLibList();
  }
});

document.addEventListener("click", function (e) {
  if (Date.now() < suppressClickUntil) return;
  var t = e.target.closest("[data-act]");
  /* 待确认的「结束训练」只要点了不是它的别的控件（含切换底栏、打开热身详情），就当取消 */
  if (U.endArmed && (!t || t.getAttribute("data-act") !== "end")) disarmEnd();
  var tabBtn = e.target.closest("#tabs button");
  if (tabBtn) {
    if (Focus.on) Focus.close(true);
    switchTab(tabBtn.getAttribute("data-tab"));
    return;
  }
  var warm = e.target.closest("[data-warm]");
  if (warm) { openWarmDetail(warm.getAttribute("data-warm")); return; }
  if (!t) return;
  var act = t.getAttribute("data-act");
  var ex = t.getAttribute("data-ex");
  var si = t.getAttribute("data-si");

  switch (act) {
    case "togWarm":
      U.warmOpen = !U.warmOpen;
      var wb = $("#warmBody"); if (wb) wb.hidden = !U.warmOpen;
      var wt = $("#warmTog"); if (wt) wt.setAttribute("aria-expanded", U.warmOpen ? "true" : "false");
      var wx = $("#warmBox"); if (wx) wx.classList.toggle("open", U.warmOpen);
      syncViewScroll();
      break;
    case "start": {
      var sday = findDay(todayDayId());
      if (!sday || !sday.ex || !sday.ex.length) { toast("这一天还没有动作，先去计划页添加"); break; }
      ensureLog(ds(), todayDayId()); U.pickedDay = null; save("logs"); render();
      Focus.enter(null, null, document.querySelector(".train-hero")); break;
    }
    case "focus":
      Focus.enter(null, null, t); break;
    case "scrollTable":
      var stw = document.getElementById("trainListWrap");
      if (stw) stw.scrollIntoView({ behavior: "smooth", block: "start" });
      break;
    case "focusStep":
      Focus.step(t.getAttribute("data-f"), parseFloat(t.getAttribute("data-v"))); break;
    case "focusDone": Focus.complete(); break;
    case "focusUndo": Focus.undo(); break;
    case "focusRestPlus": Focus.addRest(30); break;
    case "focusRestSkip": Focus.skipRest(); break;
    case "focusSkipEx": Focus.skipExercise(); break;
    case "focusWarmToggle": Focus.toggleWarm(); break;
    case "focusPickOpen": Focus.openPick(); break;
    case "focusPickClose": Focus.closePick(); break;
    case "focusPickEx": Focus.pick(t.getAttribute("data-ex")); break;
    case "focusExit": Focus.exit(); break;
    case "focusExitConfirm": Focus.close(); break;
    case "focusLock": Focus.openLock(); break;
    case "focusLockClose": Focus.closeLock(); break;
    case "focusEnd": Focus.endWorkout(); break;
    case "focusClose": Focus.close(); break;
    case "end": {
      var lg = D.logs[ds()];
      if (!lg) break;
      if (!U.endArmed) {
        U.endArmed = true;
        t.className = "btn end-armed";
        t.textContent = "再点一次 · 确认结束训练";
        clearTimeout(endArmT);
        endArmT = setTimeout(disarmEnd, 4000);
        toast("再点一次才结束，练习记录不会丢");
        break;
      }
      clearTimeout(endArmT);
      U.endArmed = false;
      Rest.stop();                       /* 结束训练就不再倒计时了 */
      lg.end = Date.now(); save("logs"); render(); toast("训练完成 🎉");
      break;
    }
    case "reopen":
      var lg2 = D.logs[ds()];
      if (lg2) { lg2.end = null; save("logs"); render(); }
      break;
    case "pickDay": pickDaySheet(); break;
    case "openArch": archivedSheet(); break;
    case "exInfo": exInfoSheet(ex); break;
    case "trainSeg": switchTrainSeg(t.getAttribute("data-v")); break;
    case "libPart": {
      var lpv = t.getAttribute("data-v");
      if (U.libPart === lpv) break;
      U.libPart = lpv;
      U.libLimit = 60;
      Array.prototype.forEach.call(document.querySelectorAll(".tr-cat"), function (b) { b.classList.toggle("on", b === t); });
      paintLibList();
      break;
    }
    case "libMore":
      U.libLimit = (U.libLimit || 60) + 60;
      paintLibList();
      break;
    case "libInfo": {
      var lrec = exRec(t.getAttribute("data-rec"));
      if (lrec) libExInfoSheet(lrec);
      break;
    }
    case "planSplit": choosePlanSplit(t.getAttribute("data-v")); break;
    case "planChangeSplit": planChangeSheet(); break;
    case "planSelDay":
      if (U.planDay !== t.getAttribute("data-v")) { U.planDay = t.getAttribute("data-v"); render(); }
      break;
    case "planRenameDay": planDayNameSheet(t.getAttribute("data-v")); break;
    case "planEditDays":
      U.planEdit = true;
      render();
      break;
    case "planEditCancel":
      U.planEdit = false;
      render();
      break;
    case "planEditSave": {
      var inputs = document.querySelectorAll(".tr-day-input");
      var vals = [], bad = false;
      Array.prototype.forEach.call(inputs, function (inp) {
        var v = inp.value.trim();
        if (!v) bad = true;
        vals.push({ id: inp.getAttribute("data-day"), v: v });
      });
      if (bad) { toast("训练日名称不能为空"); break; }
      vals.forEach(function (x) {
        var dd = findDay(x.id);
        if (dd) { dd.title = x.v; dd.short = dayShort(x.v); }
      });
      U.planEdit = false;
      save("plan");
      render();
      toast("已保存训练日名称");
      break;
    }
    case "planAddDay": planAddDaySheet(); break;
    case "planAddEx": planAddExSheet(t.getAttribute("data-day")); break;
    case "planStart": startDayWorkout(t.getAttribute("data-day")); break;
    case "planEnd": {
      var lgE = D.logs[ds()];
      Rest.stop();
      if (lgE) { lgE.end = Date.now(); save("logs"); render(); toast("训练完成 🎉"); }
      break;
    }
    case "editEx": exEditorSheet(t.getAttribute("data-ex"), null); break;
    case "bump": bumpWeight(ex, parseFloat(t.getAttribute("data-v"))); break;
    case "copyAll": copyAll(ex); break;
    case "fillDay": fillDayFromLast(); break;
    case "copyPrev": copyPrev(ex); break;
    case "rest": Rest.start(findEx(ex).rest, findEx(ex).n); break;
    case "tog": toggleSet(ex, +si); break;
    case "calSeg": {
      var cv = t.getAttribute("data-v");
      if (segSwitching || U.calSeg === cv) break;
      var cseg = t.closest(".seg");
      if (cseg) Array.prototype.forEach.call(cseg.querySelectorAll("button"), function (b) { b.classList.toggle("on", b === t); });
      switchSegPanel(function () { U.calSeg = cv; });
      break;
    }
    case "bodySeg": {
      var bv = t.getAttribute("data-v");
      if (segSwitching || U.bodySeg === bv) break;
      var bseg = t.closest(".seg");
      if (bseg) Array.prototype.forEach.call(bseg.querySelectorAll("button"), function (b) { b.classList.toggle("on", b === t); });
      switchSegPanel(function () { U.bodySeg = bv; });
      break;
    }
    case "planSeg": {
      var pv = t.getAttribute("data-v");
      if (segSwitching || U.planDay === pv) break;
      var pseg = t.closest(".seg");
      if (pseg) Array.prototype.forEach.call(pseg.querySelectorAll("button"), function (b) { b.classList.toggle("on", b === t); });
      switchSegPanel(function () { U.planDay = pv; });
      break;
    }
    case "calPrev": calShift(-1); break;
    case "calNext": calShift(1); break;
    case "calPickOpen": openCalPicker(); break;
    case "pickDate": {
      U.selDate = t.getAttribute("data-d");
      var ddWrap = document.getElementById("dayDetail");
      if (U.tab === "cal" && U.calSeg === "month" && ddWrap) {
        Array.prototype.forEach.call(document.querySelectorAll(".cal-d.sel"), function (c) { c.classList.remove("sel"); c.setAttribute("aria-pressed", "false"); });
        Array.prototype.forEach.call(document.querySelectorAll('.cal-d[data-d="' + U.selDate + '"]'), function (c) { c.classList.add("sel"); c.setAttribute("aria-pressed", "true"); });
        ddWrap.innerHTML = dayDetailHTML(U.selDate);
        try { syncViewScroll(); } catch (e) {}
      } else render();
      break;
    }
    case "delLog": delLog(t.getAttribute("data-d")); break;
    case "addWeight": weightSheet(); break;
    case "postureOpen": Posture.open(); break;
    case "addMeasure": measureSheet(); break;
    case "measureTab": {
      var mv = t.getAttribute("data-v");
      if (!MEASURE_META[mv] || U.measureTab === mv) break;
      U.measureTab = mv;
      render();
      break;
    }
    case "addPhoto": addPhotoSheet(); break;
    case "viewPhoto": Store.get("photo:" + t.getAttribute("data-id")).then(function (b) { if (b) lightbox(URL.createObjectURL(b)); }); break;
    case "delPhoto": delPhoto(t.getAttribute("data-id")); break;
    case "editP": nutriSheet(t.getAttribute("data-d") || ds(), "p"); break;
    case "editK": nutriSheet(ds(), "k"); break;
    /* 每次重新打开「记一顿」都从普通模式开始 —— 免得上次开着「管理常吃」，
       这次一进来点啥都进编辑页，莫名其妙。 */
    case "mealSheet": mealSheet(ds()); break;
    case "mealView": mealViewSheet(t.getAttribute("data-id")); break;
    case "addP": addNutri("p", +t.getAttribute("data-v")); break;
    case "addK": addNutri("k", +t.getAttribute("data-v")); break;
    case "nutMode": {
      var dn = ds(), mm = t.getAttribute("data-v");
      var curMode = (D.nutri[dn] && D.nutri[dn].mode) || dayMode(dn);
      if (curMode === mm) break;
      switchSegPanel(function () {
        /* 必须带 p/k 一起建：今天还没记过东西时，光写 mode 会留下一个
           没有 p 和 k 的对象，饮食页读 n.p 得到 undefined，一路算成 NaN。 */
        var no = D.nutri[dn] || { p: 0, k: 0 };
        no.mode = mm; D.nutri[dn] = no;
        save("nutri");
        toast(mm === "train" ? "今天按训练日算" : "今天按休息日算");
      });
      break;
    }
    case "openDay": dayEditorSheet(t.getAttribute("data-day")); break;
    case "editPlan":
      if (!U.planDay || U.planDay === "rest" || !findDay(U.planDay)) { toast("先选一个训练日再编辑"); break; }
      dayEditorSheet(U.planDay);
      break;
    case "editWarm": warmEditorSheet(); break;
  }
});

/* 输入 */
document.addEventListener("input", function (e) {
  var el = e.target;
  if (!el.hasAttribute || !el.hasAttribute("data-in")) return;
  var eid = el.getAttribute("data-ex"), si = +el.getAttribute("data-si"), f = el.getAttribute("data-in");
  var lg = D.logs[ds()];
  if (!lg) return;
  var ex = findEx(eid); if (!ex) return;
  var arr = ensureSets(ds(), ex);
  var s = arr[si]; if (!s) return;
  var wasDone = s.d;
  s[f] = el.value;
  if (f === "r") s.d = el.value.trim() !== "";
  save("logs");
  /* 只更新这一行，不重绘（否则会丢焦点） */
  var row = el.closest("tr");
  Array.prototype.forEach.call(row.querySelectorAll(".cell"), function (c) { c.classList.toggle("on", !!s.d); });
  var badge = row.querySelector(".sn");
  badge.classList.toggle("on", !!s.d);
  badge.textContent = s.d ? "✓" : (si + 1);
  /* 卡片完成态 */
  var card = el.closest(".ex");
  var allDone = arr.every(function (x) { return x.d; });
  card.classList.toggle("done", allDone);
  var ic = card.querySelector(".ex-i");
  ic.textContent = allDone ? "✓" : ic.getAttribute("data-n");
  /* 刚完成一组 → 查纪录 + 起休息计时 */
  if (!wasDone && s.d) {
    checkPR(eid, si);
    Rest.start(ex.rest, ex.n);
  }
});

document.addEventListener("focusin", function (e) {
  var el = e.target;
  if (el.hasAttribute && el.hasAttribute("data-in")) {
    U.focus = { eid: el.getAttribute("data-ex"), si: +el.getAttribute("data-si") };
    focusSel = '[data-in][data-ex="' + U.focus.eid + '"][data-si="' + U.focus.si + '"]';
  }
});

/* ============================================================
   11. 训练操作
   ============================================================ */
function toggleSet(eid, si) {
  var today = ds();
  var lg = D.logs[today];
  /* 没点「开始今天的训练」就直接记录？那就自动开始，不要白白咽掉这一下。 */
  if (!lg) { lg = ensureLog(today, todayDayId()); toast("已自动开始今天的训练"); }
  var ex = findEx(eid); var arr = ensureSets(today, ex);
  var s = arr[si];
  s.d = !s.d;
  /* 格子里是灰字、你什么都没打就点了 ✓ —— 那就把灰字那个数记下来。
     以前这里取 last.sets[si]，上次没做到这一组就取了个空的，灰字有数、点下去却是空的。 */
  if (s.d && !s.r && !s.w) {
    var src = lastSetSrc(lastRecord(eid, today), si);
    if (src) { s.w = src.w; s.r = src.r; s.rir = src.rir; }
  }
  save("logs"); render();
  if (s.d) {
    showSetFlash("第 " + (si + 1) + " 组完成 · " + (s.w || "—") + " × " + (s.r || "—"));
    Rest.start(ex.rest, ex.n); checkPR(eid, si);
  }
}
function curSet(eid) {
  var today = ds();
  var lg = D.logs[today];
  if (!lg) lg = ensureLog(today, todayDayId());   /* 同上：快捷按钮不该无声失效 */
  var ex = findEx(eid); var arr = ensureSets(today, ex);
  var si = (U.focus && U.focus.eid === eid) ? U.focus.si : 0;
  return { arr: arr, si: si, ex: ex };
}
function bumpWeight(eid, delta) {
  var c = curSet(eid); if (!c.arr) return;
  var s = c.arr[c.si];
  var w = num(s.w) + delta;
  if (w < 0) w = 0;
  /* 不要在这里再 .replace(/\.?0+$/, "") 去尾零 —— fmt 用的是 toString()，
     本来就不会有「10.00」这种尾巴，那个正则会去删有效数字：
     10 会变成 1、20 变成 2、100 变成 1。这是以前留下的坑。 */
  s.w = w ? fmt(w, 2) : "";
  save("logs");
  var inp = document.querySelector('[data-in="w"][data-ex="' + eid + '"][data-si="' + c.si + '"]');
  if (inp) inp.value = s.w;
  toast("第 " + (c.si + 1) + " 组 → " + (s.w || "空"));
}
function copyAll(eid) {
  var today = ds(); var lg = D.logs[today]; if (!lg) return;
  var ex = findEx(eid); var arr = ensureSets(today, ex);
  var last = lastRecord(eid, today);
  if (!last) { toast("没有历史记录"); return; }
  for (var i = 0; i < arr.length; i++) {
    var src = lastSetSrc(last, i);
    if (src) { arr[i].w = src.w; arr[i].r = src.r; arr[i].rir = src.rir; arr[i].d = !!(src.w || src.r); }
  }
  save("logs"); render();
  toast("已全部照上次填入，按实际改");
}
/* 「今天照上次填好」：把今天所有动作一次按上次填满。
   跟「全部照上次」的区别：不动 d（不打勾），所以填完还是要一组一组点 ✓。
   只填空格子 —— 已经填过的（自己打的、刚填的）一律不动，免得把刚输的冲掉。 */
function fillDayFromLast() {
  var today = ds();
  var lg = D.logs[today];
  if (!lg) { toast("先点「开始训练」"); return; }
  var day = findDay(lg.dayId);
  if (!day) { toast("今天的计划找不到了，去「计划」页看看"); return; }

  var n = 0, noHist = 0;
  day.ex.forEach(function (ex) {
    var arr = ensureSets(today, ex);
    var last = lastRecord(ex.id, today);
    if (!last) { noHist++; return; }
    for (var i = 0; i < arr.length; i++) {
      var s = arr[i];
      if (s.w || s.r) continue;                       /* 已经有数：不动 */
      var src = lastSetSrc(last, i);
      if (!src) continue;
      s.w = src.w; s.r = src.r; s.rir = src.rir;
      n++;
    }
  });

  if (!n) {
    var blanks = 0;
    day.ex.forEach(function (ex) {
      ensureSets(today, ex).forEach(function (s) { if (!s.w && !s.r) blanks++; });
    });
    if (noHist === day.ex.length) toast("这些动作还没有历史记录，先手动填一次");
    else if (!blanks) toast("没有空着的格子了");
    else toast("空着的那几组上次也没有记录，先手动填一次");
    return;
  }
  save("logs"); render();
  toast("已照上次补齐 " + n + " 个空格" + (noHist ? "，" + noHist + " 个动作还没有历史，仍空着" : ""));
}
function copyPrev(eid) {
  var c = curSet(eid); if (!c.arr) return;
  if (c.si === 0) { toast("这是第一组"); return; }
  var prev = c.arr[c.si - 1];
  var tgt = c.arr[c.si];
  var wasDone = !!tgt.d;
  tgt.w = prev.w; tgt.r = prev.r; tgt.rir = prev.rir;
  tgt.d = !!(prev.w || prev.r);
  save("logs"); render();
  /* 复制完这一组就等于「这组做完了」，跟手输数字、点 ✓ 是同一条路，
     所以照样要查纪录 + 起休息倒计时。以前漏了这两步，复制完一直不进计时。 */
  if (!wasDone && tgt.d) { checkPR(eid, c.si); Rest.start(c.ex.rest, c.ex.n); }
  toast("第 " + (c.si + 1) + " 组 → " + (tgt.w || "空") + " × " + (tgt.r || "—"));
}

/* ============================================================
   10b. 个人纪录（PR）与渐进超负荷分析
   ------------------------------------------------------------
   数据来源全部复用 D.logs[日期].ex[动作id] = [{w,r,rir,d}]；
   不按名称合并动作，不修改历史日志；PR 结果单独存 D.pr。
   热身组：带 warm / warmup 标记的组不参与任何 PR 与分析。
   ============================================================ */
function isWarmupSet(s) { return !!(s && (s.warm === true || s.warmup === true || s.isWarmup === true)); }
function formalSetsOf(sets, needLoad) {
  return (sets || []).filter(function (s) {
    if (!s || !s.d || isWarmupSet(s)) return false;
    var r = parseInt(s.r, 10);
    if (!(r > 0)) return false;
    if (needLoad && !(num(s.w) > 0)) return false;
    return true;
  });
}
function e1rmOf(w, r) { return (w > 0 && r >= 1 && r <= 12) ? w * (1 + r / 30) : 0; }
function aggregateFormal(sets) {
  var maxWeight = 0, maxReps = 0, maxE1rm = 0, volume = 0, totalReps = 0;
  (sets || []).forEach(function (s) {
    var w = num(s.w), r = parseInt(s.r, 10);
    if (!(r > 0)) return;
    totalReps += r;
    if (r > maxReps) maxReps = r;
    if (w > 0) {
      if (w > maxWeight) maxWeight = w;
      volume += w * r;
      var e = e1rmOf(w, r);
      if (e > maxE1rm) maxE1rm = e;
    }
  });
  return { maxWeight: maxWeight, maxReps: maxReps, maxE1rm: maxE1rm, volume: volume, totalReps: totalReps };
}
function prEnsure() {
  if (!D.pr || typeof D.pr !== "object") D.pr = { seeded: false, recs: {}, log: [], goals: {}, fired: {} };
  if (!D.pr.recs || typeof D.pr.recs !== "object") D.pr.recs = {};
  if (!D.pr.log || !(D.pr.log instanceof Array)) D.pr.log = [];
  if (!D.pr.goals || typeof D.pr.goals !== "object") D.pr.goals = {};
  if (!D.pr.fired || typeof D.pr.fired !== "object") D.pr.fired = {};
  return D.pr;
}
/* 老用户：从历史 D.logs 里补出每个动作的历史最好成绩（只读 logs，不改它） */
function prSeedFromLogs() {
  var pr = prEnsure();
  if (pr.seeded) return;
  Object.keys(D.logs || {}).sort().forEach(function (date) {
    var lg = D.logs[date];
    if (!lg || !lg.ex) return;
    Object.keys(lg.ex).forEach(function (eid) {
      var fs = formalSetsOf(lg.ex[eid], false);
      if (!fs.length) return;
      var a = aggregateFormal(fs);
      var rec = pr.recs[eid] || {};
      if (a.maxWeight > 0 && (!rec.weight || a.maxWeight > rec.weight.value)) rec.weight = { value: a.maxWeight, date: date };
      if (a.maxReps > 0 && (!rec.reps || a.maxReps > rec.reps.value)) rec.reps = { value: a.maxReps, date: date };
      if (a.maxE1rm > 0) {
        var e1 = Math.round(a.maxE1rm * 10) / 10;
        if (!rec.e1rm || e1 > rec.e1rm.value) rec.e1rm = { value: e1, date: date };
      }
      if (a.volume > 0 && (!rec.volume || a.volume > rec.volume.value)) rec.volume = { value: a.volume, date: date };
      pr.recs[eid] = rec;
    });
  });
  pr.seeded = true;
  save("pr");
}
function prNoteGoal(date) {
  var pr = prEnsure();
  if (!pr.goals[date] && D.settings && D.settings.phase) {
    pr.goals[date] = D.settings.phase;
    save("pr");
  }
}
function prTypeLabel(t) {
  return { weight: "最大重量", reps: "最大次数", e1rm: "估算 1RM", volume: "单次训练总容量" }[t] || t;
}
function prValueText(type, v) {
  if (type === "reps") return Math.round(v) + " 次";
  if (type === "volume") return fmt(v, 0) + " KG";
  return fmt(v, 1) + " KG";
}
function prShortNum(type, v) {
  if (type === "reps") return String(Math.round(v));
  if (type === "volume") return fmt(v, 0);
  return fmt(v, 1);
}
function prUnitText(type) { return type === "reps" ? "次" : "KG"; }
function prDeltaText(it) {
  var d = it.value - it.prev;
  if (it.type === "reps") return "比之前多了 " + fmt(d, 0) + " 次";
  return "比之前提高了 " + fmt(d, it.type === "volume" ? 0 : 1) + " KG";
}
function prReduceMotion() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}
function prChime() {
  if (!D.settings || D.settings.prSound !== true) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    var t = audioCtx.currentTime;
    [659.25, 830.61, 987.77, 1318.51].forEach(function (freq, i) {
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = freq;
      var off = t + i * 0.09;
      g.gain.setValueAtTime(0, off);
      g.gain.linearRampToValueAtTime(0.16, off + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, off + 0.42);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(off); o.stop(off + 0.45);
    });
  } catch (e) {}
}
function prVibrateNow() {
  if (!D.settings || D.settings.prVibrate === false) return;
  try { if (navigator.vibrate) navigator.vibrate([60, 40, 60, 40, 100]); } catch (e) {}
}
var prCelebEl = null, prQueue = [], prReadyT = null;
function closePRCelebration() {
  if (!prCelebEl) return;
  var el = prCelebEl;
  prCelebEl = null;
  clearTimeout(prReadyT);
  el.classList.add("pr-out");
  setTimeout(function () { try { el.remove(); } catch (e) {} }, 260);
  if (prQueue.length) {
    var next = prQueue.shift();
    setTimeout(function () { showPRCelebration(next); }, 300);
  }
}
function showPRCelebration(events) {
  if (!events || !events.length) return;
  if (prCelebEl) { prQueue.push(events); return; }
  var order = { weight: 0, e1rm: 1, reps: 2, volume: 3 };
  events.sort(function (a, b) { return (order[a.type] == null ? 9 : order[a.type]) - (order[b.type] == null ? 9 : order[b.type]); });
  var p = events[0], extra = events.slice(1);
  var important = p.type === "weight" || p.type === "e1rm";   /* 金色只给重量 / 1RM 这类重要纪录 */
  var anim = (D.settings ? D.settings.prAnim !== false : true) && !prReduceMotion();
  var parts = "";
  for (var i = 0; i < 14; i++) {
    var ang = (i / 14) * Math.PI * 2;
    var rad = 105 + ((i * 37) % 55);
    var tx = Math.round(Math.cos(ang) * rad), ty = Math.round(Math.sin(ang) * rad * 0.72);
    parts += '<i style="--tx:' + tx + 'px;--ty:' + ty + 'px;--d:' + ((i % 5) * 0.07).toFixed(2) + 's"></i>';
  }
  var h = '<div class="pr-celeb" id="prCeleb"><div class="pr-mask"></div>' +
    '<div class="pr-card' + (important ? " gold" : "") + (anim ? "" : " pr-static") + '" data-pr-type="' + esc(p.type) + '">' +
      '<div class="pr-parts">' + parts + '</div>' +
      '<div class="pr-trophy"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/><path d="M12 14v4M8.5 20h7M10 18h4"/></svg></div>' +
      '<div class="pr-kicker">NEW PERSONAL RECORD</div>' +
      '<div class="pr-ex">' + esc(p.name) + '</div>' +
      '<div class="pr-big"><span class="pr-num">' + esc(prShortNum(p.type, p.value)) + '</span><span class="pr-unit">' + esc(prUnitText(p.type)) + '</span></div>' +
      '<div class="pr-type"><i></i>' + esc(prTypeLabel(p.type)) + '</div>' +
      '<div class="pr-compare">' +
        '<div><small>历史纪录</small><b>' + esc(prValueText(p.type, p.prev)) + '</b></div>' +
        '<span class="pr-arrow">→</span>' +
        '<div><small>本次纪录</small><b>' + esc(prValueText(p.type, p.value)) + '</b></div>' +
      '</div>' +
      '<div class="pr-delta">' + esc(prDeltaText(p)) + '</div>' +
      (extra.length ? '<div class="pr-extra">' + extra.map(function (x) {
        return '<div><span>' + esc(prTypeLabel(x.type)) + '</span><b>' + esc(prValueText(x.type, x.prev)) + ' → ' + esc(prValueText(x.type, x.value)) + '</b></div>';
      }).join("") + '</div>' : '') +
      '<button class="pr-btn" type="button" disabled>继续训练</button>' +
    '</div></div>';
  var box = document.createElement("div");
  box.innerHTML = h;
  var el = box.firstChild;
  document.body.appendChild(el);
  prCelebEl = el;
  var btn = el.querySelector(".pr-btn");
  if (btn) {
    btn.onclick = function () { closePRCelebration(); };
    if (anim) prReadyT = setTimeout(function () { if (btn) btn.disabled = false; }, 1050);
    else btn.disabled = false;
  }
  prChime();
  prVibrateNow();
}

/* 检查是否破纪录：先保存训练数据（调用方已保存，这里再确保一次），再更新 PR */
function checkPR(eid, si) {
  try {
    if (!eid) return;
    var today = ds();
    var lg = D.logs[today];
    if (!lg || !lg.ex) return;
    var sets = lg.ex[eid] || [];
    var s = sets[si];
    if (!s || !s.d || isWarmupSet(s)) return;
    var w = num(s.w), r = parseInt(s.r, 10);
    if (!(r > 0)) return;
    save("logs");                      /* 先保存训练数据，再更新 PR */
    prSeedFromLogs();
    var pr = prEnsure();
    prNoteGoal(today);
    var ex = findEx(eid);
    var name = ex ? ex.n : eid;
    var rec = pr.recs[eid] || {};
    /* 今天之前的历史最好成绩（按动作唯一 id，不合并同名动作） */
    var hist = { weight: 0, reps: 0, e1rm: 0, volume: 0 };
    Object.keys(D.logs || {}).forEach(function (d) {
      if (d >= today) return;
      var l = D.logs[d];
      if (!l || !l.ex || !l.ex[eid]) return;
      var a = aggregateFormal(formalSetsOf(l.ex[eid], false));
      if (a.maxWeight > hist.weight) hist.weight = a.maxWeight;
      if (a.maxReps > hist.reps) hist.reps = a.maxReps;
      if (a.maxE1rm > hist.e1rm) hist.e1rm = a.maxE1rm;
      if (a.volume > hist.volume) hist.volume = a.volume;
    });
    var others = [];
    sets.forEach(function (x, i) { if (i !== si && x && x.d && !isWarmupSet(x)) others.push(x); });
    var ao = aggregateFormal(others);
    var events = [];
    var firedKey = today + "|" + eid + "|" + si;
    var fired = pr.fired[firedKey] || {};
    function addEvent(type, value, prev) {
      var rounded = type === "reps" ? Math.round(value) : Math.round(value * 10) / 10;
      var prevR = type === "reps" ? Math.round(prev) : Math.round(prev * 10) / 10;
      var stored = rec[type];
      if (!stored || rounded > stored.value) rec[type] = { value: rounded, date: today };
      if (!(hist[type] > 0)) return;                 /* 第一次记录只当基准，不弹庆祝 */
      if (!(prevR > 0 && rounded > prevR + (type === "reps" ? 0.0001 : 0.0001))) return;
      /* 同一组数据（撤销后再完成 / 重复触发）不重复庆祝 */
      if (fired[type] != null && Math.abs(fired[type] - rounded) < 0.0001) return;
      if (type === "volume") {
        var existing = null;
        pr.log.forEach(function (x) { if (x.eid === eid && x.type === "volume" && x.date === today) existing = x; });
        if (existing) { existing.value = rounded; existing.prev = prevR; return; }  /* 同一场训练不重复弹 */
      }
      fired[type] = rounded;
      var prevBetter = prevR;
      events.push({ eid: eid, name: name, type: type, value: rounded, prev: prevBetter });
      pr.log.unshift({ eid: eid, name: name, type: type, value: rounded, prev: prevBetter, date: today, at: Date.now() });
    }
    if (w > 0) addEvent("weight", w, Math.max(hist.weight, ao.maxWeight));
    addEvent("reps", r, Math.max(hist.reps, ao.maxReps));
    var e1 = e1rmOf(w, r);
    if (e1 > 0) addEvent("e1rm", e1, Math.max(hist.e1rm, ao.maxE1rm));
    if (w > 0) {
      var todayVol = 0;
      sets.forEach(function (x) {
        if (!x || !x.d || isWarmupSet(x)) return;
        var xw = num(x.w), xr = parseInt(x.r, 10);
        if (xw > 0 && xr > 0) todayVol += xw * xr;
      });
      addEvent("volume", todayVol, hist.volume);
    }
    pr.recs[eid] = rec;
    if (Object.keys(fired).length) pr.fired[firedKey] = fired;
    var firedKeys = Object.keys(pr.fired);
    if (firedKeys.length > 800) {
      firedKeys.slice(0, firedKeys.length - 800).forEach(function (k) { delete pr.fired[k]; });
    }
    if (pr.log.length > 300) pr.log.length = 300;
    save("pr");
    if (events.length) showPRCelebration(events);
  } catch (err) {
    /* 分析失败不影响正常训练记录 */
    try { console.warn("PR check failed", err); } catch (e) {}
  }
}

/* ---------- 动作详情页：个人纪录历史 ---------- */
function prHistoryHTML(eid) {
  try {
    prSeedFromLogs();
    var pr = prEnsure();
    var rec = pr.recs[eid] || {};
    var rows = [];
    [["weight", "最大重量", function (v) { return fmt(v, 1) + " kg"; }],
     ["reps", "最大次数", function (v) { return Math.round(v) + " 次"; }],
     ["e1rm", "估算 1RM", function (v) { return fmt(v, 1) + " kg"; }],
     ["volume", "单次训练总容量", function (v) { return fmt(v, 0) + " kg"; }]].forEach(function (x) {
      var r = rec[x[0]];
      if (r && r.value > 0) rows.push({ label: x[1], val: x[2](r.value), date: r.date || "" });
    });
    if (!rows.length) return "";
    var h = '<div class="sec" style="margin-top:16px"><div class="sec-t">个人纪录</div><div class="card pr-hist-card">';
    rows.forEach(function (r) {
      h += '<div class="row"><div class="rl"><div class="rt" style="font-size:15px">' + r.label + '</div>' +
        '<div class="rs">' + esc(r.date) + '</div></div>' +
        '<div class="rv" style="font-size:16px;font-weight:700">' + esc(r.val) + '</div></div>';
    });
    var logs = pr.log.filter(function (x) { return x.eid === eid; }).slice(0, 12);
    if (logs.length) {
      h += '<div class="pr-hist-sub">纪录历史</div>';
      logs.forEach(function (x) {
        h += '<div class="pr-hist-row"><span class="pr-hist-d">' + esc(x.date || "") + '</span>' +
          '<span class="pr-hist-t">' + esc(prTypeLabel(x.type)) + '</span>' +
          '<span class="pr-hist-v">' + esc(prValueText(x.type, x.value)) + '</span>' +
          '<span class="pr-hist-p">原 ' + esc(prValueText(x.type, x.prev)) + '</span></div>';
      });
    }
    h += '</div></div>';
    return h;
  } catch (e) { return ""; }
}

/* ---------- 渐进超负荷：训练结束总结页的分析 ---------- */
function parseRepRange(rangeStr) {
  var s = String(rangeStr == null ? "" : rangeStr).replace(/\s+/g, "");
  var m = s.match(/(\d+)[–\-—~至](\d+)/);
  if (m) return { min: +m[1], max: +m[2] };
  m = s.match(/(\d+)/);
  if (m) return { min: +m[1], max: +m[1] };
  return null;
}
function fmtKg(v) { return fmt(v, Math.abs(v - Math.round(v)) > 0.001 ? 1 : 0); }
function summarizeSetsText(sets) {
  if (!sets.length) return "—";
  var ws = sets.map(function (s) { return num(s.w); });
  var rs = sets.map(function (s) { return parseInt(s.r, 10) || 0; });
  var sameW = ws.every(function (w) { return Math.abs(w - ws[0]) < 0.001; });
  if (sameW && ws[0] > 0) return fmtKg(ws[0]) + " kg × " + rs.join("/") + " · " + sets.length + " 组";
  var maxW = Math.max.apply(null, ws);
  return rs.join("/") + " 次 · " + sets.length + " 组" + (maxW > 0 ? " · 最高 " + fmtKg(maxW) + " kg" : "");
}
function bestRirValue(sets, weight, reps) {
  var best = null;
  sets.forEach(function (s) {
    if (Math.abs(num(s.w) - weight) > 0.001) return;
    if ((parseInt(s.r, 10) || 0) !== reps) return;
    if (s.rir === "" || s.rir == null) return;
    var v = parseFloat(s.rir);
    if (isNaN(v)) return;
    if (best == null || v > best) best = v;
  });
  return best;
}
function prevExerciseSession(eid, beforeDate) {
  var ks = Object.keys(D.logs || {}).filter(function (d) { return d < beforeDate; }).sort();
  for (var i = ks.length - 1; i >= 0; i--) {
    var lg = D.logs[ks[i]];
    if (!lg || !lg.ex || !lg.ex[eid]) continue;
    var fs = formalSetsOf(lg.ex[eid], false);
    if (fs.length) return { date: ks[i], sets: fs, lg: lg };
  }
  return null;
}
function analyzeExercise(ex, lg, day, curSets, prev) {
  var curA = aggregateFormal(curSets);
  var curBest = null;
  curSets.forEach(function (s) {
    var w = num(s.w), r = parseInt(s.r, 10) || 0;
    var score = w * 1000 + r;
    if (!curBest || score > curBest.score) curBest = { w: w, r: r, score: score, s: s };
  });
  var res = {
    eid: ex.id, name: ex.n,
    curLine: summarizeSetsText(curSets) + " · 容量 " + fmt(curA.volume, 0) + " kg",
    prevLine: "", prevDate: "", status: "insufficient", statusLabel: "数据不足",
    advice: "训练数据不足，继续记录后将为你分析。", reason: ""
  };
  if (!prev || !prev.sets || !prev.sets.length) return res;
  var prevSets = prev.sets;
  var prevA = aggregateFormal(prevSets);
  var prevBest = null;
  prevSets.forEach(function (s) {
    var w = num(s.w), r = parseInt(s.r, 10) || 0;
    var score = w * 1000 + r;
    if (!prevBest || score > prevBest.score) prevBest = { w: w, r: r, score: score, s: s };
  });
  res.prevDate = prev.date;
  res.prevLine = summarizeSetsText(prevSets) + " · 容量 " + fmt(prevA.volume, 0) + " kg";
  /* 组数 / 动作顺序 / 训练目标变化时谨慎，不做进步判断 */
  var changed = [];
  if (curSets.length !== prevSets.length) changed.push("组数");
  var day2 = prev.lg && prev.lg.dayId ? findDay(prev.lg.dayId) : null;
  if (day && day2) {
    var ci = day.ex.map(function (x) { return x.id; }).indexOf(ex.id);
    var pi = day2.ex.map(function (x) { return x.id; }).indexOf(ex.id);
    if (ci >= 0 && pi >= 0 && ci !== pi) changed.push("动作顺序");
  }
  var pr = prEnsure();
  var curGoal = D.settings ? D.settings.phase : "";
  var prevGoal = pr.goals ? pr.goals[prev.date] : null;
  if (prevGoal && curGoal && prevGoal !== curGoal) changed.push("训练目标");
  if (changed.length) {
    res.status = "conditions";
    res.statusLabel = "条件不同";
    res.reason = changed.join("、");
    res.advice = "本次" + res.reason + "与上次不同，暂不作进步判断，也不建议加重量；条件一致后再对比。";
    return res;
  }
  var EPS = 0.001;
  var curRir = curBest ? bestRirValue(curSets, curBest.w, curBest.r) : null;
  var prevRir = prevBest ? bestRirValue(prevSets, prevBest.w, prevBest.r) : null;
  if (curBest.w > prevBest.w + EPS) {
    res.status = "up"; res.statusLabel = "提升"; res.reason = "重量增加";
  } else if (Math.abs(curBest.w - prevBest.w) <= EPS) {
    if (curBest.r > prevBest.r) {
      res.status = "up"; res.statusLabel = "提升"; res.reason = "同重量次数增加";
    } else if (curBest.r === prevBest.r) {
      if (curRir != null && prevRir != null && curRir > prevRir + EPS) {
        res.status = "up"; res.statusLabel = "提升"; res.reason = "RIR 改善";
      } else if (curRir != null && prevRir != null && curRir < prevRir - EPS) {
        res.status = "attention"; res.statusLabel = "需关注"; res.reason = "同重量同次数下 RIR 变差";
      } else {
        res.status = "stable"; res.statusLabel = "稳定"; res.reason = "表现持平";
      }
    } else {
      res.status = "attention"; res.statusLabel = "需关注"; res.reason = "同重量次数减少";
    }
  } else {
    if (curA.maxE1rm > 0 && prevA.maxE1rm > 0 && curA.maxE1rm < prevA.maxE1rm - EPS) {
      res.status = "attention"; res.statusLabel = "需关注"; res.reason = "重量与估算 1RM 下降";
    } else if (curBest.r > prevBest.r) {
      res.status = "stable"; res.statusLabel = "稳定"; res.reason = "重量降低但次数增加";
    } else {
      res.status = "attention"; res.statusLabel = "需关注"; res.reason = "重量下降";
    }
  }
  var range = parseRepRange(ex.r);
  var reachedMax = !!(range && curSets.every(function (s) { return (parseInt(s.r, 10) || 0) >= range.max; }));
  var phase = curGoal || "cut";
  var maxW = curA.maxWeight || curBest.w;
  var inc = maxW >= 20 ? 2.5 : (maxW > 0 ? 1 : 2.5);
  if (res.status === "up") {
    if (reachedMax && maxW > 0) {
      var nextW = Math.round((maxW + inc) * 10) / 10;
      if (phase === "cut") {
        res.advice = "本次训练表现有所提升！已达到目标次数上限（" + range.max + " 次）。减脂期以保持状态为先，状态好时再考虑小幅加 " + fmtKg(inc) + " kg（约 " + fmtKg(nextW) + " kg）。";
      } else {
        res.advice = "本次训练表现有所提升！已达到目标次数上限（" + range.max + " 次），下次可以尝试 " + fmtKg(nextW) + " kg（+" + fmtKg(inc) + " kg），前提是动作标准、每组都完成目标次数。";
      }
    } else if (range) {
      res.advice = "本次训练表现有所提升！继续巩固当前重量，所有组都达到 " + range.max + " 次后，再考虑下次小幅增加重量。";
    } else {
      res.advice = "本次训练表现有所提升！继续巩固当前重量，动作稳定后再考虑小幅增加重量。";
    }
  } else if (res.status === "stable") {
    res.advice = "本次训练表现保持稳定，可以继续巩固当前重量。";
  } else {
    res.advice = "本次训练表现有所下降，建议关注休息、疲劳和动作质量，不要急于增加重量。单次波动很正常，不代表退步。";
  }
  return res;
}
function analysisHTML(lg, day) {
  try {
    if (!lg || !day || !day.ex || !day.ex.length) return "";
    prEnsure();
    prNoteGoal(ds());
    var items = [];
    day.ex.forEach(function (ex) {
      var curSets = formalSetsOf((lg.ex || {})[ex.id] || [], false);
      if (!curSets.length) return;
      var prev = prevExerciseSession(ex.id, ds());
      items.push(analyzeExercise(ex, lg, day, curSets, prev));
    });
    if (!items.length) return "";
    var h = '<div class="done-analysis">' +
      '<div class="da-head"><b>本次训练表现</b><span>对比上次同动作</span></div>' +
      '<div class="da-list">';
    items.forEach(function (it) {
      h += '<div class="da-item ' + it.status + '">' +
        '<div class="da-top"><b>' + esc(it.name) + '</b><span class="da-pill">' + esc(it.statusLabel) + '</span></div>' +
        '<div class="da-line"><span>本次</span>' + esc(it.curLine) + '</div>' +
        (it.prevLine ? '<div class="da-line dim"><span>上次' + (it.prevDate ? " · " + it.prevDate.slice(5).replace("-", "/") : "") + '</span>' + esc(it.prevLine) + '</div>' : '') +
        '<div class="da-advice">' + esc(it.advice) + '</div>' +
        '</div>';
    });
    h += '</div></div>';
    return h;
  } catch (e) {
    try { console.warn("analysis failed", e); } catch (x) {}
    return "";
  }
}

/* ============================================================
   11b. 全屏专注 / 全屏休息 / 锁屏预览
   ------------------------------------------------------------
   这一层不另存一份训练数据：读写的还是 D.logs 里同一组
   {w, r, rir, d}。所以你在专注模式里完成的组，回到表格、
   日历、历史记录里都能看到；反过来在表格里改的数，专注
   模式也会读同一份。
   ============================================================ */
var Focus = (function () {
  var S = {
    on: false, mode: "focus", eid: null, si: null,
    restEnd: 0, restTotal: 0, restTick: null, warned: false,
    undo: null, undoT: null, lastDone: null,
    exitArmed: false, exitT: null, clock: null, closeT: null,
    pick: false
  };

  function root() { return $("#focusRoot"); }
  function today() { return ds(); }
  function dayInfo() {
    var lg = D.logs[today()];
    if (!lg) return null;
    var d = findDay(lg.dayId);
    return d ? { lg: lg, d: d } : null;
  }
  function totalSets(d) {
    return d.ex.reduce(function (a, e) { return a + e.s; }, 0);
  }
  function doneSets(d) {
    var lg = D.logs[today()];
    if (!lg) return 0;
    return d.ex.reduce(function (a, e) {
      return a + ((lg.ex[e.id] || []).filter(function (s) { return s.d; }).length);
    }, 0);
  }
  function allDone() {
    var info = dayInfo();
    if (!info) return false;
    return info.d.ex.every(function (ex) {
      var arr = ensureSets(today(), ex);
      return arr.length > 0 && arr.every(function (s) { return s.d; });
    });
  }
  /* 跳过这个动作：把它的组都标成完成但不写数字，然后开始休息、进入下一个动作。
     历史曲线只统计有重量的组，所以跳过的动作不会污染数据。 */
  function skipExercise() {
    var c = current(); if (!c) return;
    var arr = c.arr;
    if (!arr.some(function (s) { return !s.d; })) { toast("这个动作已经做完了"); return; }
    arr.forEach(function (s) { s.d = true; });
    save("logs");
    vibrate([60, 40, 60]);
    S.undo = { eid: c.eid, si: null, label: "跳过「" + c.ex.n + "」" };
    clearTimeout(S.undoT);
    S.undoT = setTimeout(function () {
      S.undo = null;
      if (S.on) render();
    }, 5000);
    stopRest();
    var next = nextFrom(c.eid, arr.length - 1);
    if (!next) { S.lastDone = null; S.mode = "done"; render(); return; }
    /* 休息页要用 lastDone 找「下一组」，所以跳过时把它设成本动作最后一组。
       以前这里清成 null，render() 会把 rest 退回收起状态。 */
    S.lastDone = { eid: c.eid, si: arr.length - 1 };
    S.mode = "rest";
    S.eid = next.eid; S.si = next.si;
    S.restTotal = (c.ex.rest || 90);
    S.restEnd = Date.now() + S.restTotal * 1000;
    S.warned = false;
    S.tickAt = -1;
    render();
    startRestTick();
    LiveAct.start(S.restTotal, c.ex.n, "第 " + arr.length + " 组完成");
    toast("已跳过「" + c.ex.n + "」");
  }
  function mmss(sec) {
    sec = Math.max(0, Math.round(sec));
    return Math.floor(sec / 60) + ":" + p2(sec % 60);
  }
  function elapsed() {
    var lg = D.logs[today()];
    if (!lg || !lg.start) return "00:00";
    var t = Math.max(0, Math.floor((Date.now() - lg.start) / 1000));
    return p2(Math.floor(t / 60)) + ":" + p2(t % 60);
  }
  function setTxt(s) { return (s.w || "—") + " × " + (s.r || "—"); }

  /* 当前该做哪一个动作、哪一组。全部做完时返回最后一组，
     由 render() 切到完成页。 */
  function current() {
    var info = dayInfo();
    if (!info) return null;
    var lg = info.lg, d = info.d, ex = null, eid = S.eid;
    if (eid) {
      ex = findEx(eid);
      if (ex && d.ex.map(function (x) { return x.id; }).indexOf(eid) < 0) ex = null;
    }
    if (!ex) {
      for (var i = 0; i < d.ex.length; i++) {
        var a0 = ensureSets(today(), d.ex[i]);
        var has = a0.some(function (s) { return !s.d; });
        if (has) { ex = d.ex[i]; break; }
      }
      if (!ex) ex = d.ex[d.ex.length - 1];
      eid = ex.id;
    }
    var arr = ensureSets(today(), ex);
    var si = -1;
    if (S.eid === eid && S.si != null && S.si >= 0 && S.si < arr.length && !arr[S.si].d) si = S.si;
    if (si < 0) {
      for (var j = 0; j < arr.length; j++) { if (!arr[j].d) { si = j; break; } }
    }
    if (si < 0) si = arr.length - 1;
    var s = arr[si] || { w: "", r: "", rir: "", d: false };
    var last = lastRecord(eid, today());
    var src = lastSetSrc(last, si) || {};
    var w = (s.w !== "" && s.w != null) ? s.w : (src.w || "");
    var r = (s.r !== "" && s.r != null) ? s.r : (src.r || "");
    return {
      lg: lg, d: d, ex: ex, eid: eid, si: si, arr: arr, s: s, last: last, src: src,
      w: w, r: r,
      exIndex: d.ex.map(function (x) { return x.id; }).indexOf(eid),
      totalSets: totalSets(d), doneSets: doneSets(d)
    };
  }

  /* 从某一组往后再找第一个没完成的；找不到就回到开头找。
     返回 null = 全部完成。 */
  function nextFrom(eid, si) {
    var info = dayInfo();
    if (!info) return null;
    var d = info.d;
    var startIdx = -1;
    for (var i = 0; i < d.ex.length; i++) if (d.ex[i].id === eid) { startIdx = i; break; }
    if (startIdx < 0) startIdx = 0;
    function findFrom(idx, from) {
      var arr = ensureSets(today(), d.ex[idx]);
      for (var j = from; j < arr.length; j++) if (!arr[j].d) return { eid: d.ex[idx].id, si: j };
      return null;
    }
    var hit = findFrom(startIdx, (si == null ? 0 : si + 1));
    if (hit) return hit;
    for (var k = startIdx + 1; k < d.ex.length; k++) {
      hit = findFrom(k, 0); if (hit) return hit;
    }
    for (var m = 0; m <= startIdx; m++) {
      var arr2 = ensureSets(today(), d.ex[m]);
      var end = (m === startIdx && si != null) ? Math.min(arr2.length, si + 1) : arr2.length;
      for (var n = 0; n < end; n++) if (!arr2[n].d) return { eid: d.ex[m].id, si: n };
    }
    return null;
  }

  function top(meta) {
    return '<div class="focus-top">' +
      '<div class="focus-brand">' +
        '<span class="focus-meta">' + meta + '</span>' +
      '</div>' +
      '<button class="focus-exit" data-act="focusExit" aria-label="返回训练页"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></button>' +
    '</div>' +
    '<div id="focusMusicBar" class="focus-music-bar"></div>';
  }
  function undoBar() {
    if (!S.undo) return "";
    return '<div class="focus-undo"><span>已记录 <b>' + esc(S.undo.label) + '</b> · 5 秒内可撤销</span>' +
      '<button data-act="focusUndo">撤销</button></div>';
  }
  function exitBar() {
    if (!S.exitArmed) return "";
    return '<div class="focus-undo exit"><span>再点一次退出，记录已保存</span>' +
      '<button data-act="focusExitConfirm">确认退出</button></div>';
  }

  function focusHTML() {
    var c = current();
    if (!c) {
      return top('<b>专注训练</b>') +
        '<div class="focus-done"><h2>今天没有训练</h2><p>去「计划」页挑一天，或点「换一天」。</p>' +
        '<button class="focus-main" data-act="focusClose">回到训练页</button></div>';
    }
    var ex = c.ex;
    var next = nextFrom(c.eid, c.si);
    var nextEx = next ? findEx(next.eid) : null;
    var nextSet = next ? ensureSets(today(), nextEx)[next.si] : null;
    var target = ex.s + " × " + esc(ex.r);
    var hint = c.si >= ex.s - 1 ? "本动作最后一组" : "还剩 " + (ex.s - c.si - 1) + " 组";
    var bars = c.arr.map(function (s, i) {
      return '<i class="' + (s.d ? "done" : i === c.si ? "cur" : "") + '"></i>';
    }).join("");
    var nextHtml = next
      ? '<div class="focus-next">' + (next.eid !== c.eid ? "下一动作" : "下一组") + '<b>' + esc(nextEx.n) + '</b><span>第 ' + (next.si + 1) + ' 组 · ' +
        (nextSet.w || "—") + ' kg × ' + (nextSet.r || "—") + ' · 组间 ' + nextEx.rest + ' 秒</span></div>'
      : '<div class="focus-next"><b>今天的动作做完了</b><span>点下面的按钮收尾</span></div>';
    var mainLabel = next ? "完成本组 · 开始休息" : "完成本组 · 完成训练";
    var wTxt = (c.w === "" || c.w == null) ? "—" : esc(c.w);
    var rTxt = (c.r === "" || c.r == null) ? "—" : esc(c.r);
    var meta = '动作 <b>' + (c.exIndex + 1) + ' / ' + c.d.ex.length + '</b> · 总用时 <span id="focusElapsed">' + elapsed() + '</span>';

    return top(meta) +
      '<div class="focus-scroll">' +
        '<div class="focus-card">' +
          '<div class="focus-setnum"><b>' + (c.si + 1) + '</b><span>/ ' + ex.s + ' 组</span><span class="focus-hint">' + hint + '</span></div>' +
          '<div class="focus-name">' + esc(ex.n) + '</div>' +
          '<div class="focus-last"><span>目标 <b>' + target + '</b></span>' +
          (c.s.warm ? '<span class="focus-warm-tag">热身组 · 不计入 PR 与分析</span>' : "") + '</div>' +
        '</div>' +
        '<div class="focus-progress"><div class="focus-bars">' + bars + '</div>' +
          '<div class="focus-progress-l"><b>本动作 ' + ex.s + ' 组 · 全场 ' + c.doneSets + ' / ' + c.totalSets + '</b></div>' +
        '</div>' +
        '<div class="focus-spacer">' + nextHtml + '</div>' +
      '</div>' +
      '<div class="focus-dock">' +
        exitBar() + (S.exitArmed ? "" : undoBar()) +
        '<div class="focus-dock-h"><b>调整本组数据</b>' +
          '<span class="fdh-acts"><button data-act="focusWarmToggle" class="focus-warm-btn' + (c.s.warm ? " on" : "") + '">' + (c.s.warm ? "已标热身组" : "标为热身组") + '</button>' +
          '<button data-act="focusPickOpen">换动作</button>' +
          '<button data-act="focusSkipEx">跳过这个动作</button></span></div>' +
        '<div class="focus-data">' +
          '<div class="focus-cell"><label>重量 kg</label><div class="focus-value">' + wTxt + '</div><div class="focus-steps">' +
            '<button data-act="focusStep" data-f="w" data-v="-2.5" aria-label="重量减 2.5">−</button>' +
            '<button class="plus" data-act="focusStep" data-f="w" data-v="2.5" aria-label="重量加 2.5">+</button></div></div>' +
          '<div class="focus-cell"><label>次数</label><div class="focus-value">' + rTxt + '</div><div class="focus-steps">' +
            '<button data-act="focusStep" data-f="r" data-v="-1" aria-label="次数减 1">−</button>' +
            '<button class="plus" data-act="focusStep" data-f="r" data-v="1" aria-label="次数加 1">+</button></div></div>' +
        '</div>' +
        '<button class="focus-main" data-act="focusDone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 12.5l4.5 4.5L19 7"/></svg>' + mainLabel + '</button>' +
      '</div>';
  }

  function restHTML() {
    var last = S.lastDone;
    if (!last) return focusHTML();
    var lastEx = findEx(last.eid);
    var next = nextFrom(last.eid, last.si);
    var nextEx = next ? findEx(next.eid) : null;
    var nextSet = next ? ensureSets(today(), nextEx)[next.si] : null;
    var left = Math.max(0, Math.ceil((S.restEnd - Date.now()) / 1000));
    var txt = mmss(left);
    var C = 2 * Math.PI * 88;
    var pct = S.restTotal ? clamp(left / S.restTotal, 0, 1) : 0;
    var offset = (C * (1 - pct)).toFixed(1);
    var nextTxt = next
      ? '下一组 <b>第 ' + (next.si + 1) + ' 组 · ' + (nextSet.w || "—") + ' kg × ' + (nextSet.r || "—") + '</b>'
      : '<b>全部动作完成</b>';
    return top("") +
      '<div class="focus-rest">' +
        '<div class="rest-head"><div class="rest-kicker">组间休息</div>' +
          '<div class="rest-title">' + esc(lastEx ? lastEx.n : "训练") + ' · 第 ' + (last.si + 1) + ' 组完成</div></div>' +
        '<div class="rest-ring-wrap">' +
          '<svg width="196" height="196" viewBox="0 0 196 196"><circle class="rest-track" cx="98" cy="98" r="88" fill="none" stroke-width="10"/>' +
          '<circle id="frRing" class="rest-fill" cx="98" cy="98" r="88" fill="none" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + offset + '"/></svg>' +
          '<div class="rest-center"><b id="frTime">' + txt + '</b><span>剩余时间</span></div>' +
        '</div>' +
        '<div class="rest-next">' + nextTxt + '</div>' +
        '<div class="rest-dock">' + exitBar() + (S.exitArmed ? "" : undoBar()) +
          '<div class="rest-actions"><button class="rest-out" data-act="focusRestPlus">+ 30 秒</button>' +
          '<button class="rest-pri" data-act="focusRestSkip">' + (next ? "立即开始下一组" : "完成训练") + '</button></div>' +
          '<div class="rest-feedback"><button data-act="focusLock">锁屏实时活动预览</button></div>' +
        '</div>' +
      '</div>';
  }

  function lockHTML() {
    var restOn = !!S.restTick;
    var last = S.lastDone;
    var lastEx = last ? findEx(last.eid) : null;
    var next = last ? nextFrom(last.eid, last.si) : null;
    var left = Math.max(0, Math.ceil((S.restEnd - Date.now()) / 1000));
    var txt = restOn ? mmss(left) : "—";
    var now = new Date();
    var clock = now.getHours() + ":" + p2(now.getMinutes());
    var setTxt = next ? ("第 " + (next.si + 1) + " 组") : "完成";
    return top('<b>锁屏预览</b>') +
      '<div class="lock-preview">' +
        exitBar() +
        '<div class="lock-time" id="lockClock">' + clock + '</div>' +
        '<div class="lock-date">' + (now.getMonth() + 1) + '月' + now.getDate() + '日 · 训练中</div>' +
        '<div class="lock-island"><i></i><span id="lockIsland">' + (restOn ? txt + " · " + setTxt : "休息计时") + '</span></div>' +
        '<div class="lock-label">锁屏实时活动 / LIVE ACTIVITY</div>' +
        '<div class="lock-card">' +
          '<div class="lock-c1"><b>' + (restOn ? "组间休息 · " : "当前组 · ") + esc(lastEx ? lastEx.n : "训练") + '</b><span id="lockSet">' + setTxt + '</span></div>' +
          '<div class="lock-num" id="lockTimer">' + txt + '</div>' +
          (restOn ? '<div class="lock-btns"><button class="b1" data-act="focusRestPlus">+ 30 秒</button>' +
            '<button class="b2" data-act="focusRestSkip">' + (next ? "开始下一组" : "完成训练") + '</button></div>' : '') +
        '</div>' +
        '<div class="lock-aod"><div><b>Always On Display</b><span>息屏常显，不解锁也能读</span></div><em id="lockAod">' + txt + '</em></div>' +
        '<div class="lock-tags"><span>iOS 灵动岛</span><span>锁屏实时活动</span><span>StandBy 横放</span><span>Apple Watch</span><span>One UI AOD</span><span>Modes &amp; Routines</span></div>' +
        '<div class="lock-note"><b>能力边界 ·</b> 这是目标形态：iOS 实时活动 / 灵动岛、One UI AOD、手表与物理按键都需要原生壳；Web/PWA 目前做不到。这里只是预览，不是已经实现的功能。</div>' +
        '<button class="lock-back" data-act="focusLockClose">返回' + (restOn ? "休息" : "专注") + '</button>' +
      '</div>';
  }

  function doneHTML() {
    var info = dayInfo();
    var lg = info ? info.lg : null;
    var d = info ? info.d : null;
    var vol = lg ? sessionVolume(lg) : 0;
    var ns = lg ? sessionSets(lg) : 0;
    var total = d ? totalSets(d) : 0;
    var mins = (lg && lg.start) ? Math.max(1, Math.round((Date.now() - lg.start) / 60000)) : 0;
    var analysis = "";
    try { analysis = analysisHTML(lg, d); } catch (e) { analysis = ""; }
    /* v104：One UI 式重排 —— 顶栏不再重复「训练完成」；对号是正圆荧光底 + 深色线稿；标题左对齐 */
    return top('') +
      '<div class="focus-done">' +
        '<div class="done-hero">' +
          '<div class="done-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg></div>' +
          '<h2>今天的训练完成</h2>' +
          /* v102：组数/总容量下面统计条已经说了一遍，这里只说标题 + 动作数 */
          '<p>' + (d ? esc(d.title) + " · " + d.ex.length + " 个动作" : "") + '</p>' +
        '</div>' +
        '<div class="done-stats">' +
          '<div><b data-count="' + (ns || total) + '">' + (ns || total) + '</b><span>完成组</span></div>' +
          '<div><b data-count="' + Math.round(vol) + '">' + fmt(vol, 0) + '</b><span>总容量 kg</span></div>' +
          '<div><b data-count="' + mins + '">' + mins + '</b><span>分钟</span></div>' +
        '</div>' +
        analysis +
        '<div class="done-cta">' +
          '<button class="focus-main" data-act="focusEnd">' + (lg && lg.end ? "已结束 · 回到训练页" : "结束今天的训练") + '</button>' +
          '<button class="done-secondary" data-act="focusClose">回到训练页</button>' +
        '</div>' +
      '</div>';
  }

  function render() {
    if (!S.on) return;
    if (S.mode === "focus" && allDone() && !S.pick) S.mode = "done";
    if (S.mode === "rest" && !S.lastDone) S.mode = "focus";
    var html = S.pick && S.mode !== "rest" ? pickHTML()
      : S.mode === "rest" ? restHTML()
      : S.mode === "lock" ? lockHTML()
      : S.mode === "done" ? doneHTML()
      : focusHTML();
    root().innerHTML = html;
    root().hidden = false;
    if (window.__ahMusicPaint) window.__ahMusicPaint();
    if (S.mode === "done") runCountUps(root());
  }
  /* 换动作面板：列出今天还没做完的动作，点一个就切过去 */
  function pickHTML() {
    var info = dayInfo();
    if (!info) return focusHTML();
    var d = info.d;
    var rows = d.ex.map(function (ex, i) {
      var arr = ensureSets(today(), ex);
      var doneN = arr.filter(function (s) { return s.d; }).length;
      var finished = arr.length && doneN === arr.length;
      return '<button class="focus-pick-row' + (finished ? " done" : "") + '" data-act="focusPickEx" data-ex="' + ex.id + '">' +
        '<span class="fpr-n">' + (i + 1) + '</span>' +
        '<span class="fpr-i"><b>' + esc(ex.n) + '</b><span>' + ex.s + ' 组 · ' + doneN + '/' + arr.length + ' 完成</span></span>' +
        '<span class="fpr-chev">' + (finished ? "✓" : "›") + '</span></button>';
    }).join("");
    return top('<b>换动作</b>') +
      '<div class="focus-pick">' +
        '<div class="focus-pick-h">今天还有这些动作，点一个直接过去</div>' +
        '<div class="focus-pick-list">' + rows + '</div>' +
        '<button class="focus-main ghost" data-act="focusPickClose">回到刚才的动作</button>' +
      '</div>';
  }

  function updateClock() {
    var el = document.getElementById("focusElapsed");
    if (el) el.textContent = elapsed();
    var lc = document.getElementById("lockClock");
    if (lc) {
      var d = new Date();
      lc.textContent = d.getHours() + ":" + p2(d.getMinutes());
    }
  }

  function stopRest() {
    if (S.restTick) { clearInterval(S.restTick); S.restTick = null; }
  }
  function startRestTick() {
    stopRest();
    S.restTick = setInterval(paintRest, 250);
    paintRest();
  }
  function paintRest() {
    if (!S.on || !S.restEnd) return;
    var left = Math.max(0, Math.ceil((S.restEnd - Date.now()) / 1000));
    if (left !== S.tickAt) {
      S.tickAt = left;
      if (left <= 3 && left > 0) tickSound();
    }
    var txt = mmss(left);
    var t = document.getElementById("frTime");
    if (t) { t.textContent = txt; t.classList.toggle("ending", left > 0 && left <= 10); }
    var ring = document.getElementById("frRing");
    if (ring) {
      var C = 2 * Math.PI * 88;
      var pct = S.restTotal ? clamp(left / S.restTotal, 0, 1) : 0;
      ring.setAttribute("stroke-dashoffset", (C * (1 - pct)).toFixed(1));
      ring.style.stroke = left <= 10 ? "#FF9F0A" : "#FFFFFF";
    }
    var next = S.lastDone ? nextFrom(S.lastDone.eid, S.lastDone.si) : null;
    var setTxt = next ? ("第 " + (next.si + 1) + " 组") : "完成";
    var li = document.getElementById("lockIsland");
    if (li) li.textContent = txt + " · " + setTxt;
    var lt = document.getElementById("lockTimer");
    if (lt) lt.textContent = txt;
    var la = document.getElementById("lockAod");
    if (la) la.textContent = txt;
    if (left <= 10 && !S.warned) {
      S.warned = true;
      beep(); vibrate([60, 40, 60]);
    }
    if (left <= 0) finishRest();
  }
  function finishRest() {
    stopRest();
    LiveAct.stop();
    beep(); vibrate([120, 60, 120]);
    speak("休息结束，准备下一组");
    toast("休息结束，下一组！");
    var next = S.lastDone ? nextFrom(S.lastDone.eid, S.lastDone.si) : null;
    S.lastDone = null;
    if (!next) { S.mode = "done"; render(); return; }
    S.mode = "focus"; S.eid = next.eid; S.si = next.si;
    render();
  }

  /* 进入 / 退出：整个专注页像 iPhone 打开 App 那样，
     从点下去的那张卡（主卡 / 按钮）的位置「放大」铺满屏幕，退出时再缩回去。
     做法只用 transform + opacity —— 不碰 left/top/width/height，
     所以动画走合成层，不会一卡一卡，也不会像以前那样先盖一块黑布再突然揭开。 */
  function originOf(fromEl) {
    if (!fromEl || !fromEl.getBoundingClientRect) return { x: 50, y: 42 };
    var r = fromEl.getBoundingClientRect();
    var vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    return {
      x: clamp((r.left + r.width / 2) / vw * 100, 0, 100),
      y: clamp((r.top + r.height / 2) / vh * 100, 0, 100)
    };
  }

  function enter(eid, si, origin) {
    if (todayDayId() === "rest") {
      toast("今天休息，想练就从「换一天」里挑一天");
      return;
    }
    var enterDay = findDay(todayDayId());
    if (!enterDay || !enterDay.ex || !enterDay.ex.length) {
      toast("这一天还没有动作，先去「计划」页添加");
      return;
    }
    if (!D.logs[today()]) { ensureLog(today(), todayDayId()); U.pickedDay = null; save("logs"); }
    else if (D.logs[today()].end) { D.logs[today()].end = null; save("logs"); }
    Rest.stop();
    stopRest();
    LiveAct.stop();
    S.on = true; S.mode = "focus"; S.eid = eid || null; S.si = (si == null ? null : si);
    S.restEnd = 0; S.restTotal = 0;
    S.undo = null; S.lastDone = null; S.exitArmed = false; S.warned = false;
    clearTimeout(S.closeT);

    var from = null;
    if (origin && origin.closest) from = origin.closest(".train-hero") || origin;
    var o = originOf(from);

    var el = root();
    el.classList.remove("closing");
    el.classList.add("instant");        /* 先关掉过渡，把起始状态摆好 */
    el.classList.remove("on");
    el.style.transformOrigin = o.x.toFixed(2) + "% " + o.y.toFixed(2) + "%";
    el.style.pointerEvents = "none";
    el.hidden = false;

    document.body.classList.add("focusing");
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute("content", "#000000");
    var sb = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (sb) sb.setAttribute("content", "black");
    clearInterval(S.clock);
    S.clock = setInterval(updateClock, 1000);
    updateClock();
    Rest.keepAwake(true);
    render();
    void el.offsetWidth;
    el.classList.remove("instant");
    el.style.pointerEvents = "";
    requestAnimationFrame(function () {
      if (S.on && el === root()) el.classList.add("on");
    });
  }

  function close(skipRender) {
    stopRest();
    LiveAct.stop();
    clearInterval(S.clock); S.clock = null;
    clearTimeout(S.exitT); clearTimeout(S.undoT);
    S.on = false; S.mode = "focus"; S.eid = null; S.si = null;
    S.restEnd = 0; S.restTotal = 0; S.warned = false;
    S.undo = null; S.lastDone = null; S.exitArmed = false;

    var el = root();
    document.body.classList.remove("focusing");
    Rest.keepAwake(false);
    applyThemeMode(getThemeMode());

    if (!el || el.hidden) { if (!skipRender) renderCurrentTab(); return; }

    /* 切标签页时不做回缩动画，直接收起来 */
    if (skipRender) {
      el.classList.add("instant");
      el.classList.remove("on", "closing");
      el.hidden = true;
      el.innerHTML = "";
      el.style.transformOrigin = "";
      el.classList.remove("instant");
      renderCurrentTab();
      return;
    }

    /* 先把下面的页面画好，再让专注页缩回主卡的位置 —— 收缩过程中
       背后的训练页已经在原位，接得上，不会闪白。 */
    renderCurrentTab();
    var target = U.tab === "train" ? document.querySelector(".train-hero") : null;
    var o = originOf(target);
    el.style.transformOrigin = o.x.toFixed(2) + "% " + o.y.toFixed(2) + "%";
    el.style.pointerEvents = "none";
    el.classList.add("closing");
    el.classList.remove("on");
    clearTimeout(S.closeT);
    S.closeT = setTimeout(function () {
      el.hidden = true;
      el.innerHTML = "";
      el.style.transformOrigin = "";
      el.style.pointerEvents = "";
      el.classList.remove("closing");
    }, 540);
  }

  function step(field, delta) {
    if (field !== "w" && field !== "r") return;
    var c = current(); if (!c || !c.s) return;
    var base = field === "w" ? num(c.w) : num(c.r);
    var v = Math.max(0, base + delta);
    if (field === "w") c.s.w = v ? fmt(v, 2) : "";
    else c.s.r = v ? String(Math.round(v)) : "";
    save("logs");
    render();
    var vals = document.querySelectorAll(".focus-value");
    pulseEl(vals[field === "w" ? 0 : 1]);
  }

  function complete() {
    var c = current(); if (!c || !c.s) return;
    var s = c.s;
    if (!s.w && !s.r && c.src) { s.w = c.src.w || ""; s.r = c.src.r || ""; s.rir = c.src.rir || ""; }
    if (!s.w && c.w) s.w = c.w;
    if (!s.r && c.r) s.r = c.r;
    s.d = true;
    save("logs");
    checkPR(c.eid, c.si);
    showSetFlash("第 " + (c.si + 1) + " 组完成 · " + (s.w || "—") + " × " + (s.r || "—"));
    beep(); vibrate([50, 30, 50, 30, 80]);
    S.undo = { eid: c.eid, si: c.si, label: (s.w || s.r) ? setTxt(s) : "本组" };
    clearTimeout(S.undoT);
    S.undoT = setTimeout(function () {
      S.undo = null;
      if (S.on) render();
    }, 5000);
    var next = nextFrom(c.eid, c.si);
    if (!next) {
      stopRest();
      S.lastDone = null;          /* 最后一组做完不再起休息倒计时，直接收尾 */
      S.mode = "done";
      render();
      return;
    }
    S.lastDone = { eid: c.eid, si: c.si };
    S.mode = "rest";
    S.restTotal = (c.ex.rest || 90);
    S.restEnd = Date.now() + S.restTotal * 1000;
    S.warned = false;
    S.tickAt = -1;
    render();
    startRestTick();
    LiveAct.start(S.restTotal, c.ex.n, "第 " + (c.si + 1) + " 组完成");
  }

  function undo() {
    if (!S.undo) return;
    var u = S.undo;
    var lg = D.logs[today()];
    if (lg && lg.ex && lg.ex[u.eid]) {
      if (u.si == null) {
        /* 撤销「跳过动作」：把整个动作的完成标记清掉 */
        (lg.ex[u.eid] || []).forEach(function (s) { if (!s.w && !s.r) s.d = false; });
      } else if (lg.ex[u.eid][u.si]) {
        lg.ex[u.eid][u.si].d = false;
      }
    }
    save("logs");
    S.undo = null; clearTimeout(S.undoT);
    stopRest();
    S.mode = "focus"; S.eid = u.eid; S.si = (u.si == null ? 0 : u.si); S.lastDone = null;
    render();
    toast(u.si == null ? "已撤销跳过" : "已撤销上一组");
  }

  function addRest(sec) {
    if (!S.restTick || !S.restEnd) return;
    S.restEnd += sec * 1000;
    S.restTotal += sec;
    S.warned = false;
    paintRest();
    var ld = S.lastDone;
    var le = ld ? findEx(ld.eid) : null;
    LiveAct.update(S.restTotal, S.restEnd, le ? le.n : "组间休息", ld ? ("第 " + (ld.si + 1) + " 组完成") : "");
  }
  function skipRest() {
    if (!S.restTick) return;
    stopRest();
    LiveAct.stop();
    var next = S.lastDone ? nextFrom(S.lastDone.eid, S.lastDone.si) : null;
    S.lastDone = null;
    if (!next) { S.mode = "done"; render(); return; }
    S.mode = "focus"; S.eid = next.eid; S.si = next.si;
    render();
  }
  function exit() {
    if (S.mode === "done" || S.exitArmed) { close(); return; }
    S.exitArmed = true;
    render();
    clearTimeout(S.exitT);
    S.exitT = setTimeout(function () {
      S.exitArmed = false;
      if (S.on) render();
    }, 5000);
  }
  function endWorkout() {
    var lg = D.logs[today()];
    stopRest();                     /* 先停掉组间休息倒计时，再收尾 */
    if (lg) { lg.end = Date.now(); save("logs"); }
    close();
    toast("训练完成 🎉");
  }
  function openLock() { S.mode = "lock"; render(); }
  function closeLock() {
    S.mode = S.restTick ? "rest" : (allDone() ? "done" : "focus");
    render();
  }
  /* 专注模式里临时换动作：打开面板，选中另一个动作直接从第 1 组开始 */
  function openPick() { S.pick = true; render(); }
  function closePick() { S.pick = false; render(); }
  function pickExercise(eid) {
    var info = dayInfo(); if (!info) return;
    if (!findDay(info.lg.dayId) || info.d.ex.map(function (x) { return x.id; }).indexOf(eid) < 0) return;
    stopRest();
    S.pick = false;
    S.lastDone = null;
    S.eid = eid; S.si = 0;
    S.undo = null;
    S.mode = "focus";
    render();
    toast("换到「" + (findEx(eid) || {}).n + "」");
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && S.on && S.restTick) {
      Rest.keepAwake(true);
      paintRest();
    }
  });

  function toggleWarm() {
    var c = current(); if (!c || !c.s) return;
    c.s.warm = !c.s.warm;
    save("logs");
    render();
    toast(c.s.warm ? "已标为热身组：不计入 PR 和训练分析" : "已取消热身组标记");
    vibrate(10);
  }
  return {
    enter: enter, close: close, render: render, step: step, complete: complete,
    undo: undo, addRest: addRest, skipRest: skipRest, exit: exit,
    skipExercise: skipExercise, pick: pickExercise, openPick: openPick, closePick: closePick,
    endWorkout: endWorkout, openLock: openLock, closeLock: closeLock, toggleWarm: toggleWarm,
    get on() { return S.on; }
  };
})();

/* ============================================================
   12. 弹层内容
   ============================================================ */
function pickDaySheet() {
  var today = ds(), cur = todayDayId();
  var h = "";
  D.plan.days.forEach(function (d) {
    h += '<div class="card" style="margin-bottom:0"><div class="row" data-act="setDay" data-day="' + d.id + '">' +
      '<div class="rl"><div class="rt">' + esc(dayTabCN(d.tab)) + "　" + esc(d.title) + '</div><div class="rs">' + d.ex.length + " 个动作</div></div>" +
      (d.id === cur ? '<span style="color:var(--blue);font-weight:700">✓</span>' : "") + "</div></div>";
  });
  openSheet("今天练哪天", h, null);
  $("#sheetBody").onclick = function (e) {
    var t = e.target.closest("[data-act=setDay]"); if (!t) return;
    var dayId = t.getAttribute("data-day");
    var lg = D.logs[today];
    var hasData = !!(lg && Object.keys(lg.ex || {}).some(function (eid) {
      return (lg.ex[eid] || []).some(function (s) { return s.d || s.w || s.r; });
    }));
    if (lg && !hasData) {
      /* 还没真正开始练：换天只换动作表，不生成「进行中」记录，
         这样热身和「开始训练」都还在。 */
      delete D.logs[today];
      save("logs");
      U.pickedDay = dayId;
    } else if (lg && hasData) {
      lg.dayId = dayId;
      save("logs");
      toast("今天已有记录，已切换动作表");
    } else {
      U.pickedDay = dayId;
    }
    closeSheet();
  };
}

var ctxWrap = null;
function closeCtx() {
  if (!ctxWrap) return;
  var w = ctxWrap; ctxWrap = null;
  w.classList.remove("on");
  setTimeout(function () { try { w.remove(); } catch (e) {} }, 200);
}
function openCtxMenu(el, eid) {
  var ex = findEx(eid); if (!ex) return;
  closeCtx();
  var dayId = null;
  D.plan.days.forEach(function (d) {
    if (d.ex.some(function (x) { return x.id === eid; })) dayId = d.id;
  });
  var hasLog = !!D.logs[ds()];
  var icoInfo = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M7 7h10M7 12h10M7 17h6"/></svg>';
  var icoCopy = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="11" height="12" rx="2.5"/><path d="M15 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2"/></svg>';
  var icoEdit = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20z"/><path d="M13.5 7.5l3.5 3.5"/></svg>';
  var h = '<div class="ctx-menu">' +
    '<div class="ctx-head"><div class="ctx-name">' + esc(ex.n) + '</div>' +
    '<div class="ctx-meta">' + esc(ex.mg) + " · " + ex.s + "×" + esc(ex.r) + " · 休息 " + ex.rest + ' 秒</div>' +
    (ex.c ? '<div class="ctx-cue">' + rich(ex.c) + '</div>' : '') + '</div>' +
    '<button class="ctx-item" data-ctx="info"><span class="ci">' + icoInfo + '</span>看完整记录<span class="chev">›</span></button>' +
    (hasLog ? '<button class="ctx-item" data-ctx="all"><span class="ci">' + icoCopy + '</span>全部照上次<span class="chev">›</span></button>' : '') +
    '<button class="ctx-item" data-ctx="edit"><span class="ci">' + icoEdit + '</span>编辑动作<span class="chev">›</span></button>' +
    '</div>';
  var w = document.createElement("div");
  w.className = "ctx-wrap";
  w.innerHTML = h;
  document.body.appendChild(w);
  var menu = w.querySelector(".ctx-menu");
  var r = el.getBoundingClientRect();
  var ghost = el.cloneNode(true);
  ghost.className += " ctx-ghost";
  ghost.style.left = r.left + "px";
  ghost.style.top = r.top + "px";
  ghost.style.width = r.width + "px";
  ghost.style.height = r.height + "px";
  w.insertBefore(ghost, menu);
  menu.style.top = (r.bottom + 10) + "px";
  var mh = menu.offsetHeight;
  var top = r.bottom + 10;
  if (top + mh > window.innerHeight - 16) top = Math.max(16, window.innerHeight - mh - 16);
  menu.style.top = top + "px";
  w.onclick = function (e) {
    if (e.target === w) { closeCtx(); return; }
    var item = e.target.closest("[data-ctx]"); if (!item) return;
    var a = item.getAttribute("data-ctx");
    closeCtx();
    setTimeout(function () {
      if (a === "info") exInfoSheet(eid);
      else if (a === "all") copyAll(eid);
      else if (a === "edit") exEditorSheet(eid, dayId);
    }, 180);
  };
  ctxWrap = w;
  requestAnimationFrame(function () { w.classList.add("on"); });
}

/* ============================================================
   11c. 动作详情：3D 演示（数据集 GIF）+ 部位图（MIT）
   ------------------------------------------------------------
   只给「完全对应」的动作加 GIF（EX_GIF）；没有匹配的不硬加，
   只显示部位图、步骤和康复说明。
   ============================================================ */
var EX_GIF = {
  e1: "0314", e2: "0171", e3: "0025", e4: "0251",
  e6: "0651", e7: "3563", e8: "0027", e9: "0861", e10: "0238", e11: "1641",
  e12: "0334", e14: "0602",
  e18: "0085", e19: "0043", e20: "0472", e21: "2133", e22: "0175",
  e23: "0334", e26: "0602"
};
function bz(view, primary, secondary, pLabel, sLabel) {
  return { view: view, primary: primary, secondary: secondary, p: pLabel, s: sLabel };
}
var EX_BODY = {
  e1: bz("front", ["chest"], ["deltoids", "triceps"], "上胸（胸大肌）", "三角肌前束 · 肱三头肌"),
  e2: bz("front", ["chest"], ["deltoids"], "上胸（胸大肌）", "三角肌前束"),
  e3: bz("front", ["chest"], ["deltoids", "triceps"], "胸大肌", "三角肌前束 · 肱三头肌"),
  e4: bz("front", ["chest", "triceps"], ["deltoids"], "下胸 / 肱三头肌", "三角肌前束"),
  e5: bz("front", ["triceps"], ["forearm"], "肱三头肌", "前臂"),
  e6: bz("back", ["upper-back"], ["biceps", "forearm"], "背阔肌 / 上背", "肱二头肌 · 前臂"),
  e7: bz("back", ["upper-back"], ["biceps", "forearm"], "背阔肌", "肱二头肌 · 前臂"),
  e8: bz("back", ["upper-back"], ["biceps", "lower-back"], "上背 / 背阔肌", "肱二头肌 · 下背"),
  e9: bz("back", ["upper-back"], ["biceps"], "上背", "肱二头肌"),
  e10: bz("back", ["upper-back"], ["triceps"], "背阔肌", "肱三头肌"),
  e11: bz("front", ["biceps"], ["forearm"], "肱二头肌", "前臂"),
  e12: bz("front", ["deltoids"], ["trapezius"], "三角肌中束", "斜方肌"),
  e13: bz("back", ["deltoids"], ["trapezius", "upper-back"], "三角肌后束 / 肩袖", "斜方肌中下束 · 菱形肌"),
  e14: bz("back", ["deltoids"], ["upper-back", "trapezius"], "三角肌后束", "斜方肌 · 菱形肌"),
  e15: bz("front", ["deltoids"], ["triceps"], "三角肌前束", "肱三头肌"),
  e16: bz("back", ["gluteal"], ["hamstring", "lower-back"], "臀大肌", "腘绳肌 · 下背"),
  e17: bz("front", ["quadriceps"], ["adductors"], "股四头肌", "臀大肌 · 腘绳肌"),
  e18: bz("back", ["gluteal", "hamstring"], ["lower-back"], "臀大肌 · 腘绳肌", "下背 · 核心"),
  e19: bz("front", ["quadriceps"], ["adductors"], "股四头肌", "臀大肌 · 腘绳肌"),
  e20: bz("front", ["abs"], ["obliques"], "腹直肌", "腹斜肌 / 髋屈肌"),
  e21: bz("front", ["abs"], ["forearm", "trapezius"], "核心 / 前臂", "斜方肌"),
  e22: bz("front", ["abs"], ["obliques"], "腹直肌", "腹斜肌"),
  e23: bz("front", ["deltoids"], ["trapezius"], "三角肌中束", "斜方肌"),
  e24: bz("back", ["deltoids"], ["trapezius", "upper-back"], "三角肌后束 / 肩袖", "斜方肌中下束 · 菱形肌"),
  e25: bz("front", ["deltoids"], ["triceps"], "三角肌前束", "肱三头肌"),
  e26: bz("back", ["deltoids"], ["upper-back", "trapezius"], "三角肌后束", "斜方肌 · 菱形肌")
};
var BODY_BY_MG = {
  "胸": bz("front", ["chest"], ["deltoids", "triceps"], "胸大肌", "三角肌前束 · 肱三头肌"),
  "背": bz("back", ["upper-back"], ["biceps"], "背阔肌 / 上背", "肱二头肌"),
  "肩": bz("front", ["deltoids"], ["trapezius"], "三角肌", "斜方肌"),
  "三头": bz("front", ["triceps"], ["forearm"], "肱三头肌", "前臂"),
  "二头": bz("front", ["biceps"], ["forearm"], "肱二头肌", "前臂"),
  "腿": bz("front", ["quadriceps"], ["adductors"], "股四头肌", "臀大肌 · 腘绳肌"),
  "臀": bz("back", ["gluteal"], ["hamstring", "lower-back"], "臀大肌", "腘绳肌 · 下背"),
  "核心": bz("front", ["abs"], ["obliques"], "腹直肌", "腹斜肌")
};
var EX_REHAB = {
  e13: [
    "改善圆肩 / 含胸，让肩胛骨后缩更自然",
    "增强三角肌后束 / 肩袖稳定",
    "推举、卧推前热身，减少肩前扣",
    "长期伏案、上背无力的人优先"
  ],
  e24: [
    "改善圆肩 / 含胸，让肩胛骨后缩更自然",
    "增强三角肌后束 / 肩袖稳定",
    "推举、卧推前热身，减少肩前扣",
    "长期伏案、上背无力的人优先"
  ]
};
/* ---------- 动作步骤（默认动作） ----------
   预览里那个「动作步骤」卡。每个默认动作 4–5 步，写的是这个计划里
   实际要你做的版本（不是泛泛的百科步骤）。自定义动作可以自己填。 */
var EX_STEPS = {
  e1: [
    "上斜凳调到 30–40°，双脚踩实，背和臀贴紧凳面。",
    "双手握哑铃，掌心相对，举到肩上方，肘略低于肩。",
    "吸气，控制哑铃下放到胸部两侧，肘约 45°，前臂保持垂直。",
    "呼气推回起始位，顶端不锁死肘；沉肩，全程不耸肩。",
    "每组 6–8 次，最后 1–2 次接近力竭即可。"
  ],
  e2: [
    "龙门架两侧滑轮调到最低位，各装一个单手柄。",
    "上斜凳调 30–40°，坐下后背贴凳，双手握把手，手臂微屈。",
    "保持肘角不变，把双手往下巴方向夹，顶点交叉过中线，停 1 秒。",
    "慢慢打开回到胸部两侧，感觉胸肌被拉开；不要耸肩。",
    "12–15 次，重量以能控制住肘角为准。"
  ],
  e3: [
    "平躺，双脚踩地，肩胛后缩下沉，背略拱，臀不离凳。",
    "正握杠铃，握距略宽于肩；取杠后移到胸部正上方。",
    "吸气，控制下放，杠铃触胸乳线附近，肘约 45–60° 内收。",
    "呼气推起，前臂保持垂直，顶端不锁死；拇指绕杠。",
    "6–8 次，最后几次可让同伴保护。"
  ],
  e4: [
    "双手撑双杠，臂伸直，肩胛下沉，身体略前倾。",
    "吸气屈肘下放，肘向后，不外翻；上臂与地面平行即停。",
    "呼气撑起回到起始位，胸和肱三头肌发力，不耸肩。",
    "8–10 次；负重 10kg 时动作变形就减重。"
  ],
  e5: [
    "绳索下压：滑轮调高，装绳索；站近器械，肘贴身体两侧。",
    "呼气伸肘把绳子下压到大腿前，底端向两侧分开，停 1 秒。",
    "吸气控制回到前臂略高于水平；上臂全程不动。",
    "碎颅者：仰卧，EZ 杠举到额头上方，屈肘下放到额头附近。",
    "伸肘推回，肘尖朝上不向外张；10–12 次，二选一即可。"
  ],
  e6: [
    "对握单杠，握距约 1.5 倍肩宽，悬垂，肩胛先下沉。",
    "呼气，用肘往髋部方向拉，胸口靠近杠，别耸肩。",
    "下巴过杠后停 1 秒，感受背阔肌收紧。",
    "吸气用 5 秒慢慢下放到手臂伸直，肩胛保持控制。",
    "6–10 次；做不了就加弹力带辅助。"
  ],
  e7: [
    "高位滑轮装单手柄，侧对或面向器械站立，核心收紧。",
    "单手正握，肘贴身侧，先沉肩，再把肘往髋旁拉。",
    "拉到手柄到髋旁，背阔肌收紧停 1 秒；不要转体借力。",
    "慢慢送回，手臂伸直、肩胛拉开；一侧做完换另一侧。",
    "每侧 10–12 次，左右交替。"
  ],
  e8: [
    "双脚与肩同宽，膝微屈，髋向后推，躯干前倾约 45°。",
    "正握杠铃，握距略宽于肩，背挺直，核心收紧。",
    "呼气，把杠铃拉向肚脐，肘贴身，肩胛后缩。",
    "顶端停 1 秒，吸气控制下放到手臂伸直；不要塌腰、不要耸肩。",
    "6–8 次，重量以背能主导为准。"
  ],
  e9: [
    "坐稳，脚踩踏板，膝微屈，背挺直，肩放松。",
    "窄握 V 把，手臂伸直，先让肩胛往前送一点。",
    "呼气，肘过躯干把把手拉向腹部，肩胛后缩，停 1 秒。",
    "吸气慢慢送回，肩胛自然前伸；躯干不要前后晃。",
    "10–12 次，最后几次保持 1 秒收缩。"
  ],
  e10: [
    "高位滑轮装直杆，面向器械站立，双脚与肩同宽。",
    "正握直杆，手臂伸直、肘微屈固定，肩胛下沉。",
    "呼气，用背阔肌把杆拉到大腿前，手臂角度全程不变。",
    "底端停 1 秒，吸气慢慢回到手臂略高于肩；不要耸肩。",
    "12–15 次，重量轻一点，找背阔肌发力的感觉。"
  ],
  e11: [
    "坐姿绳索器械，脚踩实，背挺直，滑轮调低。",
    "反握/对握把手，手臂伸直，上臂贴住身体两侧。",
    "呼气弯举到肩前，上臂不动，肱二头肌收紧停 1 秒。",
    "吸气慢慢下放到手臂伸直；不要用肩或腰借力。",
    "8–12 次，反握和对握可以轮换。"
  ],
  e12: [
    "站姿，双脚与肩同宽，双手持哑铃放在身体两侧，掌心朝身体。",
    "沉肩，肘微屈，用肘尖带动手臂向两侧抬起。",
    "抬到与肩同高即可，不过肩；手腕保持自然。",
    "停 1 秒，慢慢下放；全程不耸肩、不甩。",
    "12–15 次，用 4–5kg 找感觉即可。"
  ],
  e13: [
    "高位滑轮装长绳，绳索调到额头高度，站远一步。",
    "双手对握绳头，手臂伸直，肩胛下沉，核心收紧。",
    "呼气，肘往两侧打开，把绳子拉向额头/眼睛，肘与肩同高。",
    "顶点双手向外旋，停 1 秒；吸气慢慢送回，肩胛保持控制。",
    "15–20 次，用最轻重量，重点是肘高和顶点外旋。"
  ],
  e14: [
    "调整座椅高度，胸口贴住靠垫，双脚踩实。",
    "双手正握把手，手臂微屈，肩胛下沉。",
    "呼气，把把手向后、向外打开，肩胛后缩，停 1 秒。",
    "吸气慢慢回到起始位；不要耸肩、不要用腰。",
    "12–15 次，最后几次保持顶峰收缩。"
  ],
  e15: [
    "站姿，杠铃放在锁骨/前肩，握距略宽于肩，前臂垂直。",
    "核心收紧，臀腿夹紧，肋骨不要外翻，别后仰。",
    "呼气，把杠铃垂直推过头顶，头略后收让杠过脸。",
    "顶端手臂伸直但不锁死，吸气控制回到锁骨。",
    "6–8 次，重量以不后仰为准。"
  ],
  e16: [
    "上背靠在长凳边缘，杠铃放在髋部（垫护垫），双脚踩地。",
    "双脚与肩同宽，膝约 90°，下巴微收，核心收紧。",
    "呼气，夹臀把髋顶起，直到肩-髋-膝成一直线。",
    "顶点夹臀停 2 秒，别过度顶腰；吸气慢慢下放。",
    "12 次，重量以顶点能停住为准。"
  ],
  e17: [
    "后脚脚背放在凳上，前脚向前一步，站距以蹲下时前膝不超脚尖为准。",
    "躯干略前倾，核心收紧，双手持哑铃或空手。",
    "吸气，屈前腿下蹲，后膝接近地面，前脚全脚掌踩实。",
    "呼气，前脚发力站起；膝盖对准脚尖，不内扣。",
    "每侧 10 次；较弱的那条腿先做，左右做同样次数。"
  ],
  e18: [
    "双脚与肩同宽，杠铃贴腿，正握（可加助力带）。",
    "膝微屈并固定，髋向后推，背挺直，杠铃贴腿下放。",
    "下放到腘绳肌有明显拉伸（约膝下），不要弓背。",
    "呼气，髋向前推站直，顶点夹臀，不后仰。",
    "10 次，重量以背不弯为准。"
  ],
  e19: [
    "高杠：杠铃放在斜方肌上部，双脚与肩同宽，脚尖略外。",
    "吸气，核心收紧，屈髋屈膝下蹲，膝对准脚尖。",
    "蹲到大腿低于水平，脚跟踩实，背保持中立。",
    "呼气，脚掌蹬地站起，髋膝同时伸；不要膝内扣。",
    "8 次，重量以能蹲到全幅度为准。"
  ],
  e20: [
    "双手正握单杠悬垂，肩胛下沉，核心收紧。",
    "骨盆后倾，把腿并拢抬起，先收腹再抬腿。",
    "抬到腿与地面平行或更高，停 1 秒；不要摆荡。",
    "慢慢下放，控制身体不晃；10 次。",
    "做不了直腿就屈膝，动作质量优先。"
  ],
  e21: [
    "双手各持一只哑铃/壶铃，站直，肩胛下沉，核心收紧。",
    "小步、匀速向前走，躯干直立，不左右晃。",
    "不要耸肩，别让左肩往上顶；手臂自然下垂。",
    "走 40 米或 30–40 秒；结束时屈髋屈膝放下重量。",
    "3 组，重量以能保持姿势为准。"
  ],
  e22: [
    "高位滑轮装绳索，背对器械跪下，绳头放在头两侧。",
    "髋固定，含胸弓背，用腹肌把肘拉向膝盖。",
    "呼气卷腹，腹肌收紧停 1 秒；不要用手臂拉。",
    "吸气慢慢回到起始位，保持腹部张力；12–15 次。",
    "重量以能控制卷腹为准。"
  ]
};
EX_STEPS.e23 = EX_STEPS.e12;
EX_STEPS.e24 = EX_STEPS.e13;
EX_STEPS.e25 = EX_STEPS.e15;
EX_STEPS.e26 = EX_STEPS.e14;

/* ---------- 热身 / 拉伸的详情 ----------
   训练页和「编辑热身」里点一项，就能看到和动作详情同一套：
   演示（有完全对应的才加）、部位图、动作步骤、适用说明。 */
var WARM_DETAILS = {
  "泡沫轴滚胸椎": {
    mg: "背", tags: ["胸椎", "灵活性"], view: "back",
    primary: ["upper-back"], secondary: ["trapezius"], p: "胸椎 / 上背", s: "斜方肌",
    steps: [
      "仰卧，泡沫轴横放在肩胛骨下方，双手抱头。",
      "吸气，慢慢向后伸展上背，让泡沫轴滚过胸椎；臀不离地。",
      "在僵硬处停 20–30 秒，呼气放松；不要滚到腰部。",
      "上下缓慢滚动 10 次。"
    ]
  },
  "靠墙天使": {
    mg: "肩", tags: ["肩胛", "体态"], view: "back",
    primary: ["upper-back"], secondary: ["deltoids", "trapezius"], p: "下斜方 / 菱形肌", s: "三角肌 · 斜方肌",
    steps: [
      "背靠墙站立，后脑、上背、臀贴墙，双脚离墙约一脚。",
      "双臂贴墙呈 W，肘和手背尽量不离墙。",
      "呼气，沿墙向上滑到 Y，肩胛下沉；吸气回 W。",
      "2×10，动作慢，腰部不要拱起。"
    ]
  },
  "单臂弹力带下拉": {
    mg: "背", tags: ["左侧", "沉肩"], view: "back",
    primary: ["upper-back"], secondary: ["biceps", "forearm"], p: "背阔肌 / 下斜方", s: "肱二头肌 · 前臂",
    steps: [
      "弹力带固定在高处，单手握带，站远一步。",
      "先沉肩，再让肩胛向下、向后收，手臂几乎伸直。",
      "只做左侧（左肩高），把左肩往下拉；右侧不做或只做放松。",
      "2×15，动作幅度小，重点是沉肩不是屈肘。"
    ]
  },
  "右侧耸肩": {
    mg: "肩", tags: ["右侧", "提肩"], view: "back",
    primary: ["trapezius"], secondary: ["deltoids"], p: "上斜方肌（右侧）", s: "三角肌",
    steps: [
      "站直，右手持轻哑铃/壶铃垂在身侧，左肩放松下沉。",
      "只耸右肩，向耳朵方向提，停 1 秒；不要转圈。",
      "慢慢下放，左肩保持不动；2×15，只做右侧。"
    ]
  },
  "下巴回收": {
    mg: "核心", tags: ["颈椎", "体态"], view: "front",
    primary: ["neck"], secondary: ["trapezius"], p: "颈深屈肌", s: "斜方肌",
    steps: [
      "站直或坐直，眼睛平视，肩膀放松。",
      "下巴水平向后收，做出「双下巴」，后颈拉长，停 3 秒。",
      "慢慢放松，重复 10 次；不要低头。"
    ]
  },
  "俯卧 Y-T-W": {
    mg: "背", tags: ["肩胛", "上背"], view: "back",
    primary: ["upper-back", "trapezius"], secondary: ["deltoids"], p: "中下斜方 / 菱形肌", s: "三角肌后束",
    steps: [
      "俯卧在凳上或地面，额头垫毛巾，手臂伸直。",
      "Y：双臂斜前上方举，拇指朝上；T：向两侧平举；W：屈肘向后收。",
      "每个字母 10 次，肩胛下沉后缩，不耸肩。",
      "动作慢，重量可空手。"
    ]
  },
  "弹力带肩外旋": {
    mg: "肩", tags: ["肩袖", "外旋"], view: "front",
    primary: ["deltoids"], secondary: ["forearm", "trapezius"], p: "三角肌后束 / 肩袖", s: "前臂 · 斜方肌",
    steps: [
      "弹力带固定在肘高，侧对固定点，肘贴身体屈 90°。",
      "手握带，前臂向外旋转，肘不离身；停 1 秒。",
      "慢慢回到起始位；每侧 15 次，用最轻阻力。",
      "左肩弹响更要慢，疼痛就停。"
    ],
    rehab: ["改善肩袖稳定，减少肩前扣", "推举、卧推前必做", "左肩弹响时尤其别省"]
  },
  "四点跪姿胸椎旋转": {
    mg: "背", tags: ["胸椎", "旋转"], view: "back",
    primary: ["upper-back"], secondary: ["obliques", "trapezius"], p: "胸椎 / 上背", s: "腹斜肌 · 斜方肌",
    steps: [
      "四点跪姿，一手放耳后，另一手撑地，背平。",
      "呼气，肘向天花板打开，胸椎旋转；骨盆保持不动。",
      "吸气回位，每侧 8 次；不要用腰代偿。"
    ]
  },
  "肩胛俯卧撑（或推墙加一）": {
    mg: "胸", tags: ["前锯肌", "肩胛"], view: "front",
    primary: ["chest"], secondary: ["deltoids", "trapezius"], p: "前锯肌 / 胸大肌", s: "三角肌 · 斜方肌",
    steps: [
      "俯卧撑起始位或推墙，手臂伸直，核心收紧。",
      "不屈肘，只让肩胛骨向中间收，身体略下沉。",
      "再让肩胛推开，背部略拱；2×10，慢。",
      "推墙版更适合新手；图上不单独标前锯肌。"
    ]
  },
  "空杆上斜卧推": {
    mg: "胸", tags: ["空杆", "动作模式"], view: "front",
    primary: ["chest"], secondary: ["deltoids", "triceps"], p: "上胸（胸大肌）", s: "三角肌前束 · 肱三头肌",
    gif: "0047",
    steps: [
      "上斜凳 30–40°，空杆放在架上，正握略宽于肩。",
      "沉肩压凳，肘 45°，空杆下放到胸部上方。",
      "推起时前臂垂直，过一遍动作轨迹；2×10。",
      "不加重，只找沉肩和肘角。"
    ]
  },
  "弹力带直臂下压": {
    mg: "背", tags: ["背阔肌", "直臂"], view: "back",
    primary: ["upper-back"], secondary: ["triceps"], p: "背阔肌", s: "肱三头肌",
    steps: [
      "弹力带固定在高处，双手握带，站远一步。",
      "手臂伸直、肘微屈固定，先沉肩。",
      "用背阔肌把带子拉到大腿前，停 1 秒；慢慢回。",
      "2×15，肘角不变，不要变成屈肘下拉。"
    ]
  },
  "肩胛引体 / 悬垂沉肩": {
    mg: "背", tags: ["肩胛", "引体启动"], view: "back",
    primary: ["upper-back", "trapezius"], secondary: ["biceps", "forearm"], p: "下斜方 / 菱形肌", s: "背阔肌 · 肱二头肌",
    gif: "0688",
    steps: [
      "正握单杠悬垂，手臂伸直，肩胛放松。",
      "不屈肘，只把肩胛向下、向后收，身体升高几厘米。",
      "顶点停 1 秒，慢慢回到完全悬垂；2×8。",
      "这是引体的启动练习，不追求拉得高。"
    ],
    rehab: [
      "改善肩胛控制，让引体 / 划船先沉肩",
      "改善上背无力、圆肩和肩胛翼状",
      "给引体向上做启动练习",
      "久坐、低头多的人很适合当热身"
    ]
  },
  "弹力带下拉": {
    mg: "背", tags: ["背阔肌", "弹力带"], view: "back",
    primary: ["upper-back"], secondary: ["biceps"], p: "背阔肌", s: "肱二头肌",
    steps: [
      "弹力带固定在高处，双手握带，跪姿或站姿。",
      "先沉肩，再屈肘把带子拉向胸口，肘贴身。",
      "停 1 秒，慢慢送回；2×12，不要耸肩。"
    ]
  },
  "悬垂放松": {
    mg: "背", tags: ["放松", "悬垂"], view: "back",
    primary: ["upper-back"], secondary: ["forearm"], p: "背阔肌 / 肩胛周围", s: "前臂",
    steps: [
      "双手正握单杠悬垂，手臂伸直，肩胛自然放松。",
      "身体轻轻前后摆或左右晃，放松背部和肩。",
      "30 秒，脚离地；肩痛就缩短时间。"
    ]
  },
  "哑铃侧平举": {
    mg: "肩", tags: ["三角肌中束", "轻重量"], view: "front",
    primary: ["deltoids"], secondary: ["trapezius"], p: "三角肌中束", s: "斜方肌",
    gif: "0334",
    steps: [
      "站姿，双手持 4–5kg 哑铃，掌心朝身体。",
      "沉肩，肘微屈，用肘尖向两侧抬到肩高。",
      "停 1 秒，慢慢下放；1×15，只找沉肩+肘带。"
    ]
  },
  "面拉": {
    mg: "肩", tags: ["后束", "肩袖"], view: "back",
    primary: ["deltoids"], secondary: ["trapezius", "upper-back"], p: "三角肌后束 / 肩袖", s: "斜方肌中下束 · 菱形肌",
    steps: [
      "高位绳索装长绳，调到额头高，站远一步。",
      "对握绳头，肘向两侧打开，拉向额头，肘与肩同高。",
      "顶点外旋停 1 秒，慢慢回；1×15，最轻重量。"
    ],
    rehab: [
      "改善圆肩 / 含胸，让肩胛骨后缩更自然",
      "增强三角肌后束 / 肩袖稳定",
      "推举、卧推前热身，减少肩前扣",
      "长期伏案、上背无力的人优先"
    ]
  },
  "髋绕环 / 90-90 转髋": {
    mg: "臀", tags: ["髋", "灵活性"], view: "back",
    primary: ["gluteal"], secondary: ["adductors", "hamstring"], p: "臀大肌 / 臀中肌", s: "内收肌 · 腘绳肌",
    steps: [
      "站姿，双手叉腰，脚固定，髋部顺时针/逆时针绕环。",
      "每侧 8 次；幅度由小到大，膝不内扣。",
      "90-90：坐地，双腿屈 90°，双膝倒向一侧，再换另一侧。",
      "每侧 8 次，保持背部挺直。"
    ]
  },
  "臀桥": {
    mg: "臀", tags: ["臀大肌", "激活"], view: "back",
    primary: ["gluteal"], secondary: ["hamstring", "lower-back"], p: "臀大肌", s: "腘绳肌 · 下背",
    steps: [
      "仰卧屈膝，双脚踩地与髋同宽，脚跟离臀约一掌。",
      "先夹臀，再顶髋，肩-髋-膝成一直线。",
      "顶点停 1 秒，慢慢下放；2×15。"
    ]
  },
  "蚌式": {
    mg: "臀", tags: ["臀中肌", "膝盖"], view: "back",
    primary: ["gluteal"], secondary: ["adductors"], p: "臀中肌", s: "内收肌",
    steps: [
      "侧卧，屈膝约 90°，双脚并拢，弹力带套在膝上。",
      "脚跟并拢，上侧膝向上打开，骨盆不后倒。",
      "停 1 秒，慢慢合上；每侧 15 次，2 组。"
    ]
  },
  "靠墙踝背屈": {
    mg: "腿", tags: ["踝", "深蹲"], view: "front",
    primary: ["tibialis"], secondary: ["calves"], p: "胫骨前肌 / 踝关节", s: "小腿",
    steps: [
      "面向墙站立，前脚掌离墙约 10cm，脚跟踩地。",
      "屈膝向前顶墙，膝盖对准第二脚趾，脚跟不离地。",
      "每侧 10 次；胫前有拉伸感即可。"
    ]
  },
  "空杆深蹲 + 空杆 RDL": {
    mg: "腿", tags: ["空杆", "动作模式"], view: "front",
    primary: ["quadriceps"], secondary: ["gluteal", "hamstring"], p: "股四头肌 / 臀", s: "腘绳肌 · 臀大肌",
    gif: "0043",
    demoNote: "演示为深蹲部分；RDL 按下面步骤做。",
    steps: [
      "空杆深蹲：杠铃放斜方肌，双脚与肩同宽，空杆下蹲到低于水平，2×8。",
      "空杆 RDL：空杆贴腿，髋后推，膝微屈，下放到膝下，2×10。",
      "只过动作模式，不追求重量；背保持中立。"
    ]
  },
  "递增热身组": {
    mg: "全身", tags: ["热身组", "当天第一个动作"], body: false,
    steps: [
      "只做当天第一个动作；空杆/最轻重量 ×10。",
      "50% 工作重量 ×8；70% ×5；85% ×2。",
      "每组之间休息 1–2 分钟；最后一组后歇 2 分钟再开正式组。",
      "重量按当天计划的第一个动作计算。"
    ]
  },
  "门框胸大肌 / 胸小肌拉伸": {
    mg: "胸", tags: ["拉伸", "胸"], view: "front",
    primary: ["chest"], secondary: ["deltoids"], p: "胸大肌 / 胸小肌", s: "三角肌前束",
    steps: [
      "站在门框中间，前臂贴门框，肘略高于肩。",
      "一脚向前，身体前倾，胸部有拉伸感；停 30 秒。",
      "每侧 2 次；不要耸肩，不要拉到疼。"
    ]
  },
  "上斜方拉伸": {
    mg: "肩", tags: ["拉伸", "左侧多拉"], view: "back",
    primary: ["trapezius"], secondary: ["neck"], p: "上斜方肌", s: "颈侧",
    steps: [
      "坐直，右手轻扶头左侧，左肩下沉。",
      "头向右侧屈，左肩保持下沉，拉伸左颈/上斜方。",
      "停 30 秒；左肩高，左 3 组、右 2 组。",
      "动作轻，不要用手猛拉。"
    ]
  },
  "肩胛提肌拉伸": {
    mg: "肩", tags: ["拉伸", "左侧多拉"], view: "back",
    primary: ["neck", "trapezius"], secondary: [], p: "肩胛提肌", s: "颈侧",
    steps: [
      "坐直，头向左转 45°，低头看向左膝。",
      "右手轻扶后脑，向斜下方轻压；左肩下沉。",
      "停 30 秒；左 3 组、右 2 组。",
      "不要耸肩，疼痛就停。"
    ]
  },
  "90/90 呼吸": {
    mg: "核心", tags: ["呼吸", "核心", "骨盆"], view: "front",
    primary: ["abs"], secondary: ["obliques", "lower-back"],
    p: "膈肌 · 盆底肌 · 腹横肌", s: "腘绳肌 · 腹斜肌 · 竖脊肌",
    steps: [
      "仰卧，双脚踩墙或凳，髋和膝都约 90°，双膝夹球/枕头。",
      "呼气，尾骨轻轻卷起（骨盆后倾），腰贴地，肋骨向下收。",
      "鼻吸气 4 秒，感觉肋骨向两侧和后背 360° 打开；停 1–2 秒。",
      "缩唇呼气 6 秒，肋骨继续向下、向内收，腰保持贴地。",
      "8–10 次 × 2–3 组；脚跟轻蹬墙，不要用腰顶。"
    ],
    note: "不是用力吸肚子：是呼气时肋骨下降、骨盆后倾。"
  },
  "死虫式": {
    mg: "核心", tags: ["核心", "抗伸展", "腰痛"], view: "front",
    primary: ["abs"], secondary: ["obliques"],
    p: "腹横肌 · 腹直肌", s: "腹斜肌 · 多裂肌 · 髋屈肌",
    gif: "0276",
    steps: [
      "仰卧，双臂伸向天花板，髋膝各 90°，小腿平行地面。",
      "呼气收肋骨、腰贴地，先做一次骨盆后倾，保持这个平腰。",
      "慢慢伸出对侧手和腿（右手+左腿），只到腰不离地；呼气。",
      "停 1–2 秒，吸气收回；换另一侧。",
      "每侧 8–10 次；腰一拱就缩小幅度，或先只动腿。"
    ],
    note: "腰离地就说明核心没兜住：缩小幅度，不要追求手脚贴地。"
  }
};

/* 热身/拉伸的肌肉与功能性：在基础数据上补齐。
   资料参考运动解剖、康复与体能文献（Physiopedia、ACE、JOSPT/EMG 研究、
   Mount Sinai、Healthline 等），不是只照搬某一个动作库。 */
var WARM_EXTRA = {
  "泡沫轴滚胸椎": {
    p: "胸椎 · 竖脊肌", s: "斜方肌 · 菱形肌",
    primary: ["upper-back"], secondary: ["trapezius", "lower-back"],
    tags: ["胸椎", "上背", "久坐"],
    rehab: [
      "改善久坐造成的胸椎后凸与上背僵硬",
      "增加过头推举、深蹲时胸椎伸展幅度",
      "减少抬手时用耸肩、塌腰代偿",
      "短时多次（2–3 分钟）比一次滚很久更有效"
    ]
  },
  "靠墙天使": {
    p: "下斜方肌 · 菱形肌", s: "前锯肌 · 三角肌后束",
    primary: ["upper-back", "trapezius"], secondary: ["deltoids"],
    tags: ["肩胛", "下斜方", "体态"],
    rehab: [
      "改善圆肩、上交叉综合征",
      "训练肩胛上回旋与下沉，增加过头活动度",
      "强化下斜方/菱形肌，减少上斜方代偿",
      "推举、过顶动作前的肩胛热身"
    ]
  },
  "单臂弹力带下拉": {
    p: "背阔肌 · 下斜方", s: "肱二头肌 · 前臂",
    primary: ["upper-back"], secondary: ["trapezius", "biceps", "forearm"],
    tags: ["左侧", "肩胛下沉", "背阔肌"],
    rehab: [
      "改善左肩高、耸肩与肩胛下沉控制",
      "激活背阔肌/下斜方，补单侧弱链",
      "为引体、下拉建立「先沉肩」的起始",
      "只做左侧时，右侧保持放松，不抢力"
    ]
  },
  "右侧耸肩": {
    p: "上斜方肌（右侧）· 肩胛提肌", s: "三角肌 · 颈侧",
    primary: ["trapezius"], secondary: ["deltoids", "neck"],
    tags: ["右侧", "上斜方", "肩胛上提"],
    rehab: [
      "改善右肩低、肩胛上提不足",
      "激活上斜方与肩胛提肌，改善单侧提肩控制",
      "改善肩锁关节周围的稳定与左右对称",
      "重量轻、只做右侧；不要转圈或借腰"
    ]
  },
  "下巴回收": {
    p: "颈深屈肌（头长肌/颈长肌）", s: "颈伸肌 · 上斜方",
    primary: ["neck"], secondary: ["trapezius"],
    tags: ["颈深屈肌", "头前引", "久坐"],
    rehab: [
      "改善头前引、圆肩与久坐颈痛",
      "强化颈深屈肌的耐力与头颈控制",
      "减少浅层胸锁乳突肌/斜角肌代偿",
      "常与胸椎、肩胛训练一起做，单做效果有限"
    ]
  },
  "俯卧 Y-T-W": {
    p: "中下斜方肌 · 菱形肌", s: "三角肌后束 · 肩袖",
    primary: ["upper-back", "trapezius"], secondary: ["deltoids"],
    tags: ["肩胛", "中下斜方", "肩袖"],
    rehab: [
      "改善圆肩、上背无力与肩胛翼状",
      "强化中下斜方/菱形肌，平衡上斜方",
      "肩袖肌腱病、肩撞击的常用康复动作",
      "Y 字对下斜方的激活比例最高"
    ]
  },
  "弹力带肩外旋": {
    p: "冈下肌 · 小圆肌（肩袖）", s: "三角肌后束 · 前臂",
    primary: ["deltoids"], secondary: ["forearm", "trapezius"],
    tags: ["肩袖", "外旋", "推举前"],
    rehab: [
      "强化冈下肌/小圆肌，改善肩袖外旋力量",
      "改善肩前扣、肩撞击与推举时的肩稳定",
      "投掷、推举、过顶动作前的预激活",
      "用轻阻力（0.5–2kg），肘始终贴住身体"
    ]
  },
  "四点跪姿胸椎旋转": {
    p: "胸椎 · 竖脊肌", s: "腹斜肌 · 肩胛周围",
    primary: ["upper-back"], secondary: ["obliques", "trapezius"],
    tags: ["胸椎", "旋转", "下背"],
    rehab: [
      "改善胸椎旋转与肋骨活动",
      "减少下背在转体时替胸椎代偿",
      "改善挥拍、推举、深蹲时的躯干控制",
      "骨盆保持不动，旋转只发生在胸椎"
    ]
  },
  "肩胛俯卧撑（或推墙加一）": {
    p: "前锯肌 · 胸小肌", s: "三角肌 · 斜方肌",
    primary: ["chest"], secondary: ["deltoids", "trapezius"],
    tags: ["前锯肌", "肩胛", "撞击"],
    rehab: [
      "强化前锯肌，改善肩胛前伸/上回旋",
      "改善肩撞击、翼状肩与推举末段控制",
      "让肩胛贴住胸廓，减少肩峰下空间变窄",
      "推墙版更适合新手，腰不要塌"
    ]
  },
  "空杆上斜卧推": {
    p: "上胸（胸大肌锁骨头）", s: "三角肌前束 · 肱三头肌",
    primary: ["chest"], secondary: ["deltoids", "triceps"],
    tags: ["空杆", "卧推", "动作模式"],
    rehab: [
      "过一遍卧推的沉肩、肘角与脚踩实",
      "建立上斜卧推的动作模式与肩胛控制",
      "让肩袖、胸椎先进入工作状态",
      "不追求重量；空杆 2×10 即可"
    ]
  },
  "弹力带直臂下压": {
    p: "背阔肌 · 大圆肌", s: "肱三头肌长头 · 三角肌后束",
    primary: ["upper-back"], secondary: ["triceps", "deltoids"],
    tags: ["背阔肌", "肩伸", "引体前"],
    rehab: [
      "激活背阔肌/大圆肌，建立肩伸模式",
      "引体、划船、下拉前的背阔肌预激活",
      "改善「只会屈肘拉」的发力习惯",
      "肘角固定，不要变成屈肘下拉"
    ]
  },
  "肩胛引体 / 悬垂沉肩": {
    p: "下斜方 · 菱形肌", s: "背阔肌 · 肱二头肌 · 前臂",
    primary: ["upper-back", "trapezius"], secondary: ["biceps", "forearm", "deltoids"],
    tags: ["肩胛", "下斜方", "引体启动"],
    rehab: [
      "改善肩胛控制，让引体/划船先沉肩",
      "改善上背无力、圆肩和肩胛翼状",
      "给引体向上做启动练习",
      "久坐、低头多的人很适合当热身"
    ]
  },
  "弹力带下拉": {
    p: "背阔肌 · 大圆肌", s: "肱二头肌 · 下斜方",
    primary: ["upper-back"], secondary: ["biceps", "trapezius"],
    tags: ["背阔肌", "下拉", "肩胛"],
    rehab: [
      "激活背阔肌/大圆肌与下斜方",
      "建立下拉时「先沉肩再屈肘」的顺序",
      "为引体向上、器械下拉打基础",
      "不要耸肩，重量轻一点"
    ]
  },
  "悬垂放松": {
    p: "背阔肌 · 肩关节囊", s: "前臂屈肌 · 肩胛周围",
    primary: ["upper-back"], secondary: ["forearm", "trapezius"],
    tags: ["悬垂", "减压", "握力"],
    rehab: [
      "利用自重做脊柱轻度减压",
      "打开肩关节空间，缓解久坐后的肩背紧",
      "提高握力耐力与前臂耐受",
      "肩关节不稳/习惯性脱位的人先问医生"
    ]
  },
  "哑铃侧平举": {
    p: "三角肌中束", s: "冈上肌 · 斜方肌",
    primary: ["deltoids"], secondary: ["trapezius"],
    tags: ["三角肌中束", "肩外展", "轻重量"],
    rehab: [
      "强化三角肌中束，改善肩外展力量",
      "训练肩胛上回旋，增加肩峰下空间",
      "改善侧平举时耸肩、用斜方肌代偿",
      "4–5kg 轻重量，抬到肩高即可"
    ]
  },
  "面拉": {
    p: "三角肌后束 · 冈下肌", s: "中下斜方 · 菱形肌",
    primary: ["deltoids"], secondary: ["trapezius", "upper-back"],
    tags: ["后束", "肩袖", "体态"],
    rehab: [
      "改善圆肩/含胸，让肩胛骨后缩更自然",
      "增强三角肌后束/肩袖稳定",
      "推举、卧推前热身，减少肩前扣",
      "长期伏案、上背无力的人优先"
    ]
  },
  "髋绕环 / 90-90 转髋": {
    p: "臀中肌 / 深层髋外旋肌", s: "内收肌 · 髋屈肌",
    primary: ["gluteal"], secondary: ["adductors", "hamstring"],
    tags: ["髋", "90-90", "久坐"],
    rehab: [
      "改善髋内旋/外旋活动度与久坐髋紧",
      "减少下背、膝盖在深蹲/弓步中的代偿",
      "激活臀中肌与深层髋外旋肌",
      "90-90 前腿拉伸髋屈肌，后腿拉伸臀与外旋肌"
    ]
  },
  "臀桥": {
    p: "臀大肌", s: "腘绳肌 · 竖脊肌",
    primary: ["gluteal"], secondary: ["hamstring", "lower-back"],
    tags: ["臀大肌", "髋伸", "下背"],
    rehab: [
      "激活臀大肌，改善髋伸力量",
      "改善久坐臀肌失活与下背代偿",
      "提升骨盆/躯干稳定与跑步、深蹲表现",
      "先夹臀再顶髋，不要用腰顶"
    ]
  },
  "蚌式": {
    p: "臀中肌 · 臀小肌", s: "深层髋外旋肌 · 阔筋膜张肌",
    primary: ["gluteal"], secondary: ["adductors"],
    tags: ["臀中肌", "膝内扣", "骨盆"],
    rehab: [
      "激活臀中肌/臀小肌与深层外旋肌",
      "改善膝内扣、髌股痛与髂胫束不适",
      "提升单腿站立与骨盆稳定",
      "蚌式对臀中肌刺激有限，配合侧卧外展/单腿桥"
    ]
  },
  "靠墙踝背屈": {
    p: "胫骨前肌 · 距小腿关节", s: "比目鱼肌 · 腓肠肌",
    primary: ["tibialis"], secondary: ["calves"],
    tags: ["踝背屈", "深蹲", "小腿"],
    rehab: [
      "改善踝背屈，增加深蹲深度",
      "减少脚跟离地、膝内扣与躯干过度前倾",
      "放松比目鱼肌/腓肠肌，改善跟腱紧张",
      "屈膝版偏比目鱼肌，直膝版偏腓肠肌"
    ]
  },
  "空杆深蹲 + 空杆 RDL": {
    p: "股四头肌 · 臀大肌", s: "腘绳肌 · 内收肌 · 竖脊肌",
    primary: ["quadriceps"], secondary: ["gluteal", "hamstring", "adductors"],
    tags: ["空杆", "深蹲", "髋铰链"],
    rehab: [
      "过一遍深蹲与髋铰链的动作模式",
      "训练核心支撑、膝髋踝协调",
      "为正式深蹲/RDL 热身，降低动作变形",
      "空杆即可，背保持中立"
    ]
  },
  "递增热身组": {
    p: "全身 / 神经系统", s: "目标动作肌群", body: false,
    tags: ["热身组", "神经", "技术"],
    rehab: [
      "提高肌纤维募集与中枢神经兴奋",
      "让目标动作的技术和发力顺序先跑一遍",
      "帮助判断当天工作重量",
      "组间休息 1–2 分钟，别做成力竭"
    ]
  },
  "门框胸大肌 / 胸小肌拉伸": {
    p: "胸大肌 · 胸小肌", s: "三角肌前束 · 肱二头肌短头",
    primary: ["chest"], secondary: ["deltoids", "biceps"],
    tags: ["胸大肌", "胸小肌", "圆肩"],
    rehab: [
      "改善胸大肌/胸小肌紧张与圆肩",
      "增加肩伸、外旋与过头活动度",
      "改善上交叉综合征的「前紧后弱」",
      "配合上背强化；肩前不稳的人别拉太狠"
    ]
  },
  "上斜方拉伸": {
    p: "上斜方肌", s: "肩胛提肌 · 颈侧",
    primary: ["trapezius"], secondary: ["neck"],
    tags: ["上斜方", "颈肩", "左侧多拉"],
    rehab: [
      "缓解上斜方/颈侧紧张与紧张性头痛",
      "改善高低肩与肩胛上提代偿",
      "增加颈侧屈活动度",
      "左肩高：左 3 组、右 2 组；肩膀保持下沉"
    ]
  },
  "肩胛提肌拉伸": {
    p: "肩胛提肌", s: "上斜方肌 · 颈伸肌",
    primary: ["neck", "trapezius"], secondary: [],
    tags: ["肩胛提肌", "颈", "左侧多拉"],
    rehab: [
      "缓解肩胛提肌紧张的肩胛上角/颈后痛",
      "改善颈旋转与侧屈活动度",
      "改善长期低头、耸肩造成的上颈段紧张",
      "左 3 组、右 2 组；不要用手猛拉"
    ]
  },
  "90/90 呼吸": {
    p: "膈肌 · 盆底肌 · 腹横肌", s: "腹斜肌 · 多裂肌 · 腘绳肌",
    primary: ["abs"], secondary: ["obliques"],
    tags: ["呼吸", "核心", "骨盆"],
    rehab: [
      "改善肋骨外翻、骨盆前倾与「顶腰」代偿",
      "重建膈肌—盆底—腹横肌的协同，补核心「内胆」",
      "减少浅层呼吸与颈肩代偿，缓解久坐后的腰背紧",
      "产后核心恢复、腰痛康复的常用基础练习（先排除禁忌）",
      "让呼吸从胸式转回膈式，降低整体紧张感"
    ]
  },
  "死虫式": {
    p: "腹横肌 · 腹直肌", s: "腹斜肌 · 多裂肌 · 髋屈肌",
    primary: ["abs"], secondary: ["obliques"],
    tags: ["核心", "抗伸展", "腰痛"],
    rehab: [
      "训练抗伸展核心稳定，保护腰椎",
      "改善腰痛、骨盆控制与躯干—四肢协调",
      "比卷腹少脊柱屈曲，常用于腰痛康复（需专业评估）",
      "提升深蹲、硬拉、跑步时的核心力量传递",
      "产后 / 腹部术后先获得医生许可"
    ]
  }
};
function warmCanon(name) {
  var k = String(name == null ? "" : name).toLowerCase().replace(/[\s_\-]/g, "");
  var map = {
    "90/90呼吸": "90/90 呼吸",
    "9090呼吸": "90/90 呼吸",
    "90/90breathing": "90/90 呼吸",
    "90/90呼吸法": "90/90 呼吸",
    "死虫": "死虫式",
    "死虫子": "死虫式",
    "deadbug": "死虫式"
  };
  return map[k] || name;
}
function warmInfo(name) {
  var key = warmCanon(name);
  var base = WARM_DETAILS[key];
  if (!base) return null;
  var ext = WARM_EXTRA[key];
  if (!ext) return base;
  var out = {}, k;
  for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
  for (k in ext) if (Object.prototype.hasOwnProperty.call(ext, k)) out[k] = ext[k];
  return out;
}
/* 热身 / 拉伸的演示：先看有没有自己手动选的，再退回内置的完全匹配演示。 */
function warmGifInfo(name, wd) {
  var manual = D.plan.warmGifs && D.plan.warmGifs[name];
  if (manual && manual.gifId) {
    return {
      id: manual.gifId,
      file: manual.gifFile,
      local: LOCAL_GIF_IDS[manual.gifId] ? "ex-gifs/" + manual.gifId + ".gif" : "",
      remote: !LOCAL_GIF_IDS[manual.gifId],
      manual: true
    };
  }
  if (wd && wd.gif) return { id: wd.gif, local: "ex-gifs/" + wd.gif + ".gif", manual: false };
  return null;
}
function openWarmGifPicker(name) {
  var key = "warm:" + name;
  var pseudo = { id: key, n: name };
  openExPicker(key, pseudo, null, function (rec) {
    if (!D.plan.warmGifs) D.plan.warmGifs = {};
    D.plan.warmGifs[name] = { gifId: rec.i, gifFile: rec.g, gifName: rec.n };
    save("plan");
    openWarmDetail(name);
  });
}

function bodyMapSVG(view, primary, secondary) {
  var data = view === "back" ? window.BODY_BACK : window.BODY_FRONT;
  if (!data) return "";
  var vb = view === "back" ? "724 0 724 1448" : "0 0 724 1448";
  var prim = primary || [], sec = secondary || [];
  var active = prim.concat(sec);
  var base = data.map(function (g) {
    return (g.left || []).map(function (d) { return '<path d="' + d + '"/>'; }).join("") +
      (g.right || []).map(function (d) { return '<path d="' + d + '"/>'; }).join("");
  }).join("");
  var overlay = data.filter(function (g) { return active.indexOf(g.slug) >= 0; }).map(function (g) {
    var cls = prim.indexOf(g.slug) >= 0 ? "bm-p" : "bm-s";
    return (g.left || []).map(function (d) { return '<path class="' + cls + '" d="' + d + '"/>'; }).join("") +
      (g.right || []).map(function (d) { return '<path class="' + cls + '" d="' + d + '"/>'; }).join("");
  }).join("");
  return '<svg class="bm-svg" viewBox="' + vb + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><g class="bm-base">' + base + '</g>' + overlay + '</svg>';
}

/* ---------- 动作库索引 / 自定义动作配演示 ----------
   1,324 条数据集只带一个轻量索引（exercise-index.js）；
   GIF 不打包，选中后从 GitHub 按需取回并缓存在本机。 */
var LOCAL_GIF_IDS = {};
Object.keys(EX_GIF).forEach(function (k) { LOCAL_GIF_IDS[EX_GIF[k]] = true; });
LOCAL_GIF_IDS["0688"] = true;
LOCAL_GIF_IDS["0047"] = true;   /* 热身「空杆上斜卧推」的演示也打包在本机 */
LOCAL_GIF_IDS["0276"] = true;   /* 热身「死虫式」的演示也打包在本机 */
var EX_CDN = "https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@main/";

var EX_PART_ZH = {
  chest: "胸", back: "背", shoulders: "肩", "upper arms": "上臂",
  "lower arms": "前臂", "upper legs": "腿", "lower legs": "小腿",
  waist: "核心", cardio: "有氧", neck: "颈"
};
var EX_EQ_ZH = {
  "body weight": "自重", dumbbell: "哑铃", barbell: "杠铃", cable: "绳索",
  "leverage machine": "固定器械", band: "弹力带", "resistance band": "弹力带",
  "smith machine": "史密斯", kettlebell: "壶铃", weighted: "负重",
  "stability ball": "健身球", "ez barbell": "EZ 杠", other: "其他", machine: "器械"
};
var EX_TARGET_ZH = {
  pectorals: "胸大肌", "upper chest": "上胸", "upper back": "上背", lats: "背阔肌",
  delts: "三角肌", deltoids: "三角肌", "rear deltoids": "三角肌后束",
  triceps: "肱三头肌", biceps: "肱二头肌", forearms: "前臂",
  abs: "腹直肌", obliques: "腹斜肌", glutes: "臀大肌", hamstrings: "腘绳肌",
  quadriceps: "股四头肌", quads: "股四头肌", calves: "小腿",
  traps: "斜方肌", trapezius: "斜方肌", rhomboids: "菱形肌",
  "lower back": "下背", "hip flexors": "髋屈肌", adductors: "内收肌",
  "rotator cuff": "肩袖", shoulders: "肩"
};
/* 中文关键词 → 数据集英文名里的词。用于搜索和自动建议，
   不做机器翻译；匹配不到的让用户按部位/器械手动选。 */
var EX_ZH_TERMS = [
  ["卧推", "bench press"], ["上斜", "incline"], ["下斜", "decline"], ["平板", "flat"],
  ["哑铃", "dumbbell"], ["杠铃", "barbell"], ["绳索", "cable"], ["龙门", "cable"],
  ["史密斯", "smith"], ["壶铃", "kettlebell"], ["弹力带", "band"], ["阻力带", "band"],
  ["固定器械", "leverage machine"], ["器械", "machine"], ["自重", "body weight"],
  ["深蹲", "squat"], ["硬拉", "deadlift"], ["罗马尼亚", "romanian"], ["直腿", "stiff leg"],
  ["划船", "row"], ["下拉", "pulldown"], ["引体", "pull-up"], ["引体向上", "pull-up"],
  ["弯举", "curl"], ["下压", "pushdown"], ["臂屈伸", "extension"], ["碎颅", "skull"],
  ["推举", "press"], ["肩推", "shoulder press"], ["实力推", "overhead press"],
  ["过头推", "overhead press"], ["侧平举", "lateral raise"], ["前平举", "front raise"],
  ["飞鸟", "fly"], ["夹胸", "fly"], ["面拉", "face pull"], ["俯卧撑", "push-up"],
  ["双杠", "dip"], ["卷腹", "crunch"], ["举腿", "leg raise"], ["平板支撑", "plank"],
  ["农夫行走", "farmers walk"], ["臀推", "hip thrust"], ["臀桥", "glute bridge"],
  ["分腿蹲", "split squat"], ["保加利亚", "bulgarian"], ["弓步", "lunge"],
  ["腿举", "leg press"], ["腿弯举", "leg curl"], ["腿屈伸", "leg extension"],
  ["提踵", "calf raise"], ["拉伸", "stretch"], ["转体", "rotation"], ["侧屈", "side bend"],
  ["反向蝴蝶", "reverse fly"], ["蝴蝶机", "fly"], ["后束", "rear delt"]
];

function exLower(s) { return String(s == null ? "" : s).toLowerCase(); }
function exTerms(q) {
  var s = exLower(q).trim();
  var out = [];
  if (!s) return out;
  if (/[a-z]/.test(s)) out.push(s);
  EX_ZH_TERMS.forEach(function (p) {
    if (s.indexOf(p[0]) >= 0) out.push(p[1]);
  });
  return out.filter(function (t, i, a) { return a.indexOf(t) === i; });
}
function exSearch(q, part, eq, limit) {
  var list = window.EX_INDEX || [];
  var raw = exLower(q).trim();
  var terms = exTerms(q);
  var out = [], partial = [];
  for (var i = 0; i < list.length; i++) {
    var rec = list[i];
    if (part && rec.b !== part) continue;
    if (eq && rec.e !== eq) continue;
    var score = 0, hit = 0, zHit = false;
    if (raw) {
      var name = exLower(rec.n);
      /* 动作库已经有中文名：中文直接命中中文名，优先于英文关键词翻译 */
      if (rec.z && exLower(rec.z).indexOf(raw) >= 0) { score += 9; zHit = true; }
      if (/[a-z]/.test(raw) && name.indexOf(raw) >= 0) score += 6;
      for (var j = 0; j < terms.length; j++) if (name.indexOf(terms[j]) >= 0) { score += 3; hit++; }
      if (!score) continue;
    } else if (!part && !eq) {
      continue;   /* 没关键词也没筛选：先不铺 1,324 条 */
    }
    /* 中文词组翻成两三个英文词时，先只留「每个词都对得上」的
       （绳索下压 → cable + pushdown），免得把 156 个 cable 动作全铺出来；
       一个都对不上再放宽到「命中任意一个」。中文名直接命中的不参与这条。 */
    if (raw && terms.length > 1 && hit < terms.length && !zHit && !(name.indexOf(raw) >= 0 && /[a-z]/.test(raw))) {
      partial.push({ rec: rec, score: score });
      continue;
    }
    out.push({ rec: rec, score: score });
  }
  if (!out.length && partial.length) out = partial;
  out.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    /* 同分时短的优先：「绳索下压」先给 cable pushdown，
       而不是 cable incline pushdown（多一个修饰词，是另一个部位的动作）。 */
    if (a.rec.n.length !== b.rec.n.length) return a.rec.n.length - b.rec.n.length;
    return a.rec.n.localeCompare(b.rec.n);
  });
  return out.slice(0, limit || 40).map(function (x) { return x.rec; });
}
function exSuggest(name, limit) {
  return exSearch(name, "", "", limit || 3);
}
function gifInfoFor(ex) {
  var id = ex.gifId || EX_GIF[ex.id];
  if (id && LOCAL_GIF_IDS[id]) return { id: id, local: "ex-gifs/" + id + ".gif" };
  if (ex.gifId && ex.gifFile) return { id: ex.gifId, file: ex.gifFile, remote: true };
  if (id) return { id: id, local: "ex-gifs/" + id + ".gif" };
  return null;
}
function exRec(id) {
  var rec = null;
  (window.EX_INDEX || []).some(function (r) { if (r.i === id) { rec = r; return true; } });
  return rec;
}
function applyExGif(eid, id, exObj) {
  var ex = exObj || findEx(eid); if (!ex) return;
  var rec = exRec(id);
  if (!rec) return;
  ex.gifId = rec.i; ex.gifFile = rec.g; ex.gifName = rec.n;
  save("plan");
  exInfoSheet(eid, ex);
}
/* 先看预览，点「使用这个演示」才真的替换。
   backFn 用来退回上一层（动作详情 / 动作库），并保留搜索条件。 */
function openGifPreview(eid, ex, rec, backFn, onConfirm) {
  if (!rec) return;
  var local = LOCAL_GIF_IDS[rec.i] ? "ex-gifs/" + rec.i + ".gif" : "";
  var h = '<div class="gif-preview">' +
    '<div class="ex-demo">' +
      '<div class="ex-demo-tile">' +
        (local
          ? '<img id="exGifImg" src="' + local + '" alt="' + esc(rec.z || rec.n) + ' 演示">'
          : '<div class="ex-demo-loading ld" id="exGifLoading">正在加载演示…</div><img id="exGifImg" alt="' + esc(rec.z || rec.n) + ' 演示" hidden>') +
      '</div>' +
      '<span class="ex-demo-badge">演示预览</span><span class="ex-demo-loop">循环</span>' +
      '<div class="ex-demo-cap"><span>红色 = 本次主要发力肌群</span><span>© Gym visual</span></div></div>' +
    '<div class="card" style="margin-top:12px"><div class="card-pad">' +
      '<div class="gif-preview-name">' + esc(rec.z || rec.n) + '</div>' +
      '<div class="gif-preview-sub">' + esc(rec.n) + " · " +
        (EX_TARGET_ZH[rec.t] || esc(rec.t || "")) + " · " + (EX_EQ_ZH[rec.e] || esc(rec.e || "")) + '</div>' +
      '<div class="ex-tags"><span class="ex-tag on">' + (EX_PART_ZH[rec.b] || "动作") + '</span>' +
        '<span class="ex-tag">确认后替换</span></div>' +
    '</div></div>' +
    '<div class="gif-preview-note">现在只是观看预览；点下面的按钮才会换成这个演示。</div>' +
    '<div class="gif-preview-actions">' +
      '<button class="btn sec" data-gifback="1">返回</button>' +
      '<button class="btn" data-gifconfirm="' + rec.i + '">使用这个演示</button>' +
    '</div></div>';
  openSheet("预览演示", h, null, "关闭");
  sheetOnCancel = function () { backFn(); return "keep"; };
  if (!local) loadRemoteGif(rec.i, rec.g);
  $("#sheetBody").onclick = function (e) {
    if (e.target.closest("[data-gifback]")) { backFn(); return; }
    var c = e.target.closest("[data-gifconfirm]");
    if (c) {
      if (onConfirm) onConfirm(rec);
      else applyExGif(eid, c.getAttribute("data-gifconfirm"), ex);
    }
  };
}
function fetchDatasetGif(file) {
  var api = "https://api.github.com/repos/hasaneyldrm/exercises-dataset/contents/videos/" +
    encodeURIComponent(file) + "?ref=main";
  return fetch(api, { headers: { "Accept": "application/vnd.github+json" } })
    .then(function (r) {
      if (!r.ok) throw new Error("api " + r.status);
      return r.json();
    })
    .then(function (j) {
      if (!j.content) throw new Error("no content");
      var bin = atob(String(j.content).replace(/\s/g, ""));
      var arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: "image/gif" });
    })
    .catch(function () {
      /* API 限流 / 网络不同时，再试 CDN */
      return fetch(EX_CDN + "videos/" + encodeURIComponent(file)).then(function (r) {
        if (!r.ok) throw new Error("cdn " + r.status);
        return r.blob();
      });
    });
}
function loadRemoteGif(id, file) {
  var img = document.getElementById("exGifImg");
  var loading = document.getElementById("exGifLoading");
  if (!img) return;
  function show(b) {
    if (!(b instanceof Blob)) return;
    var u = URL.createObjectURL(b);
    U.urls.push(u);
    img.src = u;
    img.hidden = false;
    if (loading) loading.hidden = true;
  }
  Store.get("gif:" + id).then(function (b) {
    if (b instanceof Blob) { show(b); return; }
    fetchDatasetGif(file).then(function (blob) {
      Store.set("gif:" + id, blob).catch(function () {});
      show(blob);
    }).catch(function () {
      if (loading) loading.textContent = "演示加载失败，先看部位图和步骤";
    });
  }).catch(function () {
    if (loading) loading.textContent = "演示加载失败，先看部位图和步骤";
  });
}
function openExPicker(eid, exObj, saved, onConfirm) {
  var ex = exObj || findEx(eid); if (!ex) return;
  if (!window.EX_INDEX || !window.EX_INDEX.length) {
    toast("动作库索引没加载，检查 exercise-index.js");
    return;
  }
  var st = saved
    ? { q: saved.q || "", part: saved.part || "", eq: saved.eq || "", scroll: saved.scroll || 0 }
    : { q: ex.n || "", part: "", eq: "", scroll: 0 };
  var PARTS = [["", "全部"], ["chest", "胸"], ["back", "背"], ["shoulders", "肩"],
    ["upper arms", "上臂"], ["lower arms", "前臂"], ["upper legs", "腿"],
    ["lower legs", "小腿"], ["waist", "核心"], ["cardio", "有氧"], ["neck", "颈"]];
  var EQS = [["", "全部器械"], ["body weight", "自重"], ["dumbbell", "哑铃"],
    ["barbell", "杠铃"], ["cable", "绳索"], ["leverage machine", "固定器械"],
    ["band", "弹力带"], ["smith machine", "史密斯"], ["kettlebell", "壶铃"],
    ["weighted", "负重"], ["stability ball", "健身球"], ["ez barbell", "EZ 杠"], ["other", "其他"]];
  var h = '<div class="ex-pick">' +
    '<div class="ex-pick-search"><input id="exPickSearch" type="text" autocomplete="off" value="' +
      esc(st.q) + '" placeholder="搜动作：哑铃卧推 / dumbbell press"></div>' +
    '<div class="ex-pick-parts" id="exPickParts">' + PARTS.map(function (p) {
      return '<button class="ex-part' + (p[0] === st.part ? " on" : "") + '" data-pickpart="' + p[0] + '">' + p[1] + "</button>";
    }).join("") + "</div>" +
    '<div class="fld ex-pick-eq"><label for="exPickEq">器械</label><select id="exPickEq">' +
      EQS.map(function (e) { return '<option value="' + e[0] + '"' + (e[0] === st.eq ? " selected" : "") + ">" + e[1] + "</option>"; }).join("") +
    "</select></div>" +
    '<div class="ex-pick-hint" id="exPickHint"></div>' +
    '<div class="ex-pick-list" id="exPickResults"></div>' +
    '<div class="ex-pick-note">只选完全对应的动作。演示 GIF © Gym visual，选中后按需加载并缓存在本机；没有对应演示就用部位图。</div>' +
    "</div>";
  openSheet("选择动作演示", h, null, "关闭");

  function paint() {
    var list = exSearch(st.q, st.part, st.eq, 40);
    var total = exSearch(st.q, st.part, st.eq, 100000).length;
    var hint = document.getElementById("exPickHint");
    if (!st.q && !st.part && !st.eq) hint.textContent = "输入关键词，或先选一个部位";
    else if (!list.length) hint.textContent = "没有匹配：试试更短的英文词，或换一个部位";
    else hint.textContent = "找到 " + total + " 个" + (total > 40 ? "，显示前 40 个，继续输入缩小范围" : "");
    var box = document.getElementById("exPickResults");
    if (!box) return;
    if (!list.length) { box.innerHTML = ""; return; }
    box.innerHTML = list.map(function (r) {
      return '<button class="ex-pick-row" data-pickex="' + r.i + '">' +
        '<span class="ex-pick-tag">' + (EX_PART_ZH[r.b] || "动作") + "</span>" +
        '<span class="ex-pick-main"><b>' + esc(r.z || r.n) + "</b><s>" + esc(r.n) + " · " +
          (EX_TARGET_ZH[r.t] || esc(r.t || "")) + " · " + (EX_EQ_ZH[r.e] || esc(r.e || "")) +
        "</s></span><span class=\"chev\">›</span></button>";
    }).join("");
  }
  paint();

  $("#sheetBody").oninput = function (e) {
    if (e.target.id === "exPickSearch") { st.q = e.target.value; paint(); }
  };
  $("#sheetBody").onchange = function (e) {
    if (e.target.id === "exPickEq") { st.eq = e.target.value; paint(); }
  };
  $("#sheetBody").onclick = function (e) {
    var p = e.target.closest("[data-pickpart]");
    if (p) {
      st.part = p.getAttribute("data-pickpart");
      Array.prototype.forEach.call(document.querySelectorAll("#exPickParts .ex-part"), function (b) {
        b.classList.toggle("on", b === p);
      });
      paint();
      return;
    }
    var row = e.target.closest("[data-pickex]");
    if (!row) return;
    var rec = exRec(row.getAttribute("data-pickex"));
    if (!rec) return;
    var backState = {
      q: st.q, part: st.part, eq: st.eq,
      scroll: $("#sheetBody").scrollTop
    };
    openGifPreview(eid, ex, rec, function () {
      openExPicker(eid, ex, backState, onConfirm);
    }, onConfirm);
  };
  if (st.scroll) setTimeout(function () {
    var sb = $("#sheetBody"); if (sb) sb.scrollTop = st.scroll;
  }, 40);
}

function exInfoSheet(eid, exObj, opts) {
  var ex = exObj || findEx(eid); if (!ex) return;
  var libMode = !!(opts && opts.library);
  var last = lastRecord(eid, ds());
  var best = bestE1RM(eid, ds());
  var h = "";
  h += '<div class="card"><div class="card-pad">';
  h += '<div style="font-size:22px;font-weight:700;letter-spacing:-.5px">' + esc(ex.n) + "</div>";
  if (libMode && opts.rec) {
    var lr = opts.rec;
    h += '<div style="font-size:14px;color:var(--tx2);margin-top:4px">' + esc(ex.mg) + " · " +
      esc(EX_TARGET_ZH[lr.t] || lr.t || "") + " · " + esc(EX_EQ_ZH[lr.e] || lr.e || "") + "</div>";
  } else {
    h += '<div style="font-size:14px;color:var(--tx2);margin-top:4px">' + esc(ex.mg) + " · " + ex.s + "×" + esc(ex.r) + " · 休息 " + ex.rest + " 秒</div>";
    if (ex.c) h += '<div style="font-size:15px;color:var(--tx2);margin-top:12px;line-height:1.5">' + rich(ex.c) + "</div>";
    if (ex.b) h += '<div style="font-size:13px;color:var(--tx2);margin-top:8px">呼吸：' + esc(ex.b) + "</div>";
  }
  h += "</div></div>";

  /* A：动作演示（完全匹配的默认动作 + 自己选的演示） */
  var gifInfo = gifInfoFor(ex);
  var isCustom = !EX_BODY[eid];
  var manualGif = !!ex.gifId;   /* 自己手动选过的演示（默认动作也允许） */
  if (gifInfo) {
    h += '<div class="ex-demo">' +
      '<div class="ex-demo-tile">' +
        (gifInfo.local
          ? '<img id="exGifImg" src="' + gifInfo.local + '" alt="' + esc(ex.n) + ' 演示" loading="lazy">'
          : '<div class="ex-demo-loading ld" id="exGifLoading">正在加载演示…</div><img id="exGifImg" alt="' + esc(ex.n) + ' 演示" hidden>') +
      '</div>' +
      '<span class="ex-demo-badge">3D 动画演示</span><span class="ex-demo-loop">循环</span>' +
      '<div class="ex-demo-cap"><span>红色 = 本次主要发力肌群</span><span>© Gym visual</span></div></div>';
    if (!libMode && (isCustom || manualGif)) {
      h += '<div class="ex-demo-tools"><button data-gifchange="1">更换演示</button><button data-gifremove="1">移除</button></div>';
    }
  } else if (isCustom && !libMode) {
    var sugg = exSuggest(ex.n, 3);
    h += '<div class="sec" style="margin-top:16px"><div class="ex-suggest">' +
      '<div class="ex-suggest-h">给这个动作找个演示</div>' +
      (sugg.length
        ? '<div class="ex-suggest-sub">可能是下面这些，点一下先看演示，确认后替换</div>' + sugg.map(function (r) {
            return '<button class="ex-suggest-row" data-usesug="' + r.i + '">' +
              '<span class="ex-suggest-tag">' + (EX_PART_ZH[r.b] || "动作") + '</span>' +
              '<span class="ex-suggest-main"><b>' + esc(r.z || r.n) + '</b><s>' + esc(r.n) + " · " +
                (EX_TARGET_ZH[r.t] || esc(r.t || "")) + " · " + (EX_EQ_ZH[r.e] || esc(r.e || "")) +
              '</s></span><span class="chev">›</span></button>';
          }).join("")
        : '<div class="ex-suggest-sub">没自动匹配到，可以手动搜索</div>') +
      '<button class="btn sec sm" data-pickopen="' + eid + '" style="margin-top:10px">从动作库选择演示</button>' +
      '<div class="ex-suggest-note">只选完全对应的动作；选中的 GIF 会缓存在本机，不选也能用下面的部位图。</div>' +
      '</div></div>';
  } else if (!libMode) {
    h += '<div class="note" style="margin-top:14px">数据集里没有完全对应的演示；需要的话可以手动选一个，先看预览、确认后才加上。</div>' +
      '<div class="pad" style="margin-top:10px"><button class="btn sec sm" data-pickopen="' + eid + '">添加演示动作</button></div>';
  }

  /* 动作步骤（v97：挪到演示之后、部位图之前 —— 先看怎么做，再看练哪里）。
     默认动作走 EX_STEPS，自己加的动作走 ex.steps（编辑时可填）；都没有时给一句说明，不留空白。 */
  var steps = (ex.steps && ex.steps.length) ? ex.steps : (EX_STEPS[eid] || []);
  if (steps.length) {
    h += '<div class="sec" style="margin-top:16px"><div class="sec-t">动作步骤</div>' +
      '<div class="card steps-card">' +
      steps.map(function (s, i) {
        return '<div class="step"><span class="step-n">' + (i + 1) + '</span><p>' + esc(s) + "</p></div>";
      }).join("") +
      '<div class="steps-foot">照这个顺序做；重量以能保持动作不变形为准。</div></div></div>';
  } else {
    h += '<div class="sec" style="margin-top:16px"><div class="sec-t">动作步骤</div>' +
      '<div class="card"><div class="ex-nosteps">' + (libMode
        ? "这个动作在动作库里还没有分步说明。把它加进训练日后，可以在计划里点「编辑」自己补充。"
        : "这个动作还没有分步说明。编辑这个动作时可以自己补充步骤。") + "</div></div></div>";
  }

  /* B：部位图（所有动作都有） */
  var body = EX_BODY[eid] || BODY_BY_MG[ex.mg] || BODY_BY_MG["核心"];
  h += '<div class="sec" style="margin-top:16px"><div class="sec-t">锻炼部位</div>' +
    '<div class="ex-muscle">' +
      '<div class="ex-body-map">' + bodyMapSVG(body.view, body.primary, body.secondary) + '</div>' +
      '<div class="ex-muscle-info">' +
        '<div class="em-row"><span class="em-dot p"></span><div><small>主练</small><b>' + esc(body.p) + '</b></div></div>' +
        '<div class="em-row"><span class="em-dot s"></span><div><small>协同</small><b>' + esc(body.s) + '</b></div></div>' +
      '</div>' +
    '</div></div>';

  if (EX_REHAB[eid]) {
    h += '<div class="sec" style="margin-top:16px"><div class="ex-rehab">' +
      '<div class="ex-rehab-h"><span class="ex-rehab-badge">功能性 · 康复</span><b>可以改善</b></div><ul>' +
      EX_REHAB[eid].map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + '</ul></div></div>';
  }

  h += '<div class="ex-source">' + (gifInfo ? "动作演示 © Gym visual · 数据集 hasaneyldrm/exercises-dataset；" : "") +
    "部位示意图来自 react-native-body-highlighter（MIT）。</div>";

  /* 历史曲线 */
  var hist = [];
  Object.keys(D.logs).sort().forEach(function (d) {
    var lg = D.logs[d];
    if (!lg.ex || !lg.ex[eid]) return;
    var w = 0, r = 0, n = 0;
    lg.ex[eid].forEach(function (s) {
      var sw = num(s.w), sr = parseInt(s.r, 10);
      if (sw > 0 && sr > 0) { w += sw; r += sr; n++; }
    });
    if (!n) return;
    hist.push({ d: d, w: w / n, e1: Math.max.apply(null, lg.ex[eid].map(function (s) { return num(s.w) * (1 + (parseInt(s.r, 10) || 0) / 30); })) });
  });
  if (hist.length >= 2) {
    var base = parseD(hist[0].d).getTime();
    var baseIdx = parseD(hist[0].d);
    var s1 = hist.map(function (x) { return { x: daysBetween(hist[0].d, x.d), y: x.w }; });
    var s2 = hist.map(function (x) { return { x: daysBetween(hist[0].d, x.d), y: x.e1 }; });
    h += '<div class="sec" style="margin-top:18px"><div class="sec-t">力量趋势</div><div class="chart">';
    h += '<div class="chart-t">平均重量 <span class="v">' + fmt(hist[hist.length - 1].w, 1) + " kg</span></div>";
    h += svgLine([{ vals: s1, color: "var(--blue)", w: 2.4, fill: true }], { h: 150, baseTime: base });
    h += '<div class="lg"><span>共 ' + hist.length + " 次记录</span></div>";
    h += "</div></div>";
  } else if (hist.length === 1) {
    h += '<div class="note" style="margin-top:14px">这个动作才记了 1 次，再练几次就能看到曲线。</div>';
  }

  h += prHistoryHTML(eid);

  var allSets = [];
  Object.keys(D.logs).sort().reverse().forEach(function (d) {
    var lg = D.logs[d];
    if (!lg.ex || !lg.ex[eid]) return;
    var ss = lg.ex[eid].filter(function (s) { return s.w || s.r; });
    if (ss.length) allSets.push({ d: d, ss: ss });
  });
  if (allSets.length) {
    var shown = Math.min(allSets.length, 10);
    h += '<div class="sec" style="margin-top:16px"><div class="sec-t">历史记录</div><div class="card">';
    allSets.slice(0, shown).forEach(function (x, i) {
      h += '<div class="row"' + (i >= 3 ? " hidden data-hist-x" : "") + '><div class="rl"><div class="rt" style="font-size:15px">' + x.d.slice(5).replace("-", "/") + '</div></div>' +
        '<div class="rv" style="font-size:14px">' + x.ss.map(function (s) { return (s.w || "—") + "×" + (s.r || "—"); }).join("　") + "</div></div>";
    });
    if (shown > 3) h += '<button class="ex-hist-more" data-histmore="' + shown + '">展开全部 ' + shown + " 次记录</button>";
    h += "</div></div>";
  }
  openSheet("动作详情", h, null, "关闭");
  /* v97：只读详情没有「完成」，左上角说「关闭」，不说「取消」 */
  var cbx = $("#sheetCancel"); if (cbx) cbx.textContent = "关闭";
  if (gifInfo && gifInfo.remote) loadRemoteGif(gifInfo.id, gifInfo.file);
  $("#sheetBody").onclick = function (e) {
    /* 历史记录默认只露最近 3 次，其余按需展开 / 收起 */
    var hm = e.target.closest("[data-histmore]");
    if (hm) {
      var rows = hm.parentNode.querySelectorAll("[data-hist-x]");
      var opening = rows.length && rows[0].hidden;
      Array.prototype.forEach.call(rows, function (r) { r.hidden = !opening; });
      hm.textContent = opening ? "收起" : "展开全部 " + hm.getAttribute("data-histmore") + " 次记录";
      return;
    }
    if (libMode) return;
    var u = e.target.closest("[data-usesug]");
    if (u) {
      var rec = exRec(u.getAttribute("data-usesug"));
      if (rec) openGifPreview(eid, ex, rec, function () { exInfoSheet(eid, ex); });
      return;
    }
    if (e.target.closest("[data-pickopen]") || e.target.closest("[data-gifchange]")) {
      openExPicker(eid, ex); return;
    }
    if (e.target.closest("[data-gifremove]")) {
      ex.gifId = null; ex.gifFile = null; ex.gifName = null;
      save("plan");
      exInfoSheet(eid, ex);
    }
  };
}

/* ---------- 计划编辑：加 / 改 / 排序 / 删 ----------
   之前这些按钮只在 HTML 里生成了，事件里根本没有对应分支，
   点下去毫无反应 —— 所以「跟贴纸一样」。 */

/* 删除动作不丢历史：动作定义挪进 D.plan.archived，训练记录本来就在
   D.logs 里按动作 id 存着。以后重新加同名动作 / 从档案里恢复，
   还是同一个 id，历史记录直接接上。 */
function archList() {
  if (!D.plan.archived || !(D.plan.archived instanceof Array)) D.plan.archived = [];
  return D.plan.archived;
}
function archiveEx(ex, dayId) {
  var list = archList().filter(function (a) { return a.ex.id !== ex.id; });
  list.unshift({ ex: ex, dayId: dayId, at: Date.now() });
  D.plan.archived = list;
}
function restoreArchived(i) {
  var list = archList(), a = list[i];
  if (!a) return false;
  var day = findDay(a.dayId);
  if (!day) day = findDay(U.planDay);
  if (!day) day = D.plan.days[0];
  if (!day) return false;
  if (!day.ex.some(function (x) { return x.id === a.ex.id; })) day.ex.push(a.ex);
  list.splice(i, 1);
  save("plan");
  toast("已恢复「" + a.ex.n + "」");
  render();
  return true;
}
function archivedSheet() {
  var list = archList();
  var h = "";
  if (!list.length) {
    h = '<div class="note">还没有删除过动作。<br>删除动作时，它和它的训练记录会留在这里，以后可以查看或恢复。</div>';
  } else {
    h = '<div class="sec"><div class="card">' + list.map(function (a, i) {
      var ex = a.ex;
      var dt = new Date(a.at);
      var when = (dt.getMonth() + 1) + "月" + dt.getDate() + "日";
      return '<div class="row ed-row">' +
        '<div class="rl" data-archinfo="' + i + '"><div class="rt" style="font-size:16px">' + esc(ex.n) + "</div>" +
        '<div class="rs">' + esc(ex.mg) + " · " + ex.s + "×" + esc(ex.r) + " · 删除于 " + when + " · 记录保留</div></div>" +
        '<button class="qb gray mini" data-archrestore="' + i + '">恢复</button></div>';
    }).join("") + '</div></div>';
    h += '<div class="note">点动作名字可以看详情、步骤和历史记录；点「恢复」放回原来那一天。' +
      '<br>重新添加同名动作也会自动接上原来的记录。</div>';
  }
  openSheet("已删除的动作", h, null, "关闭");
  $("#sheetBody").onclick = function (e) {
    var info = e.target.closest("[data-archinfo]");
    if (info) {
      var a = archList()[parseInt(info.getAttribute("data-archinfo"), 10)];
      if (a) exInfoSheet(a.ex.id, a.ex);
      return;
    }
    var rb = e.target.closest("[data-archrestore]");
    if (rb) {
      if (restoreArchived(parseInt(rb.getAttribute("data-archrestore"), 10))) closeSheet();
    }
  };
}

function dayEditorSheet(dayId) {
  var day = findDay(dayId); if (!day) return;
  U.delArm = null;   /* 上次上膛没点的，别留到这次 */
  openSheet(day.title, dayEditorHTML(day), null, "关闭");
  sheetRefresh = function () { return dayEditorHTML(day); };
  $("#sheetBody").onclick = function (e) {
    var t = e.target.closest("[data-act]"); if (!t) return;
    var a = t.getAttribute("data-act"), id = t.getAttribute("data-id");
    if (a === "addEx") { exEditorSheet(null, dayId); return; }
    if (a === "openArch") { archivedSheet(); return; }
    if (a === "edEx") { exEditorSheet(id, dayId); return; }
    var i = -1;
    day.ex.forEach(function (x, k) { if (x.id === id) i = k; });
    if (i < 0) return;
    if (a === "mvEx") {
      var j = i + parseInt(t.getAttribute("data-v"), 10);
      if (j < 0 || j >= day.ex.length) return;
      var tmp = day.ex[i]; day.ex[i] = day.ex[j]; day.ex[j] = tmp;
      save("plan"); refreshSheet(); render();
    } else if (a === "rmEx") {
      /* 不用 confirm()：加到主屏幕后 iOS 可能把 confirm 吞掉，
         那删除就永远点不动了。改成「再点一次确认」。 */
      if (U.delArm !== id) {
        U.delArm = id; refreshSheet();
        setTimeout(function () { if (U.delArm === id) { U.delArm = null; refreshSheet(); } }, 3000);
        return;
      }
      U.delArm = null;
      var removed = null;
      day.ex.forEach(function (x) { if (x.id === id) removed = x; });
      day.ex = day.ex.filter(function (x) { return x.id !== id; });
      if (removed) archiveEx(removed, dayId);
      save("plan"); refreshSheet(); render();
      toast("已删除 · 记录留在「已删除的动作」里");
    }
  };
}
function dayEditorHTML(day) {
  var h = '<div class="sec"><div class="sec-t">动作（' + day.ex.length + "）</div><div class=\"card\">";
  if (!day.ex.length) h += '<div class="row"><div class="rl"><div class="rs">这一天还没有动作</div></div></div>';
  day.ex.forEach(function (ex, i) {
    var arm = U.delArm === ex.id;
    h += '<div class="row ed-row">';
    h += '<div class="rl" data-act="edEx" data-id="' + ex.id + '">' +
      '<div class="rt" style="font-size:16px">' + esc(ex.n) + "</div>" +
      '<div class="rs"><span class="mg-chip sm ' + mgKey(ex.mg) + '">' + esc(ex.mg) + "</span> " +
        ex.s + "×" + esc(ex.r) + " · 休息 " + ex.rest + " 秒</div></div>";
    h += '<button class="qb gray mini" data-act="mvEx" data-id="' + ex.id + '" data-v="-1"' + (i === 0 ? " disabled" : "") + ">↑</button>";
    h += '<button class="qb gray mini" data-act="mvEx" data-id="' + ex.id + '" data-v="1"' + (i === day.ex.length - 1 ? " disabled" : "") + ">↓</button>";
    h += '<button class="qb mini ' + (arm ? "danger" : "gray") + '" data-act="rmEx" data-id="' + ex.id + '">' + (arm ? "确认" : "✕") + "</button>";
    h += "</div>";
  });
  h += "</div></div>";
  h += '<div class="pad" style="margin-top:14px"><button class="btn sec sm" data-act="addEx">+ 添加动作</button></div>';
  if (archList().length) {
    h += '<div class="sec" style="margin-top:14px"><div class="card">' +
      '<div class="row" data-act="openArch"><div class="rl"><div class="rt">已删除的动作</div>' +
      '<div class="rs">' + archList().length + ' 个 · 训练记录都还在，可以查看或恢复</div></div><span class="chev">›</span></div></div></div>';
  }
  h += '<div class="note">点动作名字可以改名称、部位、组数、次数、休息和要点。删除的动作会进「已删除的动作」，记录不丢。</div>';
  return h;
}

function exEditorSheet(eid, dayId) {
  var ex = eid ? findEx(eid) : null;
  var isNew = !ex;
  if (isNew) ex = EX("e" + Date.now().toString(36) + Math.floor(Math.random() * 1e3).toString(36), "", "胸", 3, "8–12", "", "", 90);
  var h = "";
  h += '<div class="card">';
  h += '<div class="fld"><label>名称</label><input type="text" id="edName" value="' + esc(ex.n) + '" placeholder="比如：绳索卷腹"></div>';
  h += '<div class="fld"><label>部位</label><select id="edMg">' + MUSCLES.map(function (m) { return '<option' + (m === ex.mg ? " selected" : "") + ">" + m + "</option>"; }).join("") + "</select></div>";
  h += '<div class="fld"><label>组数</label><input class="num" type="number" id="edSets" value="' + ex.s + '" min="1" max="12"></div>';
  h += '<div class="fld"><label>目标次数</label><input type="text" id="edReps" value="' + esc(ex.r) + '" placeholder="6–8 / 12 / 10/侧"></div>';
  h += '<div class="fld"><label>组间休息（秒）</label><input class="num" type="number" id="edRest" value="' + ex.rest + '" step="15"></div>';
  h += "</div>";
  var curSteps = (ex.steps && ex.steps.length) ? ex.steps : (EX_STEPS[ex.id] || []);
  h += '<div class="sec" style="margin-top:16px"><div class="sec-t">动作步骤（每行一步）</div><div class="card">' +
    '<div style="padding:12px var(--gap)"><textarea id="edSteps" placeholder="比如：&#10;坐下，双脚踩实&#10;呼气把把手拉到腹部" style="width:100%;border:none;background:transparent;font-size:16px;line-height:1.6;min-height:110px;resize:none;outline:none">' +
    esc(curSteps.join("\n")) + "</textarea></div></div>" +
    '<div class="note">详情页会按 1、2、3 排出来；留空就不显示步骤。换行分隔，一行一步。</div></div>';
  h += '<div class="sec" style="margin-top:16px"><div class="sec-t">动作要点</div><div class="card">' +
    '<div style="padding:12px var(--gap)"><textarea id="edCue" style="width:100%;border:none;background:transparent;font-size:16px;line-height:1.5;min-height:70px;resize:none;outline:none">' + esc(ex.c || "") + "</textarea></div></div>" +
    '<div class="note">用「 · 」隔开的每一段，在训练页会显示成一行整齐的小标签。<br>用 &lt;b&gt;加粗&lt;/b&gt; 标重点。</div></div>';
  openSheet(isNew ? "添加动作" : "编辑动作", h, function () {
    var nm = $("#edName").value.trim();
    if (!nm) { toast("动作名字不能空着"); return "keep"; }
    ex.n = nm;
    ex.mg = $("#edMg").value;
    ex.s = clamp(parseInt($("#edSets").value, 10) || 3, 1, 12);
    ex.r = $("#edReps").value.trim() || "8–12";
    ex.rest = clamp(parseInt($("#edRest").value, 10) || 90, 0, 600);
    ex.c = $("#edCue").value.trim();
    var stepsRaw = $("#edSteps").value.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (stepsRaw.length) ex.steps = stepsRaw; else delete ex.steps;

    var relinked = false;
    if (isNew) {
      var d = findDay(dayId);
      /* 同名同部位的老动作如果删过，直接沿用它的 id —— 训练记录不会断 */
      var old = archList().filter(function (a) { return a.ex.n === ex.n && a.ex.mg === ex.mg; })[0];
      if (old) {
        var keep = old.ex;
        keep.n = ex.n; keep.mg = ex.mg; keep.s = ex.s; keep.r = ex.r;
        keep.rest = ex.rest; keep.c = ex.c;
        if (ex.steps) keep.steps = ex.steps;
        D.plan.archived = archList().filter(function (a) { return a !== old; });
        ex = keep;
        relinked = true;
      }
      if (d) d.ex.push(ex);
    }
    save("plan");
    if (dayId) {   /* 从某一天的编辑里进来的，存完回到那一天 */
      toast(relinked ? "已恢复「" + ex.n + "」和原来的记录" : (isNew ? "已添加「" + ex.n + "」" : "已保存"));
      dayEditorSheet(dayId);
      return "keep";
    }
    toast(relinked ? "已恢复「" + ex.n + "」和原来的记录" : (isNew ? "已添加「" + ex.n + "」" : "已保存"));
  }, isNew ? "添加" : "保存");
  if (isNew) setTimeout(function () { var e = $("#edName"); if (e) e.focus(); }, 350);
}

function warmEditorSheet() {
  if (!U.warmKey) U.warmKey = "common";
  openSheet("编辑热身", warmEditorHTML(), null, "关闭");
  sheetRefresh = function () { return warmEditorHTML(); };
  $("#sheetBody").onclick = function (e) {
    var t = e.target.closest("[data-act]"); if (!t) return;
    var a = t.getAttribute("data-act");
    if (a === "warmTab") { U.warmKey = t.getAttribute("data-k"); refreshSheet(); return; }
    if (a === "addWarm") { warmItemSheet(-1); return; }
    var i = parseInt(t.getAttribute("data-i"), 10);
    if (a === "edWarm") { warmItemSheet(i); return; }
    if (a === "rmWarm") { warmEnsure(U.warmKey).splice(i, 1); save("plan"); refreshSheet(); toast("已删除"); }
  };
}
function warmEditorHTML() {
  var h = '<div class="seg" style="margin-bottom:12px">' + WARM_GROUPS.map(function (g) {
    return '<button data-act="warmTab" data-k="' + g[0] + '" class="' + (U.warmKey === g[0] ? "on" : "") + '">' + esc(g[2]) + "</button>";
  }).join("") + "</div>";
  var arr = warmArr(U.warmKey);
  h += '<div class="card">';
  if (!arr.length) h += '<div class="row"><div class="rl"><div class="rs">这一组还没有热身项</div></div></div>';
  arr.forEach(function (w, i) {
    var p = w.split("|");
    h += '<div class="row">' +
      '<div class="rl" data-act="edWarm" data-i="' + i + '"><div class="rt" style="font-size:16px">' + esc(p[0]) + "</div>" +
      (p[1] ? '<div class="rs">' + esc(p[1]) + "</div>" : "") + "</div>" +
      '<button class="qb gray mini" data-warm="' + esc(p[0]) + '">步骤</button>' +
      '<button class="qb gray mini" data-act="rmWarm" data-i="' + i + '">✕</button></div>';
  });
  h += "</div>";
  h += '<div class="pad" style="margin-top:14px"><button class="btn sec sm" data-act="addWarm">+ 添加热身项</button></div>';
  h += '<div class="note">点名字可以改说明；点「步骤」看详细动作。上面切换「每次 / 胸 / 背 / 肩 / 腿 / 递增 / 训练后」，就是训练页里那几组。</div>';
  return h;
}
function warmItemSheet(i) {
  var isNew = i < 0;
  var arr = warmEnsure(U.warmKey);
  var p = (isNew ? "" : arr[i] || "").split("|");
  var h = '<div class="card">' +
    '<div class="fld"><label>名称</label><input type="text" id="wmN" value="' + esc(p[0] || "") + '" placeholder="比如：靠墙天使"></div>' +
    '<div class="fld"><label>说明</label><input type="text" id="wmS" value="' + esc(p[1] || "") + '" placeholder="比如：2 × 10"></div>' +
    "</div>";
  openSheet(isNew ? "添加热身项" : "编辑热身项", h, function () {
    var nm = $("#wmN").value.trim();
    if (!nm) { toast("名字不能空着"); return "keep"; }
    var line = nm + "|" + $("#wmS").value.trim();
    var a2 = warmEnsure(U.warmKey);
    if (isNew) a2.push(line); else a2[i] = line;
    save("plan");
    toast("已保存");
    warmEditorSheet();
    return "keep";
  }, isNew ? "添加" : "保存");
  setTimeout(function () { var e = $("#wmN"); if (e) e.focus(); }, 350);
}

function weightSheet() {
  var t = ds();
  var cur = D.weight[t];
  var h = "";
  var d = parseD(t);
  h += '<div class="wt-card">' +
    '<div class="wt-date">今天 · ' + (d.getMonth() + 1) + "月" + d.getDate() + '日</div>' +
    '<div class="wt-row">' +
      '<button class="wt-step" data-act="wStep" data-v="-0.1" aria-label="减 0.1">−</button>' +
      '<div class="wt-val" data-act="wEdit">' +
        '<input id="wIn" class="wt-input" type="text" inputmode="decimal" autocomplete="off" placeholder="70.0" value="' +
          (cur == null ? "" : cur) + '"><span class="wt-unit">kg</span>' +
      '</div>' +
      '<button class="wt-step" data-act="wStep" data-v="0.1" aria-label="加 0.1">+</button>' +
    '</div>' +
    '</div>';
  h += '<div class="wt-hint">建议固定在早上、空腹、上完厕所后称。单日波动很正常。</div>';
  h += '<button class="wt-save" data-act="wSave">保存</button>';

  /* onDone 传 null：顶部不再有「完成」，保存走下面那条整宽按钮 */
  openSheet("记录体重", h, null, "关闭");
  /* 顶栏只留右边一个圆形 ✕，跟参考图一致 */
  var cancelBtn = $("#sheetCancel");
  if (cancelBtn) cancelBtn.style.visibility = "hidden";
  var doneBtn = $("#sheetDone");
  if (doneBtn) {
    doneBtn.style.visibility = "visible";
    doneBtn.textContent = "✕";
    doneBtn.classList.add("sheet-x");
  }
  /* ✕ 走跟右上角「完成」同一个口子 */
  sheetOnDone = function () { closeSheet(); return "keep"; };

  function saveNow() {
    var v = parseFloat($("#wIn").value);
    if (isNaN(v) || v <= 20 || v >= 300) { toast("填一个 20–300 之间的数字"); return; }
    v = Math.round(v * 10) / 10;
    syncBodyWeightEverywhere(v);
    toast("已记录 " + fmt(v, 1) + " kg");
    closeSheet();
  }

  $("#sheetBody").onclick = function (e) {
    var sv = e.target.closest("[data-act=wSave]");
    if (sv) { saveNow(); return; }
    var ed = e.target.closest("[data-act=wEdit]");
    if (ed) {
      var inp0 = $("#wIn");
      if (inp0) {
        inp0.focus();
        try { var n0 = (inp0.value || "").length; inp0.setSelectionRange(n0, n0); } catch (err) {}
      }
      return;
    }
    var b = e.target.closest("[data-act=wStep]");
    if (!b) return;
    var inp = $("#wIn"); if (!inp) return;
    var base = parseFloat(inp.value);
    if (isNaN(base)) base = cur == null ? (D.settings.bodyWeight || 70) : cur;
    var v = Math.max(20, Math.min(300, Math.round((base + parseFloat(b.getAttribute("data-v"))) * 10) / 10));
    inp.value = fmt(v, 1);
    vibrate(12);
  };

  setTimeout(function () {
    var e = $("#wIn");
    if (!e) return;
    e.focus();
    /* 光标放末尾，别整段选中 —— 选中会盖一层灰底，看着像坏掉了 */
    try { var n = (e.value || "").length; e.setSelectionRange(n, n); } catch (err) {}
  }, 350);
}

/* 营养数值：默认「加这一顿」——你只输这次吃的量，App 自己跟原来的相加。
   另给一个「改成总数」的口子，专门用来改绝对值（记错了、想清零）。
   历史日期（最近 7 天点进来）走同一套，只是「原来」取那一天的值。 */
function nutriSheet(date, focus) {
  var mode = "add";                    /* add = 累加本次；set = 直接改成总数 */
  var dl = date.slice(5).replace("-", "/");

  /* 蛋白用小哑铃（比蛋形好认，也不会被看成数字 0） */
  var EGG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 9.5v5M7 7v10M17 7v10M20 9.5v5M7 12h10"/></svg>';
  var FIRE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';

  function cur() { return D.nutri[date] || { p: 0, k: 0 }; }
  function previewLine(p0, k0, dP, dK) {
    if (mode !== "add") return "";
    var h = '<div class="np-row"><span>原来</span><b>' + Math.round(p0) + " g · " + Math.round(k0) + " kcal</b></div>";
    if (dP || dK) {
      h += '<div class="np-row"><span>这次</span><b>+' + Math.round(dP) + " g · +" + Math.round(dK) + " kcal</b></div>";
    }
    h += '<div class="np-row sum"><span>合计</span><b>' + Math.round(p0 + dP) + " g · " + Math.round(k0 + dK) + " kcal</b></div>";
    return h;
  }
  function numCard(f, label, sub, unit, id, value, imode) {
    return '<div class="num-card"><div class="num-row">' +
      '<span class="num-ic' + (f === "k" ? " kcal" : "") + '">' + (f === "p" ? EGG : FIRE) + "</span>" +
      '<span class="num-lb"><b>' + label + "</b><s>" + sub + "</s></span>" +
      '<input class="num-inp" id="' + id + '" type="text" inputmode="' + imode + '" placeholder="0" value="' + value + '" autocomplete="off">' +
      '<span class="num-unit">' + unit + "</span></div></div>";
  }
  function html() {
    var v = cur(), p0 = num(v.p), k0 = num(v.k), h = "";
    h += '<div class="seg" style="margin:0 0 14px">' +
      '<button data-nm="add" class="' + (mode === "add" ? "on" : "") + '">加这一顿</button>' +
      '<button data-nm="set" class="' + (mode === "set" ? "on" : "") + '">改成总数</button></div>';
    if (mode === "add") {
      h += numCard("p", "蛋白", "这次吃了多少克", "g", "nP", "", "decimal");
      h += numCard("k", "热量", "这顿大概多少千卡", "kcal", "nK", "", "numeric");
      h += '<div class="num-prev" id="nPrev">' + previewLine(p0, k0, 0, 0) + "</div>";
    } else {
      h += numCard("p", "蛋白总数", "直接覆盖今天的数", "g", "nP", String(Math.round(p0)), "decimal");
      h += numCard("k", "热量总数", "直接覆盖今天的数", "kcal", "nK", String(Math.round(k0)), "numeric");
      h += '<div class="num-prev" id="nPrev"><div class="np-row"><span>改成 ' + dl + ' 的总数</span>' +
        "<b>" + Math.round(p0) + " g · " + Math.round(k0) + " kcal</b></div></div>";
    }
    h += '<div class="note" style="padding-top:12px">' + date.slice(5).replace("-", "月") + "日 · 记错了可以在「最近 7 天」里点回来改</div>";
    return h;
  }

  openSheet("输入数值 · " + dl, html(), function () {
    /* 保留 mode，否则每手动改一次数值，当天的训练/休息标记就被抹掉了 */
    var o = D.nutri[date] || {};
    var p0 = num(o.p), k0 = num(o.k);
    var ip = num($("#nP").value), ik = num($("#nK").value);
    if (mode === "add") { o.p = p0 + ip; o.k = k0 + ik; }
    else { o.p = ip; o.k = ik; }
    D.nutri[date] = o;
    save("nutri");
    toast(mode === "add" ? "已加上 · 今天 " + Math.round(o.k) + " kcal" : "已改成 " + Math.round(o.k) + " kcal");
  }, "保存");

  sheetRefresh = function () { return html(); };
  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("[data-nm]"); if (!b) return;
    mode = b.getAttribute("data-nm");
    refreshSheet();
    var el = $("#nP"); if (el) el.focus();
  };
  /* 实时预览：只改 #nPrev 那一行字，不重绘整块 —— 否则输入框会丢焦点 */
  $("#sheetBody").oninput = function (e) {
    if (mode !== "add") return;
    var el = e.target;
    if (!el || (el.id !== "nP" && el.id !== "nK")) return;
    var pv = $("#nPrev"); if (!pv) return;
    var o = D.nutri[date] || {};
    pv.innerHTML = previewLine(num(o.p), num(o.k), num($("#nP").value), num($("#nK").value));
  };
  setTimeout(function () { var el = $("#" + (focus === "k" ? "nK" : "nP")); if (el) el.focus(); }, 350);
}
function addNutri(f, v) {
  var t = ds();
  var o = D.nutri[t] || { p: 0, k: 0 };
  /* 先把 p 和 k 补齐再累加：老数据可能只有 mode，
     只补被点的那个字段的话，另一个仍是 undefined。 */
  o.p = num(o.p); o.k = num(o.k);
  o[f] = o[f] + v;
  D.nutri[t] = o; save("nutri"); render();
  toast("+" + v + (f === "p" ? "g 蛋白" : " kcal"));
}

/* ============================================================
   11b. 记一顿 —— 点选常吃，自动算热量
   ------------------------------------------------------------
   点几样常吃的菜 → 每样按「一份」算好的 kcal / 蛋白加起来 →
   一次累加进当天汇总。吃半份按 −，吃两碗按 ＋。

   （以前的「拍照让 AI 认这是哪道菜」已经去掉了：公开模型认不出中餐，
     而且要多下 17.7MB。清单点选本身就够快。）

   不变量：D.nutri[date] 永远是当天汇总的唯一真相。D.meals 只是流水，
   绝不拿它反推 nutri。
   ============================================================ */

/* ---------- 常吃清单 ---------- */
function foodFind(id) {
  var f = null;
  D.foods.forEach(function (x) { if (x.id === id) f = x; });
  return f;
}
/* 是不是「你自己加的」。预置清单里的 id 都是固定的（rice、egg…），
   新加的食物 id 是 f+时间戳；老数据没有 mine 字段也能认出来。 */
function foodIsMine(f) {
  if (f.mine) return true;
  for (var i = 0; i < DEFAULT_FOODS.length; i++) if (DEFAULT_FOODS[i].id === f.id) return false;
  return true;
}
/* 常吃只列自己添加的 —— 预置的 46 样仍然在下面的「全部食物」里可选 */
function foodsMine() {
  return D.foods.filter(foodIsMine).sort(function (a, b) { return (b.last || 0) - (a.last || 0); });
}
function foodsByCat(cat) {
  return D.foods.filter(function (f) { return f.cat === cat; });
}

/* ---------- 草稿（不持久化，来回切层不丢已选） ---------- */
function mealSlotNow() {
  var hh = new Date().getHours();
  return hh < 10 ? "早" : hh < 15 ? "午" : hh < 21 ? "晚" : "加";
}
function mealDraft(date) {
  if (U.mealDraft && U.mealDraft.date === date) return U.mealDraft;
  U.mealDraft = { date: date, meal: mealSlotNow(), items: [] };
  return U.mealDraft;
}
function mealTotal(dr) {
  var k = 0, p = 0;
  dr.items.forEach(function (it) { k += num(it.k) * it.qty; p += num(it.p) * it.qty; });
  return { k: Math.round(k), p: Math.round(p) };
}
function mealHas(dr, fid) {
  return dr.items.some(function (it) { return it.fid === fid; });
}
function fmtQty(q) { return q === 0.5 ? "½" : q === 1.5 ? "1½" : q === 2.5 ? "2½" : String(q); }
/* v98：份量 + 单位。带数字的单位（如「10个」的饺子）一份就说「10个」，
   多份才写「2 × 10个」；普通单位照旧「1 碗 / ½ 碗」。不再出现「1 10个」「1 × 10个」 */
function fmtQtyUnit(q, unit) {
  var u = String(unit == null ? "" : unit);
  if (/^[0-9]/.test(u)) return q === 1 ? u : fmtQty(q) + " × " + u;
  return fmtQty(q) + " " + u;
}
function mealNames(m) {
  var ns = m.foods.map(function (x) { return x.n; });
  return ns.length > 4 ? ns.slice(0, 4).join("、") + " 等 " + ns.length + " 样" : ns.join("、");
}

/* v103：全局空状态图标（自绘线性 SVG，统一 1.7 描边；不再用 emoji） */
var EMPTY_IC = {
  gym: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 7v10M17.5 7v10M4 9.5v5M20 9.5v5M6.5 12h11"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 19.5h15"/><path d="M8 16.5v-4.5M12 16.5v-9M16 16.5v-6"/></svg>',
  ruler: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="8" rx="2"/><path d="M7.2 8v3M11 8v4M14.8 8v3M18.4 8v3"/></svg>',
  scale: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5.5" width="16" height="13.5" rx="3.2"/><path d="M8.3 10.3a4.5 4.5 0 0 1 7.4 0"/><path d="M12 11.2l1.7-2.2"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.6A2.6 2.6 0 0 1 6.6 6h1.5l1.2-1.8h5.4L15.9 6h1.5A2.6 2.6 0 0 1 20 8.6v7.8A2.6 2.6 0 0 1 17.4 19H6.6A2.6 2.6 0 0 1 4 16.4V8.6z"/><circle cx="12" cy="12.5" r="3.2"/></svg>',
  plan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="4.5" width="14" height="16" rx="3"/><path d="M9.5 4.5V3.6h5v.9"/><path d="M9 10.5h6M9 14.5h4"/></svg>'
};

/* ---------- 那一顿的弹层（三段式：头尾固定，只有列表滚） ---------- */
var MEAL_SVG = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>',
  doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="3" width="15" height="18" rx="3"/><path d="M8.5 8h7M8.5 12h7M8.5 16h3"/></svg>',
  empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4M9 11h4"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};

function mealDateTxt(d) {
  var dt = parseD(d);
  return (dt.getMonth() + 1) + "月" + dt.getDate() + "日 · 周" + "日一二三四五六".charAt(dt.getDay());
}

function mealSubInnerHTML(dr) {
  var n = D.nutri[dr.date] || { p: 0, k: 0 };
  var left = Math.round(kcalTargetFor(dr.date) - num(n.k) - mealTotal(dr).k);
  var over = left < 0;
  return '<span class="d">' + mealDateTxt(dr.date) + "</span>" +
    '<span class="l"><em>' + (over ? "超出" : "还能") + '</em><i class="' + (over ? "over" : "") + '">' +
    Math.abs(left).toLocaleString("en-US") + "</i> kcal</span>";
}

function mealHeadHTML(dr) {
  return '<header class="meal-hd"><div class="meal-hd-row">' +
    '<button class="meal-hd-btn" data-meal-close="1">取消</button>' +
    '<div class="meal-title"><b>记一顿</b><div class="meal-sub" id="mealSub">' + mealSubInnerHTML(dr) + "</div></div>" +
    '<button class="meal-hd-btn r" data-meal-manual="1">直接填</button>' +
    "</div></header>";
}

function mealSegHTML(dr) {
  return '<div class="meal-seg" id="mealSeg">' + ["早", "午", "晚", "加"].map(function (s) {
    return '<button data-meal-ms="' + s + '" class="' + (dr.meal === s ? "on" : "") + '">' + s + "餐</button>";
  }).join("") + "</div>";
}

function mealSearchHTML() {
  var q = U.foodQ || "";
  return '<div class="meal-search">' + MEAL_SVG.search +
    '<input id="mealSearch" type="text" autocomplete="off" enterkeyhint="search" aria-label="搜索食物" placeholder="搜食物：鸡胸肉 / 米饭" value="' + esc(q) + '">' +
    '<button class="meal-clr" id="mealClr" data-meal-clr="1" aria-label="清空搜索"' + (q ? "" : " hidden") + '><span>✕</span></button></div>';
}

function mealCatsHTML() {
  var cat = U.foodCat || "all";
  var h = '<button class="meal-cat' + (cat === "all" ? " on" : "") + '" data-meal-cat="all">全部</button>';
  FOOD_CATS.forEach(function (c) {
    if (!foodsByCat(c[0]).length) return;
    h += '<button class="meal-cat' + (c[0] === cat ? " on" : "") + '" data-meal-cat="' + c[0] + '">' + c[1] + "</button>";
  });
  return h;
}

function mealRowHTML(f, dr) {
  var q = 0;
  dr.items.forEach(function (it) { if (it.fid === f.id) q = it.qty; });
  var numUnit = /^[0-9]/.test(String(f.u));
  var unit = esc(f.u);
  var sub = q
    ? esc(fmtQtyUnit(q, f.u)) + " · " + Math.round(num(f.k) * q) + " kcal · " + Math.round(num(f.p) * q) + " g 蛋白"
    : (numUnit ? unit : "1 " + unit) + " · " + Math.round(num(f.k)) + " kcal · " + Math.round(num(f.p)) + " g 蛋白";
  var right = q
    ? '<div class="meal-qty"><button data-meal-dec="' + f.id + '" aria-label="减半份">−</button><b>' + fmtQty(q) + "</b>" +
      '<button data-meal-inc="' + f.id + '" aria-label="加半份"' + (q >= 3 ? " disabled" : "") + ">＋</button></div>"
    : '<button class="meal-add" data-meal-add="' + f.id + '" aria-label="加入' + esc(f.n) + '">' + MEAL_SVG.plus + "</button>";
  return '<div class="meal-row" data-meal-row="' + f.id + '"><div class="meal-row-l">' +
    '<div class="meal-fn">' + esc(f.n) + '</div><div class="meal-fs">' + sub + "</div></div>" + right + "</div>";
}

function mealListHTML(dr) {
  var q = (U.foodQ || "").trim();
  var ql = q.toLowerCase();
  var cat = U.foodCat || "all";
  if (cat !== "all" && !foodsByCat(cat).length) { cat = "all"; U.foodCat = cat; }
  var h = "";

  if (!q) {
    var mine = foodsMine().slice(0, 6);
    if (mine.length) {
      h += '<div class="meal-recent"><span>常吃</span>' + mine.map(function (f) {
        return '<button class="meal-rc" data-longpress="food" data-fid="' + f.id + '" data-meal-add="' + f.id + '">' + esc(f.n) + "</button>";
      }).join('<i class="meal-rc-d">·</i>') + "</div>";
    }
  }

  if (ql) {
    var hits = D.foods.filter(function (f) {
      return String(f.n || "").toLowerCase().indexOf(ql) >= 0;
    });
    if (hits.length) {
      h += '<div class="meal-cat-h">搜索结果<s>' + hits.length + ' 样</s></div><div class="meal-group">' +
        hits.map(function (f) { return mealRowHTML(f, dr); }).join("") + "</div>";
    } else {
      h += '<div class="meal-empty"><div class="ic">' + MEAL_SVG.empty + "</div>" +
        '<div class="t">没找到「' + esc(q) + '」</div>' +
        '<div class="s">自己加一份，填一次热量，<br>以后就在「常吃」里。</div>' +
        '<button class="b" data-meal-new="' + esc(q) + '">＋ 新增「' + esc(q) + '」</button></div>';
    }
  } else if (cat === "all") {
    FOOD_CATS.forEach(function (c) {
      var arr = foodsByCat(c[0]);
      if (!arr.length) return;
      h += '<div class="meal-cat-h">' + c[1] + "<s>" + arr.length + ' 样</s></div><div class="meal-group">' +
        arr.map(function (f) { return mealRowHTML(f, dr); }).join("") + "</div>";
    });
  } else {
    h += '<div class="meal-group">' + foodsByCat(cat).map(function (f) { return mealRowHTML(f, dr); }).join("") + "</div>";
  }

  h += '<div class="meal-tail">' +
    '<button class="meal-tail-b" data-meal-new="">' + MEAL_SVG.plus + '新增自定义食物<span class="chev">›</span></button>' +
    '<button class="meal-tail-b" data-meal-manual="1">' + MEAL_SVG.doc + '直接填今天的蛋白和热量<span class="chev">›</span></button></div>';
  return h;
}

function mealDockInnerHTML(dr) {
  var n = dr.items.length, tot = mealTotal(dr);
  var sum = n
    ? '<div class="l1">' + n + " 样 <em>" + tot.k + ' kcal</em></div><div class="l2">蛋白 ' + tot.p + " g · 查看明细 " +
      '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg></div>'
    : '<div class="l1" style="color:var(--tx2);font-weight:600;font-size:13.5px">还没选食物</div><div class="l2">点右边的 ＋ 加入这一顿</div>';
  return '<button class="meal-sum" id="mealSum" data-meal-cart="open"' + (n ? "" : " disabled") + ">" + sum + "</button>" +
    '<button class="meal-commit" id="mealCommitBtn" data-meal-commit="1"' + (n ? "" : " disabled") + ">记下" + dr.meal + "餐</button>";
}

function mealCartRowsHTML(dr) {
  if (!dr.items.length) return '<div class="meal-empty" style="padding:30px 10px 40px"><div class="s">这一顿还是空的</div></div>';
  return dr.items.map(function (it) {
    return '<div class="meal-cart-row"><div class="meal-row-l">' +
      '<div class="meal-fn">' + esc(it.n) + '</div><div class="meal-fs">' + esc(fmtQtyUnit(it.qty, it.u)) + " · " +
      Math.round(num(it.k) * it.qty) + " kcal · " + Math.round(num(it.p) * it.qty) + ' g 蛋白</div></div>' +
      '<div class="meal-qty"><button data-meal-dec="' + it.fid + '" aria-label="减半份">−</button><b>' + fmtQty(it.qty) + "</b>" +
      '<button data-meal-inc="' + it.fid + '" aria-label="加半份"' + (it.qty >= 3 ? " disabled" : "") + ">＋</button></div>" +
      '<button class="meal-rm" data-meal-rm="' + it.fid + '" aria-label="移除">' + MEAL_SVG.x + "</button></div>";
  }).join("");
}

function mealCartInnerHTML(dr) {
  var tot = mealTotal(dr);
  return '<div class="scrim" data-meal-cart="close"></div><div class="meal-cart">' +
    '<div class="meal-cart-grip"></div>' +
    '<div class="meal-cart-hd"><b>这一顿<s id="mcN">' + dr.items.length + ' 样</s></b><button data-meal-clear="1">清空</button></div>' +
    '<div class="meal-cart-body" id="mcBody">' + mealCartRowsHTML(dr) + "</div>" +
    '<div class="meal-cart-ft"><div class="l"><b id="mcK">' + tot.k + ' kcal</b><span id="mcP">蛋白 ' + tot.p + " g</span></div>" +
    '<button class="done" data-meal-cart="done">完成</button></div></div>';
}

function mealSheetHTML(dr) {
  return mealHeadHTML(dr) + mealSegHTML(dr) + mealSearchHTML() +
    '<div class="meal-cats" id="mealCats">' + mealCatsHTML() + "</div>" +
    '<div class="meal-list" id="mealList">' + mealListHTML(dr) + "</div>" +
    '<div class="meal-dock" id="mealDock">' + mealDockInnerHTML(dr) + "</div>" +
    '<div class="meal-panel" id="mealCart">' + mealCartInnerHTML(dr) + "</div>";
}

function mealPaintCart(dr) {
  var body = $("#mcBody");
  if (!body) return;
  body.innerHTML = mealCartRowsHTML(dr);
  var n = $("#mcN"), k = $("#mcK"), p = $("#mcP"), tot = mealTotal(dr);
  if (n) n.textContent = dr.items.length + " 样";
  if (k) k.textContent = tot.k + " kcal";
  if (p) p.textContent = "蛋白 " + tot.p + " g";
}

/* ---------- 那一顿的弹层 ---------- */
var mealClearArm = false, mealClearArmT = null;
function mealSheet(date, keepUi) {
  var dr = mealDraft(date);
  if (!keepUi) { U.foodQ = ""; U.foodCat = "all"; }   /* 每次打开，搜索框是空的 */
  mealClearArm = false; clearTimeout(mealClearArmT);

  openSheet("", mealSheetHTML(dr), null, null, { full: true });

  function repaint(keepTop) {
    var list = $("#mealList"), y = keepTop && list ? list.scrollTop : 0;
    if (list) { list.innerHTML = mealListHTML(dr); list.scrollTop = keepTop ? y : 0; }
    var dock = $("#mealDock");
    if (dock) dock.innerHTML = mealDockInnerHTML(dr);
    var sub = $("#mealSub");
    if (sub) sub.innerHTML = mealSubInnerHTML(dr);
    mealPaintCart(dr);
  }

  function addItem(fid) {
    var it = null;
    dr.items.forEach(function (x) { if (x.fid === fid) it = x; });
    if (it) {
      if (it.qty >= 3) return;
      it.qty = Math.min(3, Math.round((it.qty + 0.5) * 2) / 2);
    } else {
      var f = foodFind(fid);
      if (!f) return;
      dr.items.push({ fid: f.id, n: f.n, u: f.u, k: num(f.k), p: num(f.p), qty: 1 });
    }
    repaint(true);
    var row = $('[data-meal-row="' + fid + '"]', $("#mealList"));
    if (row) { row.classList.add("pop"); setTimeout(function () { row.classList.remove("pop"); }, 320); }
  }

  function decItem(fid) {
    var idx = -1;
    dr.items.forEach(function (x, i) { if (x.fid === fid) idx = i; });
    if (idx < 0) return;
    var it = dr.items[idx];
    it.qty = Math.round((it.qty - 0.5) * 2) / 2;
    if (it.qty < 0.5) {
      dr.items.splice(idx, 1);
      toast("已移除 " + it.n);
    }
    repaint(true);
    if (!dr.items.length) {
      var cart = $("#mealCart");
      if (cart) cart.classList.remove("on");
    }
  }

  /* 新增自定义食物：开完表单回来，列表、搜索词、滚动位置都还在 */
  function openNewFood(name) {
    var keep = { q: U.foodQ, cat: U.foodCat, top: ($("#mealList") ? $("#mealList").scrollTop : 0) };
    foodEditSheet(null, function (made) {
      if (made) dr.items.push({ fid: made.id, n: made.n, u: made.u, k: num(made.k), p: num(made.p), qty: 1 });
      U.foodQ = keep.q; U.foodCat = keep.cat;
      mealSheet(dr.date, true);
      var l = $("#mealList"); if (l) l.scrollTop = keep.top;
    });
    if (name) setTimeout(function () { var el = $("#fdN"); if (el) el.value = name; }, 360);
  }

  /* 打字时只重绘列表：输入框本身不被替换，光标不会跳 */
  $("#sheetBody").oninput = function (e) {
    if (!e.target || e.target.id !== "mealSearch") return;
    U.foodQ = e.target.value;
    var clr = $("#mealClr"); if (clr) clr.hidden = !U.foodQ;
    var cats = $("#mealCats"); if (cats) cats.style.display = U.foodQ ? "none" : "";
    var list = $("#mealList");
    if (list) { list.innerHTML = mealListHTML(dr); list.scrollTop = 0; }
  };

  $("#sheetBody").onclick = function (e) {
    if (Date.now() < suppressClickUntil) return;   /* 长按刚触发过，别再顺手加入 */
    var t = e.target.closest("[data-meal-close],[data-meal-manual],[data-meal-clr],[data-meal-cat],[data-meal-ms]," +
      "[data-meal-add],[data-meal-inc],[data-meal-dec],[data-meal-new],[data-meal-cart],[data-meal-clear],[data-meal-rm],[data-meal-commit]");
    if (!t) return;

    if (t.hasAttribute("data-meal-close")) { closeSheet(); return; }
    if (t.hasAttribute("data-meal-manual")) { nutriSheet(ds(), "p"); return; }
    if (t.hasAttribute("data-meal-clr")) {
      U.foodQ = ""; $("#mealSearch").value = ""; $("#mealClr").hidden = true;
      var cats = $("#mealCats"); if (cats) cats.style.display = "";
      repaint(false); $("#mealSearch").focus(); return;
    }
    if (t.hasAttribute("data-meal-cat")) {
      U.foodCat = t.getAttribute("data-meal-cat");
      $("#mealCats").innerHTML = mealCatsHTML();
      repaint(false); return;
    }
    if (t.hasAttribute("data-meal-ms")) {
      dr.meal = t.getAttribute("data-meal-ms");
      Array.prototype.forEach.call(document.querySelectorAll("#mealSeg button"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-meal-ms") === dr.meal);
      });
      repaint(true); return;
    }
    if (t.hasAttribute("data-meal-add")) { addItem(t.getAttribute("data-meal-add")); return; }
    if (t.hasAttribute("data-meal-inc")) { addItem(t.getAttribute("data-meal-inc")); return; }
    if (t.hasAttribute("data-meal-dec")) { decItem(t.getAttribute("data-meal-dec")); return; }
    if (t.hasAttribute("data-meal-new")) { openNewFood(t.getAttribute("data-meal-new")); return; }
    if (t.hasAttribute("data-meal-cart")) {
      var act = t.getAttribute("data-meal-cart");
      var panel = $("#mealCart");
      if (act === "open" && dr.items.length) {
        mealPaintCart(dr); panel.classList.add("on");
        /* 重新打开购物车时把「再点一次清空」收回，别让上一次的待确认状态留着 */
        if (mealClearArm) { mealClearArm = false; clearTimeout(mealClearArmT); var cb0 = panel.querySelector("[data-meal-clear]"); if (cb0) cb0.textContent = "清空"; }
      }
      else if (act === "close" || act === "done") panel.classList.remove("on");
      return;
    }
    if (t.hasAttribute("data-meal-clear")) {
      /* v98：清空不再一触即清 —— 先变「再点一次清空」，3 秒内再点才清；清掉后 5 秒内还能撤销 */
      if (!mealClearArm) {
        mealClearArm = true;
        t.textContent = "再点一次清空";
        clearTimeout(mealClearArmT);
        mealClearArmT = setTimeout(function () {
          mealClearArm = false;
          var b = document.querySelector("#mealCart [data-meal-clear]"); if (b) b.textContent = "清空";
        }, 3000);
        return;
      }
      clearTimeout(mealClearArmT); mealClearArm = false;
      var snap = dr.items.slice();
      dr.items = [];
      $("#mealCart").classList.remove("on");
      repaint(false);
      toast("这一顿清空了", "", { label: "撤销", duration: 5200, onClick: function () {
        if (dr.items.length) return;
        dr.items = snap; repaint(false);
      }});
      return;
    }
    if (t.hasAttribute("data-meal-rm")) {
      var rid = t.getAttribute("data-meal-rm");
      dr.items = dr.items.filter(function (x) { return x.fid !== rid; });
      repaint(true);
      if (!dr.items.length) { $("#mealCart").classList.remove("on"); toast("这一顿清空了"); }
      return;
    }
    if (t.hasAttribute("data-meal-commit")) {
      if (!dr.items.length) return;
      var n0 = D.meals.length;
      var r = mealCommit(dr);
      if (r === "keep") return;
      var rec = D.meals.length > n0 ? D.meals[D.meals.length - 1] : null;
      closeSheet();
      if (rec) {
        toast("已记下" + rec.meal + "餐 · " + rec.k + " kcal", "", {
          label: "撤销",
          duration: 5200,
          onClick: function () {
            D.meals = D.meals.filter(function (m) { return m.id !== rec.id; });
            var o = D.nutri[rec.date];
            if (o) {
              o.k = Math.max(0, num(o.k) - num(rec.k));
              o.p = Math.max(0, num(o.p) - num(rec.p));
            }
            save("meals"); save("nutri"); render();
            toast("已撤销");
          }
        });
      }
      return;
    }
  };
}

/* ---------- 提交 ---------- */
function mealCommit(dr) {
  if (!dr.items.length) { toast("先点一下吃了什么"); return "keep"; }
  var date = dr.date, tot = mealTotal(dr);
  if (!tot.k && !tot.p) { toast("这几样的热量都是 0，先改一下它们的数字"); return "keep"; }

  /* 累加进当天汇总。先 num() 补齐 p/k：老数据可能只有 mode。mode 原样保留 */
  var o = D.nutri[date] || { p: 0, k: 0 };
  o.p = num(o.p) + tot.p;
  o.k = num(o.k) + tot.k;
  D.nutri[date] = o;

  var id = "m" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  D.meals.push({
    id: id, date: date, meal: dr.meal,
    foods: dr.items.slice(),        /* 存快照：以后改常吃清单不会篡改历史 */
    k: tot.k, p: tot.p
  });

  var now = Date.now();
  dr.items.forEach(function (it) {
    var f = foodFind(it.fid);
    if (f) f.last = now;            /* 记过就排到「常吃」前面 */
  });

  save("nutri"); save("meals"); save("foods");
  U.mealDraft = null;
  toast(dr.meal + "餐已记下 · " + tot.k + " kcal · " + tot.p + " g 蛋白");
  return null;
}

/* ---------- 饮食页：今天已记的几顿 ---------- */
function mealRowsHTML(date) {
  var ms = D.meals.filter(function (m) { return m.date === date; });
  if (!ms.length) {
    return '<div class="row"><div class="rl"><div class="rs">今天还没记。' +
      "下面点几样常吃的，它就自己算好热量。</div></div></div>";
  }
  return ms.map(function (m) {
    return '<div class="row" data-act="mealView" data-id="' + m.id + '">' +
      '<span class="meal-chip">' + esc(m.meal) + "</span>" +
      '<div class="rl"><div class="rt" style="font-size:16px">' + esc(mealNames(m)) + "</div>" +
      '<div class="rs">' + Math.round(num(m.k)) + " kcal · " + Math.round(num(m.p)) + " g 蛋白</div></div>" +
      '<span class="chev">›</span></div>';
  }).join("");
}

/* ---------- 某一顿：详情 / 删除 ---------- */
function mealViewSheet(id) {
  U.delArm = null;
  function find() {
    var m = null;
    D.meals.forEach(function (x) { if (x.id === id) m = x; });
    return m;
  }
  function html() {
    var m = find();
    if (!m) return '<div class="note">这一顿已经删掉了。</div>';
    var h = '<div class="card">';
    m.foods.forEach(function (it) {
      h += '<div class="row"><div class="rl"><div class="rt" style="font-size:16px">' + esc(it.n) + "</div>" +
        '<div class="rs">' + esc(fmtQtyUnit(it.qty, it.u || "份")) + " · " +
        Math.round(num(it.k) * it.qty) + " kcal · " + Math.round(num(it.p) * it.qty) + " g 蛋白</div></div></div>";
    });
    h += "</div>";
    h += '<div class="note">' + esc(m.date) + " · " + esc(m.meal) + "餐 · 合计 " + Math.round(num(m.k)) +
      " kcal · " + Math.round(num(m.p)) + " g 蛋白<br>照片没有存，只留了一个指纹用来下次认它。</div>";
    var arm = U.delArm === id;
    h += '<div class="pad" style="margin-top:14px"><button class="btn ' + (arm ? "danger" : "gray") +
      ' sm" data-md="1">' + (arm ? "再点一次，确认删除" : "删掉这一顿") + "</button></div>";
    return h;
  }
  openSheet("这一顿", html(), null, "关闭");
  sheetRefresh = html;
  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("[data-md]"); if (!b) return;
    if (U.delArm !== id) {                  /* 第一次点只是上膛，3 秒后自动收回 */
      U.delArm = id; refreshSheet();
      setTimeout(function () { if (U.delArm === id) { U.delArm = null; if (find()) refreshSheet(); } }, 3000);
      return;
    }
    var m = find(); if (!m) return;
    var o = D.nutri[m.date] || { p: 0, k: 0 };
    /* 下限 0：你手动改过总数的话，别扣成负数 */
    o.p = Math.max(0, num(o.p) - num(m.p));
    o.k = Math.max(0, num(o.k) - num(m.k));
    D.nutri[m.date] = o;
    D.meals = D.meals.filter(function (x) { return x.id !== id; });
    save("nutri"); save("meals");
    U.delArm = null;
    toast("已删除这一顿");
    closeSheet();
  };
}

/* ---------- 常吃：新增 / 改 / 删（嵌在「记一顿」上面那一层） ---------- */
function foodEditSheet(id, after) {
  var isNew = !id, f = null;
  D.foods.forEach(function (x) { if (x.id === id) f = x; });
  if (isNew) {
    f = F("f" + Date.now().toString(36) + Math.floor(Math.random() * 1e3).toString(36), "", "份", 0, 0, "meat");
    f.mine = true;                 /* 自己加的才进「常吃」，预置的都在「全部食物」 */
  }

  var h = '<div class="card">';
  h += '<div class="fld"><label>名称</label><input type="text" id="fdN" value="' + esc(f.n) + '" placeholder="比如：番茄炒蛋"></div>';
  h += '<div class="fld"><label>一份叫</label><input type="text" id="fdU" value="' + esc(f.u) + '" placeholder="份 / 碗 / 个" style="width:90px;text-align:right"></div>';
  h += '<div class="fld"><label>一份热量（kcal）</label><input class="num" type="text" inputmode="numeric" id="fdK" value="' + Math.round(num(f.k)) + '"></div>';
  h += '<div class="fld"><label>一份蛋白（g）</label><input class="num" type="text" inputmode="decimal" id="fdP" value="' + Math.round(num(f.p)) + '"></div>';
  h += '<div class="fld"><label>归到哪类</label><select id="fdC">' + FOOD_CATS.map(function (c) {
    return '<option value="' + c[0] + '"' + (c[0] === f.cat ? " selected" : "") + ">" + c[1] + "</option>";
  }).join("") + "</select></div>";
  h += "</div>";
  h += '<div class="note">按你平时吃的那一份填就行，不用称重。以后点一下就是这一份。</div>';
  if (!isNew) {
    h += '<div class="card" style="margin-top:16px"><div class="row del-row" data-fd="del">' +
      '<span class="del-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15M9 7V4.8h6V7M6.5 7l.8 12h9.4l.8-12"/></svg></span>' +
      '<div class="rl"><div class="rt">删除这个食物</div><div class="rs">只会从常吃里移除，已记下的饮食不受影响</div></div>' +
      "</div></div>";
  }

  openSheet(isNew ? "新增常吃" : "编辑常吃", h, function () {
    var nm = $("#fdN").value.replace(/^\s+|\s+$/g, "");
    if (!nm) { toast("名字不能空着"); return "keep"; }
    f.n = nm;
    f.u = $("#fdU").value.replace(/^\s+|\s+$/g, "") || "份";
    f.k = Math.max(0, Math.round(num($("#fdK").value)));
    f.p = Math.max(0, Math.round(num($("#fdP").value)));
    f.cat = $("#fdC").value;
    if (isNew) { f.last = Date.now(); D.foods.push(f); }   /* 新加的排到「常吃」最前面 */
    save("foods");
    toast(isNew ? "已加进常吃" : "已保存");
    if (after) { after(f); return "keep"; }     /* 把这条回给调用方，然后回到「记一顿」那层 */
    return null;
  }, isNew ? "添加" : "保存");

  var delArmed = false, delT = null;
  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("[data-fd]"); if (!b) return;
    if (!delArmed) {
      delArmed = true;
      b.classList.add("armed");
      var rt = b.querySelector(".rt"), rs = b.querySelector(".rs");
      if (rt) rt.textContent = "再点一次确认删除";
      if (rs) rs.textContent = "只会从常吃里移除，已记下的饮食不受影响";
      clearTimeout(delT);
      delT = setTimeout(function () {
        delArmed = false;
        b.classList.remove("armed");
        if (rt) rt.textContent = "删除这个食物";
        if (rs) rs.textContent = "只会从常吃里移除，已记下的饮食不受影响";
      }, 3000);
      return;
    }
    clearTimeout(delT);
    D.foods = D.foods.filter(function (x) { return x.id !== f.id; });
    save("foods");
    toast("已删除");
    if (after) { after(null); return; }         /* null = 被删了，调用方自己看着办 */
    closeSheet();
  };
  setTimeout(function () { var el = $("#fdN"); if (el) el.focus(); }, 350);
}

function addPhotoSheet() {
  var t = ds();
  var h = '<div class="note" style="padding-bottom:14px">选一个角度，然后拍照或从相册选。</div><div class="card">';
  ["正面", "侧面", "背面"].forEach(function (p) {
    h += '<div class="row" data-act="doPhoto" data-pose="' + p + '"><div class="rl"><div class="rt">' + p + '</div></div><span class="chev">›</span></div>';
  });
  h += "</div>";
  h += '<div class="note">照片会压缩到长边 1200px 后存在本机，不会上传。</div>';
  openSheet("添加照片", h, null, "关闭");
  $("#sheetBody").onclick = function (e) {
    var t2 = e.target.closest('[data-act="doPhoto"]'); if (!t2) return;
    var pose = t2.getAttribute("data-pose");
    closeSheet();
    pickPhoto(function (file) {
      compress(file, 1200, function (blob) {
        var id = "p" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
        Store.set("photo:" + id, blob).then(function () {
          D.photoMeta.push({ id: id, date: ds(), pose: pose });
          save("photoMeta");
          U.tab = "body"; U.bodySeg = "photo";
          toast(pose + "照片已保存");
          render();
        });
      });
    });
  };
}
function pickPhoto(cb, cam) {
  var inp = document.createElement("input");
  inp.type = "file"; inp.accept = "image/*";
  if (cam) inp.setAttribute("capture", "environment");   /* 手机点「拍照」直接进相机，不弹选择菜单 */
  inp.style.display = "none";
  document.body.appendChild(inp);
  inp.addEventListener("change", function () {
    var f = inp.files && inp.files[0];
    document.body.removeChild(inp);
    if (f) cb(f);
  });
  inp.click();
}
function compress(file, maxSide, cb) {
  var img = new Image(), url = URL.createObjectURL(file);
  img.onload = function () {
    var w = img.width, h = img.height, sc = Math.min(1, maxSide / Math.max(w, h));
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * sc)); c.height = Math.max(1, Math.round(h * sc));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    if (c.toBlob) c.toBlob(function (b) { cb(b); }, "image/jpeg", 0.82);
    else cb(dataURLtoBlob(c.toDataURL("image/jpeg", 0.82)));
  };
  img.onerror = function () { URL.revokeObjectURL(url); toast("这张图读不了"); };
  img.src = url;
}
function dataURLtoBlob(u) {
  var a = u.split(","), m = a[0].match(/:(.*?);/)[1], b = atob(a[1]);
  var n = b.length, arr = new Uint8Array(n);
  while (n--) arr[n] = b.charCodeAt(n);
  return new Blob([arr], { type: m });
}
/* v112：App 的 WKWebView 里原生 confirm() 会被吞掉（点了没反应）——
   照片删除、删除某天训练记录都改成页内「再点一次确认」，3.5 秒不点自动收回。 */
var photoDelArmId = null, photoDelArmT = null;
function photoDelPaint() {
  Array.prototype.forEach.call(document.querySelectorAll(".ph .del[data-id]"), function (b) {
    var on = b.getAttribute("data-id") === photoDelArmId;
    b.classList.toggle("arm", on);
    b.textContent = on ? "再点一次删除" : "✕";
    b.setAttribute("aria-label", on ? "再点一次删除这张照片" : "删除照片");
  });
}
function delPhoto(id) {
  if (photoDelArmId !== id) {
    photoDelArmId = id;
    clearTimeout(photoDelArmT);
    photoDelArmT = setTimeout(function () { photoDelArmId = null; photoDelPaint(); }, 3500);
    photoDelPaint();
    toast("再点一次删除这张照片");
    return;
  }
  clearTimeout(photoDelArmT);
  photoDelArmId = null;
  Store.del("photo:" + id).then(function () {
    D.photoMeta = D.photoMeta.filter(function (p) { return p.id !== id; });
    save("photoMeta"); render();
    toast("已删除照片");
  });
}
var logDelArmDate = null, logDelArmT = null;
function logDelPaint() {
  Array.prototype.forEach.call(document.querySelectorAll('[data-act="delLog"]'), function (b) {
    var on = b.getAttribute("data-d") === logDelArmDate;
    b.textContent = on ? "再点一次确认删除" : "删除这天的记录";
  });
}
function delLog(date) {
  if (logDelArmDate !== date) {
    logDelArmDate = date;
    clearTimeout(logDelArmT);
    logDelArmT = setTimeout(function () { logDelArmDate = null; logDelPaint(); }, 3500);
    logDelPaint();
    toast("再点一次删除 " + date + " 的记录");
    return;
  }
  clearTimeout(logDelArmT);
  logDelArmDate = null;
  delete D.logs[date]; save("logs"); render();
  toast("已删除这天的记录");
}

function settingsSheet(fromDiet, only) {
  /* only = "theme" | "feedback" | "records" 时只显示对应那一组（「我的 → 偏好」用），
     不传或为空时显示完整设置页（饮食页 / 旧入口用）。 */
  only = only || "";
  var full = !only;
  var s = D.settings;
  var tdeeToday = tdeeForDate(ds());
  var h = "";
  /* 目标单独一层：这里只留一行入口，点进去再改参数。
     只有从饮食页进来的设置才显示这一行，其他页面不显示。 */
  if (fromDiet && full) {
    h += '<div class="sec"><div class="sec-t">目标</div><div class="card">';
    h += '<div class="row" data-act="openGoals">' +
      '<span class="row-ic goal-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>' +
      '</svg></span>' +
      '<div class="rl"><div class="rt">训练与饮食目标</div>' +
      '<div class="rs">蛋白 ' + s.proteinTarget + " g · 训练日 " + Math.round(tdeeToday - s.deficitTrain) +
      " kcal · 休息日 " + Math.round(tdeeToday - s.deficitRest) + " kcal · 目标 " + fmt(s.weightTarget, 1) + " kg</div></div>" +
      '<span class="chev">›</span></div>';
    h += "</div></div>";
  }

  var mode = getThemeMode();
  if (full || only === "theme") {
    /* v99：单独打开的「外观」页，弹层标题已经是「外观」，不再重复一行分组标题 */
    h += only === "theme" ? '<div class="sec" style="margin-top:14px"><div class="card">' : '<div class="sec"><div class="sec-t">外观</div><div class="card">';
    [["light", "浅色", "白底，白天 / 光线充足时"], ["dark", "深色", "黑底，夜间 / 健身房杂光下"], ["auto", "跟随系统", "系统切换深色时自动跟着变"]].forEach(function (o) {
      h += '<div class="row theme-opt ' + (mode === o[0] ? "sel" : "") + '" data-act="theme" data-v="' + o[0] + '">' +
        '<div class="rl"><div class="rt">' + o[1] + '</div><div class="rs">' + o[2] + '</div></div>' +
        '<span class="tick">✓</span></div>';
    });
    h += "</div></div>";
  }
  /* 账号：只有配了后端地址、登录功能启用时才有这一块 */
  if (full && window.AuthUI) h += AuthUI.accountRows();

  if (full || only === "feedback") {
    h += '<div class="sec"><div class="sec-t">训练反馈</div><div class="card">';
    [
      ["haptic", "触觉反馈", "完成本组时震动"],
      ["sound", "提示音", "完成与休息结束短音"],
      ["voice", "语音播报", "休息结束语音提醒"]
    ].forEach(function (o) {
      var on = s[o[0]] !== false;
      h += '<div class="row" data-act="togFb" data-k="' + o[0] + '">' +
        '<div class="rl"><div class="rt">' + o[1] + '</div><div class="rs">' + o[2] + '</div></div>' +
        '<span class="sw ' + (on ? "on" : "") + '" id="sw-' + o[0] + '"></span></div>';
    });
    h += "</div></div>";

    h += '<div class="sec"><div class="sec-t">个人纪录</div><div class="card">';
    [
      ["prAnim", "庆祝动画", "破纪录时播放庆祝动画"],
      ["prSound", "PR 庆祝音效", "默认关闭，开启后破纪录才响"],
      ["prVibrate", "PR 震动反馈", "破纪录时轻震一下"]
    ].forEach(function (o) {
      var k = o[0];
      var on = k === "prSound" ? s.prSound === true : s[k] !== false;
      h += '<div class="row" data-act="togPr" data-k="' + k + '">' +
        '<div class="rl"><div class="rt">' + o[1] + '</div><div class="rs">' + o[2] + '</div></div>' +
        '<span class="sw ' + (on ? "on" : "") + '" id="sw-' + k + '"></span></div>';
    });
    h += "</div></div>";
  }

  if (full || only === "records") {
    h += '<div class="sec"><div class="sec-t">记录</div><div class="card">';
    h += '<div class="row" data-act="togRir"><div class="rl"><div class="rt">显示 RIR 列</div>' +
      '<div class="rs">RIR = 这组做完还能再做几次。不填也行，默认关</div></div>' +
      '<span class="chev" id="rirState" style="font-size:14px;color:' +
      (s.showRir ? "var(--blue)" : "var(--tx3)") + '">' + (s.showRir ? "开" : "关") + "</span></div>";
    h += "</div></div>";
  }

  if (full) {
    h += '<div class="sec"><div class="sec-t">数据</div><div class="card">';
    h += '<div class="row" data-act="export"><div class="rl"><div class="rt">导出备份</div><div class="rs">存成一个文件，换手机时用</div></div><span class="chev">›</span></div>';
    h += '<div class="row" data-act="import"><div class="rl"><div class="rt">导入备份</div><div class="rs">从备份文件恢复</div></div><span class="chev">›</span></div>';
    h += "</div></div>";

    h += '<div class="sec"><div class="sec-t">危险操作</div><div class="card">';
    h += '<div class="row" data-act="wipe"><div class="rl"><div class="rt" style="color:var(--red)">清空所有数据</div><div class="rs">训练记录、体重、饮食、照片全部删除</div></div></div>';
    h += "</div></div>";

    h += '<div class="foot keep">数据全部保存在这台手机本地，不会上传到任何服务器。<br>唯一会丢的情况：删掉这个 App，或清除浏览器 / App 数据。<br>所以请偶尔用「导出备份」存一份到网盘、文件或 iCloud。</div>';
  }
  var sheetTitle = only === "theme" ? "外观" : only === "feedback" ? "提醒与反馈" : only === "records" ? "列表显示" : "设置";
  openSheet(sheetTitle, h, function () { }, "完成");
  /* v99：单组偏好页（外观 / 提醒与反馈 / 列表显示）里的开关都是点一下立即生效，「取消」撤不回任何东西 —— 只留「完成」一个出口 */
  if (only) { var cbOnly = $("#sheetCancel"); if (cbOnly) cbOnly.style.visibility = "hidden"; }

  $("#sheetBody").onclick = function (e) {
    var r = e.target.closest("[data-act]"); if (!r) return;
    var a = r.getAttribute("data-act");
    if (a === "openGoals") { goalSheet(true); }
    else if (a === "authOpen") { closeSheet(); setTimeout(function () { AuthUI.open(); }, 320); }
    else if (a === "authLogout") {
      Auth.logout().then(function () {
        toast("已退出登录");
        mePaintEntry();
        settingsSheet(fromDiet);
      });
    }
    else if (a === "export") { closeSheet(); doExport(); }
    else if (a === "import") { closeSheet(); doImport(); }
    else if (a === "wipe") { closeSheet(); doWipe(); }
    else if (a === "togRir") {
      /* 立刻生效、立刻保存，不用等「保存」——顺手就把这一行的字改了，
         省得重开整个弹层（那样会把你没保存的输入冲掉）。 */
      s.showRir = !s.showRir;
      var el = $("#rirState");
      if (el) {
        el.textContent = s.showRir ? "开" : "关";
        el.style.color = s.showRir ? "var(--blue)" : "var(--tx3)";
      }
      save("settings");
    }
    else if (a === "theme") {
      setThemeMode(r.getAttribute("data-v"));
    }
    else if (a === "togFb") {
      var k = r.getAttribute("data-k");
      s[k] = (s[k] === false);      /* false → true，其他都是 true */
      save("settings");
      var sw = document.getElementById("sw-" + k);
      if (sw) sw.classList.toggle("on", s[k] !== false);
      if (s[k] !== false) {
        if (k === "haptic") vibrate(20);
        else if (k === "sound") beep();
        else if (k === "voice") speak("语音提醒已开启");
      }
    }
    else if (a === "togPr") {
      var kp = r.getAttribute("data-k");
      var wasOn = kp === "prSound" ? s.prSound === true : s[kp] !== false;
      s[kp] = !wasOn;
      save("settings");
      var swp = document.getElementById("sw-" + kp);
      if (swp) swp.classList.toggle("on", s[kp] === true);
      if (s[kp] === true) {
        if (kp === "prSound") prChime();
        else if (kp === "prVibrate") prVibrateNow();
      }
    }
  };
}


/* ============================================================
   身体数据（性别 / 身高 / 体重 / 年龄 / 腰围 / 胸围 / 臀围）
   - 体重与「身体」页每日体重双向同步
   - 训练与饮食目标统一读取这里的数据计算 BMR / TDEE / 蛋白
   ============================================================ */
function bodyDataOf() {
  var s = D.settings || {};
  var lw = latestBodyWeight();
  var prof = meReadProfile();
  var pw = prof && prof.weight != null ? parseFloat(prof.weight) : NaN;
  return {
    sex: s.sex === "female" ? "female" : "male",
    height: num(s.bodyHeight) || 181,
    weight: lw != null ? lw : (!isNaN(pw) && pw > 0 ? pw : (num(s.bodyWeight) || 70)),
    age: num(s.bodyAge) || 20,
    waist: latestBodyMetric("waist"),
    chest: latestBodyMetric("chest"),
    hip: latestBodyMetric("hip")
  };
}
/* 按身体数据 + 目标参数重算 BMR / TDEE / 缺口 / 蛋白目标 */
function recalcTargetsFromBody() {
  var s = D.settings; if (!s) return;
  var w = num(s.bodyWeight) || 70;
  var h = num(s.bodyHeight) || 181;
  var age = num(s.bodyAge) || 20;
  var bmr = 10 * w + 6.25 * h - 5 * age + (s.sex === "female" ? -161 : 5);
  var tdee = bmr * (num(s.activity) || 1.55);
  var phase = s.phase === "maintain" || s.phase === "bulk" ? s.phase : "cut";
  var intensity = phase === "maintain" ? 0 : (Math.abs(num(s.phaseAdjust)) || (phase === "bulk" ? 300 : 400));
  var adj = phase === "cut" ? -intensity : phase === "bulk" ? intensity : 0;
  var daily = tdee + adj;
  s.tdeeAuto = true;
  s.tdee = clamp(Math.round(tdee), 800, 8000);
  s.deficitTrain = clamp(Math.round(tdee - (daily + 100)), -2000, 2000);
  s.deficitRest = clamp(Math.round(tdee - (daily - 100)), -2000, 2000);
  s.proteinTarget = clamp(Math.round(w * 1.8), 30, 400);
  save("settings");
}
/* 体重写入口：身体页 / 身体数据 / 档案 三处都走这里，保持一致 */
function syncBodyWeightEverywhere(v) {
  v = Math.round(parseFloat(v) * 10) / 10;
  if (!(v > 0)) return;
  var t = ds();
  D.weight[t] = v;
  save("weight");
  syncProfileWeight(v);
  if (D.settings) {
    D.settings.bodyWeight = v;
    recalcTargetsFromBody();
  }
}

function bodyDataSheet(onSaved) {
  var s = D.settings || {};
  var cur = bodyDataOf();
  var sex = cur.sex;

  function fld(label, id, val, step, unit, ph) {
    return '<div class="fld"><label for="' + id + '">' + label + "</label>" +
      '<input class="num" type="number" inputmode="decimal" id="' + id + '" value="' + (val > 0 ? val : "") + '" step="' + step + '"' + (ph ? ' placeholder="' + ph + '"' : "") + ">" +
      (unit ? '<span class="goal-unit">' + unit + "</span>" : "") + "</div>";
  }
  var h = '<div class="card">' +
    '<div class="fld"><label>性别</label><div class="goal-sex" id="bdSex">' +
      '<button type="button" data-bdsex="male" class="' + (sex === "male" ? "on" : "") + '">男</button>' +
      '<button type="button" data-bdsex="female" class="' + (sex === "female" ? "on" : "") + '">女</button></div></div>' +
    fld("身高", "bdH", cur.height, "1", "cm") +
    fld("体重", "bdW", cur.weight, "0.1", "kg") +
    '' +
    fld("年龄", "bdAge", cur.age, "1", "岁") +
    fld("腰围", "bdWaist", cur.waist, "0.5", "cm", "选填") +
    fld("胸围", "bdChest", cur.chest, "0.5", "cm", "选填") +
    fld("臀围", "bdHip", cur.hip, "0.5", "cm", "选填") +
    "</div>" +
    '<div class="note" style="margin-top:12px">这些数据会用于「训练与饮食目标」的 BMR / TDEE / 蛋白计算。</div>';

  openSheet("身体数据", h, function () {
    var hh = clamp(parseFloat($("#bdH").value) || cur.height, 120, 230);
    var ww = parseFloat($("#bdW").value);
    if (isNaN(ww) || ww < 30 || ww > 300) { toast("体重填 30–300 kg"); return "keep"; }
    ww = Math.round(ww * 10) / 10;
    var age = clamp(parseInt($("#bdAge").value, 10) || cur.age, 12, 100);
    function optVal(id) {
      var v = parseFloat($(id).value);
      return isNaN(v) || v <= 0 ? 0 : Math.round(v * 10) / 10;
    }
    var waist = optVal("#bdWaist"), chest = optVal("#bdChest"), hip = optVal("#bdHip");
    s.sex = sex;
    s.bodyHeight = Math.round(hh);
    s.bodyAge = Math.round(age);
    /* 围度写进历史（身体 → 围度 页可看趋势），settings 里的当前值同步成最新一次 */
    saveBodyMeasures({ waist: waist, chest: chest, hip: hip });
    /* 体重同步：身体页今日体重 + 档案体重 + settings.bodyWeight */
    D.weight[ds()] = ww;
    save("weight");
    syncProfileWeight(ww);
    s.bodyWeight = ww;
    s.bodyFilled = true;           /* v99：标记「填过身体数据」，「我的」与「目标」据此判断是否还显示默认值/未填写 */
    var p = meReadProfile();
    if (p) {
      p.sex = sex;
      p.height = s.bodyHeight;
      p.weight = ww;
      try { localStorage.setItem("ah_profile", JSON.stringify(p)); } catch (e) {}
    }
    recalcTargetsFromBody();
    toast("身体数据已保存");
    if (typeof onSaved === "function") { onSaved(); return "keep"; }
    closeSheet();
    return "keep";
  }, "保存");

  $("#sheetBody").onclick = function (e) {
    var b = e.target.closest("#bdSex [data-bdsex]");
    if (!b) return;
    sex = b.getAttribute("data-bdsex");
    Array.prototype.forEach.call(document.querySelectorAll("#bdSex button"), function (x) {
      x.classList.toggle("on", x === b);
    });
  };
  setTimeout(function () { var el = $("#bdH"); if (el) el.focus(); }, 350);
}

/* ---------- 目标（从设置里单独开一层） ---------- */
function goalSheet(fromSettings, draft) {
  var s = D.settings;
  var phase = (draft && draft.phase) ? draft.phase : (s.phase === "maintain" || s.phase === "bulk" ? s.phase : "cut");
  var intensity = (draft && draft.intensity != null) ? num(draft.intensity) : (phase === "maintain" ? 0 : (Math.abs(num(s.phaseAdjust)) || (phase === "bulk" ? 300 : 400)));
  if (phase === "maintain") intensity = 0;
  var sex = s.sex === "female" ? "female" : "male";

  var ACTIVITIES = [
    [1.2, "久坐 · 几乎不运动"],
    [1.375, "轻度 · 每周 1–3 练"],
    [1.55, "中度 · 每周 3–5 练"],
    [1.725, "高强度 · 每周 6–7 练"],
    [1.9, "极高 · 体力工作 / 一天两练"]
  ];
  var ACT_NAME = { "1.2": "久坐", "1.375": "轻度", "1.55": "中度", "1.725": "高强度", "1.9": "极高" };

  function intOr(v, d) { var n = parseInt(v, 10); return isNaN(n) ? d : n; }
  function numOr(v, d) { var n = parseFloat(v); return isNaN(n) ? d : n; }
  function fld(label, id, val, step, unit) {
    return '<div class="fld"><label for="' + id + '">' + label + "</label>" +
      '<input class="num" type="number" inputmode="decimal" id="' + id + '" value="' + val + '" step="' + step + '">' +
      (unit ? '<span class="goal-unit">' + unit + "</span>" : "") + "</div>";
  }
  function initBody() {
    return {
      h: num(s.bodyHeight) || 181,
      w: num(s.bodyWeight) || 70,
      age: num(s.bodyAge) || 20,
      act: (draft && draft.act) ? num(draft.act) : (num(s.activity) || 1.55),
      targetW: (draft && draft.targetW) ? num(draft.targetW) : (num(s.weightTarget) || 78)
    };
  }
  function readBody() {
    var b = initBody();
    /* 性别 / 身高 / 体重 / 年龄 统一来自「身体数据」，这里只读不在这里改 */
    return {
      h: clamp(num(s.bodyHeight) || b.h, 120, 230),
      w: clamp(num(s.bodyWeight) || b.w, 30, 300),
      age: clamp(num(s.bodyAge) || b.age, 12, 100),
      act: numOr($("#goalAct").value, b.act),
      targetW: clamp(numOr($("#goalWTarget").value, b.targetW), 30, 200)
    };
  }
  function calcVals(b) {
    var bmr = 10 * b.w + 6.25 * b.h - 5 * b.age + (sex === "male" ? 5 : -161);
    var tdee = bmr * b.act;
    var adj = phase === "cut" ? -intensity : phase === "bulk" ? intensity : 0;
    var daily = tdee + adj;
    return { bmr: bmr, tdee: tdee, adj: adj, daily: daily, train: daily + 100, rest: daily - 100, protein: Math.round(b.w * 1.8) };
  }
  function signed(n) {
    if (n > 0) return "+" + Math.round(n);
    if (n < 0) return "−" + Math.round(-n);
    return "0";
  }
  function rangeSpec() {
    if (phase === "cut") return { min: 200, max: 600, val: intensity || 400 };
    if (phase === "bulk") return { min: 100, max: 500, val: intensity || 300 };
    return { min: 0, max: 0, val: 0 };
  }
  function phasePillText() {
    if (phase === "cut") return "减脂 −" + Math.round(intensity);
    if (phase === "bulk") return "增肌 +" + Math.round(intensity);
    return "维持";
  }
  function render() {
    var b = readBody(), c = calcVals(b);
    var daily = Math.round(c.daily), train = Math.round(c.train), rest = Math.round(c.rest);
    $("#goalDaily").textContent = daily;
    $("#goalTrain").textContent = train;
    $("#goalRest").textContent = rest;
    $("#goalBmr").textContent = Math.round(c.bmr) + " kcal";
    $("#goalTdee").textContent = Math.round(c.tdee) + " kcal";
    $("#goalAdj").textContent = signed(c.adj) + " kcal";
    $("#goalProtein").textContent = c.protein + " g";
    $("#goalPhasePill").textContent = phasePillText();

    var intLabel = $("#goalIntLabel"), intVal = $("#goalIntVal");
    var scale = $("#goalIntScale"), maint = $("#goalMaintainNote"), rin = $("#goalInt");
    if (phase === "maintain") {
      intLabel.textContent = "目标强度";
      intVal.textContent = "0 kcal";
      intVal.style.color = "var(--tx3)";
      rin.disabled = true;
      rin.min = 0; rin.max = 0; rin.value = 0;
      scale.hidden = true;
      maint.hidden = false;
      rin.style.setProperty("--fill", "0%");
    } else {
      var spec = rangeSpec();
      intLabel.textContent = phase === "cut" ? "热量缺口" : "热量盈余";
      intVal.textContent = (phase === "cut" ? "−" : "+") + Math.round(intensity) + " kcal";
      /* v99：颜色交给 CSS —— 浅色下是墨色（荧光绿写字在白卡上只有 1.2:1），深色下仍是荧光绿 */
      intVal.style.color = "";
      rin.disabled = false;
      rin.min = spec.min; rin.max = spec.max; rin.step = 50;
      if (num(rin.value) !== intensity) rin.value = spec.val;
      scale.hidden = false;
      maint.hidden = true;
      var fill = (intensity - spec.min) / (spec.max - spec.min) * 100;
      rin.style.setProperty("--fill", clamp(fill, 0, 100).toFixed(1) + "%");
    }

    var actName = ACT_NAME[String(b.act)] || "";
    var sexTxt = sex === "male" ? "+ 5" : "− 161";
    var formula = "BMR = 10×" + Math.round(b.w) + " + 6.25×" + Math.round(b.h) + " − 5×" + Math.round(b.age) + " " + sexTxt +
      " = " + Math.round(c.bmr) + " kcal<br>TDEE = BMR × " + b.act + "（" + actName + "） = " + Math.round(c.tdee) + " kcal";
    if (phase === "cut") formula += "<br>每日目标 = TDEE − " + Math.round(intensity) + " = " + daily + " kcal";
    else if (phase === "bulk") formula += "<br>每日目标 = TDEE + " + Math.round(intensity) + " = " + daily + " kcal";
    else formula += "<br>每日目标 = TDEE = " + daily + " kcal";
    $("#goalFormula").innerHTML = formula;
  }
  function syncAdv() {
    var b = readBody(), c = calcVals(b);
    $("#advT").value = Math.round(c.tdee);
    $("#advDT").value = Math.round(c.tdee - c.train);
    $("#advDR").value = Math.round(c.tdee - c.rest);
    $("#advP").value = c.protein;
    $("#advRest").value = s.defaultRest;
  }

  function build() {
    var b = initBody(), c = calcVals(b);
    var spec = rangeSpec();
    var h = '<div class="note" style="padding-bottom:12px">按 Mifflin-St Jeor 自动算；改任何一项，下面实时更新。</div>';

    h += '<div class="seg" id="goalPhaseSeg">' +
      [["cut", "减脂"], ["maintain", "维持"], ["bulk", "增肌"]].map(function (x) {
        return '<button data-gphase="' + x[0] + '" class="' + (phase === x[0] ? "on" : "") + '">' + x[1] + "</button>";
      }).join("") + "</div>";

    var bodyFilled = !!(s.bodyFilled || meProfileFull(meReadProfile()));
    h += '<div class="sec" style="margin-top:16px"><div class="sec-t">身体数据</div><div class="card">' +
      '<div class="row" data-goal-body="1"><div class="rl"><div class="rt">性别 · 身高 · 体重 · 年龄</div>' +
      '<div class="rs">' + (bodyFilled ? "" : "默认值 · ") + (sex === "male" ? "男" : "女") + " · " + Math.round(b.h) + " cm · " + fmt(b.w, 1) + " kg · " + Math.round(b.age) + ' 岁</div></div><span class="chev">›</span></div>' +
      '</div><div class="note" style="padding-top:8px">在「我的 → 身体数据」里修改</div></div>';
    h += '<div class="sec" style="margin-top:12px"><div class="sec-t">训练与饮食目标</div><div class="card">';
    h += '<div class="fld"><label for="goalAct">日常活动量</label><select id="goalAct">' +
      ACTIVITIES.map(function (a) {
        return '<option value="' + a[0] + '"' + (Math.abs(num(b.act) - a[0]) < 0.001 ? " selected" : "") + ">" + a[1] + "</option>";
      }).join("") + "</select></div>";
    h += fld("目标体重", "goalWTarget", b.targetW, "0.5", "kg");
    h += "</div></div>";

    h += '<div class="sec"><div class="sec-t">计算结果 <span class="goal-auto">自动 · 可手改</span></div>';
    h += '<div class="goal-result">' +
      '<div class="goal-rc-top"><span class="goal-phase-pill" id="goalPhasePill">' + phasePillText() + '</span><span class="goal-rc-label">每日目标摄入</span></div>' +
      '<div class="goal-big"><b id="goalDaily">' + Math.round(c.daily) + '</b><span>kcal</span></div>' +
      '<div class="goal-split">' +
        '<div><span>训练日</span><b id="goalTrain">' + Math.round(c.train) + '</b><em>kcal</em></div>' +
        '<div><span>休息日</span><b id="goalRest">' + Math.round(c.rest) + '</b><em>kcal</em></div>' +
      '</div>' +
      '<div class="goal-intensity">' +
        '<div class="goal-int-row"><span id="goalIntLabel">' + (phase === "cut" ? "热量缺口" : phase === "bulk" ? "热量盈余" : "目标强度") + '</span>' +
          '<b id="goalIntVal">' + (phase === "maintain" ? "0 kcal" : (phase === "cut" ? "−" : "+") + Math.round(intensity) + " kcal") + '</b></div>' +
        '<input type="range" id="goalInt" min="' + spec.min + '" max="' + spec.max + '" step="50" value="' + spec.val + '"' + (phase === "maintain" ? " disabled" : "") + '>' +
        '<div class="goal-int-scale" id="goalIntScale"' + (phase === "maintain" ? " hidden" : "") + '><span>温和</span><span>标准</span><span>激进</span></div>' +
        '<div class="goal-maintain-note" id="goalMaintainNote"' + (phase === "maintain" ? "" : " hidden") + '>维持期：按 TDEE 吃，不加不减；训练日 / 休息日只做 ±100 的分配。</div>' +
      '</div>' +
      '<div class="goal-kv">' +
        '<div><span>基础代谢 BMR</span><b id="goalBmr">' + Math.round(c.bmr) + ' kcal</b></div>' +
        '<div><span>每日总消耗 TDEE</span><b id="goalTdee">' + Math.round(c.tdee) + ' kcal</b></div>' +
        '<div><span>阶段调整</span><b id="goalAdj">' + signed(c.adj) + ' kcal</b></div>' +
        '<div><span>蛋白目标 · 1.8 g/kg</span><b id="goalProtein">' + c.protein + ' g</b></div>' +
      '</div>' +
    '</div>';
    h += '<div class="goal-formula" id="goalFormula"></div></div>';

    h += '<div class="sec" style="margin-top:16px"><div class="card"><div class="row goal-adv-row" id="goalAdvToggle">' +
      '<div class="rl"><div class="rt">高级 · 手动覆盖</div><div class="rs">打开后，保存会以这里的数值为准</div></div>' +
      '<span class="chev">›</span></div></div></div>';
    h += '<div id="goalAdvBox" hidden><div class="sec"><div class="card">' +
      fld("每日总消耗（kcal）", "advT", Math.round(c.tdee), "50") +
      fld("训练日缺口（kcal）", "advDT", Math.round(c.tdee - c.train), "50") +
      fld("休息日缺口（kcal）", "advDR", Math.round(c.tdee - c.rest), "50") +
      fld("每日蛋白（g）", "advP", c.protein, "5") +
      fld("默认组间休息（秒）", "advRest", s.defaultRest, "15") +
      '</div><div class="pad" style="margin-top:10px"><button class="btn sec sm" id="goalSync">按计算结果填入</button></div></div></div>';

    h += '<div class="note">蛋白按 1.8 g/kg 算；建议 1.6–2.2 g/kg。训练日 +100 / 休息日 −100，平均等于阶段目标。<br>' +
      "缺口为正表示少吃；增肌时缺口为负，表示多吃。</div>";
    return h;
  }

  openSheet("目标", build(), function () {
    var b = readBody(), c = calcVals(b);
    var adv = !$("#goalAdvBox").hidden;
    var tdee = adv ? intOr($("#advT").value, Math.round(c.tdee)) : Math.round(c.tdee);
    var dt = adv ? intOr($("#advDT").value, Math.round(c.tdee - c.train)) : Math.round(c.tdee - c.train);
    var dr = adv ? intOr($("#advDR").value, Math.round(c.tdee - c.rest)) : Math.round(c.tdee - c.rest);
    var protein = adv ? intOr($("#advP").value, c.protein) : c.protein;
    var rest = adv ? intOr($("#advRest").value, s.defaultRest) : s.defaultRest;

    s.activity = b.act;
    s.phase = phase;
    s.phaseAdjust = phase === "maintain" ? 0 : Math.round(intensity);
    s.weightTarget = Math.round(b.targetW * 10) / 10;
    s.tdeeAuto = !adv;          /* 没开高级 = 以后按每天体重自动算 */
    s.tdee = clamp(tdee, 800, 8000);
    s.deficitTrain = clamp(dt, -2000, 2000);
    s.deficitRest = clamp(dr, -2000, 2000);
    s.proteinTarget = clamp(protein, 30, 400);
    s.defaultRest = clamp(rest, 0, 600);
    save("settings");
    toast("目标已保存");
    if (fromSettings) {
      settingsSheet(U.tab === "diet");        /* 从设置里进来的，存完回到设置那一层 */
      return "keep";
    }
    closeSheet();                             /* 从「我的」进来的，存完留在「我的」，不乱跳设置 */
    return "keep";
  }, "保存");

  $("#sheetBody").oninput = function (e) {
    if (e.target.id === "goalInt") intensity = parseInt(e.target.value, 10) || 0;
    render();
  };
  $("#sheetBody").onchange = function (e) {
    if (e.target.id === "goalAct") render();
  };
  $("#sheetBody").onclick = function (e) {
    var pBtn = e.target.closest("#goalPhaseSeg [data-gphase]");
    if (pBtn) {
      phase = pBtn.getAttribute("data-gphase");
      intensity = phase === "cut" ? 400 : phase === "bulk" ? 300 : 0;
      Array.prototype.forEach.call(document.querySelectorAll("#goalPhaseSeg button"), function (b) {
        b.classList.toggle("on", b === pBtn);
      });
      render();
      return;
    }
    var sBtn = e.target.closest("#goalSex [data-gsex]");
    if (sBtn) {
      sex = sBtn.getAttribute("data-gsex");
      Array.prototype.forEach.call(document.querySelectorAll("#goalSex button"), function (b) {
        b.classList.toggle("on", b === sBtn);
      });
      render();
      return;
    }
    if (e.target.closest("[data-goal-body]")) {
      /* 先记下目标弹层里还没保存的修改；身体数据保存后自动回到目标并重新计算 */
      var draft = { phase: phase, intensity: intensity, act: $("#goalAct").value, targetW: $("#goalWTarget").value };
      bodyDataSheet(function () { goalSheet(fromSettings, draft); });
      return;
    }
    if (e.target.closest("#goalAdvToggle")) {
      var box = $("#goalAdvBox"), row = $("#goalAdvToggle");
      var open = box.hidden;
      if (open) syncAdv();       /* 打开时先按当前计算结果填好，避免拿旧数值覆盖 */
      box.hidden = !open;
      row.classList.toggle("goal-adv-open", open);
      return;
    }
    if (e.target.closest("#goalSync")) {
      syncAdv();
      return;
    }
  };
  syncAdv();
  render();
}

/* ---------- 外观 ----------
   模式存在 localStorage.ah_theme（light / dark / auto）；
   head 里的小脚本会在首屏之前先定好 data-theme，避免闪白。
   这里负责：切模式、同步 meta theme-color、跟随系统变化。 */
function getThemeMode() {
  return document.documentElement.getAttribute("data-theme-mode") || "auto";
}
function applyThemeMode(mode) {
  var m = (mode === "dark" || mode === "light") ? mode : "auto";
  var dark = m === "dark" || (m === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme-mode", m);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#000000" : "#F2F2F7");
  /* iOS 主屏 App 的状态栏样式在启动时读取；这里同步写一份，
     下次启动就是对的。运行时系统是否重读取决于 iOS 版本。 */
  var sb = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (sb) sb.setAttribute("content", dark ? "black" : "default");
}
function setThemeMode(mode) {
  try { localStorage.setItem("ah_theme", mode); } catch (e) {}
  applyThemeMode(mode);
  Array.prototype.forEach.call(document.querySelectorAll(".theme-opt"), function (r) {
    r.classList.toggle("sel", r.getAttribute("data-v") === mode);
  });
}

/* ============================================================
   13. 备份
   ============================================================ */
function doExport() {
  toast("正在打包…");
  try { if (window.AndroidApp && typeof AndroidApp.toast === "function") AndroidApp.toast("正在打包…"); } catch (e) {}
  Store.keys().then(function (keys) {
    var photoKeys = keys.filter(function (k) { return k.indexOf("photo:") === 0; });
    return Promise.all(photoKeys.map(function (k) {
      return Store.get(k).then(function (b) { return blobToDataURL(b).then(function (u) { return { k: k, u: u }; }); });
    })).then(function (photos) {
      var pack = { app: "fitness-app", v: 1, at: new Date().toISOString(), data: D, photos: photos };
      var txt = JSON.stringify(pack);
      /* 安卓壳里直接存到「下载」文件夹，不依赖 blob 下载 */
      if (window.AndroidApp && typeof AndroidApp.saveBackup === "function") {
        AndroidApp.saveBackup("健身备份-" + ds() + ".json", txt);   /* 原生会提示保存结果 */
        return;
      }
      var blob = new Blob([txt], { type: "application/json" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "健身备份-" + ds() + ".json";
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 1500);
      toast("备份已生成，存到「文件」里");
    });
  });
}
function blobToDataURL(b) {
  return new Promise(function (res) {
    if (!b) { res(""); return; }
    var fr = new FileReader();
    fr.onload = function () { res(fr.result); };
    fr.onerror = function () { res(""); };
    fr.readAsDataURL(b);
  });
}
function doImport() {
  var inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".json,application/json";
  inp.style.display = "none";
  document.body.appendChild(inp);
  inp.addEventListener("change", function () {
    var f = inp.files && inp.files[0];
    document.body.removeChild(inp);
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var pack = JSON.parse(fr.result);
        if (!pack || pack.app !== "fitness-app") { toast("这不是本 App 的备份文件"); return; }
        if (!confirm("导入会覆盖当前所有数据，确定吗？")) return;
        var ps = (pack.photos || []).map(function (p) {
          return dataURLtoBlob(p.u);
        });
        var keysJson = (pack.photos || []).map(function (p) { return p.k; });
        var jobs = keysJson.map(function (k, i) { return Store.set(k, ps[i]); });
        jobs.push(Store.set("plan", pack.data.plan || D.plan));
        jobs.push(Store.set("logs", pack.data.logs || {}));
        jobs.push(Store.set("weight", pack.data.weight || {}));
        jobs.push(Store.set("nutri", pack.data.nutri || {}));
        jobs.push(Store.set("photoMeta", pack.data.photoMeta || []));
        jobs.push(Store.set("settings", pack.data.settings || DEFAULT_SETTINGS));
        /* 常吃清单和吃饭流水。旧备份里没有这两个字段 → foods 用 null 让 loadAll 去播种预置清单 */
        jobs.push(Store.set("foods", pack.data.foods == null ? null : pack.data.foods));
        jobs.push(Store.set("meals", pack.data.meals == null ? [] : pack.data.meals));
        jobs.push(Store.set("pr", pack.data.pr || null));
        jobs.push(Store.set("body", pack.data.body || {}));
        Promise.all(jobs).then(function () { location.reload(); });
      } catch (e) { toast("文件读不了，可能损坏了"); }
    };
    fr.readAsText(f);
  });
  inp.click();
}
function doWipe() {
  if (!confirm("确定清空所有数据？这个操作不可恢复。")) return;
  if (!confirm("真的确定吗？建议先导出备份。")) return;
  Store.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) { return Store.del(k); }));
  }).then(function () { location.reload(); });
}

/* ============================================================
   14. 启动
   ============================================================ */
/* 同步 head 里已经定好的外观；auto 模式跟着系统实时变。 */
applyThemeMode(getThemeMode());
if (window.matchMedia) {
  var mqDark = window.matchMedia("(prefers-color-scheme: dark)");
  var onSysTheme = function () { if (getThemeMode() === "auto") applyThemeMode("auto"); };
  if (mqDark.addEventListener) mqDark.addEventListener("change", onSysTheme);
  else if (mqDark.addListener) mqDark.addListener(onSysTheme);
}

/* ============================================================
   11c. 我的（整页，头像入口）
   ------------------------------------------------------------
   不新增 tab；进入用 body.in-me 收底栏，内容只读 ah_profile / D.logs。
   ============================================================ */
var meOpen = false;

function meReadProfile() {
  try { return JSON.parse(localStorage.getItem("ah_profile") || "null"); } catch (e) { return null; }
}
function meProfileFull(p) {
  return !!(p && p.name && p.sex && p.height && p.weight && p.birth);
}
function meAgeOf(birth) {
  if (!birth) return null;
  var a = String(birth).split("-");
  if (a.length !== 3) return null;
  var y = +a[0], m = +a[1], d = +a[2];
  if (!y || !m || !d) return null;
  var t = new Date(), age = t.getFullYear() - y;
  if (t.getMonth() + 1 < m || (t.getMonth() + 1 === m && t.getDate() < d)) age--;
  return age;
}
function meLogged() {
  return !!(window.Auth && Auth.enabled && Auth.enabled() && Auth.loggedIn && Auth.loggedIn());
}
function meOnline() { return navigator.onLine !== false; }

function meStats() {
  var vol = 0, days = {};
  Object.keys(D.logs || {}).forEach(function (date) {
    var lg = D.logs[date];
    if (!lg || !lg.ex) return;
    var done = false;
    Object.keys(lg.ex).forEach(function (eid) {
      (lg.ex[eid] || []).forEach(function (s) {
        if (!s || !s.d) return;
        done = true;
        var w = num(s.w), r = num(s.r);
        if (w > 0 && r > 0) vol += w * r;
      });
    });
    if (done) days[date] = true;
  });
  var today = ds(), week = 0;
  for (var i = 0; i < 7; i++) if (days[addD(today, -i)]) week++;
  var streak = 0, d0 = days[today] ? today : addD(today, -1);
  while (days[d0]) { streak++; d0 = addD(d0, -1); }
  return { week: week, streak: streak, volume: vol / 1000 };
}

/* 顶栏头像：名字首字 / 人形；登录态右下荧光点，离线变灰 */
function mePaintEntry() {
  var mbtn = document.getElementById("btnMusic");
  if (mbtn) mbtn.classList.toggle("on", U.tab === "music");
  var btn = document.getElementById("btnMe");
  if (!btn) return;
  var p = meReadProfile();
  var logged = meLogged();
  /* 未登录一律用人形图标：本机有档案也不把名字首字放到顶栏 */
  var name = logged && p && p.name ? String(p.name).trim() : "";
  var ini = document.getElementById("meAvaIni");
  var ic = document.getElementById("meAvaIc");
  var dot = document.getElementById("meAvaDot");
  if (name) {
    ini.textContent = name.charAt(0).toUpperCase();
    ini.hidden = false;
    /* SVG 元素没有 hidden IDL 属性，用 style 控制 */
    ic.style.display = "none";
  } else {
    ini.hidden = true;
    ic.style.display = "";
  }
  if (dot) {
    dot.hidden = !logged;
    dot.className = "me-ava-dot" + (logged && !meOnline() ? " off" : "");
  }
}

function meRow(ic, title, sub, right, act, extra) {
  return '<button class="me-row" ' + (act ? 'data-me="' + act + '"' : "") + '>' +
    '<span class="me-row-ic">' + ic + "</span>" +
    '<span class="me-rl"><span class="me-rt">' + esc(title) + "</span>" +
    (sub ? '<span class="me-rs">' + sub + "</span>" : "") + "</span>" +
    (right || "") + (act ? '<span class="me-chev">›</span>' : "") + "</button>";
}

function meHTML() {
  var p = meReadProfile();
  var logged = meLogged();
  var online = meOnline();
  var full = meProfileFull(p);
  var loading = !U.authReady;
  var st = meStats();

  var name = full ? p.name : (logged ? "我的账号" : "本地模式");
  var initial = full ? String(p.name).trim().charAt(0).toUpperCase() : "";
  var meta = "";
  if (!U.authReady) meta = "正在载入…";
  else if (full) {
    var effW = meEffectiveWeight(p);
    var bs = D.settings || {};
    var mSex = bs.sex === "female" ? "女" : (bs.sex === "male" ? "男" : (p.sex === "female" ? "女" : "男"));
    var mAge = num(bs.bodyAge) || meAgeOf(p.birth);
    var mH = num(bs.bodyHeight) || p.height;
    meta = mSex +
      (mAge != null ? " · " + Math.round(mAge) + " 岁" : "") +
      " · " + mH + " cm · " + (effW != null ? effW.toFixed(1) + " kg" : "体重未填");
  } else if (logged) {
    meta = '<button class="me-fix" data-me="editProfile">补全档案 ›</button>';
  } else {
    meta = "训练记录保存在本机";
  }

  var wk = loading ? "—" : st.week;
  var sk = loading ? "—" : st.streak;
  var vt = loading ? "—" : st.volume.toFixed(1);

  var h = '<div class="me-hero">' +
    '<svg class="me-hero-mark" viewBox="0 0 451 464" aria-hidden="true"><use href="#ahMark"></use></svg>' +
    '<div class="me-hero-top">' +
      '<div class="me-hero-av"><span>' + (initial || '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20.2c.6-3.4 3.3-5.2 7-5.2s6.4 1.8 7 5.2"/></svg>') + "</span></div>" +
      '<div class="me-hero-info"><div class="me-hero-name">' + esc(name) + "</div>" +
        '<div class="me-hero-meta">' + meta + "</div></div>" +
      (logged ? '<button class="me-hero-edit" data-me="editProfile">编辑</button>' : "") +
    "</div>" +
    '<div class="me-hero-stats">' +
      '<div class="st"><b>' + wk + '<em>次</em></b><span>本周训练</span></div>' +
      '<div class="st hi"><b>' + sk + '<em>天</em></b><span>连续</span></div>' +
      '<div class="st"><b>' + vt + '<em>t</em></b><span>累计容量</span></div>' +
    "</div></div>";

  /* 我的档案 */
  var effWRow = meEffectiveWeight(p);
  var bsRow = D.settings || {};
  /* v99：本地模式（没登录 / 没走引导）在「身体数据」里存过也算填过 —— 不再永远显示「未填写」 */
  var bodySaved = !!(bsRow.bodyFilled || full);
  var pv = bodySaved ? ((num(bsRow.bodyHeight) || (p && p.height) || 181) + " cm · " + (effWRow != null ? effWRow.toFixed(1) + " kg" : "体重未填") +
    (num(bsRow.bodyWaist) > 0 ? " · 腰围 " + fmt(bsRow.bodyWaist, 1) + " cm" : "")) : "未填写";
  var goalRs = "蛋白 " + (D.settings.proteinTarget || "—") + " g · 目标 " + fmt(D.settings.weightTarget, 1) + " kg";
  h += '<div class="me-sec"><div class="me-sec-t">我的档案</div><div class="me-card">' +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.2v15.6M8.6 7.6L12 4.2l3.4 3.4M8.6 16.4L12 19.8l3.4-3.4"/></svg>',
      "身体数据", pv, "", "bodyData") +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.6"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>',
      "训练与饮食目标", goalRs, "", "goals") +
    (logged
      ? meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="6.5" y="2.8" width="11" height="18.4" rx="3"/><path d="M10.6 18.6h2.8"/></svg>',
        "手机号", Auth.maskPhone((Auth.user() || {}).phone || ""),
        '<span class="me-sess' + (online ? "" : " off") + '"><i></i>' + (online ? "已登录" : "离线") + "</span>", "")
      : meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="6.5" y="2.8" width="11" height="18.4" rx="3"/><path d="M10.6 18.6h2.8"/></svg>',
        "手机号登录", "登录后可在新手机上找回记录", "", "login")) +
    "</div></div>";

  /* 偏好 */
  var themeTxt = { light: "浅色", dark: "深色", auto: "跟随系统" }[getThemeMode()] || "跟随系统";
  var fbTxt = (D.settings.haptic !== false ? "震动开" : "震动关") + " · " +
    (D.settings.voice !== false ? "语音开" : "语音关");
  h += '<div class="me-sec"><div class="me-sec-t">偏好</div><div class="me-card">' +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v8.5h8.5"/></svg>', "外观", themeTxt, "", "prefsTheme") +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 16.5v-4.8a5.5 5.5 0 0 1 11 0v4.8l1.6 2.2H4.9z"/><path d="M10.2 21a2 2 0 0 0 3.6 0"/></svg>', "提醒与反馈", fbTxt, "", "prefsFeedback") +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h9"/></svg>', "列表显示", D.settings.showRir ? "显示 RIR 列" : "不显示 RIR 列", "", "prefsRecords") +
    "</div></div>";

  /* 数据（离线时备份置灰） */
  var offCls = online ? "" : " me-row-off";
  h += '<div class="me-sec"><div class="me-sec-t">数据</div><div class="me-card">' +
    '<button class="me-row' + offCls + '" data-me="export"><span class="me-row-ic">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M8 8l4-4 4 4"/><path d="M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15"/></svg></span>' +
      '<span class="me-rl"><span class="me-rt">导出备份</span><span class="me-rs">' + (online ? "保存到文件" : "离线，暂不可用") + "</span></span>" +
      '<span class="me-chev">›</span></button>' +
    '<button class="me-row' + offCls + '" data-me="import"><span class="me-row-ic">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12M8 12l4 4 4-4"/><path d="M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15"/></svg></span>' +
      '<span class="me-rl"><span class="me-rt">导入备份</span></span><span class="me-chev">›</span></button>' +
    "</div></div>";

  /* 关于 */
  h += '<div class="me-sec"><div class="me-sec-t">关于</div><div class="me-card">' +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v6M12 7.6v.2"/></svg>', "版本 1.4.0", "已是最新", "", "") +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5a3 3 0 0 1-3 3H9l-4 3v-12a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3z"/></svg>', "意见反馈", "", "", "feedback") +
    meRow('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5l7 3v5c0 4.2-3 7.7-7 9-4-1.3-7-4.8-7-9v-5z"/></svg>', "隐私与条款", "", "", "privacy") +
    "</div></div>";

  if (logged) h += '<div class="me-quit"><button data-me="logout">退出登录</button></div>';
  h += '<div class="me-ver">AH FITNESS · 1.4.0 (B46)</div>';
  return h;
}

function meRender() {
  var el = document.getElementById("meScroll");
  if (el) el.innerHTML = meHTML();
  mePaintEntry();
}

function meOpenPage() {
  if (meOpen) return;
  meOpen = true;
  var sec = document.getElementById("pgMe");
  var sc = document.getElementById("meScroll");
  meRender();
  document.body.classList.add("in-me");
  if (sec) sec.setAttribute("aria-hidden", "false");
  if (sc) sc.scrollTop = 0;
  try { history.pushState({ me: 1 }, "", location.href); } catch (e) {}
}
function meClosePage(fromPop) {
  if (!meOpen) return;
  meOpen = false;
  var sec = document.getElementById("pgMe");
  document.body.classList.remove("in-me");
  if (sec) sec.setAttribute("aria-hidden", "true");
  if (!fromPop && history.state && history.state.me) {
    try { history.back(); } catch (e) {}
  }
}
window.addEventListener("resize", function () {
  if (READY && U.tab === "cal" && U.calSeg === "month") calSyncHeight(false);
});
window.addEventListener("popstate", function () { if (meOpen) meClosePage(true); });

document.getElementById("meBack").addEventListener("click", function () { meClosePage(false); });
document.getElementById("pgMe").addEventListener("click", function (e) {
  var t = e.target.closest("[data-me]");
  if (!t) return;
  var act = t.getAttribute("data-me");
  if (act === "body") { meClosePage(false); switchTab("body"); return; }
  if (act === "bodyData") { bodyDataSheet(); return; }
  if (act === "goals") { goalSheet(); return; }
  if (act === "login") {
    if (window.AuthUI) AuthUI.open();
    return;
  }
  if (act === "prefs") { settingsSheet(false); return; }
  if (act === "prefsTheme") { settingsSheet(false, "theme"); return; }
  if (act === "prefsFeedback") { settingsSheet(false, "feedback"); return; }
  if (act === "prefsRecords") { settingsSheet(false, "records"); return; }
  if (act === "editProfile") {
    if (!meLogged()) return;
    if (window.AuthUI) AuthUI.open({ profile: true });
    return;
  }
  if (act === "export" || act === "import") {
    if (!meOnline()) { toast("离线状态，暂不可用"); return; }
    if (act === "export") doExport(); else doImport();
    return;
  }
  if (act === "logout") {
    Auth.logout().then(function () {
      toast("已退出登录");
      meRender();
    });
    return;
  }
  if (act === "feedback" || act === "privacy") { toast("即将开放"); return; }
});

document.getElementById("btnMe").addEventListener("click", meOpenPage);
window.addEventListener("ah-auth-changed", function () { mePaintEntry(); if (meOpen) meRender(); });
window.addEventListener("ah-profile-saved", function () {
  /* 在「我的」里编辑档案后，同步身体数据 / 今天体重，并重算目标 */
  var p = meReadProfile();
  var w = p && p.weight != null ? parseFloat(p.weight) : NaN;
  if (D.settings) {
    if (p && (p.sex === "male" || p.sex === "female")) D.settings.sex = p.sex;
    if (p && num(p.height) >= 100) D.settings.bodyHeight = Math.round(num(p.height));
    if (!isNaN(w) && w > 20 && w < 300) {
      var t = ds(), v = Math.round(w * 10) / 10;
      if (D.weight[t] !== v) { D.weight[t] = v; save("weight"); }
      D.settings.bodyWeight = v;
    }
    recalcTargetsFromBody();
  }
  mePaintEntry(); if (meOpen) meRender(); if (READY) render();
});
window.addEventListener("online", function () { mePaintEntry(); if (meOpen) meRender(); });
window.addEventListener("offline", function () { mePaintEntry(); if (meOpen) meRender(); });

/* ============================================================
   12b. Apple Music
   ------------------------------------------------------------
   iOS 原生壳通过 window.webkit.messageHandlers.music 提供 MusicKit 桥；
   浏览器 / PWA 没有原生桥时，只显示「需要在 iOS App 内使用」，
   不会伪造授权成功，也不影响任何训练功能。
   ============================================================ */
var Music = (function () {
  var M = {
    open: false, status: "loading", canPlay: false, subKnown: false,
    kind: "songs", q: "", results: { songs: [], albums: [], playlists: [], artists: [] },
    loading: false, searched: false, error: "", busy: false, fallback: false,
    home: { playlists: [], songs: [], albums: [], storefront: "" }, homeLoading: false, homeLoaded: false, chartLoading: null,
    player: { hasItem: false, title: "", artist: "", artwork: "", album: "", isPlaying: false, status: "stopped", time: 0, duration: 0, key: "" },
    searchOpen: false, list: null, listSeq: 0, searchSeq: 0,
    npOpen: false, npLyric: false, npQueue: false, npMore: false, seeking: false, npKey: "", npClosing: false,
    queue: [], queueIndex: -1, currentSong: null, lastTrackKey: ""
  };
  var waiter = {}, reqSeq = 0, searchT = null;
  var previewAudio = null, previewQueue = [], previewIndex = -1;
  var recentList = [], searchHist = [], transCache = {}, favorites = [];
  try { recentList = JSON.parse(localStorage.getItem("ah_music_recent") || "[]") || []; } catch (e) {}
  try { searchHist = JSON.parse(localStorage.getItem("ah_music_hist") || "[]") || []; } catch (e) {}
  try { transCache = JSON.parse(localStorage.getItem("ah_lyric_trans") || "{}") || {}; } catch (e) {}
  try { favorites = JSON.parse(localStorage.getItem("ah_music_fav") || "[]") || []; } catch (e) {}
  function recentNorm(s) { return String(s || "").trim().toLowerCase(); }
  /* 老数据里同一首歌可能因为来源 id 不同出现多条：读入时按「歌名 + 歌手」去重 */
  (function () {
    var out = [], seen = {};
    recentList.forEach(function (x) {
      if (!x || !x.title) return;
      var k = recentNorm(x.title) + "\u0001" + recentNorm(x.artist);
      if (seen[k]) return;
      seen[k] = 1; out.push(x);
    });
    recentList = out.slice(0, 20);
  })();
  function saveLS(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var S_HEART_PATH = "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z";
  var S_HEART = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="' + S_HEART_PATH + '"/></svg>';
  var S_HEART_ON = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="' + S_HEART_PATH + '"/></svg>';
  var S_SHUFFLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 4h4v4M4 20l16-16M16 20h4v-4M4 4l5 5M15 15l5 5"/></svg>';
  var STAR_PATH = "M50 6l13.4 27.2 30 4.4-21.7 21.2 5.1 29.9L50 75.6 23.2 88.7l5.1-29.9L6.6 37.6l30-4.4z";
  var STAR_BIG = '<svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true"><path d="' + STAR_PATH + '"/></svg>';
  var STAR_SMALL = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4 6.2 20.5l1.1-6.5L2.6 9.4l6.5-.9z"/></svg>';
  var S_MORE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';
  var S_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  var S_QUOTE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.5 6C6.5 7.4 4.8 9.8 4.8 13v5h5.6v-5.6H7.7c.1-1.5.8-2.7 2.3-3.6L9.5 6zm9 0c-3 1.4-4.7 3.8-4.7 7v5h5.6v-5.6h-2.7c.1-1.5.8-2.7 2.3-3.6L18.5 6z"/></svg>';
  var S_LIST = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1.2" fill="currentColor"/><circle cx="4" cy="12" r="1.2" fill="currentColor"/><circle cx="4" cy="18" r="1.2" fill="currentColor"/></svg>';

  function normalizeSong(it) {
    it = it || {};
    return {
      id: String(it.id == null ? "" : it.id),
      title: it.title || it.name || "",
      artist: it.artist || it.artistName || "",
      album: it.album || "",
      artwork: it.artwork || "",
      durationMs: Number(it.durationMs) || 0,
      previewUrl: it.previewUrl || "",
      url: it.url || ""
    };
  }
  function songKey(it) { return String((it && it.id) || "") + "\u0001" + ((it && it.title) || "") + "\u0001" + ((it && it.artist) || ""); }
  function isFav(it) {
    if (!it) return false;
    var id = String(it.id || ""), k = songKey(it);
    return favorites.some(function (x) { return (id && String(x.id) === id) || (x.title === it.title && (x.artist || "") === (it.artist || "")) || songKey(x) === k; });
  }
  function toggleFav(it) {
    if (!it || !it.title) return false;
    var s = normalizeSong(it);
    if (s.artwork && s.artwork.indexOf("data:") === 0) s.artwork = (recentList.filter(function (x) { return x.title === s.title; })[0] || {}).artwork || "";
    var on = isFav(s);
    if (on) {
      favorites = favorites.filter(function (x) {
        return !((s.id && String(x.id) === s.id) || (x.title === s.title && (x.artist || "") === (s.artist || "")));
      });
    } else {
      favorites = [s].concat(favorites).slice(0, 300);
    }
    saveLS("ah_music_fav", favorites);
    paintFavButtons();
    if (M.open && M.list && M.list.type === "fav") {
      M.list.songs = favorites.slice();
      keepScrollRender();
    } else if (M.open && !M.searchOpen && !M.list) keepScrollRender();
    return !on;
  }
  function favAttrs(it) {
    return ' data-music-fav="' + esc(String(it.id || "")) + '" data-f-title="' + esc(it.title || "") + '" data-f-artist="' + esc(it.artist || "") + '" data-f-album="' + esc(it.album || "") + '" data-f-artwork="' + esc(it.artwork || "") + '" data-f-dur="' + (Number(it.durationMs) || 0) + '" data-f-preview="' + esc(it.previewUrl || "") + '" data-f-url="' + esc(it.url || "") + '"';
  }
  function favLookup(btn) {
    return {
      id: btn.getAttribute("data-music-fav") || "", title: btn.getAttribute("data-f-title") || "",
      artist: btn.getAttribute("data-f-artist") || "", album: btn.getAttribute("data-f-album") || "",
      artwork: btn.getAttribute("data-f-artwork") || "", durationMs: Number(btn.getAttribute("data-f-dur")) || 0,
      previewUrl: btn.getAttribute("data-f-preview") || "", url: btn.getAttribute("data-f-url") || ""
    };
  }
  function favBtnHTML(it) {
    var on = isFav(it);
    return '<button class="music-fav' + (on ? " on" : "") + '"' + favAttrs(it) + ' aria-label="喜欢" aria-pressed="' + (on ? "true" : "false") + '">' + (on ? S_HEART_ON : S_HEART) + "</button>";
  }
  function paintFavButtons() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-music-fav]"), function (b) {
      var it = favLookup(b);
      var on = it && it.title ? isFav(it) : false;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.innerHTML = on ? S_HEART_ON : S_HEART;
    });
    var nbs = document.querySelectorAll("[data-music-fav-now]");
    if (nbs.length) {
      var cur = currentSongObj();
      var on2 = cur ? isFav(cur) : false;
      Array.prototype.forEach.call(nbs, function (nb) {
        nb.classList.toggle("on", on2);
        nb.setAttribute("aria-pressed", on2 ? "true" : "false");
        nb.innerHTML = on2 ? S_HEART_ON : S_HEART;
      });
    }
  }

  var NOTE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 17.5V6.2l9.5-2v10.6"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16" cy="15" r="2.5"/></svg>';
  var S_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2z"/></svg>';
  var S_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.3"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.3"/></svg>';
  var S_PREV = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2.2v14H6zM19 5.6v12.8a.9.9 0 0 1-1.35.77L8.2 13.1a1.3 1.3 0 0 1 0-2.2l9.45-6.07A.9.9 0 0 1 19 5.6z"/></svg>';
  var S_NEXT = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18 5h-2.2v14H18zM5 5.6v12.8a.9.9 0 0 0 1.35.77l9.45-6.07a1.3 1.3 0 0 0 0-2.2L6.35 4.83A.9.9 0 0 0 5 5.6z"/></svg>';

  function available() {
    return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.music);
  }
  /* 训练提示音走原生 AVAudioPlayer（mixWithOthers），才能和 Apple Music 混在一起不被打断 */
  function sfx(name, volume) {
    if (!available()) return false;
    call("sfx", { name: name || "beep", volume: volume == null ? 0.8 : volume });
    return true;
  }
  function call(action, args) {
    if (!available()) return Promise.resolve({ ok: false, error: "unsupported" });
    return new Promise(function (resolve) {
      var rid = "m" + (++reqSeq);
      waiter[rid] = resolve;
      try { window.webkit.messageHandlers.music.postMessage({ reqId: rid, action: action, args: args || {} }); }
      catch (e) { delete waiter[rid]; resolve({ ok: false, error: String(e) }); return; }
      setTimeout(function () { if (waiter[rid]) { delete waiter[rid]; resolve({ ok: false, error: "timeout" }); } }, 15000);
    });
  }
  window.__ahMusicCallback = function (m) {
    if (!m) return;
    if (m.event === "state" && m.state) { updatePlayer(m.state); return; }
    if (m.reqId && waiter[m.reqId]) { var f = waiter[m.reqId]; delete waiter[m.reqId]; f(m); }
  };
  var lastNativeSig = "";
  function pushNativePlayer() {
    try {
      var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ui;
      if (!h) return;
      var p = M.player;
      var sig = [p.hasItem ? 1 : 0, p.title, p.artist, p.artwork ? p.artwork.length + ":" + p.artwork.slice(0, 48) : "", p.isPlaying ? 1 : 0].join("\u0001");
      if (sig === lastNativeSig) return;
      lastNativeSig = sig;
      h.postMessage({ type: "music", state: { hasItem: p.hasItem, title: p.title, artist: p.artist, artwork: p.artwork, isPlaying: p.isPlaying } });
    } catch (e) {}
  }
  function updatePlayer(st) {
    if (!st) return;
    var p = M.player;
    var before = [p.hasItem ? 1 : 0, p.title, p.artist, p.artwork ? p.artwork.length : 0, p.album, p.isPlaying ? 1 : 0, p.status].join("\u0001");
    p.hasItem = !!st.hasItem;
    if (st.title !== undefined) p.title = st.title || "";
    if (st.artist !== undefined) p.artist = st.artist || "";
    /* 原生端只在切歌时带 artwork，轮询帧里不带，避免每 0.5 秒重复传图片 */
    if (st.artwork !== undefined) p.artwork = st.artwork || "";
    if (st.album !== undefined) p.album = st.album || "";
    p.isPlaying = !!st.isPlaying;
    p.status = st.status || "stopped";
    p.time = Number(st.time) || 0;
    if (st.duration !== undefined) p.duration = Number(st.duration) || 0;
    document.body.classList.toggle("has-music", p.hasItem);
    syncQueueToPlayer();
    var after = [p.hasItem ? 1 : 0, p.title, p.artist, p.artwork ? p.artwork.length : 0, p.album, p.isPlaying ? 1 : 0, p.status].join("\u0001");
    if (after !== before) paintPlayer();
    pushNativePlayer();
    lyricTrackChanged();
    paintNowLive();
    syncLyric();
    if (p.hasItem) {
      var tk = p.title + "\u0001" + (p.artist || "");
      if (tk !== M.lastTrackKey) {
        M.lastTrackKey = tk;
        var cs = currentSongObj();
        if (cs && cs.title) recordRecent(cs);
      }
    } else {
      M.lastTrackKey = "";
    }
  }
  window.__ahMusicUpdate = updatePlayer;
  function artHTML(url, cls) {
    if (url) return '<span class="music-art ' + (cls || "") + '"><img src="' + esc(url) + '" alt="" loading="lazy"></span>';
    return '<span class="music-art ph ' + (cls || "") + '">' + NOTE_SVG + "</span>";
  }
  function ctrlHTML(big) {
    var p = M.player;
    return '<button class="' + (big ? "mc-big" : "mc") + '" data-music-ctrl="prev" aria-label="上一首">' + S_PREV + "</button>" +
      '<button class="' + (big ? "mc-big main" : "mc main") + '" data-music-ctrl="toggle" aria-label="' + (p.isPlaying ? "暂停" : "播放") + '">' + (p.isPlaying ? S_PAUSE : S_PLAY) + "</button>" +
      '<button class="' + (big ? "mc-big" : "mc") + '" data-music-ctrl="next" aria-label="下一首">' + S_NEXT + "</button>";
  }
  function miniHTML() {
    var p = M.player;
    if (!p.hasItem || (!p.title && !p.isPlaying)) return "";
    return '<button class="mm-main" data-music-np-open="1" aria-label="打开正在播放">' +
      '<span class="mm-art">' + artHTML(p.artwork, "sm") + "</span>" +
      '<span class="mm-info"><b>' + esc(p.title || "正在播放") + "</b><span>" + esc(p.artist || "Apple Music") + "</span></span>" +
      "</button>" +
      '<div class="mm-ctrls">' +
        '<button class="mc main" data-music-ctrl="toggle" aria-label="' + (p.isPlaying ? "暂停" : "播放") + '">' + (p.isPlaying ? S_PAUSE : S_PLAY) + "</button>" +
        '<button class="mc" data-music-ctrl="next" aria-label="下一首">' + S_NEXT + "</button>" +
      "</div>";
  }
  function nowHTML() {
    var p = M.player;
    if (!p.hasItem) return "";
    return '<div class="music-now card"><div class="card-pad mn-row">' +
      artHTML(p.artwork, "md") +
      '<div class="mn-info"><b>' + esc(p.title || "正在播放") + "</b><span>" + esc(p.artist || "Apple Music") + "</span></div>" +
      '<div class="mn-ctrls">' + ctrlHTML(false) + "</div>" +
      '</div></div>';
  }
  function focusHTML() {
    var p = M.player;
    if (!p.hasItem || (!p.title && !p.isPlaying)) return "";
    return artHTML(p.artwork, "xs") +
      '<div class="fm-info"><b>' + esc(p.title || "正在播放") + '</b><span>' + esc(p.artist || "Apple Music") + "</span></div>" +
      '<div class="fm-ctrls">' + ctrlHTML(false) + "</div>";
  }
  /* ---- 歌词：多源匹配（原生 LRCLIB → QQ音乐 → 网易云；网页兜底 LRCLIB），按播放器时间滚动 ---- */
  var L = { key: "", lines: [], loading: false, error: "", source: "", idx: -1, offset: 0, translate: false, trBusy: false, synced: true, durUsed: -1, seq: 0 };
  try { L.offset = parseFloat(localStorage.getItem("ah_lyric_offset") || "0") || 0; } catch (e) {}
  var lyricCache = {};
  var LYRIC_LS = "ah_lyric_cache_v1";
  var LYRIC_PROXY = window.AH_LYRIC_PROXY || ""; /* 预留：形如 https://xxx/lyric?title=&artist=&duration= */
  /* 老用户：把之前找到过的歌词从本地缓存读回来，同一首歌下次秒开 */
  try {
    var lcSaved = JSON.parse(localStorage.getItem(LYRIC_LS) || "null");
    if (lcSaved && typeof lcSaved === "object") {
      Object.keys(lcSaved).forEach(function (k) {
        var v = lcSaved[k];
        if (v && v.lines && v.lines.length) lyricCache[k] = v;
      });
    }
  } catch (e) {}
  function saveLyricCache() {
    try {
      var ks = Object.keys(lyricCache);
      if (ks.length > 40) {
        ks.slice(0, ks.length - 40).forEach(function (k) { delete lyricCache[k]; });
      }
      localStorage.setItem(LYRIC_LS, JSON.stringify(lyricCache));
    } catch (e) {}
  }
  function fetchLyric(isRetry) {
    var p = M.player;
    if (!p.title) return;
    var seq = ++L.seq;
    if (isRetry) { L.lines = []; L.source = ""; L.synced = true; }
    L.loading = true;
    L.error = "";
    L.durUsed = Number(p.duration) || 0;
    paintLyric(true);
    requestLyric(L.key, p.title, p.artist, p.album, p.duration, seq);
  }

  function lyricTrackChanged() {
    var p = M.player;
    if (!p.title) return false;
    var k = p.title + "\u0001" + (p.artist || "");
    if (k === L.key) {
      /* 刚开播时拿到的时长可能还是 0：等真实时长到了，对没搜到的歌自动补查一次 */
      if (!L.loading && !L.lines.length && (Number(p.duration) || 0) >= 5 && (L.durUsed || 0) < 5) {
        fetchLyric(true);
      }
      return false;
    }
    L.key = k; L.idx = -1; L.error = ""; L.durUsed = -1;
    var hit = lyricCache[k];
    if (hit) {
      L.loading = false;
      applyLyric(hit);
      return true;
    }
    L.lines = []; L.source = ""; L.synced = true;
    fetchLyric(false);
    return true;
  }
  function applyLyric(pack) {
    L.loading = false;
    L.lines = (pack && pack.lines) || [];
    L.source = (pack && pack.source) || "";
    L.synced = !(pack && pack.synced === false);
    L.error = L.lines.length ? "" : "没有找到这首歌的歌词";
    L.idx = -1;
    paintLyric(true);
    syncLyric(true);
    if (L.translate) queueLyricTranslations();
  }
  function parseLRC(text) {
    var out = [], re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var s = line.trim(), stamps = [], m, start = 0;
      while (true) {
        re.lastIndex = start;
        m = re.exec(s);
        if (!m || m.index !== start) break;
        var frac = m[3] ? Number(m[3]) / Math.pow(10, m[3].length) : 0;
        stamps.push(Number(m[1]) * 60 + Number(m[2]) + frac);
        start = re.lastIndex;
      }
      if (!stamps.length) return;
      var txt = s.slice(start).trim();
      if (!txt) return;
      stamps.forEach(function (t) { out.push({ t: t, text: txt }); });
    });
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  }
  function packFrom(d, synced) {
    if (!d) return null;
    var src = d.source ? String(d.source) : "LRCLIB";
    var sy = d.syncedLyrics || "";
    if (!sy && synced && typeof d.raw === "string") sy = d.raw;
    if (sy) {
      var lines = parseLRC(sy);
      if (lines.length) return { lines: lines, source: src + " · 同步", synced: true };
    }
    /* 只有纯文本歌词（没有时间轴）：也展示出来，只是不随播放滚动高亮 */
    var pl = d.plainLyrics || sy || (typeof d.raw === "string" ? d.raw : "");
    if (pl) {
      var plLines = parseLRC(pl);
      if (plLines.length) return { lines: plLines, source: src + " · 同步", synced: true };
      var rawLines = String(pl).split(/\r?\n/).map(function (x) { return x.trim(); })
        .filter(function (x) { return x && !/^\[[a-z]{2,4}:.*\]$/i.test(x); });
      if (rawLines.length) {
        return { lines: rawLines.map(function (x) { return { t: -1, text: x }; }), source: src, synced: false };
      }
    }
    return null;
  }
  function requestLyric(key, title, artist, album, duration, seq) {
    var dur = Math.round(Number(duration) || 0);
    function finish(pack) {
      if (seq != null && seq !== L.seq) return;       /* 已经切歌 / 重新查找过，丢弃旧结果 */
      if (key !== L.key) return;
      if (pack && pack.lines && pack.lines.length) {
        lyricCache[key] = pack;
        saveLyricCache();
      }
      applyLyric(pack);
    }
    function search() {
      /* 原生 URLSession 拉歌词：LRCLIB → QQ音乐 → 网易云，不受 WebView CORS / 网络拦截影响 */
      if (available()) {
        call("lyricSearch", { title: title, artist: artist, album: album, duration: dur }).then(function (res) {
          var pack = (res.ok && res.data) ? packFrom(res.data, !!res.data.syncedLyrics) : null;
          finish(pack);
        });
        return;
      }
      if (LYRIC_PROXY) {
        var pu = LYRIC_PROXY + (LYRIC_PROXY.indexOf("?") >= 0 ? "&" : "?") +
          "title=" + encodeURIComponent(title) + "&artist=" + encodeURIComponent(artist) + "&duration=" + dur;
        fetch(pu).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
          var pack = d && packFrom(d, true);
          if (pack) { finish(pack); return; }
          lrclibSearch(finish, title, artist, dur);
        }).catch(function () { lrclibSearch(finish, title, artist, dur); });
        return;
      }
      lrclibSearch(finish, title, artist, dur);
    }
    /* 原生环境：直接交给原生桥做多源查找（LRCLIB → QQ音乐 → 网易云），
       不要先在 WebView 里 fetch —— 跨域/网络拦截会让歌词一直卡在「匹配中」 */
    if (available()) { search(); return; }
    if (dur < 5) { search(); return; }
    var gu = "https://lrclib.net/api/get?track_name=" + encodeURIComponent(title) +
      "&artist_name=" + encodeURIComponent(artist) + "&duration=" + dur +
      (album ? "&album_name=" + encodeURIComponent(album) : "");
    fetch(gu).then(function (r) { return r.status === 200 ? r.json() : null; }).then(function (d) {
      var pack = d && packFrom(d, !!d.syncedLyrics);
      if (pack) finish(pack); else search();
    }).catch(search);
  }
  function lrclibSearch(finish, title, artist, dur) {
    function clean(s) {
      return String(s || "")
        .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, " ")
        .replace(/\s+-\s+.*$/, "")
        .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, "")
        .replace(/[《》]/g, "")
        .trim();
    }
    var ct = clean(title) || title;
    var ca = String(artist || "").split(/\s*[\/&,，、;；]\s*/)[0].trim();
    var qs = [
      "track_name=" + encodeURIComponent(title) + "&artist_name=" + encodeURIComponent(artist),
      "track_name=" + encodeURIComponent(ct) + "&artist_name=" + encodeURIComponent(ca),
      "q=" + encodeURIComponent((ct + " " + ca).trim()),
      "q=" + encodeURIComponent(ct)
    ];
    var qi = 0;
    function next() {
      if (qi >= qs.length) { finish(null); return; }
      var su = "https://lrclib.net/api/search?" + qs[qi++];
      fetch(su).then(function (r) { return r.ok ? r.json() : []; }).then(function (arr) {
        var list = Array.isArray(arr) ? arr : [], pick = null;
        if (dur >= 5) list.forEach(function (x) { if (!pick && x.syncedLyrics && x.duration && Math.abs(Number(x.duration) - dur) <= 4) pick = x; });
        if (!pick) list.forEach(function (x) { if (!pick && x.syncedLyrics) pick = x; });
        if (!pick) list.forEach(function (x) { if (!pick && x.plainLyrics) pick = x; });
        if (pick) { finish(packFrom(pick, !!pick.syncedLyrics)); return; }
        next();
      }).catch(next);
    }
    next();
  }
  function needsTrans(text) {
    return !/[\u3400-\u9fff\uf900-\ufaff]/.test(String(text || ""));
  }
  function lyricOffsetLabel() {
    return L.offset ? (L.offset > 0 ? "+" : "") + L.offset + "s" : "同步";
  }
  function lyricHTML() {
    if (!M.player.hasItem) return "";
    var h = '<div class="music-lyric card"><div class="ly-head"><b>歌词</b><span class="ly-src">' +
      esc(L.source || (L.loading ? "匹配中" : "")) + '</span>' +
      '<span class="ly-tools">' +
        '<button class="ly-tool' + (L.translate ? " on" : "") + '" data-music-lyric-trans="1">' + (L.translate ? "译文开" : "翻译") + "</button>" +
        (L.synced === false ? "" :
          '<button class="ly-tool" data-lyric-off="-0.5" aria-label="歌词提前 0.5 秒">−0.5</button>' +
          '<span class="ly-off" id="lyOff">' + esc(lyricOffsetLabel()) + "</span>" +
          '<button class="ly-tool" data-lyric-off="0.5" aria-label="歌词延后 0.5 秒">+0.5</button>') +
      "</span></div>";
    if (L.loading) h += '<div class="ly-empty">正在查找歌词…</div>';
    else if (!L.lines.length) h += '<div class="ly-empty"><span>' + esc(L.error || "暂无歌词") + '</span><button class="ly-retry" data-music-lyric-retry="1">重新查找</button></div>';
    else {
      h += '<div class="ly-body' + (L.synced === false ? " plain" : "") + '" id="lyBody">' + L.lines.map(function (l, i) {
        var tr = L.translate ? (transCache[l.text] || "") : "";
        return '<p class="ly-line" data-ly="' + i + '"><span class="ly-orig">' + esc(l.text) + "</span>" +
          (tr ? '<small class="ly-tr">' + esc(tr) + "</small>" : "") + "</p>";
      }).join("") + "</div>";
    }
    return h + "</div>";
  }
  function shiftLyric(delta) {
    L.offset = Math.round(clamp((L.offset || 0) + delta, -10, 10) * 10) / 10;
    try { localStorage.setItem("ah_lyric_offset", String(L.offset)); } catch (e) {}
    var el = document.getElementById("lyOff");
    if (el) el.textContent = lyricOffsetLabel();
    syncLyric(true);
  }
  function applyTranslationToDom(idx, text) {
    var p = document.querySelector('.ly-line[data-ly="' + idx + '"]');
    if (!p) return;
    var sm = p.querySelector(".ly-tr");
    if (!sm) { sm = document.createElement("small"); sm.className = "ly-tr"; p.appendChild(sm); }
    sm.textContent = text;
  }
  function webTranslate(text, cb) {
    fetch("https://api.mymemory.translated.net/get?q=" + encodeURIComponent(text) + "&langpair=en|zh-CN")
      .then(function (r) { return r.json(); })
      .then(function (j) { cb((j && j.responseData && j.responseData.translatedText) || ""); })
      .catch(function () { cb(""); });
  }
  function translateLine(text) {
    return new Promise(function (resolve) {
      if (available()) {
        call("translate", { text: text, from: "en", to: "zh-CN" }).then(function (res) {
          if (res.ok && res.data && res.data.text) resolve(res.data.text);
          else webTranslate(text, resolve);
        });
        return;
      }
      webTranslate(text, resolve);
    });
  }
  function saveTransCache() {
    var ks = Object.keys(transCache);
    if (ks.length > 800) {
      ks.slice(0, ks.length - 800).forEach(function (k) { delete transCache[k]; });
    }
    saveLS("ah_lyric_trans", transCache);
  }
  function queueLyricTranslations() {
    if (L.trBusy || !L.translate) return;
    var todo = [];
    L.lines.forEach(function (l) {
      if (needsTrans(l.text) && !transCache[l.text]) todo.push(l);
    });
    todo = todo.slice(0, 80);
    if (!todo.length) return;
    L.trBusy = true;
    var i = 0;
    function next() {
      if (!L.translate || i >= todo.length) { L.trBusy = false; return; }
      var line = todo[i++];
      translateLine(line.text).then(function (tr) {
        if (tr) {
          transCache[line.text] = tr;
          saveTransCache();
          var idx = L.lines.indexOf(line);
          if (idx >= 0) applyTranslationToDom(idx, tr);
        }
        setTimeout(next, 60);
      });
    }
    next();
  }
  function toggleLyricTrans() {
    L.translate = !L.translate;
    paintLyric(true);
    if (L.translate) queueLyricTranslations();
  }
  function paintLyric(rebuild) {
    var slot = document.getElementById("musicLyricSlot");
    if (!slot) return;
    if (rebuild) { slot.innerHTML = lyricHTML(); L.idx = -1; }
    syncLyric(true);
  }
  function syncLyric(force) {
    if (!L.lines.length || L.synced === false) return;
    var box = document.getElementById("lyBody");
    if (!box) return;
    var t = (Number(M.player.time) || 0) - (L.offset || 0);
    var lo = 0, hi = L.lines.length - 1, idx = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (L.lines[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (!force && idx === L.idx) return;
    L.idx = idx;
    var rows = box.children;
    for (var i = 0; i < rows.length; i++) rows[i].classList.toggle("on", i === idx);
    if (idx >= 0 && rows[idx]) {
      var top = rows[idx].offsetTop - box.clientHeight / 2 + rows[idx].clientHeight / 2;
      box.scrollTop = Math.max(0, top);
    }
  }

  function paintPlayer() {
    var mini = document.getElementById("musicMini");
    if (mini) {
      var h = miniHTML();
      if (mini.innerHTML !== h) mini.innerHTML = h;
      mini.hidden = !h;
    }
    var bar = document.getElementById("focusMusicBar");
    if (bar) {
      var fh = focusHTML();
      if (bar.innerHTML !== fh) bar.innerHTML = fh;
    }
    paintNowLive();
  }
  window.__ahMusicPaint = paintPlayer;

  /* ================= 播放队列 / 正在播放 / 主页 / 列表页 ================= */
  function currentSongObj() {
    var p = M.player;
    if (!p.hasItem) return null;
    var hit = null;
    (M.queue || []).some(function (x) {
      if (x.title === p.title && (!p.artist || !x.artist || x.artist === p.artist)) { hit = x; return true; }
      return false;
    });
    if (!hit && M.currentSong && M.currentSong.title === p.title) hit = M.currentSong;
    if (hit) return normalizeSong(hit);
    return normalizeSong({
      title: p.title || "", artist: p.artist || "", album: p.album || "",
      artwork: (p.artwork && p.artwork.indexOf("data:") !== 0) ? p.artwork : "",
      durationMs: Math.round((Number(p.duration) || 0) * 1000)
    });
  }
  function syncQueueToPlayer() {
    var p = M.player;
    if (!p.title) return;
    if (M.queue && M.queue.length) {
      for (var i = 0; i < M.queue.length; i++) {
        var x = M.queue[i];
        if (x.title === p.title && (!p.artist || !x.artist || x.artist === p.artist)) { M.queueIndex = i; M.currentSong = x; return; }
      }
    }
    if (M.currentSong && M.currentSong.title === p.title) return;
    M.currentSong = normalizeSong({ title: p.title, artist: p.artist, album: p.album, durationMs: Math.round((Number(p.duration) || 0) * 1000) });
  }
  function songsForCtx(ctx) {
    if (ctx === "home") return (M.home.songs || []).map(normalizeSong);
    if (ctx === "fav") return favorites.slice();
    if (ctx === "recent") return recentList.map(normalizeSong);
    if (ctx === "list") return (M.list && M.list.songs) || [];
    if (ctx === "search") return ((M.results && M.results.songs) || []).map(normalizeSong);
    if (ctx === "queue") return (M.queue || []).slice();
    return [];
  }
  function playSongList(songs, startIdx) {
    songs = (songs || []).filter(function (s) { return s && (s.id || s.previewUrl); }).map(normalizeSong);
    if (!songs.length) { toast("没有可播放的歌曲"); return; }
    var idx = Math.max(0, Math.min(songs.length - 1, startIdx || 0));
    M.queue = songs;
    M.queueIndex = idx;
    M.currentSong = songs[idx];
    recordRecent(M.currentSong);
    if (!M.pvById) M.pvById = {};
    songs.forEach(function (s) { if (s.id) M.pvById[s.id] = s; });
    if (available()) {
      var ids = songs.filter(function (s) { return s.id; }).map(function (s) { return s.id; }).slice(0, 80);
      playCatalogSong(songs[idx].id, ids).then(function (ok) {
        if (ok) return;
        if (songs[idx].previewUrl) legacyPlayPreview(songs[idx].id);
        else if (songs[idx].id) lookupAndPreview(songs[idx].id);
      });
      return;
    }
    previewQueue = songs.filter(function (s) { return s.previewUrl; });
    if (previewQueue.length) {
      previewIndex = previewQueue.findIndex(function (x) { return x.id === songs[idx].id; });
      if (previewIndex < 0) previewIndex = 0;
      startPreview();
    } else {
      toast("完整播放需要在 iPhone 上的 AH Fitness App 里使用");
    }
  }
  function npFmt(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }
  var S_SRCH_MINI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.2 4.2"/></svg>';
  var S_COPY_MINI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 5.5H7a2.5 2.5 0 0 0-2.5 2.5v7.5"/></svg>';
  var S_X_MINI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  function heartPop(el) {
    if (!el || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
    el.classList.remove("pop");
    void el.offsetWidth;
    el.classList.add("pop");
    setTimeout(function () { el.classList.remove("pop"); }, 460);
  }
  function copyText(t) {
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
        toast("已复制");
      } catch (e) { toast("复制失败"); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(function () { toast("已复制"); }, fallback);
    } else fallback();
  }
  function postNativeNowPlaying(on) {
    try {
      var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ui;
      if (h) h.postMessage({ type: "nowplaying", on: !!on });
    } catch (e) {}
  }
  function renderNowPlaying() {
    var el = document.getElementById("pgNowPlaying");
    if (!el) return;
    var p = M.player;
    if (!p.hasItem) { el.innerHTML = ""; return; }
    el.classList.toggle("lyrics-on", !!M.npLyric);
    var cur = currentSongObj() || normalizeSong({ title: p.title, artist: p.artist, artwork: p.artwork });
    var fav = isFav(cur);
    var art = p.artwork || cur.artwork || "";
    var artInner = art ? '<img src="' + esc(art) + '" alt="">' : '<span class="np-art-ph">' + NOTE_SVG + "</span>";
    var h = '<div class="np-bg"' + (art ? ' style="background-image:url(\'' + esc(art.replace(/'/g, "%27").replace(/\)/g, "%29")) + '\')"' : "") + "></div>";
    h += '<div class="np-top">' +
      '<button class="np-topbtn np-down" data-np-close="1" aria-label="收起">' + S_DOWN + "</button>" +
      '<span class="np-kicker">正在播放</span>' +
      '<button class="np-topbtn' + (M.npQueue ? " on" : "") + '" data-np-queue="1" aria-label="播放队列">' + S_LIST + "</button></div>";
    h += '<div class="np-scroll">';
    /* 歌词模式下顶部的迷你歌曲信息（专辑封面缩到左上角） */
    h += '<div class="np-minihead"><span class="np-mini-art">' + (art ? '<img src="' + esc(art) + '" alt="">' : NOTE_SVG) + "</span>" +
      '<div class="np-mini-info"><b>' + esc(p.title || "正在播放") + "</b><span>" + esc(p.artist || "Apple Music") + "</span></div>" +
      '<button class="np-like' + (fav ? " on" : "") + '" data-music-fav-now="1" aria-label="喜欢" aria-pressed="' + (fav ? "true" : "false") + '">' + (fav ? S_HEART_ON : S_HEART) + "</button></div>";
    h += '<div class="np-art" id="npArt">' + artInner + "</div>";
    h += '<div class="np-title-row"><div class="np-title"><b>' + esc(p.title || "正在播放") + "</b><span>" + esc(p.artist || "Apple Music") + (p.album ? " — " + esc(p.album) : "") + "</span></div>" +
      '<button class="np-like' + (fav ? " on" : "") + '" data-music-fav-now="1" aria-label="喜欢" aria-pressed="' + (fav ? "true" : "false") + '">' + (fav ? S_HEART_ON : S_HEART) + "</button></div>";
    if (M.npLyric) h += '<div class="np-lyrics" id="musicLyricSlot"></div>';
    var dur = Number(p.duration) || 0, tm = Number(p.time) || 0;
    var pctNow = dur > 0 ? Math.max(0, Math.min(100, tm / dur * 100)) : 0;
    h += '<div class="np-progress"><input type="range" id="npSeek" min="0" max="' + Math.max(1, Math.round(dur || 1)) + '" step="1" value="' + Math.round(dur ? Math.min(tm, dur) : 0) + '" style="--p:' + pctNow.toFixed(1) + '%" aria-label="播放进度">' +
      '<div class="np-times"><span id="npCur">' + npFmt(tm) + '</span><span id="npRem">-' + npFmt(Math.max(0, dur - tm)) + "</span></div></div>";
    h += '<div class="np-ctrls">' +
      '<button class="np-ctl" data-music-ctrl="prev" aria-label="上一首">' + S_PREV + "</button>" +
      '<button class="np-ctl main" data-music-ctrl="toggle" aria-label="' + (p.isPlaying ? "暂停" : "播放") + '">' + (p.isPlaying ? S_PAUSE : S_PLAY) + "</button>" +
      '<button class="np-ctl" data-music-ctrl="next" aria-label="下一首">' + S_NEXT + "</button></div>";
    h += '<div class="np-tools">' +
      '<button class="np-tool' + (M.npLyric ? " on" : "") + '" data-np-lyric="1" aria-label="歌词">' + S_QUOTE + "</button>" +
      '<span class="np-tool-spacer"></span>' +
      '<button class="np-tool' + (M.npMore ? " on" : "") + '" data-np-more="1" aria-label="更多">' + S_MORE + "</button></div>";
    if (M.npQueue && !M.npLyric) {
      h += '<div class="np-queue"><div class="np-queue-h">播放队列</div>';
      if (M.queue && M.queue.length) {
        h += '<div class="m-songlist">' + M.queue.map(function (s, i) {
          var curI = i === M.queueIndex;
          return '<div class="m-song np-qrow' + (curI ? " playing" : "") + '" data-music-queue="' + i + '">' +
            '<span class="m-rank">' + (i + 1) + "</span>" + artHTML(s.artwork, "sm") +
            '<span class="music-row-i"><b>' + esc(s.title) + "</b><span>" + esc(s.artist || "Apple Music") + "</span></span>" +
            (curI ? '<span class="np-qplay">' + (p.isPlaying ? S_PAUSE : S_PLAY) + "</span>" : "") + "</div>";
        }).join("") + "</div>";
      } else {
        h += '<div class="music-hint">从列表里点歌后，这里会显示整列播放队列</div>';
      }
      h += "</div>";
    }
    if (M.npMore) {
      h += '<div class="np-more-panel">' +
        '<button data-np-moreact="fav">' + (fav ? S_HEART_ON : S_HEART) + (fav ? "取消喜欢" : "喜欢") + "</button>" +
        '<button data-np-moreact="search">' + S_SRCH_MINI + "搜索此艺人</button>" +
        '<button data-np-moreact="copy">' + S_COPY_MINI + "复制歌名</button>" +
        '<button data-np-moreact="dismiss">' + S_X_MINI + "收起播放器</button>" +
      "</div>";
    }
    h += "</div>";
    el.innerHTML = h;
    el.setAttribute("aria-hidden", "false");
    M.npKey = [p.title, p.artist, p.album, p.artwork || ""].join("\u0001");
    paintPlayer();
    paintLyric(true);
    var seek = document.getElementById("npSeek");
    if (seek) {
      seek.addEventListener("input", function () {
        M.seeking = true;
        var v = Number(seek.value) || 0;
        var d0 = Number(M.player.duration) || 0;
        seek.style.setProperty("--p", (d0 > 0 ? Math.max(0, Math.min(100, v / d0 * 100)) : 0).toFixed(1) + "%");
        var curEl = document.getElementById("npCur"); if (curEl) curEl.textContent = npFmt(v);
        var remEl = document.getElementById("npRem"); if (remEl) remEl.textContent = "-" + npFmt(Math.max(0, d0 - v));
      });
      seek.addEventListener("change", function () {
        M.seeking = false;
        seekTo(Number(seek.value) || 0);
      });
    }
    if (M.npLyric) bindLyricDrag();
  }
  /* 歌词模式：上下滑动歌词调整播放进度（上滑快进 / 下滑后退） */
  function bindLyricDrag() {
    var body = document.getElementById("lyBody");
    if (!body) return;
    var drag = null;
    body.addEventListener("pointerdown", function (e) {
      if (!M.npLyric) return;
      if (e.target.closest("button")) return;
      var dur = Number(M.player.duration) || 0;
      if (dur <= 0) return;
      drag = { id: e.pointerId, y0: e.clientY, t0: Number(M.player.time) || 0, t: Number(M.player.time) || 0, dur: dur };
      try { body.setPointerCapture(e.pointerId); } catch (err) {}
      M.seeking = true;
      body.classList.add("dragging");
    });
    body.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dt = (drag.y0 - e.clientY) / 24;
      var t = Math.max(0, Math.min(drag.dur, drag.t0 + dt));
      drag.t = t;
      var seek = document.getElementById("npSeek");
      if (seek) {
        seek.value = Math.round(t);
        seek.style.setProperty("--p", (drag.dur > 0 ? Math.max(0, Math.min(100, t / drag.dur * 100)) : 0).toFixed(1) + "%");
      }
      var c = document.getElementById("npCur"); if (c) c.textContent = npFmt(t);
      var r = document.getElementById("npRem"); if (r) r.textContent = "-" + npFmt(Math.max(0, drag.dur - t));
      e.preventDefault();
    }, { passive: false });
    function endDrag(e) {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      var t = drag.t;
      drag = null;
      M.seeking = false;
      body.classList.remove("dragging");
      seekTo(t);
    }
    body.addEventListener("pointerup", endDrag);
    body.addEventListener("pointercancel", endDrag);
  }
  /* 歌词模式切换：专辑封面用 FLIP 过渡缩小/放大到左上角（只动 transform，避免掉帧） */
  function toggleNpLyricMode() {
    var el = document.getElementById("pgNowPlaying");
    if (!el || !M.npOpen) return;
    var fromEl = M.npLyric ? el.querySelector(".np-mini-art") : el.querySelector(".np-art");
    var oldRect = fromEl ? fromEl.getBoundingClientRect() : null;
    var srcImg = fromEl ? fromEl.querySelector("img") : null;
    var imgSrc = srcImg ? srcImg.src : (M.player.artwork || "");
    M.npLyric = !M.npLyric;
    if (M.npLyric) M.npMore = false;
    renderNowPlaying();
    var target = M.npLyric ? el.querySelector(".np-mini-art") : el.querySelector(".np-art");
    if (!oldRect || !target || !oldRect.width) return;
    var newRect = target.getBoundingClientRect();
    if (!newRect.width) return;
    var fly = document.createElement("div");
    fly.className = "np-art-fly";
    fly.style.cssText = "position:fixed;left:" + oldRect.left + "px;top:" + oldRect.top + "px;width:" + oldRect.width + "px;height:" + oldRect.height + "px;border-radius:12px;overflow:hidden;z-index:130;pointer-events:none;background:rgba(255,255,255,.1);will-change:transform;transform:translate3d(0,0,0);backface-visibility:hidden";
    fly.innerHTML = imgSrc
      ? '<img src="' + esc(imgSrc) + '" alt="" style="width:100%;height:100%;object-fit:cover;display:block">'
      : '<span style="display:grid;place-items:center;width:100%;height:100%;color:rgba(255,255,255,.6)">' + NOTE_SVG + "</span>";
    document.body.appendChild(fly);
    target.style.visibility = "hidden";
    var dx = newRect.left - oldRect.left, dy = newRect.top - oldRect.top, sc = newRect.width / oldRect.width;
    var done = false;
    function finish() {
      if (done) return; done = true;
      target.style.visibility = "";
      fly.remove();
    }
    fly.addEventListener("transitionend", finish, { once: true });
    setTimeout(finish, 520);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        fly.style.transition = "transform .44s cubic-bezier(.32,.72,0,1)";
        fly.style.transformOrigin = "top left";
        fly.style.transform = "translate3d(" + dx + "px," + dy + "px,0) scale(" + sc + ")";
      });
    });
  }
  function paintNowLive() {
    if (!M.npOpen) return;
    var el = document.getElementById("pgNowPlaying");
    if (!el) return;
    var p = M.player;
    if (!p.hasItem) { closeNowPlaying(true); return; }
    var key = [p.title, p.artist, p.album, p.artwork || ""].join("\u0001");
    if (key !== M.npKey) { M.npKey = key; renderNowPlaying(); return; }
    var dur = Number(p.duration) || 0, tm = Number(p.time) || 0;
    var seek = document.getElementById("npSeek");
    if (seek && !M.seeking) {
      if (dur > 0) seek.max = Math.round(dur);
      var sv = Math.round(dur ? Math.min(tm, dur) : 0);
      seek.value = sv;
      seek.style.setProperty("--p", (dur > 0 ? Math.max(0, Math.min(100, sv / dur * 100)) : 0).toFixed(1) + "%");
    }
    var curEl = document.getElementById("npCur"); if (curEl) curEl.textContent = npFmt(tm);
    var remEl = document.getElementById("npRem"); if (remEl) remEl.textContent = "-" + npFmt(Math.max(0, dur - tm));
    var btn = el.querySelector(".np-ctl.main");
    if (btn) { btn.innerHTML = p.isPlaying ? S_PAUSE : S_PLAY; btn.setAttribute("aria-label", p.isPlaying ? "暂停" : "播放"); }
    var qbtn = el.querySelector(".np-qrow.playing .np-qplay");
    if (qbtn) qbtn.innerHTML = p.isPlaying ? S_PAUSE : S_PLAY;
  }
  function openNowPlaying() {
    if (!M.player.hasItem || M.npOpen) return;
    M.npOpen = true; M.npKey = ""; M.npMore = false;
    document.body.classList.add("in-nowplaying");
    try { history.pushState({ np: 1 }, "", location.href); } catch (e) {}
    renderNowPlaying();
    postNativeNowPlaying(true);
  }
  function closeNowPlaying(fromPop) {
    if (!M.npOpen) return;
    M.npOpen = false; M.npMore = false;
    document.body.classList.remove("in-nowplaying");
    var el = document.getElementById("pgNowPlaying");
    if (el) { el.setAttribute("aria-hidden", "true"); el.innerHTML = ""; el.classList.remove("lyrics-on"); }
    postNativeNowPlaying(false);
    if (!fromPop && history.state && history.state.np) {
      M.npClosing = true;
      try { history.back(); } catch (e) { M.npClosing = false; }
    }
  }
  window.AHMusicNowPlayingAction = function (act) {
    if (!M.npOpen) return;
    if (act === "close") closeNowPlaying(false);
    else if (act === "queue") { M.npQueue = !M.npQueue; M.npMore = false; renderNowPlaying(); }
    else if (act === "lyric") toggleNpLyricMode();
    else if (act === "more") { M.npMore = !M.npMore; M.npQueue = false; renderNowPlaying(); }
  };
  function seekTo(t) {
    if (previewAudio && previewQueue.length) { try { previewAudio.currentTime = t; } catch (e) {} return; }
    if (!available()) return;
    call("seek", { time: t }).then(function (res) { if (res.ok && res.data) updatePlayer(res.data); });
  }
  function updateHeader() {
    var bar = document.getElementById("musicToolbar");
    if (bar) bar.classList.toggle("searching", !!M.searchOpen);
    var row = document.getElementById("musicSearchRow");
    var btn = document.getElementById("musicSearchBtn");
    var showSearch = !M.list;
    if (row) row.hidden = !(M.searchOpen && showSearch);
    if (btn) btn.hidden = !showSearch || !!M.searchOpen;
    var topSt = document.getElementById("musicTopStatus");
    if (topSt) {
      topSt.textContent = !available() ? "" : (M.status === "authorized" ? (M.canPlay ? "已连接" : "未订阅") : M.status === "denied" ? "未开启" : "");
      topSt.className = "music-top-status" + (M.status === "authorized" && M.canPlay ? " on" : "");
    }
  }
  function musicScroller() { return document.getElementById("view"); }
  function curSongMatch(s) {
    return M.player.hasItem && M.player.title === s.title && (!s.artist || !M.player.artist || M.player.artist === s.artist);
  }
  function songRowsHTML(songs, ctx, opt) {
    opt = opt || {};
    return songs.map(function (raw, i) {
      var s = normalizeSong(raw);
      var cur = curSongMatch(s);
      if (opt.mode === "fav") {
        return '<div class="m-song fav-row' + (cur ? " playing" : "") + '">' +
          '<span class="fav-row-star">' + STAR_SMALL + "</span>" +
          '<button class="m-song-main" data-music-rowplay="' + i + '" data-music-rowctx="' + ctx + '">' + artHTML(s.artwork, "sm") +
            '<span class="music-row-i"><b>' + esc(s.title) + "</b><span>" + esc(s.artist || "Apple Music") + "</span></span>" +
            (cur ? '<span class="m-eq"><i></i><i></i><i></i></span>' : "") +
          "</button>" + favBtnHTML(s) + "</div>";
      }
      if (opt.mode === "album") {
        return '<div class="m-song coll-row' + (cur ? " playing" : "") + '">' +
          '<span class="m-rank">' + (i + 1) + "</span>" +
          '<button class="m-song-main" data-music-rowplay="' + i + '" data-music-rowctx="' + ctx + '">' + artHTML(s.artwork, "sm") +
            '<span class="music-row-i"><b>' + esc(s.title) + "</b><span>" + esc(s.artist || "Apple Music") + "</span></span></button>" +
          '<button class="m-playbtn' + (cur ? " on" : "") + '" data-music-rowplay="' + i + '" data-music-rowctx="' + ctx + '" aria-label="播放">' +
            (cur && M.player.isPlaying ? S_PAUSE : S_PLAY) + "</button></div>";
      }
      return '<div class="m-song' + (cur ? " playing" : "") + '">' +
        (opt.rank ? '<span class="m-rank">' + (i + 1) + "</span>" : "") +
        '<button class="m-song-main" data-music-rowplay="' + i + '" data-music-rowctx="' + ctx + '">' +
          artHTML(s.artwork, "sm") +
          '<span class="music-row-i"><b>' + esc(s.title) + "</b><span>" + esc(s.artist + (s.album && s.album !== s.title ? " · " + s.album : "")) + "</span></span>" +
          (cur ? '<span class="m-eq"><i></i><i></i><i></i></span>' : "") +
        "</button>" + favBtnHTML(s) + "</div>";
    }).join("");
  }
  function favStarCardHTML() {
    return '<button class="fav-star-card" data-music-favall="1">' +
      '<span class="fav-star-art">' + STAR_BIG + "</span>" +
      "<b>我的喜欢</b><span>" + (favorites.length ? favorites.length + " 首歌曲" : "还没有收藏") + "</span></button>";
  }
  function curatedCardHTML(it, si, ii) {
    var sub = it.artist || it.badge || "Apple Music";
    return '<button class="music-mix cur-card" data-music-cur="' + si + ":" + ii + '">' + homeArt(it.artwork, "md") +
      "<b>" + esc(it.name || "") + "</b><span>" + esc(sub) + "</span></button>";
  }
  function curatedShelfSongs(sh) {
    return (sh.items || []).filter(function (x) { return x.type === "song"; }).map(function (x) {
      return normalizeSong({ id: x.id, title: x.name, artist: x.artist, album: x.album || "", artwork: x.artwork, durationMs: x.durationMs || 0, url: x.url || "" });
    });
  }
  function curatedHTML(curated) {
    var h = "";
    curated.forEach(function (sh, si) {
      if (!sh || !sh.items || !sh.items.length) return;
      h += '<div class="music-browse-h"><span class="mh-t">' + esc(sh.title || "") + "</span></div>";
      h += '<div class="music-mix-row' + (sh.kind === "feature" ? " feature-row" : "") + '">' + sh.items.map(function (it, ii) {
        return curatedCardHTML(it, si, ii);
      }).join("") + "</div>";
    });
    return h;
  }
  function homeHTML() {
    var home = M.home || {};
    var curated = home.curated || [];
    var pls = home.playlists || [], songs = home.songs || [], albums = home.albums || [];
    if (!curated.length && !pls.length && !songs.length && !albums.length) {
      if (M.homeLoading) return '<div class="music-hint ld" style="padding:40px 8px">正在加载 Apple Music 内容…</div>';
      return staticBrowseHTML();
    }
    var h = '<div class="music-home">';
    /* v109：顶栏已经是「音乐」，页内不再重复 32px「主页」+「主页 · 新发现」旧标签 */
    h += '<div class="music-mix-row fav-row-home">' + favStarCardHTML() + "</div>";
    if (recentList.length) {
      h += '<div class="music-browse-h"><span class="mh-t">最近播放</span></div>';
      h += '<div class="music-mix-row">' + recentList.slice(0, 12).map(function (it, idx) {
        return '<button class="music-mix" data-music-recent="' + idx + '">' + homeArt(it.artwork, "md") +
          "<b>" + esc(it.title) + "</b><span>" + esc(it.artist || "Apple Music") + "</span></button>";
      }).join("") + "</div>";
    }
    if (curated.length) {
      h += curatedHTML(curated);
      h += "</div>";
      return h;
    }
    /* 兜底：Apple 网页版接口不可用时用官方 RSS 榜单 */
    if (pls.length) {
      h += '<div class="music-browse-h"><span class="mh-t">热门歌单</span></div>';
      h += '<div class="music-feat-row">' + pls.slice(0, 8).map(function (p, i) {
        return '<button class="music-feat" data-music-playlist="' + i + '">' + homeArt(p.artwork, "lg") +
          '<b class="music-tile-title">' + esc(p.name) + '</b><span class="music-tile-sub">Apple Music</span></button>';
      }).join("") + "</div>";
    }
    if (albums.length) {
      h += '<div class="music-browse-h"><span class="mh-t">新发现 · 热门专辑</span></div>';
      h += '<div class="music-mix-row">' + albums.slice(0, 10).map(function (a, i) {
        return '<button class="music-mix" data-music-album="' + i + '">' + homeArt(a.artwork, "md") +
          "<b>" + esc(a.name) + "</b><span>" + esc(a.artist || "Apple Music") + "</span></button>";
      }).join("") + "</div>";
    }
    h += '<div class="music-browse-h"><span class="mh-t">新发现 · 为你推荐</span></div>';
    h += '<div class="music-mix-row">' + BROWSE_MIX.map(function (c) {
      return '<button class="music-mix" data-music-focus="' + esc(c.term) + '">' +
        '<span class="mm-cover ' + c.cls + '">' + esc(c.title.slice(0, 2)) + "</span><b>" + esc(c.title) + "</b><span>Apple Music</span></button>";
    }).join("") + "</div>";
    if (songs.length) {
      h += '<div class="music-browse-h"><span class="mh-t">热门歌曲</span>' +
        '<button class="mh-more" data-music-chartall="1">查看全部</button></div>';
      h += '<div class="m-songlist">' + songRowsHTML(songs.slice(0, 8), "home", { rank: true }) + "</div>";
    }
    h += "</div>";
    return h;
  }
  function listHeroHTML(li) {
    return '<div class="ml-hero">' +
      (li.cover ? '<span class="home-art ml-cover"><img src="' + esc(li.cover) + '" alt=""></span>' : '<span class="home-art ml-cover ph">' + NOTE_SVG + "</span>") +
      '<div class="ml-meta"><b>' + esc(li.title || "列表") + "</b><span>" + esc(li.subtitle || "Apple Music") + "</span>" +
      (li.songs && li.songs.length ? '<div class="ml-actions"><button class="ml-play" data-music-listplayall="1">' + S_PLAY + " 播放</button></div>" : "") +
      "</div></div>";
  }
  function listHTML() {
    var li = M.list;
    if (!li) return "";
    var backBtn = '<button class="ml-back" data-music-listback="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>返回</button>';
    if (li.type === "fav") {
      var fh = '<div class="music-list fav-list">' + backBtn;
      fh += '<div class="fav-hero">' +
        '<span class="fav-hero-art">' + STAR_BIG + "</span>" +
        '<b class="fav-hero-title">我的喜欢</b>' +
        '<span class="fav-hero-sub">' + (li.songs && li.songs.length ? li.songs.length + " 首歌曲 · 保存在本机" : "点歌曲旁的 ♡ 收藏到这里") + "</span>" +
        '<button class="fav-import-btn" data-music-import="1">从 Apple Music 导入</button>';
      if (li.songs && li.songs.length) {
        fh += '<div class="fav-hero-btns">' +
          '<button class="ml-round" data-music-shuffleall="1" aria-label="随机播放">' + S_SHUFFLE + "</button>" +
          '<button class="ml-bigplay" data-music-listplayall="1">' + S_PLAY + " 播放</button></div>";
      }
      fh += "</div>";
      if (li.songs && li.songs.length) {
        fh += '<div class="m-songlist fav-rows">' + songRowsHTML(li.songs, "list", { mode: "fav" }) + "</div>";
      } else {
        fh += '<div class="music-hint">还没有喜欢的歌曲</div>';
      }
      return fh + "</div>";
    }
    var isColl = li.type === "album" || li.type === "playlist";
    if (isColl) {
      var ch = '<div class="music-list coll-list">' + backBtn;
      ch += '<div class="coll-hero">' +
        (li.cover ? '<span class="home-art coll-cover"><img src="' + esc(li.cover) + '" alt=""></span>' : '<span class="home-art coll-cover ph">' + NOTE_SVG + "</span>") +
        '<b class="coll-title">' + esc(li.title || "列表") + "</b>" +
        '<span class="coll-sub">' + esc(li.subtitle || "Apple Music") + "</span>" +
        '<div class="coll-btns">' +
          '<button class="coll-btn main" data-music-listplayall="1">' + S_PLAY + " 播放</button>" +
          '<button class="coll-btn" data-music-shuffleall="1">' + S_SHUFFLE + " 随机播放</button>" +
        "</div>" +
        (li.songs && li.songs.length ? '<button class="coll-collect" data-music-collectall="1">' + S_HEART + " 收藏全部 " + li.songs.length + " 首</button>" : "") +
        "</div>";
      if (li.loading) ch += '<div class="music-hint ld">正在加载曲目…</div>';
      else if (li.error) ch += '<div class="music-hint">' + esc(li.error) + '<br><button class="ml-retry" data-music-listretry="1">重试</button></div>';
      else if (!li.songs || !li.songs.length) ch += '<div class="music-hint">这个列表暂时没有曲目</div>';
      else ch += '<div class="m-songlist coll-rows">' + songRowsHTML(li.songs, "list", { mode: "album" }) + "</div>";
      return ch + "</div>";
    }
    var h = '<div class="music-list">' + backBtn + listHeroHTML(li);
    if (li.loading) h += '<div class="music-hint ld">正在加载曲目…</div>';
    else if (li.error) h += '<div class="music-hint">' + esc(li.error) + '<br><button class="ml-retry" data-music-listretry="1">重试</button></div>';
    else if (!li.songs || !li.songs.length) h += '<div class="music-hint">这个列表暂时没有曲目</div>';
    else {
      h += '<div class="ml-count">' + li.songs.length + " 首 · 点歌名播放整列</div>";
      h += '<div class="m-songlist">' + songRowsHTML(li.songs, "list", { rank: true }) + "</div>";
    }
    h += "</div>";
    return h;
  }
  function searchHTML() {
    var q = (M.q || "").trim();
    if (!q) {
      var h = '<div class="music-search-land">';
      h += '<div class="music-browse-h"><span class="mh-t">搜索</span></div>';
      if (searchHist.length) {
        h += '<div class="music-hist"><span>最近搜索</span>' + searchHist.map(function (x) {
          return '<button data-music-q="' + esc(x) + '">' + esc(x) + "</button>";
        }).join("") + "</div>";
      }
      h += '<div class="music-hint">搜索 Apple Music 曲库 · 点歌直接在 App 内播放</div></div>';
      return h;
    }
    if (M.loading) return '<div class="music-hint ld">正在搜索 Apple Music…</div>';
    var pre = M.error ? '<div class="music-error">' + esc(M.error) + "</div>" : "";
    var list = (M.results && M.results.songs) || [];
    if (!list.length) return pre + '<div class="music-hint">没有找到「' + esc(q) + "」相关歌曲</div>";
    return pre + '<div class="music-search-meta">' + list.length + ' 首歌曲</div><div class="m-songlist">' + songRowsHTML(list, "search", {}) + "</div>";
  }
  function openList(spec) {
    var li = {
      type: spec.type || "list", title: spec.title || "列表", subtitle: spec.subtitle || "Apple Music",
      cover: spec.cover || "", url: spec.url || "", songs: (spec.songs || []).map(normalizeSong),
      loading: !!spec.fetch, error: ""
    };
    M.list = li;
    M.searchOpen = false;
    var sc0 = musicScroller(); if (sc0) sc0.scrollTop = 0;
    var seq = ++M.listSeq;
    if (li.loading) {
      paintScroll();
      if (!li.url) { li.loading = false; li.error = "这个列表没有可用的链接"; keepScrollRender(); return; }
      call("listTracks", { url: li.url }).then(function (res) {
        if (seq !== M.listSeq || M.list !== li) return;
        li.loading = false;
        if (res.ok && res.data && res.data.songs && res.data.songs.length) li.songs = res.data.songs.map(normalizeSong);
        else li.error = "曲目加载失败，请检查网络后重试";
        if (M.open) keepScrollRender(true);
      });
      return;
    }
    paintScroll();
  }
  function paintScroll() {
    var sc = document.getElementById("musicBody");
    if (!sc) return;
    updateHeader();
    if (!available()) { sc.innerHTML = stateCard("unsupported"); return; }
    if (M.status === "loading") { sc.innerHTML = stateCard("loading"); return; }
    if (M.status === "error") { sc.innerHTML = stateCard("error"); return; }
    if (M.status === "notDetermined" || M.status === "unknown") { sc.innerHTML = stateCard("notDetermined"); return; }
    if (M.status === "denied" || M.status === "restricted") { sc.innerHTML = stateCard(M.status); return; }
    if (M.status !== "authorized") { sc.innerHTML = stateCard("error"); return; }
    var h = "";
    if (M.subKnown && !M.canPlay) {
      h += '<div class="music-note">没有检测到可用的 Apple Music 订阅：可以搜索曲库，播放需要有效订阅。</div>';
    }
    if (!M.home.playlists.length && !(M.home.curated || []).length) loadHomeCache();
    if (M.list) h += listHTML();
    else if (M.searchOpen) h += searchHTML();
    else h += homeHTML();
    sc.innerHTML = h;
    paintPlayer();
    try { syncViewScroll(); } catch (e) {}
    if (!M.homeLoaded && !M.homeLoading) setTimeout(loadHome, 0);
  }
  function keepScrollRender(resetTop) {
    var sc = musicScroller();
    var top = sc ? sc.scrollTop : 0;
    paintScroll();
    if (sc && !resetTop) sc.scrollTop = top;
  }
  function dismissPlayer() {
    if (previewAudio) { try { previewAudio.pause(); } catch (e) {} previewAudio = null; previewQueue = []; previewIndex = -1; }
    if (available()) call("stop");
    M.queue = []; M.queueIndex = -1; M.currentSong = null; M.lastTrackKey = "";
    updatePlayer({ hasItem: false, title: "", artist: "", album: "", artwork: "", isPlaying: false, status: "stopped", time: 0, duration: 0 });
    closeNowPlaying(true);
  }
  window.AHMusicNativeTap = function () { openNowPlaying(); };
  window.AHMusicNativeDismiss = function () { dismissPlayer(); };

  function kindsHTML() {
    var kinds = [["songs", "歌曲"], ["albums", "专辑"], ["playlists", "歌单"], ["artists", "艺人"]];
    return kinds.map(function (k) {
      return '<button class="music-kind' + (M.kind === k[0] ? " on" : "") + '" data-music-kind="' + k[0] + '">' + k[1] + "</button>";
    }).join("");
  }
  var BROWSE_FEAT = [
    { title: "每周热门 100 首：全球", sub: "Apple Music", term: "Top 100 Global", cls: "cover-a", small: "每周热门 100 首", big: "全球" },
    { title: "每周热门 100 首：中国大陆", sub: "Apple Music", term: "华语热门", cls: "cover-b", small: "每周热门 100 首", big: "中国大陆" }
  ];
  var BROWSE_MIX = [
    { title: "能量充电", term: "能量", cls: "mix-orange" },
    { title: "华语流行", term: "华语流行", cls: "mix-blue" },
    { title: "跑步节拍", term: "跑步", cls: "mix-green" },
    { title: "健身燃脂", term: "健身", cls: "mix-pink" },
    { title: "放松助眠", term: "助眠", cls: "mix-purple" },
    { title: "摇滚经典", term: "摇滚", cls: "mix-dark" }
  ];
  function homeArt(url, cls) {
    if (!url) return '<span class="home-art ' + cls + ' ph">' + NOTE_SVG + "</span>";
    return '<span class="home-art ' + cls + '"><img src="' + esc(url) + '" alt="" loading="lazy"></span>';
  }
  function staticBrowseHTML() {
    var h = '<div class="music-browse-h">热门歌单 <span>Apple Music</span></div>';
    h += '<div class="music-feat-row">' + BROWSE_FEAT.map(function (c) {
      return '<button class="music-feat" data-music-focus="' + esc(c.term) + '">' +
        '<span class="music-cover ' + c.cls + '"><i class="mc-brand">Apple Music</i><small>' + esc(c.small) + '</small><b>' + esc(c.big) + '</b></span>' +
        '<b class="music-tile-title">' + esc(c.title) + '</b><span class="music-tile-sub">' + esc(c.sub) + '</span></button>';
    }).join("") + "</div>";
    h += '<div class="music-browse-h" style="margin-top:20px">推荐歌单</div>';
    h += '<div class="music-mix-row">' + BROWSE_MIX.map(function (c) {
      return '<button class="music-mix" data-music-focus="' + esc(c.term) + '">' +
        '<span class="mm-cover ' + c.cls + '">' + esc(c.title.slice(0, 2)) + '</span><b>' + esc(c.title) + '</b><span>Apple Music</span></button>';
    }).join("") + "</div>";
    h += '<div class="music-hint" style="padding-top:18px">点歌单卡片按主题搜索 Apple Music 曲库</div>';
    return h;
  }
  function browseHTML() {
    var home = M.home || {};
    var pls = home.playlists || [], songs = home.songs || [], albums = home.albums || [];
    if (!pls.length && !songs.length) {
      if (M.homeLoading) return '<div class="music-browse"><div class="music-hint ld" style="padding:30px 8px">正在加载 Apple Music 热门内容…</div></div>';
      return '<div class="music-browse">' + staticBrowseHTML() + "</div>";
    }
    var h = '<div class="music-browse">';
    if (searchHist.length) {
      h += '<div class="music-hist"><span>最近搜索</span>' + searchHist.map(function (q) {
        return '<button data-music-q="' + esc(q) + '">' + esc(q) + "</button>";
      }).join("") + "</div>";
    }
    if (recentList.length) {
      h += '<div class="music-browse-h" style="margin-top:4px">最近播放</div>';
      h += '<div class="music-mix-row">' + recentList.map(function (it, idx) {
        return '<div class="recent-card">' +
          '<button class="music-mix recent-main" data-music-recent="' + idx + '">' +
            homeArt(it.artwork, "md") +
            '<b>' + esc(it.title) + "</b><span>" + esc(it.artist || "Apple Music") + "</span></button>" +
          (it.url ? '<button class="recent-ext" data-music-open="' + esc(it.url) + '" aria-label="在 Apple Music 打开">↗</button>' : "") +
          "</div>";
      }).join("") + "</div>";
    }
    if (pls.length) {
      h += '<div class="music-browse-h">热门歌单 <span>Apple Music</span></div>';
      h += '<div class="music-feat-row">' + pls.slice(0, 5).map(function (p) {
        return '<button class="music-feat" data-music-open="' + esc(p.url) + '">' +
          homeArt(p.artwork, "lg") +
          '<b class="music-tile-title">' + esc(p.name) + '</b><span class="music-tile-sub">Apple Music</span></button>';
      }).join("") + "</div>";
    }
    if (pls.length > 5) {
      h += '<div class="music-browse-h" style="margin-top:20px">推荐歌单</div>';
      h += '<div class="music-mix-row">' + pls.slice(5, 12).map(function (p) {
        return '<button class="music-mix" data-music-open="' + esc(p.url) + '">' +
          homeArt(p.artwork, "md") +
          '<b>' + esc(p.name) + '</b><span>Apple Music</span></button>';
      }).join("") + "</div>";
    }
    if (songs.length) {
      h += '<div class="music-browse-h" style="margin-top:20px">热门歌曲</div>';
      h += '<div class="home-songs">' + songs.slice(0, 10).map(function (x, i) {
        return '<div class="music-row home-song">' +
          '<button class="music-row-main" data-music-chart="' + esc(x.id) + '">' +
            '<span class="home-rank">' + (i + 1) + "</span>" +
            artHTML(x.artwork, "sm") +
            '<span class="music-row-i"><b>' + esc(x.name) + "</b><span>" + esc(x.artist) + "</span></span>" +
            '<span class="music-row-go">' + (M.chartLoading === x.id ? "…" : S_PLAY) + "</span>" +
          "</button>" +
          (x.url ? '<button class="music-row-ext" data-music-open="' + esc(x.url) + '" aria-label="在 Apple Music 打开">↗</button>' : "") +
          "</div>";
      }).join("") + "</div>";
    }
    if (albums.length) {
      h += '<div class="music-browse-h" style="margin-top:20px">热门专辑</div>';
      h += '<div class="music-mix-row">' + albums.slice(0, 8).map(function (a) {
        return '<button class="music-mix" data-music-open="' + esc(a.url) + '">' +
          homeArt(a.artwork, "md") +
          '<b>' + esc(a.name) + "</b><span>" + esc(a.artist) + "</span></button>";
      }).join("") + "</div>";
    }
    h += '<div class="music-hint" style="padding-top:14px">点歌单 / 专辑会在 Apple Music 中打开 · 点歌曲在 App 内播放</div>';
    h += "</div>";
    return h;
  }
  function resultsAreaHTML() {
    var pre = M.error ? '<div class="music-error">' + esc(M.error) + "</div>" : "";
    if (M.loading) return pre + '<div class="music-hint ld">正在搜索 Apple Music…</div>';
    if (!M.searched) return M.error ? pre : browseHTML();
    var fb = M.fallback ? '<div class="music-note" style="margin-top:8px">当前走 Apple 官方搜索接口（iTunes Search）：点歌会在 App 内直接播完整版；未订阅或无法播放时自动退回 30 秒试听。</div>' : "";
    return pre + fb + resultsHTML();
  }
  function resultsHTML() {
    if (M.loading) return '<div class="music-hint ld">正在搜索 Apple Music…</div>';
    if (!M.searched) return "";
    var list = M.results[M.kind] || [];
    if (!list.length) {
      var nm = { songs: "歌曲", albums: "专辑", playlists: "歌单", artists: "艺人" }[M.kind];
      var totalAll = (M.results.songs || []).length + (M.results.albums || []).length +
        (M.results.playlists || []).length + (M.results.artists || []).length;
      var tip = "";
      if (!totalAll) {
        tip = '<div class="music-note" style="margin:4px 2px 0">如果换多个关键词（如「周杰伦」「Taylor Swift」）在所有分类里都搜不到，先检查网络；也可以直接到 Apple Music 里搜索。</div>';
      }
      return '<div class="music-hint">没有找到相关' + nm + "</div>" + tip;
    }
    return list.map(function (it) {
      var sub = "";
      if (it.type === "song" || it.type === "preview") sub = (it.artist || "") + (it.album ? " · " + it.album : "");
      else if (it.type === "album") sub = (it.artist || "") + " · 专辑";
      else if (it.type === "playlist") sub = (it.artist || "Apple Music") + " · 歌单";
      else sub = "艺人";
      var playable = it.type !== "artist";
      return '<div class="music-row">' +
        '<button class="music-row-main" ' + (playable ? 'data-music-play="' + esc(it.id) + '" data-music-type="' + esc(it.type) + '"' : 'disabled style="opacity:1"') + ">" +
          artHTML(it.artwork, "sm") +
          '<span class="music-row-i"><b>' + esc(it.title || "") + "</b><span>" + esc(sub) + "</span></span>" +
          (playable ? '<span class="music-row-go">' + S_PLAY + "</span>" : "") +
        "</button>" +
        (it.url ? '<button class="music-row-ext" data-music-open="' + esc(it.url) + '" aria-label="在 Apple Music 打开">↗</button>' : "") +
        "</div>";
    }).join("");
  }
  function paintResults() {
    if (M.open) keepScrollRender();
  }
  function stateCard(kind) {
    if (kind === "unsupported") {
      return '<div class="music-card card"><div class="card-pad">' +
        '<span class="music-logo big">' + NOTE_SVG + "</span>" +
        "<h2>需要在 iOS App 内使用</h2>" +
        "<p>当前环境没有原生播放桥（浏览器 / PWA）。请在 iPhone 上的 AH Fitness App 里打开音乐；在 App 内可以直接播放完整歌曲。</p>" +
        "</div></div>";
    }
    if (kind === "denied" || kind === "restricted") {
      return '<div class="music-card card"><div class="card-pad">' +
        '<span class="music-logo big">' + NOTE_SVG + "</span>" +
        "<h2>" + (kind === "denied" ? "Apple Music 访问已关闭" : "Apple Music 访问受限") + "</h2>" +
        '<p>在「设置 &gt; AH Fitness &gt; 媒体与 Apple Music」里打开访问权限，这里就可以连接并播放你的音乐。</p>' +
        '<button class="music-main-btn" data-music-act="settings">去「设置」开启</button>' +
        "</div></div>";
    }
    if (kind === "notDetermined") {
      return '<div class="music-card card"><div class="card-pad">' +
        '<span class="music-logo big">' + NOTE_SVG + "</span>" +
        "<h2>连接 Apple Music</h2>" +
        "<p>授权后可以搜索 Apple Music 曲库并在训练时播放。不会自动播放，音乐播放失败也不会影响训练记录和休息计时。</p>" +
        '<button class="music-main-btn" data-music-act="connect"' + (M.busy ? " disabled" : "") + ">" + (M.busy ? "正在请求授权…" : "连接 Apple Music") + "</button>" +
        "</div></div>";
    }
    if (kind === "loading") {
      return '<div class="music-card card"><div class="card-pad"><h2 class="ld">正在检查 Apple Music 状态…</h2></div></div>';
    }
    if (kind === "error") {
      return '<div class="music-card card"><div class="card-pad">' +
        '<span class="music-logo big">' + NOTE_SVG + "</span>" +
        "<h2>Apple Music 暂不可用</h2>" +
        '<p>' + esc(M.error || "调用 Apple Music 失败") + "</p>" +
        '<button class="music-main-btn" data-music-act="refresh">重试</button>' +
        "</div></div>";
    }
    return "";
  }
  function render() {
    paintScroll();
  }
  function refresh() {
    if (!available()) { M.status = "unsupported"; render(); return Promise.resolve(); }
    M.status = "loading"; M.error = ""; render();
    return call("getStatus").then(function (res) {
      if (!res.ok) { M.status = "error"; M.error = res.error || "无法读取 Apple Music 状态"; render(); return; }
      var d = res.data || {};
      M.status = d.status || "unknown";
      M.canPlay = !!d.canPlay;
      M.subKnown = !!d.subscriptionKnown;
      M.error = "";
      render();
    });
  }
  function getState() {
    if (!available()) return;
    call("getPlaybackState").then(function (res) { if (res.ok && res.data) updatePlayer(res.data); });
  }
  function connect() {
    if (!available() || M.busy) return;
    M.busy = true; M.error = ""; render();
    call("requestAuthorization").then(function (res) {
      M.busy = false;
      if (!res.ok) { M.status = "error"; M.error = res.error || "连接失败"; render(); return; }
      var d = res.data || {};
      M.status = d.status || "unknown";
      M.canPlay = !!d.canPlay;
      M.subKnown = !!d.subscriptionKnown;
      M.error = "";
      render();
      if (M.status === "authorized") getState();
      else if (M.status === "denied" || M.status === "restricted") toast("Apple Music 访问未开启");
    });
  }
  function itunesFallback(q) {
    function applySongs(list) {
      M.loading = false;
      M.error = "";
      M.results = { songs: list, albums: [], playlists: [], artists: [] };
      M.searched = true;
      M.fallback = true;
      M.pvById = {};
      list.forEach(function (x) { M.pvById[x.id] = x; });
      paintResults();
    }
    function webFetch() {
      var url = "https://itunes.apple.com/search?term=" + encodeURIComponent(q) +
        "&media=music&entity=song&limit=20&country=us";
      fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        var list = (j.results || []).map(function (x) {
          return {
            id: String(x.trackId || x.collectionId || ""),
            type: "preview",
            title: x.trackName || "",
            artist: x.artistName || "",
            album: x.collectionName || "",
            artwork: (x.artworkUrl100 || x.artworkUrl60 || "").replace("100x100", "300x300"),
            durationMs: x.trackTimeMillis || 0,
            previewUrl: x.previewUrl || "",
            url: x.trackViewUrl || ""
          };
        }).filter(function (x) { return x.title; });
        applySongs(list);
      }).catch(function () {
        M.loading = false;
        M.results = { songs: [], albums: [], playlists: [], artists: [] };
        M.searched = true;
        M.fallback = false;
        M.error = "搜索失败：请检查网络连接";
        paintResults();
      });
    }
    if (available()) {
      call("itunesSearch", { term: q }).then(function (res) {
        var list = res.ok && res.data && res.data.songs ? res.data.songs : [];
        if (list.length) applySongs(list);
        else webFetch();
      });
    } else {
      webFetch();
    }
  }
  function doSearch() {
    var q = M.q.trim();
    if (!q) {
      M.results = { songs: [], albums: [], playlists: [], artists: [] };
      M.searched = false; M.loading = false; M.error = ""; M.fallback = false;
      if (M.open && M.searchOpen) keepScrollRender(resetTop);
      return;
    }
    if (M.status !== "authorized") return;
    recordHist(q);
    M.loading = true; M.error = ""; M.fallback = false;
    if (M.open && M.searchOpen) keepScrollRender(true);
    var token = ++M.searchSeq;
    function applySongs(list) {
      if (token !== M.searchSeq) return;
      M.loading = false;
      M.error = "";
      M.results = { songs: (list || []).map(normalizeSong), albums: [], playlists: [], artists: [] };
      M.searched = true;
      M.fallback = true;
      M.pvById = {};
      M.results.songs.forEach(function (x) { if (x.id) M.pvById[x.id] = x; });
      if (M.open && M.searchOpen) keepScrollRender();
    }
    function fail() {
      if (token !== M.searchSeq) return;
      M.loading = false; M.searched = true; M.fallback = false;
      M.results = { songs: [], albums: [], playlists: [], artists: [] };
      M.error = "搜索失败：请检查网络连接";
      if (M.open && M.searchOpen) keepScrollRender();
    }
    if (available()) {
      call("itunesSearch", { term: q }).then(function (res) {
        var list = res.ok && res.data && res.data.songs ? res.data.songs : [];
        applySongs(list);
      }).catch(fail);
    } else {
      fetch("https://itunes.apple.com/search?term=" + encodeURIComponent(q) + "&media=music&entity=song&limit=20&country=us")
        .then(function (r) { return r.json(); }).then(function (j) {
          var list = (j.results || []).map(function (x) {
            return {
              id: String(x.trackId || ""), type: "preview", title: x.trackName || "", artist: x.artistName || "",
              album: x.collectionName || "", artwork: (x.artworkUrl100 || x.artworkUrl60 || "").replace("100x100", "300x300"),
              durationMs: x.trackTimeMillis || 0, previewUrl: x.previewUrl || "", url: x.trackViewUrl || ""
            };
          }).filter(function (x) { return x.title; });
          applySongs(list);
        }).catch(fail);
    }
  }
  /* ---- 试听播放（iTunes Search 返回的 30 秒 previewUrl，HTML5 Audio，无需 MusicKit） ---- */
  function recordRecent(item) {
    if (!item || !item.title) return;
    var tk = recentNorm(item.title), ak = recentNorm(item.artist);
    var prev = recentList.filter(function (x) { return recentNorm(x.title) === tk && recentNorm(x.artist) === ak; })[0];
    var art = item.artwork && item.artwork.indexOf("data:") !== 0 ? item.artwork : ((prev && prev.artwork) || "");
    var it = {
      id: String(item.id || ""), title: item.title, artist: item.artist || "",
      artwork: art, url: item.url || "", previewUrl: item.previewUrl || ""
    };
    recentList = [it].concat(recentList.filter(function (x) {
      return !(recentNorm(x.title) === tk && recentNorm(x.artist) === ak);
    })).slice(0, 20);
    saveLS("ah_music_recent", recentList);
    if (M.open && !M.list && !M.searchOpen) keepScrollRender();
  }
  function recordHist(q) {
    q = String(q || "").trim();
    if (!q) return;
    searchHist = [q].concat(searchHist.filter(function (x) { return x !== q; })).slice(0, 8);
    saveLS("ah_music_hist", searchHist);
  }
  function loadHomeCache() {
    try {
      var c = JSON.parse(localStorage.getItem("ah_music_home") || "null");
      if (c && ((c.curated || []).length || (c.playlists || []).length || (c.songs || []).length)) {
        M.home = {
          curated: c.curated || [], playlists: c.playlists || [], songs: c.songs || [],
          albums: c.albums || [], storefront: c.storefront || ""
        };
      }
    } catch (e) {}
  }
  function playRecent(idx) {
    var it = recentList[idx];
    if (!it || !it.id) return;
    if (it.previewUrl) {
      if (!M.pvById) M.pvById = {};
      M.pvById[it.id] = it;
      playPreview(it.id);
    } else {
      playChartSong(it.id);
    }
  }
  function loadHome() {
    if (M.homeLoading || !available()) return;
    M.homeLoading = true;
    if (M.open && !M.list && !M.searchOpen) keepScrollRender();
    call("musicHome").then(function (res) {
      M.homeLoading = false;
      M.homeLoaded = true;
      if (res.ok && res.data) {
        var d = res.data;
        if ((d.curated || []).length || (d.playlists || []).length || (d.songs || []).length) {
          M.home = {
            curated: d.curated || [], playlists: d.playlists || [], songs: d.songs || [],
            albums: d.albums || [], storefront: d.storefront || ""
          };
          saveLS("ah_music_home", M.home);
        }
      }
      if (M.open && !M.list && !M.searchOpen) keepScrollRender();
    });
  }
  function openMusic(url) {
    if (!url) return;
    if (available()) call("openMusicURL", { url: url });
    else { try { window.open(url, "_blank"); } catch (e) {} }
  }
  function playChartSong(id) {
    var src = null;
    (M.home.songs || []).forEach(function (x) { if (String(x.id) === String(id)) src = x; });
    if (!src) return;
    var list = (M.home.songs || []).map(normalizeSong);
    var idx = list.findIndex(function (x) { return x.id === String(id); });
    playSongList(list, Math.max(0, idx));
  }
  function lookupAndPreview(id) {
    call("lookupPreview", { id: id }).then(function (res) {
      if (!res.ok || !res.data || !res.data.previewUrl) {
        toast("这首歌没有可试听的片段");
        return;
      }
      var d = res.data, src = null;
      (M.home.songs || []).forEach(function (x) { if (String(x.id) === String(id)) src = x; });
      (M.queue || []).forEach(function (x) { if (String(x.id) === String(id) && !src) src = { name: x.title, artist: x.artist, artwork: x.artwork, url: x.url }; });
      var item = normalizeSong({
        id: id, type: "preview",
        title: d.title || (src && (src.name || src.title)) || "",
        artist: d.artist || (src && src.artist) || "",
        album: d.album || "",
        artwork: d.artwork || (src && src.artwork) || "",
        previewUrl: d.previewUrl,
        url: d.url || (src && src.url) || ""
      });
      if (!M.pvById) M.pvById = {};
      M.pvById[String(id)] = item;
      var inQueue = (M.queue || []).some(function (x) { return String(x.id) === String(id); });
      if (inQueue) {
        (M.queue || []).forEach(function (x) { if (String(x.id) === String(id)) x.previewUrl = item.previewUrl; });
        legacyPlayPreview(String(id));
      } else {
        playPreviewItem(item);
      }
    });
  }
  function playPreviewItem(item) {
    if (!item || !item.previewUrl) { toast("这首歌没有可试听的片段"); return; }
    if (!M.pvById) M.pvById = {};
    if (item.id) M.pvById[item.id] = item;
    M.queue = [normalizeSong(item)];
    M.queueIndex = 0;
    M.currentSong = M.queue[0];
    previewQueue = [M.queue[0]];
    previewIndex = 0;
    startPreview();
  }
  /* 原生桥在：先用 Media Player 直接播完整歌曲；失败再退回 30 秒试听 */
  function playCatalogSong(id, ids) {
    if (!available() || !id) return Promise.resolve(false);
    if (previewAudio) {
      try { previewAudio.pause(); } catch (e) {}
      previewAudio = null; previewQueue = []; previewIndex = -1;
    }
    M.lastCatId = String(id);
    var args = { id: String(id), type: "song" };
    if (ids && ids.length) args.ids = ids;
    return call("playCatalogItem", args).then(function (res) {
      if (!res.ok) return false;
      if (res.data) updatePlayer(res.data);
      return true;
    }).catch(function () { return false; });
  }
  function stopPreviewAudio() {
    if (previewAudio) { try { previewAudio.pause(); } catch (e) {} }
  }
  function playPreview(id) {
    var item = M.pvById && M.pvById[id];
    if (!item) { toast("这首歌暂时无法播放"); return; }
    if (M.queue && M.queue.length) {
      var qi = M.queue.findIndex(function (x) { return String(x.id) === String(id); });
      if (qi >= 0) { playSongList(M.queue, qi); return; }
    }
    recordRecent(item);
    M.queue = [normalizeSong(item)];
    M.queueIndex = 0;
    M.currentSong = M.queue[0];
    if (available()) {
      var ids = item.id ? [String(item.id)] : [];
      playCatalogSong(id, ids).then(function (ok) { if (!ok) legacyPlayPreview(id); });
      return;
    }
    legacyPlayPreview(id);
  }
  function legacyPlayPreview(id) {
    var item = (M.pvById && M.pvById[id]) || (M.queue || []).filter(function (x) { return String(x.id) === String(id); })[0] || (M.queue || []).filter(function (x) { return x.title === M.player.title; })[0];
    if (!item || !item.previewUrl) { toast("这首歌没有可试听的片段"); return; }
    var src = (M.queue || []).filter(function (x) { return x.previewUrl; });
    if (!src.length) src = (M.results.songs || []).filter(function (x) { return x.previewUrl; });
    previewQueue = src;
    previewIndex = previewQueue.findIndex(function (x) { return String(x.id) === String(id) || x.title === item.title; });
    if (previewIndex < 0) previewIndex = 0;
    startPreview();
  }
  function startPreview() {
    var x = previewQueue[previewIndex]; if (!x) return;
    if (!previewAudio) {
      previewAudio = new Audio();
      previewAudio.preload = "auto";
      previewAudio.onended = function () { previewNext(1); };
    }
    previewAudio.ontimeupdate = function () {
      if (!previewAudio) return;
      M.player.time = previewAudio.currentTime || 0;
      if (previewAudio.duration && previewAudio.duration !== M.player.duration) M.player.duration = previewAudio.duration;
      paintNowLive();
      syncLyric();
    };
    previewAudio.onloadedmetadata = function () {
      if (!previewAudio) return;
      if (previewAudio.duration) { M.player.duration = previewAudio.duration; paintNowLive(); syncLyric(true); }
    };
    previewAudio.src = x.previewUrl;
    var p = previewAudio.play();
    if (p && p.catch) p.catch(function () { toast("试听播放失败"); });
    M.currentSong = normalizeSong(x);
    var qi = (M.queue || []).findIndex(function (q) { return (x.id && q.id === x.id) || (q.title === x.title && q.artist === x.artist); });
    if (qi >= 0) M.queueIndex = qi;
    updatePlayer({
      hasItem: true, title: x.title, artist: x.artist, album: x.album || "",
      artwork: x.artwork && x.artwork.indexOf("data:") !== 0 ? x.artwork : "", isPlaying: true, status: "playing", time: 0, duration: 0
    });
  }
  function previewToggle() {
    if (!previewAudio) return;
    var p = M.player;
    if (previewAudio.paused) {
      var pr = previewAudio.play();
      if (pr && pr.catch) pr.catch(function () {});
      updatePlayer({ hasItem: true, title: p.title, artist: p.artist, artwork: p.artwork, album: p.album, isPlaying: true, status: "playing", time: previewAudio.currentTime || 0, duration: p.duration });
    } else {
      previewAudio.pause();
      updatePlayer({ hasItem: true, title: p.title, artist: p.artist, artwork: p.artwork, album: p.album, isPlaying: false, status: "paused", time: previewAudio.currentTime || 0, duration: p.duration });
    }
  }
  function previewNext(dir) {
    if (!previewQueue.length) return;
    previewIndex = (previewIndex + dir + previewQueue.length) % previewQueue.length;
    startPreview();
  }
  function playItem(id, type) {
    M.error = "";
    if (previewAudio) { stopPreviewAudio(); previewAudio = null; previewQueue = []; previewIndex = -1; }
    M.previewMode = false;
    call("playCatalogItem", { id: id, type: type, ids: [String(id)] }).then(function (res) {
      if (!res.ok) { M.error = res.error || "播放失败"; toast(M.error); return; }
      if (res.data) updatePlayer(res.data);
    });
  }
  function ctrl(action) {
    if (previewAudio && previewQueue.length) {
      if (action === "toggle") { previewToggle(); return; }
      if (action === "next") { previewNext(1); return; }
      if (action === "prev") { previewNext(-1); return; }
    }
    if (!available()) { toast("需要 iPhone 上的 App 才能控制播放"); return; }
    var act = action === "toggle" ? (M.player.isPlaying ? "pause" : "resume") : action;
    call(act).then(function (res) {
      if (!res.ok) { toast(res.error || "操作失败"); return; }
      if (res.data) updatePlayer(res.data);
    });
  }
  /* 原生液态玻璃迷你播放器的按钮回调 */
  window.AHMusicNativeControl = function (action) {
    if (action === "prev" || action === "next" || action === "toggle") ctrl(action);
  };
  /* 原生端发现点播失败（没订阅 / 地区无版权 / 4 秒没起来）时回调：退回 30 秒试听 */
  window.__ahMusicPlayFailed = function (arg) {
    var id = (arg && typeof arg === "object") ? arg.id : arg;
    if (!id) return;
    if (M.lastCatId && String(M.lastCatId) !== String(id)) return;
    var item = M.pvById && M.pvById[id];
    if (item) legacyPlayPreview(String(id));
    else lookupAndPreview(String(id));
  };
  function openImportSheet() {
    var h = '<div class="note keep" style="padding-bottom:10px">把 Apple Music「喜爱歌曲」歌单的分享链接粘贴进来，自动合并到「我的喜欢」，不会覆盖已有喜欢。</div>' +
      '<div class="ami-box"><label for="amiLink">歌单链接</label><input id="amiLink" type="url" autocomplete="off" autocapitalize="off" placeholder="https://music.apple.com/cn/playlist/..."></div>' +
      '<div class="ami-steps">① 打开 Apple Music →「资料库」→「喜爱歌曲」<br>② 点「···」→「分享歌单」→「拷贝链接」<br>③ 回到这里粘贴链接，点右上角「导入」</div>' +
      '<div class="note keep">导入需要网络；如果提示链接无法访问，请确认歌单能通过分享链接打开，或稍后重试。</div>';
    openSheet("从 Apple Music 导入", h, function () {
      var el = document.getElementById("amiLink");
      var raw = ((el && el.value) || "").trim();
      var m = raw.match(/https?:\/\/[^\s"'<>]+/);
      if (!m) { toast("请先粘贴歌单链接"); return "keep"; }
      var url = m[0].replace("/library/playlist/", "/playlist/").replace(/\?.*$/, "");
      closeSheet();
      if (!available()) { toast("导入需要在 iPhone 的 AH Fitness App 中使用"); return "keep"; }
      toast("正在读取歌单…");
      call("listTracks", { url: url }).then(function (res) {
        if (!res.ok || !res.data || !res.data.songs || !res.data.songs.length) {
          toast("歌单读取失败：请确认链接可打开，或稍后重试");
          return;
        }
        var added = 0, skipped = 0;
        res.data.songs.map(normalizeSong).forEach(function (x) {
          if (!x.title) return;
          if (isFav(x)) { skipped++; return; }
          favorites = [x].concat(favorites).slice(0, 300);
          added++;
        });
        saveLS("ah_music_fav", favorites);
        paintFavButtons();
        if (M.list && M.list.type === "fav") { M.list.songs = favorites.slice(); keepScrollRender(); }
        if (M.open && !M.searchOpen && !M.list) keepScrollRender();
        toast("已导入 " + added + " 首" + (skipped ? "，跳过 " + skipped + " 首已存在" : ""));
      });
      return "keep";
    }, "导入");
    setTimeout(function () { var el = document.getElementById("amiLink"); if (el) el.focus(); }, 320);
  }
  function view() {
    M.open = true;
    document.body.classList.add("in-music");
    paintScroll();
    if (available()) { refresh().then(getState); }
  }
  function leave() {
    if (M.npOpen) closeNowPlaying(true);
    M.open = false;
    document.body.classList.remove("in-music");
  }
  function openPage() {
    if (U.tab === "music") {
      var sc = musicScroller();
      if (sc) { try { sc.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) { sc.scrollTop = 0; } }
      return;
    }
    switchTab("music");
  }
  function closePage() {
    if (U.tab === "music") switchTab("train");
  }
  function cancelSearch() {
    M.searchOpen = false; M.q = ""; M.loading = false; M.searched = false; M.error = "";
    M.results = { songs: [], albums: [], playlists: [], artists: [] };
    var inp = document.getElementById("musicSearch"); if (inp) inp.value = "";
    if (M.npOpen) return;
    keepScrollRender(true);
  }
  function startSearch(q) {
    M.searchOpen = true; M.list = null; M.q = q || "";
    updateHeader();
    var inp = document.getElementById("musicSearch");
    if (inp) inp.value = M.q;
    if (M.q.trim()) doSearch();
    else keepScrollRender(true);
    if (inp) { try { inp.focus(); } catch (e) {} }
  }
  function openCurrentListRetry() {
    if (!M.list || !M.list.url) return;
    var old = M.list;
    openList({ type: old.type, title: old.title, subtitle: old.subtitle, cover: old.cover, url: old.url, fetch: true });
  }
  function collectAllToList() {
    if (!M.list || !M.list.songs || !M.list.songs.length) return;
    var added = 0;
    M.list.songs.forEach(function (raw) {
      var s = normalizeSong(raw);
      if (!s.title) return;
      if (!isFav(s)) {
        favorites = [s].concat(favorites).slice(0, 300);
        added++;
      }
    });
    saveLS("ah_music_fav", favorites);
    paintFavButtons();
    toast(added ? "已收藏 " + added + " 首到「我的喜欢」" : "这些歌已经在「我的喜欢」里了");
  }
  function shufflePlayList() {
    var list = songsForCtx("list").slice();
    if (!list.length) return;
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    playSongList(list, 0);
  }
  function closeNowPlayingAndSearchArtist() {
    var cur = currentSongObj();
    var artist = cur && cur.artist ? cur.artist.split(/\s*\/\s*/)[0] : "";
    closeNowPlaying(false);
    if (U.tab !== "music") switchTab("music");
    if (artist) setTimeout(function () { startSearch(artist); }, 60);
  }

  document.getElementById("btnMusic").addEventListener("click", openPage);
  window.addEventListener("popstate", function () {
    if (M.npClosing) { M.npClosing = false; return; }
    if (M.npOpen) { closeNowPlaying(true); return; }
  });

  document.getElementById("view").addEventListener("click", function (e) {
    if (!M.open) return;
    if (e.target.closest("#musicSearchBtn")) { startSearch(""); return; }
    if (e.target.closest("#musicSearchCancel")) { cancelSearch(); return; }
    if (e.target.closest("[data-music-listback]")) {
      M.list = null;
      var sb = musicScroller(); if (sb) sb.scrollTop = 0;
      render();
      return;
    }
    if (e.target.closest("[data-music-import]")) { openImportSheet(); return; }
    /* Apple Music 编辑栏目卡片 */
    var curBtn = e.target.closest("[data-music-cur]");
    if (curBtn) {
      var parts = (curBtn.getAttribute("data-music-cur") || "").split(":");
      var sh = (M.home.curated || [])[parseInt(parts[0], 10) || 0];
      var it = sh && sh.items ? sh.items[parseInt(parts[1], 10) || 0] : null;
      if (!it) return;
      if (it.type === "song") {
        var songs = curatedShelfSongs(sh);
        var idx = 0;
        for (var k = 0; k < songs.length; k++) if (String(songs[k].id) === String(it.id)) { idx = k; break; }
        playSongList(songs, idx);
      } else {
        openList({
          type: it.type, title: it.name, subtitle: it.artist || (it.type === "playlist" ? "Apple Music · 歌单" : "Apple Music · 专辑"),
          cover: it.artwork, url: it.url, fetch: true
        });
      }
      return;
    }
    /* 喜欢 */
    var favBtn = e.target.closest("[data-music-fav]");
    if (favBtn) {
      heartPop(favBtn);
      var fv = toggleFav(favLookup(favBtn));
      toast(fv ? "已加入我的喜欢" : "已取消喜欢");
      return;
    }
    /* 歌曲行：按当前列表整列播放 */
    var rowBtn = e.target.closest("[data-music-rowplay]");
    if (rowBtn) {
      var ctx = rowBtn.getAttribute("data-music-rowctx") || "";
      var ri = parseInt(rowBtn.getAttribute("data-music-rowplay"), 10) || 0;
      playSongList(songsForCtx(ctx), ri);
      return;
    }
    /* 歌单卡片 → App 内列表页 */
    var plBtn = e.target.closest("[data-music-playlist]");
    if (plBtn) {
      var pl = (M.home.playlists || [])[parseInt(plBtn.getAttribute("data-music-playlist"), 10) || 0];
      if (pl) openList({ type: "playlist", title: pl.name, subtitle: "Apple Music · 热门歌单", cover: pl.artwork, url: pl.url, fetch: true });
      return;
    }
    /* 专辑卡片 → App 内列表页 */
    var alBtn = e.target.closest("[data-music-album]");
    if (alBtn) {
      var al = (M.home.albums || [])[parseInt(alBtn.getAttribute("data-music-album"), 10) || 0];
      if (al) openList({ type: "album", title: al.name, subtitle: (al.artist || "Apple Music") + " · 专辑", cover: al.artwork, url: al.url, fetch: true });
      return;
    }
    /* 热门歌曲 查看全部 */
    if (e.target.closest("[data-music-chartall]")) {
      var hs = (M.home.songs || []).map(normalizeSong);
      openList({ type: "chart", title: "热门歌曲", subtitle: "Apple Music 排行榜", cover: hs[0] && hs[0].artwork, songs: hs });
      return;
    }
    /* 我的喜欢：星标封面卡片 → 图二样式列表页 */
    if (e.target.closest("[data-music-favall]")) {
      openList({ type: "fav", title: "我的喜欢", subtitle: "保存在本机", cover: "", songs: favorites.slice() });
      return;
    }
    /* 列表页：随机播放 / 收藏全部 */
    if (e.target.closest("[data-music-shuffleall]")) { shufflePlayList(); return; }
    if (e.target.closest("[data-music-collectall]")) { collectAllToList(); return; }
    /* 我的喜欢卡片点播 */
    var fp = e.target.closest("[data-music-favplay]");
    if (fp) { playSongList(favorites.slice(), parseInt(fp.getAttribute("data-music-favplay"), 10) || 0); return; }
    /* 最近播放 */
    var recBtn = e.target.closest("[data-music-recent]");
    if (recBtn) { playSongList(recentList.map(normalizeSong), parseInt(recBtn.getAttribute("data-music-recent"), 10) || 0); return; }
    /* 列表页：播放全部 / 重试 */
    if (e.target.closest("[data-music-listplayall]")) {
      if (M.list && M.list.songs && M.list.songs.length) playSongList(M.list.songs, 0);
      return;
    }
    if (e.target.closest("[data-music-listretry]")) { openCurrentListRetry(); return; }
    /* 搜索历史 chip */
    var histBtn = e.target.closest("[data-music-q]");
    if (histBtn) {
      startSearch(histBtn.getAttribute("data-music-q") || "");
      return;
    }
    /* 主题推荐 → 在 App 内搜索结果 */
    var focus = e.target.closest("[data-music-focus]");
    if (focus) {
      startSearch(focus.getAttribute("data-music-focus") || "");
      return;
    }
    var actBtn = e.target.closest("[data-music-act]");
    if (actBtn) {
      var act = actBtn.getAttribute("data-music-act");
      if (act === "connect") connect();
      else if (act === "settings") call("openSettings");
      else if (act === "refresh") { refresh().then(getState); }
      return;
    }
    /* 兜底：旧搜索结果里的 data-music-play */
    var row = e.target.closest("[data-music-play]");
    if (row) {
      var rt = row.getAttribute("data-music-type");
      if (rt === "preview") playPreview(row.getAttribute("data-music-play"));
      else playItem(row.getAttribute("data-music-play"), rt);
      return;
    }
  });
  document.getElementById("view").addEventListener("input", function (e) {
    if (!M.open) return;
    if (e.target && e.target.id === "musicSearch") {
      M.q = e.target.value;
      if (searchT) clearTimeout(searchT);
      if (!M.q.trim()) {
        M.loading = false; M.searched = false; M.error = "";
        M.results = { songs: [], albums: [], playlists: [], artists: [] };
        keepScrollRender(true);
        return;
      }
      searchT = setTimeout(doSearch, 380);
    }
  });
  /* 正在播放详情页 */
  document.getElementById("pgNowPlaying").addEventListener("click", function (e) {
    if (e.target.closest("[data-np-close]")) { closeNowPlaying(false); return; }
    if (e.target.closest("[data-np-lyric]")) { toggleNpLyricMode(); return; }
    if (e.target.closest("[data-np-queue]")) { M.npQueue = !M.npQueue; M.npMore = false; renderNowPlaying(); return; }
    if (e.target.closest("[data-np-more]")) { M.npMore = !M.npMore; M.npQueue = false; renderNowPlaying(); return; }
    var mAct = e.target.closest("[data-np-moreact]");
    if (mAct) {
      var ma = mAct.getAttribute("data-np-moreact");
      if (ma === "fav") {
        var c0 = currentSongObj();
        if (c0) { var on0 = toggleFav(c0); toast(on0 ? "已加入我的喜欢" : "已取消喜欢"); }
        M.npMore = false; renderNowPlaying();
        setTimeout(function () { Array.prototype.forEach.call(document.querySelectorAll("[data-music-fav-now]"), heartPop); }, 0);
      } else if (ma === "copy") {
        var c1 = currentSongObj();
        if (c1) copyText(c1.title + (c1.artist ? " - " + c1.artist : ""));
        M.npMore = false; renderNowPlaying();
      } else if (ma === "search") {
        closeNowPlayingAndSearchArtist();
      } else if (ma === "dismiss") {
        M.npMore = false; dismissPlayer();
      }
      return;
    }
    /* 点空白处收起「更多」面板 */
    if (M.npMore && !e.target.closest(".np-more-panel")) { M.npMore = false; renderNowPlaying(); return; }
    if (e.target.closest("[data-music-fav-now]")) {
      var cur = currentSongObj();
      if (cur) {
        var on = toggleFav(cur);
        Array.prototype.forEach.call(document.querySelectorAll("[data-music-fav-now]"), heartPop);
        toast(on ? "已加入我的喜欢" : "已取消喜欢");
      }
      return;
    }
    var qRow = e.target.closest("[data-music-queue]");
    if (qRow) { playSongList(M.queue, parseInt(qRow.getAttribute("data-music-queue"), 10) || 0); return; }
    var offBtn = e.target.closest("[data-lyric-off]");
    if (offBtn) { shiftLyric(parseFloat(offBtn.getAttribute("data-lyric-off")) || 0); return; }
    if (e.target.closest("[data-music-lyric-trans]")) { toggleLyricTrans(); return; }
    if (e.target.closest("[data-music-lyric-retry]")) { fetchLyric(true); return; }
  });
  /* 迷你播放器（网页 / PWA 版）：点按打开详情，长按停止并收起 */
  (function () {
    var mini = document.getElementById("musicMini");
    if (!mini) return;
    var lpT = null, longFired = false;
    mini.addEventListener("pointerdown", function (e) {
      if (e.target.closest("[data-music-ctrl]")) return;
      longFired = false;
      clearTimeout(lpT);
      lpT = setTimeout(function () { longFired = true; dismissPlayer(); }, 550);
    });
    function cancelLp() { clearTimeout(lpT); }
    mini.addEventListener("pointerup", cancelLp);
    mini.addEventListener("pointercancel", cancelLp);
    mini.addEventListener("pointerleave", cancelLp);
    mini.addEventListener("pointermove", function (e) {
      if (Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0) > 10) cancelLp();
    });
    mini.addEventListener("click", function (e) {
      if (e.target.closest("[data-music-ctrl]")) return;
      if (longFired) { longFired = false; e.preventDefault(); e.stopPropagation(); return; }
      if (e.target.closest("[data-music-np-open]")) openNowPlaying();
    });
  })();
  /* 迷你播放器 / 专注页音乐条 / 正在播放页 的控制按钮 */
  document.addEventListener("click", function (e) {
    var c = e.target.closest("[data-music-ctrl]");
    if (!c) return;
    e.preventDefault();
    ctrl(c.getAttribute("data-music-ctrl"));
  });
  window.addEventListener("online", function () { if (M.open) refresh().then(getState); });

  return { open: openPage, close: closePage, view: view, leave: leave, refresh: refresh, getState: getState, sfx: sfx, call: call, _state: M };
})();
/* 暴露给全局：beep()/tickSound() 在 Music 闭包外面，需要拿到 Music.sfx 走原生混音 */
window.AHMusic = Music;

/* 音乐页（作为主内容区的一个页面，顶部状态栏与底部标签栏都保留） */
function viewMusic() {
  var s = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.2 4.2"/></svg>';
  return '<div class="music-page" id="musicPage">' +
    '<div class="music-toolbar" id="musicToolbar">' +
      '<div class="music-toolbar-top" id="musicToolbarTop">' +
        '<button class="music-search-entry" id="musicSearchBtn" aria-label="搜索歌曲、艺人">' + s + "<span>搜索歌曲、艺人</span></button>" +
      "</div>" +
      '<div class="music-searchrow" id="musicSearchRow" hidden>' +
        '<div class="music-searchbox">' + s + '<input id="musicSearch" type="search" autocomplete="off" placeholder="搜索歌曲、艺人" /></div>' +
        '<button class="music-cancel" id="musicSearchCancel">取消</button>' +
      "</div>" +
    "</div>" +
    '<div id="musicBody"></div>' +
  "</div>";
}


/* ============================================================
   AI 体态分析（三张照片 → 本机 Vision 关节点 → 规则引擎 → 3D 报告）
   可选：在设置里填 API Key 后走云端视觉模型补充分析（OpenAI 兼容接口）
   ============================================================ */
var Posture = (function () {
  var P = {
    slots: { front: null, side: null, back: null },
    urls: [], view: "select", report: null, progress: 0, progressText: "",
    analyzing: false, error: "", cloud: false, mounted3d: false
  };
  var LABEL = { front: "正面", side: "侧面", back: "背面" };
  var SLOT_KEYS = ["front", "side", "back"];

  function rootEl() { return document.getElementById("postureRoot"); }
  function isOpen() { var r = rootEl(); return !!(r && !r.hidden); }
  function hasNative() { return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.music); }
  function nativeCall(action, args) {
    if (window.AHMusic && typeof window.AHMusic.call === "function") return window.AHMusic.call(action, args);
    return Promise.resolve({ ok: false, error: "unsupported" });
  }
  function revokeUrls() {
    P.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    P.urls = [];
  }
  function autoPick() {
    SLOT_KEYS.forEach(function (k) {
      if (P.slots[k]) return;
      var list = (D.photoMeta || []).filter(function (p) { return p.pose === LABEL[k]; });
      if (list.length) {
        var last = list[list.length - 1];
        P.slots[k] = { kind: "existing", id: last.id, pose: last.pose, date: last.date };
      }
    });
  }
  function slotBlob(slot) {
    if (!slot) return Promise.resolve(null);
    if (slot.kind === "existing") return Store.get("photo:" + slot.id);
    return Promise.resolve(slot.blob || null);
  }
  function aiCfg() {
    try { return JSON.parse(localStorage.getItem("ah_ai_cfg") || "{}") || {}; } catch (e) { return {}; }
  }

  function open() {
    if (isOpen()) return;
    autoPick();
    var r = rootEl(); if (!r) return;
    r.hidden = false; r.setAttribute("aria-hidden", "false");
    document.body.classList.add("in-posture");
    try { history.pushState({ posture: 1 }, "", location.href); } catch (e) {}
    P.view = "select"; P.report = null; P.error = "";
    render();
  }
  function close(fromPop) {
    if (!isOpen()) return;
    var r = rootEl();
    r.hidden = true; r.setAttribute("aria-hidden", "true"); r.innerHTML = "";
    document.body.classList.remove("in-posture");
    revokeUrls();
    if (window.AHPosture3D) { try { window.AHPosture3D.setActive(false); } catch (e) {} }
    if (!fromPop && history.state && history.state.posture) {
      P.closing = true;
      try { history.back(); } catch (e) { P.closing = false; }
    }
  }
  window.addEventListener("popstate", function () {
    if (!isOpen()) return;
    if (P.closing) { P.closing = false; return; }
    close(true);
  });

  /* ---------- 照片选择 ---------- */
  function openSlotChooser(key) {
    var list = (D.photoMeta || []).slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    var h = '<button class="ps-pick-new" data-pick-new="1">＋ 从相册 / 相机选择新照片</button>';
    if (!list.length) h += '<div class="music-hint">还没有照片，先点上面选择新照片</div>';
    else {
      h += '<div class="ps-pick-grid">' + list.map(function (p) {
        return '<button class="ps-pick-item" data-pick-id="' + esc(p.id) + '" data-pick-pose="' + esc(p.pose) + '">' +
          '<span class="ps-pick-img" data-pick-thumb="' + esc(p.id) + '"></span>' +
          '<i>' + esc(p.pose) + '</i><em>' + esc(String(p.date || "").slice(5)) + '</em></button>';
      }).join("") + '</div>';
    }
    openSheet("选择" + LABEL[key] + "照片", h, null, "关闭");
    var body = $("#sheetBody");
    Array.prototype.forEach.call(body.querySelectorAll("[data-pick-thumb]"), function (el) {
      var id = el.getAttribute("data-pick-thumb");
      Store.get("photo:" + id).then(function (b) {
        if (!b || !el.parentNode) return;
        var u = URL.createObjectURL(b); P.urls.push(u);
        var img = document.createElement("img"); img.src = u; img.alt = "";
        el.appendChild(img);
      });
    });
    body.onclick = function (e) {
      var nb = e.target.closest("[data-pick-new]");
      if (nb) {
        closeSheet();
        setTimeout(function () {
          pickPhoto(function (file) {
            compress(file, 1200, function (blob) {
              P.slots[key] = { kind: "temp", blob: blob };
              render();
            });
          });
        }, 300);
        return;
      }
      var it = e.target.closest("[data-pick-id]");
      if (it) {
        P.slots[key] = { kind: "existing", id: it.getAttribute("data-pick-id"), pose: it.getAttribute("data-pick-pose"), date: "" };
        closeSheet(); render();
      }
    };
  }

  function aiCfgSheet() {
    var c = aiCfg();
    var h = '<div class="card">' +
      '<div class="fld"><label for="aiKey">API Key</label><input id="aiKey" type="password" autocomplete="off" placeholder="sk-..." value="' + esc(c.key || "") + '"></div>' +
      '<div class="fld"><label for="aiUrl">接口地址（OpenAI 兼容）</label><input id="aiUrl" type="url" autocomplete="off" value="' + esc(c.url || "https://api.openai.com/v1/chat/completions") + '"></div>' +
      '<div class="fld"><label for="aiModel">模型名称</label><input id="aiModel" type="text" autocomplete="off" value="' + esc(c.model || "gpt-4o-mini") + '"></div>' +
      '</div><div class="note keep">API Key 只保存在本机，用于调用你配置的云端视觉模型；不填时使用本机 Vision 分析（免费、照片不上传）。<br>' +
      '接口地址要填完整的 /chat/completions 地址；国内网络一般连不上 api.openai.com，可换国内可访问的 OpenAI 兼容视觉模型（如通义千问兼容模式 qwen-vl、智谱 glm-4v、豆包视觉、硅基流动上的 Qwen-VL）。模型必须支持图片输入。</div>';
    openSheet("云端增强分析设置", h, function () {
      var key = ($("#aiKey").value || "").trim();
      if (!key) { toast("请填写 API Key"); return "keep"; }
      var url = ($("#aiUrl").value || "").trim() || "https://api.openai.com/v1/chat/completions";
      var model = ($("#aiModel").value || "").trim() || "gpt-4o-mini";
      localStorage.setItem("ah_ai_cfg", JSON.stringify({ key: key, url: url, model: model }));
      toast("云端分析设置已保存");
      closeSheet();
      if (isOpen()) { P.view = "select"; render(); }
    }, "保存");
  }

  /* ---------- 页面渲染 ---------- */
  function header(title, right) {
    return '<header class="posture-top">' +
      '<button class="posture-back" data-posture-close aria-label="返回">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>' +
      '</button><b>' + esc(title) + '</b>' + (right || '<span class="posture-top-r"></span>') + '</header>';
  }
  function slotSVG(k) {
    if (k === "side") return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="5.5" r="2.6"/><path d="M9 21v-5l-1-4c-.3-2 1.3-3.5 4-3.5s4.3 1.5 4 3.5l-1 4v5"/></svg>';
    if (k === "back") return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="5.5" r="2.6"/><path d="M8 21v-5.5c0-2 1.5-3.5 4-3.5s4 1.5 4 3.5V21M12 12v9"/></svg>';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="5.5" r="2.6"/><path d="M8 21v-5.5c0-2 1.5-3.5 4-3.5s4 1.5 4 3.5V21M9.5 11l1-3.5L12 10l1.5-2.5 1 3.5"/></svg>';
  }
  function selectHTML() {
    var n = SLOT_KEYS.filter(function (k) { return P.slots[k]; }).length;
    var cfg = aiCfg();
    var h = '<div class="posture-digit">1 / 2</div>';
    h += '<div class="posture-tip">全身入镜、相机约与腰同高；穿贴身衣物，自然站立目视前方。已有照片可直接选择，也可以现拍。</div>';
    h += '<div class="ps-slots">' + SLOT_KEYS.map(function (k) {
      var s = P.slots[k];
      return '<button class="ps-slot' + (s ? " has" : "") + '" data-posture-slot="' + k + '">' +
        '<span class="ps-tag">' + LABEL[k] + '</span>' +
        (s ? '<span class="ps-ok">✓</span>' : '') +
        '<span class="ps-thumb" data-slot-thumb="' + k + '">' + (s ? '' : slotSVG(k)) + '</span>' +
        '<span class="ps-slot-ft">' + (s ? '更换照片' : '选择照片') + '</span></button>';
    }).join("") + '</div>';
    h += '<div class="posture-sec-t">分析方式</div>';
    h += '<button class="ps-mode' + (!P.cloud ? " on" : "") + '" data-posture-mode="local"><span class="ps-radio"></span><span><b>本机分析（推荐）</b><i>Vision 关节点 + 规则引擎，照片不上传、免费</i></span></button>';
    h += '<button class="ps-mode' + (P.cloud ? " on" : "") + '" data-posture-mode="cloud"><span class="ps-radio"></span><span><b>云端增强分析' + (cfg.key ? ' · 已配置 API Key' : ' · 需 API Key') + '</b><i>OpenAI 兼容视觉模型，补充更细致描述</i></span></button>';
    if (P.cloud && cfg.key) h += '<button class="ps-cfg-link" data-posture-cloudcfg="1">修改 API Key / 接口设置</button>';
    h += '<div class="posture-cta"><button class="posture-btn" data-posture-analyze' + (n < 3 ? ' disabled' : '') + '>' + (n < 3 ? '请先选择 3 张照片（已选 ' + n + '）' : '开始分析（3 张）') + '</button></div>';
    return h;
  }
  function analyzingHTML() {
    return '<div class="ps-analyzing"><div class="ps-spin"></div>' +
      '<b id="psProgText">' + esc(P.progressText || "正在分析…") + '</b>' +
      '<div class="ps-progress"><i id="psProgBar" style="width:' + Math.round(P.progress * 100) + '%"></i></div>' +
      '<span>正在本机提取人体关节点并计算体态角度，照片不会上传</span></div>';
  }
  function errorHTML() {
    return '<div class="ps-error-view"><div class="ps-error-ic">!</div><b>分析未完成</b>' +
      '<p>' + esc(P.error || "分析失败，请重试") + '</p>' +
      '<div class="ps-error-btns"><button class="posture-btn sec" data-posture-backselect="1">返回重选照片</button>' +
      '<button class="posture-btn" data-posture-retry="1">重新分析</button></div></div>';
  }
  function issueCardsHTML(report) {
    return report.issues.map(function (it) {
      var tags = "";
      [["tight", "紧张"], ["weak", "薄弱"], ["inhib", "抑制"], ["attention", "需关注"]].forEach(function (pair) {
        var arr = it.muscles && it.muscles[pair[0]];
        if (!arr || !arr.length) return;
        tags += '<span class="mtag ' + pair[0] + '">● ' + pair[1] + '：' + esc(arr.map(function (m) { return m.cn; }).join(" · ")) + '</span>';
      });
      var fix = "";
      if (it.fixes) {
        [["relax", "放松拉伸"], ["strength", "强化训练"], ["daily", "日常注意"]].forEach(function (p) {
          if (it.fixes[p[0]]) fix += '<div><em>' + p[1] + '</em><span>' + esc(it.fixes[p[0]]) + '</span></div>';
        });
      }
      var exs = (it.ex || []).map(function (name) {
        return '<button class="ps-ex-row" data-posture-ex="' + esc(name) + '">▷ ' + esc(name) + ' 动作演示 <span>动作库 ›</span></button>';
      }).join("");
      return '<div class="ps-issue">' +
        '<div class="ps-issue-top"><b>' + esc(it.title) + '</b><span class="ps-sev s' + it.sev + '">● ' + esc(it.sevLabel) + '</span></div>' +
        '<div class="ps-measures">' + (it.metrics || []).map(function (m) { return '<span>' + esc(m.l) + ' ' + esc(m.v) + '</span>'; }).join("") + '</div>' +
        '<p class="ps-desc">' + esc(it.desc) + '</p>' +
        '<div class="ps-mtags">' + tags + '</div>' +
        (fix ? '<div class="ps-fix">' + fix + '</div>' : "") +
        exs + '</div>';
    }).join("");
  }
  function reportHTML(report) {
    var riskCls = report.score >= 92 ? "ok" : report.score >= 78 ? "mild" : report.score >= 60 ? "mid" : "high";
    var ringColor = riskCls === "ok" ? "#34C759" : riskCls === "mild" ? "#A3D63E" : riskCls === "mid" ? "#FF9F0A" : "#FF5A3C";
    var h = '<div class="ps-summary">' +
      '<div class="ps-ring" style="background:conic-gradient(' + ringColor + ' 0 ' + report.score + '%, #ECECF1 ' + report.score + '% 100%)"><b>' + report.score + '<small>综合分</small></b></div>' +
      '<div class="ps-sum-txt"><h3>' + esc(report.status) + '<em>' + (riskCls === "ok" ? "保持" : "可改善") + '</em></h3>' +
      '<p>' + esc(report.summary) + '</p></div></div>';
    // 3D 视窗：透明画布，只显示人体与脚下渐变圆盘
    h += '<div class="ps-stage">' +
      '<div class="ps-3d" id="posture3D"></div>' +
      '<div class="ps-3d-top"><span class="ps-pill g">● 本机分析 · 隐私保护</span><span class="ps-pill r">骨骼 · 肌肉 3D</span></div>' +
      '<div class="ps-3d-angles">' +
        '<button data-posture-view="front" class="on">正面</button>' +
        '<button data-posture-view="left">左侧面</button>' +
        '<button data-posture-view="right">右侧面</button>' +
        '<button data-posture-view="back">背面</button>' +
        '<button data-posture-view="reset">360°</button></div>' +
      '<div class="ps-3d-legend">' +
        '<span><i class="c-tight"></i>紧张缩短 ' + report.counts.tight + '</span>' +
        '<span><i class="c-weak"></i>拉长薄弱 ' + report.counts.weak + '</span>' +
        '<span><i class="c-inhib"></i>抑制不活跃 ' + report.counts.inhib + '</span>' +
        '<span><i class="c-att"></i>需关注 ' + report.counts.attention + '</span></div>' +
    '</div>';
    h += '<div class="ps-hint">拖动模型可 360° 旋转 · 双指缩放 · 点下方按钮切换视角</div>';
    h += '<div class="ps-sec-h"><h2>主要问题</h2><span>按严重程度排序 · 共 ' + report.issues.length + ' 项</span></div>';
    h += report.issues.length ? issueCardsHTML(report) : '<div class="ps-issue"><div class="ps-issue-top"><b>未发现明显体态问题</b><span class="ps-sev s0">● 良好</span></div><p class="ps-desc">三张照片的关节角度均在正常范围内，继续保持规律训练和良好坐姿。</p></div>';
    if (report.cloud) {
      h += '<div class="ps-sec-h"><h2>云端 AI 补充分析</h2><span>由你配置的云端模型生成</span></div>';
      h += '<div class="ps-cloud card"><div class="card-pad">' +
        (report.cloud.summary ? '<p class="ps-cloud-sum">' + esc(report.cloud.summary) + '</p>' : '') +
        ((report.cloud.issues || []).map(function (ci) {
          return '<div class="ps-cloud-item"><b>' + esc(ci.title || "") + '</b><p>' + esc(ci.description || "") + '</p>' +
            (ci.fixes && ci.fixes.length ? '<ul>' + ci.fixes.map(function (x) { return '<li>' + esc(String(x)) + '</li>'; }).join("") + '</ul>' : '') + '</div>';
        }).join("")) + '</div></div>';
    } else if (report.cloudError) {
      h += '<div class="music-note">云端增强分析失败：' + esc(report.cloudError) + '（已显示本机分析结果）</div>';
    }
    h += '<div class="ps-sec-h"><h2>弱项分析</h2><span>按肌肉状态分类</span></div>';
    h += '<div class="ps-weak-grid">' + [["tight", "紧张缩短"], ["weak", "拉长薄弱"], ["inhib", "抑制不活跃"], ["attention", "需关注"]].map(function (pair) {
      var arr = report.weak[pair[0]] || [];
      return '<div class="ps-weak-item"><b><i class="legend-dot ' + (pair[0] === "attention" ? "c-att" : "c-" + pair[0]) + '"></i>' + pair[1] + '</b><span>' + (arr.length ? esc(arr.join("、")) : "无明显问题") + '</span></div>';
    }).join("") + '</div>';
    h += '<div class="ps-disc">结果基于照片体态筛查与关节角度估算（置信度约 ' + report.confidence + '%），受拍摄角度、衣物影响；仅供健身与体态改善参考，不构成医疗诊断。<br>3D 解剖数据：BodyParts3D © The Database Center for Life Science（CC BY-SA 2.1 JP）、Z-Anatomy（CC BY-SA 4.0）。</div>';
    return h;
  }
  function render() {
    var r = rootEl(); if (!r) return;
    revokeUrls();
    var title = P.view === "report" ? "体态评估报告" : P.view === "select" ? "选择体态照片" : P.view === "error" ? "分析未完成" : "正在分析";
    var right = P.view === "report" ? '<button class="posture-top-act" data-posture-backselect="1">重新分析</button>' : '<span class="posture-top-r"></span>';
    var body = "";
    if (P.view === "select") body = selectHTML();
    else if (P.view === "analyzing") body = analyzingHTML();
    else if (P.view === "error") body = errorHTML();
    else if (P.view === "report" && P.report) body = reportHTML(P.report);
    r.innerHTML = '<div class="posture-page">' + header(title, right) + '<div class="posture-scroll">' + body + '</div></div>';
    if (P.view === "select") paintSlotThumbs();
    if (P.view === "report" && P.report) mount3D(P.report);
  }
  function paintSlotThumbs() {
    SLOT_KEYS.forEach(function (k) {
      var s = P.slots[k]; if (!s) return;
      var el = rootEl().querySelector('[data-slot-thumb="' + k + '"]'); if (!el) return;
      slotBlob(s).then(function (b) {
        if (!b || !el.parentNode) return;
        var u = URL.createObjectURL(b); P.urls.push(u);
        var img = document.createElement("img"); img.src = u; img.alt = "";
        el.innerHTML = ""; el.appendChild(img);
      });
    });
  }
  function updateAnalyzing() {
    var t = document.getElementById("psProgText"); if (t) t.textContent = P.progressText || "正在分析…";
    var b = document.getElementById("psProgBar"); if (b) b.style.width = Math.round(P.progress * 100) + "%";
  }

  /* ---------- 3D 模型 ----------
     v110：加载层 / 失败层挂在 .ps-stage 上，不放进 #posture3D ——
     mount() 会先清空 #posture3D 再建画布，放在里面的「正在加载…」会被一起清掉，
     手机上 35MB 模型下载的那段时间就是一片空白（之前看不到 3D 的直接原因之一）。
     现在：加载全程有百分比进度；网络卡住 30 秒判超时；失败给原因 + 「重新加载」。 */
  function mount3D(report) {
    var box = document.getElementById("posture3D"); if (!box) return;
    var stage = box.parentNode;
    if (!stage) return;
    var tok = (P._3dTok = (P._3dTok || 0) + 1);
    function drop(id) { var el = document.getElementById(id); if (el && el.parentNode) el.parentNode.removeChild(el); }
    function showFail(msg) {
      if (tok !== P._3dTok) return;
      drop("p3dOverlay"); drop("p3dFail");
      var el = document.createElement("div");
      el.className = "p3d-load p3d-fail"; el.id = "p3dFail";
      el.innerHTML = '<span class="p3d-fail-ic" aria-hidden="true">!</span><b>3D 模型加载失败</b>' +
        '<span class="p3d-fail-sub">' + esc(msg) + '</span>' +
        '<button class="p3d-retry" data-posture-3dretry="1">重新加载</button>';
      stage.appendChild(el);
    }
    function start() {
      if (tok !== P._3dTok) return;
      P._retry3d = start;
      if (!window.AHPosture3D) { showFail("3D 模块没加载出来，请检查网络"); return; }
      drop("p3dFail"); drop("p3dOverlay");
      var ov = document.createElement("div");
      ov.className = "p3d-load p3d-overlay"; ov.id = "p3dOverlay";
      ov.innerHTML = '<span class="p3d-spin"></span><b id="p3dPct">正在加载 3D 解剖模型…</b>';
      stage.appendChild(ov);
      window.AHPosture3D.mount(box, {
        onProgress: function (p) {
          var el = document.getElementById("p3dPct"); if (!el) return;
          el.textContent = p >= 1 ? "正在渲染 3D 模型…" : "正在加载 3D 解剖模型 " + Math.round(p * 100) + "%";
        },
        onContextLost: function () {
          if (tok !== P._3dTok) return;
          drop("p3dFail");
          if (!document.getElementById("p3dOverlay")) {
            var o = document.createElement("div"); o.className = "p3d-load p3d-overlay"; o.id = "p3dOverlay";
            o.innerHTML = '<span class="p3d-spin"></span><b id="p3dPct">3D 画布被系统回收，正在恢复…</b>';
            stage.appendChild(o);
          }
        },
        onContextRestored: function () {
          if (tok !== P._3dTok) return;
          drop("p3dOverlay");
          window.AHPosture3D.setReport(report);
        }
      }).then(function () {
        if (tok !== P._3dTok) return;
        drop("p3dOverlay"); drop("p3dFail");
        window.AHPosture3D.setReport(report);
      }).catch(function (e) {
        var msg = "请检查网络后重试（首次需要下载约 35 MB 模型）";
        if (navigator.onLine === false) msg = "现在处于离线状态 —— 3D 模型首次加载需要联网";
        else if (e && e.message === "timeout") msg = "下载超时了，网络太慢或被中断，点下面重试";
        showFail(msg);
      });
    }
    if (window.AHPosture3D) start();
    else import("./posture3d.js?v=112").then(start).catch(function () { showFail("3D 模块加载失败，请检查网络"); });
  }

  /* ---------- 规则引擎 ---------- */
  var MU = {
    upperTrapL: { cn: "左侧上斜方肌", kw: "descending part of left trapezius" },
    upperTrapR: { cn: "右侧上斜方肌", kw: "descending part of right trapezius" },
    upperTrap: { cn: "上斜方肌", kw: "descending part of" },
    midTrap: { cn: "中斜方肌", kw: "transverse part of" },
    lowTrap: { cn: "下斜方肌", kw: "ascending part of" },
    levator: { cn: "肩胛提肌", kw: "levator scapulae" },
    scm: { cn: "胸锁乳突肌", kw: "sternocleidomastoid" },
    subocc: { cn: "枕下肌群", kw: "rectus capitis posterior" },
    neckFlex: { cn: "深层颈屈肌", kw: "longus colli" },
    pecMaj: { cn: "胸大肌", kw: "pectoralis major" },
    pecMin: { cn: "胸小肌", kw: "pectoralis minor" },
    rhomboid: { cn: "菱形肌", kw: "rhomboid" },
    serratus: { cn: "前锯肌", kw: "serratus anterior" },
    psoas: { cn: "髂腰肌", kw: "psoas major" },
    iliacus: { cn: "髂肌", kw: "iliacus" },
    erector: { cn: "竖脊肌", kw: "longissimus thoracis" },
    ql: { cn: "腰方肌", kw: "quadratus lumborum" },
    gluteMax: { cn: "臀大肌", kw: "gluteus maximus" },
    gluteMed: { cn: "臀中肌", kw: "gluteus medius" },
    rectusAbs: { cn: "腹直肌", kw: "rectus abdominis" },
    transAbs: { cn: "腹横肌", kw: "transversus abdominis" },
    oblique: { cn: "腹斜肌", kw: "external oblique" },
    adductor: { cn: "大腿内收肌", kw: "adductor" },
    gastroc: { cn: "腓肠肌", kw: "gastrocnemius" },
    hamstring: { cn: "腘绳肌", kw: "biceps femoris" },
    rectusFem: { cn: "股直肌", kw: "rectus femoris" }
  };
  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, conf: Math.min(a.conf || 0, b.conf || 0) }; }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function okP() { for (var i = 0; i < arguments.length; i++) if (!arguments[i]) return false; return true; }
  function avgConf() {
    var arr = Array.prototype.slice.call(arguments).filter(Boolean);
    if (!arr.length) return 0.8;
    return arr.reduce(function (a, p) { return a + (p.conf == null ? 0.8 : p.conf); }, 0) / arr.length;
  }
  function dedupeMuscles(arr) {
    var seen = {}, out = [];
    arr.forEach(function (m) { if (m && !seen[m.cn]) { seen[m.cn] = 1; out.push(m); } });
    return out;
  }
  function issue(id, title, sev, view, metrics, desc, muscles, fixes, ex, conf) {
    return {
      id: id, title: title, sev: sev, sevLabel: sev === 1 ? "轻度" : sev === 2 ? "中度" : "偏高",
      view: view, metrics: metrics || [], desc: desc,
      muscles: {
        tight: dedupeMuscles((muscles && muscles.tight) || []),
        weak: dedupeMuscles((muscles && muscles.weak) || []),
        inhib: dedupeMuscles((muscles && muscles.inhib) || []),
        attention: dedupeMuscles((muscles && muscles.attention) || [])
      },
      fixes: fixes || {}, ex: ex || [], conf: conf || 0.8
    };
  }

  function analyzeFront(j) {
    var out = [];
    var ls = j.leftShoulder, rs = j.rightShoulder, lh = j.leftHip, rh = j.rightHip;
    var lk = j.leftKnee, rk = j.rightKnee, la = j.leftAnkle, ra = j.rightAnkle, neck = j.neck, nose = j.nose;
    var le = j.leftEar, re = j.rightEar, lEye = j.leftEye, rEye = j.rightEye;
    if (!okP(ls, rs, lh, rh)) return out;
    var midHip = mid(lh, rh), midSh = mid(ls, rs);
    var torso = dist(neck && okP(neck) ? neck : midSh, midHip) || dist(ls, rs) || 0.2;
    var sw = Math.abs(ls.x - rs.x) || 0.15;
    function cm(d) { return (d / torso * 50).toFixed(1) + " cm（估算）"; }
    // 高低肩
    var dyS = Math.abs(ls.y - rs.y), angS = Math.atan2(dyS, Math.max(1e-6, sw)) * 180 / Math.PI;
    if (angS >= 2.5) {
      var sevS = angS < 4.5 ? 1 : angS < 7 ? 2 : 3;
      var hiL = ls.y < rs.y;
      out.push(issue("shoulder_tilt", "高低肩", sevS, "front", [{ l: "肩线倾斜", v: angS.toFixed(1) + "°" }, { l: "双肩高度差", v: cm(dyS) }],
        "左右肩高度不一致，" + (hiL ? "左" : "右") + "侧肩峰偏高。常见于单侧背包、惯用手发力不均或上斜方肌紧张。",
        { tight: [hiL ? MU.upperTrapL : MU.upperTrapR, MU.levator], inhib: [MU.lowTrap, MU.rhomboid, MU.serratus] },
        { relax: "放松较高一侧上斜方肌、肩胛提肌：每侧 30 秒 × 2 组", strength: "强化中下斜方肌：肩胛后缩、YTWL 12 次 × 3 组", daily: "少单肩背包，避免长期歪头看手机" },
        ["YTWL 俯身抬臂", "肩胛骨后缩"], avgConf(ls, rs)));
    }
    // 骨盆侧倾
    var dyH = Math.abs(lh.y - rh.y), angH = Math.atan2(dyH, Math.max(1e-6, Math.abs(lh.x - rh.x))) * 180 / Math.PI;
    if (angH >= 2) {
      var sevH = angH < 3.5 ? 1 : angH < 5.5 ? 2 : 3;
      var hiHL = lh.y < rh.y;
      out.push(issue("pelvic_tilt_lr", "骨盆侧倾", sevH, "front", [{ l: "骨盆倾斜", v: angH.toFixed(1) + "°" }, { l: "左右髋高度差", v: cm(dyH) }],
        "两侧髋部高度不等，" + (hiHL ? "左" : "右") + "侧骨盆偏高，可能伴随单侧腰方肌紧张、对侧臀中肌无力。",
        { tight: [hiHL ? MU.ql : MU.ql], weak: [hiHL ? MU.gluteMed : MU.gluteMed], attention: [MU.ql] },
        { relax: "放松腰方肌与臀部外侧：每侧 30 秒 × 2 组", strength: "单腿臀桥、侧卧蚌式：12 次 × 3 组", daily: "避免跷二郎腿和重心长期压在一侧腿上" },
        ["侧卧蚌式", "单腿臀桥"], avgConf(lh, rh)));
    }
    // 头颈偏斜 / 头部偏位
    if (okP(le, re) || okP(lEye, rEye)) {
      var a = okP(le, re) ? le : lEye, b = okP(le, re) ? re : rEye;
      var angHead = Math.atan2(Math.abs(a.y - b.y), Math.max(1e-6, Math.abs(a.x - b.x))) * 180 / Math.PI;
      if (angHead >= 2.2) {
        var sevHe = angHead < 4 ? 1 : angHead < 6 ? 2 : 3;
        out.push(issue("head_tilt", "头颈偏斜", sevHe, "front", [{ l: "头部侧倾", v: angHead.toFixed(1) + "°" }],
          "头部相对肩线出现侧倾，常与一侧颈后肌群紧张、习惯性歪头有关。",
          { tight: [MU.upperTrap, MU.levator, MU.subocc], weak: [MU.neckFlex] },
          { relax: "放松颈后与上斜方肌：每侧 30 秒 × 2 组", strength: "收下巴训练 12 次 × 3 组", daily: "手机抬到视线高度，不要斜靠歪头" },
          ["收下巴（Chin Tuck）"], avgConf(a, b)));
      }
    }
    if (okP(nose, neck, ls, rs)) {
      var shift = Math.abs(nose.x - midSh.x) / sw;
      if (shift >= 0.07) {
        var sevSh = shift < 0.12 ? 1 : shift < 0.18 ? 2 : 3;
        out.push(issue("head_shift", "头部偏位", sevSh, "front", [{ l: "头部偏离中线", v: (shift * 100).toFixed(0) + "% 肩宽" }],
          "头部重心偏离身体中线，常伴随单侧胸锁乳突肌、上斜方肌紧张。",
          { tight: [MU.scm, MU.upperTrap], weak: [MU.neckFlex] },
          { relax: "放松两侧胸锁乳突肌：每侧 30 秒 × 2 组", strength: "颈部正中位收下巴 12 次 × 3 组", daily: "坐姿保持鼻尖对准身体中线" },
          ["收下巴（Chin Tuck）"], avgConf(nose, neck)));
      }
    }
    // 膝内扣
    if (okP(lh, lk, la) || okP(rh, rk, ra)) {
      var dev = 0, side = "";
      function kneeInward(hip, knee, ankle, sign) {
        var leg = dist(hip, ankle) || 0.4;
        var t = (knee.y - hip.y) / ((ankle.y - hip.y) || 1);
        var lineX = hip.x + (ankle.x - hip.x) * t;
        return (knee.x - lineX) * sign / leg;
      }
      var center = (lh.x + rh.x) / 2;
      if (okP(lh, lk, la)) { var dl = kneeInward(lh, lk, la, lh.x < center ? 1 : -1); if (dl > dev) { dev = dl; side = "左"; } }
      if (okP(rh, rk, ra)) { var dr = kneeInward(rh, rk, ra, rh.x < center ? 1 : -1); if (dr > dev) { dev = dr; side = side || "右"; } }
      if (dev >= 0.032) {
        var sevK = dev < 0.055 ? 1 : dev < 0.085 ? 2 : 3;
        out.push(issue("knee_valgus", "膝内扣（X 型腿倾向）", sevK, "front", [{ l: "膝关节内偏", v: (dev * 100).toFixed(1) + "% 腿长" }],
          "站立时膝关节向身体中线内扣（以" + (side || "单") + "侧更明显），常与大腿内收肌紧张、臀中肌无力有关。",
          { tight: [MU.adductor], weak: [MU.gluteMed, MU.gluteMax] },
          { relax: "泡沫轴放松大腿内侧：每侧 30 秒 × 2 组", strength: "蚌式开合、侧向弹力带行走：15 次 × 3 组", daily: "下蹲和走路时刻意让膝盖对准第二脚趾" },
          ["侧卧蚌式", "弹力带侧向行走"], avgConf(lk, rk)));
      }
    }
    // 身体重心偏移
    if (okP(neck, lh, rh)) {
      var wShift = Math.abs(midSh.x - midHip.x) / sw;
      if (wShift >= 0.06) {
        var sevW = wShift < 0.1 ? 1 : wShift < 0.15 ? 2 : 3;
        var leftShift = midSh.x < midHip.x;
        out.push(issue("weight_shift", "身体重心偏移", sevW, "front", [{ l: "上身偏移", v: (wShift * 100).toFixed(0) + "% 肩宽" }],
          "上身重心偏向" + (leftShift ? "左" : "右") + "侧，可能伴随骨盆侧移与单侧腰肌紧张。",
          { tight: [leftShift ? MU.ql : MU.ql], weak: [MU.gluteMed, MU.transAbs] },
          { relax: "放松腰侧肌群：每侧 30 秒 × 2 组", strength: "侧桥、死虫：12 次 × 3 组", daily: "站立时双脚均匀受力，避免长期单腿站立" },
          ["死虫（Dead Bug）", "侧桥"], avgConf(neck, lh, rh)));
      }
    }
    return out;
  }

  function analyzeSide(j) {
    var out = [];
    var ls = j.leftShoulder, rs = j.rightShoulder, lh = j.leftHip, rh = j.rightHip;
    var lk = j.leftKnee, rk = j.rightKnee, la = j.leftAnkle, ra = j.rightAnkle, neck = j.neck, nose = j.nose;
    var ear = j.leftEar || j.rightEar || j.rightEye || j.leftEye;
    var sh = ls && rs ? mid(ls, rs) : (ls || rs);
    var hipM = lh && rh ? mid(lh, rh) : (lh || rh);
    var kneeM = lk && rk ? mid(lk, rk) : (lk || rk);
    var ankM = la && ra ? mid(la, ra) : (la || ra);
    if (!okP(sh, hipM, ankM)) return out;
    var fwd = 1;
    if (okP(nose, neck)) fwd = (nose.x - neck.x) >= 0 ? 1 : -1;
    else if (okP(ear, sh)) fwd = (ear.x - sh.x) >= 0 ? 1 : -1;
    var torso = dist(neck || sh, hipM) || 0.2;
    function cm(d) { return (Math.abs(d) / torso * 50).toFixed(1) + " cm（估算）"; }
    // 头前伸
    if (okP(ear, sh)) {
      var dx = (ear.x - sh.x) * fwd;
      var dy = Math.abs(ear.y - sh.y) || 0.1;
      var ratio = dx / torso;
      var angle = Math.atan2(dx, dy) * 180 / Math.PI;
      if (ratio >= 0.045 && angle >= 8) {
        var sevF = ratio < 0.095 && angle < 18 ? 1 : (ratio < 0.15 && angle < 26 ? 2 : 3);
        out.push(issue("forward_head", "头前伸（探颈）", sevF, "side", [{ l: "耳垂–肩峰水平距", v: cm(dx) }, { l: "头前伸角", v: angle.toFixed(0) + "°" }],
          "侧面看耳垂明显位于肩峰前方，常伴随颈后肌群紧张与深层颈屈肌无力，久坐看屏幕会加重。",
          { tight: [MU.upperTrap, MU.scm, MU.subocc], weak: [MU.neckFlex] },
          { relax: "胸锁乳突肌、上斜方肌、枕下肌群：每侧 30 秒 × 2 组", strength: "收下巴（Chin Tuck）：12 次 × 3 组，保持 3 秒", daily: "屏幕抬高到视线水平，每 45 分钟起身活动" },
          ["收下巴（Chin Tuck）", "靠墙收下巴"], avgConf(ear, sh)));
      }
    }
    // 圆肩
    var shFwd = (sh.x - hipM.x) * fwd / torso;
    if (shFwd >= 0.03) {
      var sevR = shFwd < 0.065 ? 1 : shFwd < 0.1 ? 2 : 3;
      out.push(issue("rounded_shoulder", "圆肩（肩胛前引）", sevR, "side", [{ l: "肩峰相对髋部前移", v: cm(shFwd * torso) }],
        "肩峰相对躯干中线前移，胸大肌、胸小肌紧张把肩胛骨向前拉，中下斜方肌与菱形肌被拉长无力，视觉上显背厚。",
        { tight: [MU.pecMaj, MU.pecMin], inhib: [MU.rhomboid, MU.midTrap, MU.lowTrap, MU.serratus] },
        { relax: "门框胸肌拉伸、胸小肌滚揉：每侧 40 秒 × 2 组", strength: "面拉（Face Pull）、YTWL 俯身抬臂：15 次 × 3 组", daily: "坐姿别含胸，键盘鼠标放低、肘部有支撑" },
        ["面拉（Face Pull）", "门框胸肌拉伸"], avgConf(sh, hipM)));
    }
    // 骨盆前倾倾向
    var tH = (ankM.y - hipM.y) / ((ankM.y - sh.y) || 1);
    var lineXH = sh.x + (ankM.x - sh.x) * tH;
    var hipFwd = (hipM.x - lineXH) * fwd / torso;
    if (hipFwd >= 0.03) {
      var sevP = hipFwd < 0.06 ? 1 : hipFwd < 0.1 ? 2 : 3;
      var tiltDeg = Math.min(26, 6 + hipFwd * 95);
      out.push(issue("anterior_pelvic", "骨盆前倾倾向", sevP, "side", [{ l: "骨盆倾斜", v: tiltDeg.toFixed(0) + "°（估算）" }, { l: "髋部前移", v: cm(hipFwd * torso) }],
        "髋部相对肩踝连线前移，髋屈肌与竖脊肌偏紧，臀大肌与腹部深层肌群参与不足，久坐人群常见；可能伴随小腹前凸的体态外观。",
        { tight: [MU.psoas, MU.iliacus, MU.erector], weak: [MU.gluteMax, MU.gluteMed, MU.rectusAbs, MU.transAbs], attention: [MU.erector] },
        { relax: "弓步髋屈肌拉伸、婴儿式放松腰背：每侧 30 秒 × 2 组", strength: "臀桥、死虫（Dead Bug）：12 次 × 3 组", daily: "久坐每小时起身，收紧小腹不要塌腰" },
        ["臀桥", "死虫（Dead Bug）", "弓步髋屈肌拉伸"], avgConf(sh, hipM, ankM)));
    }
    // 膝超伸
    if (okP(hipM, kneeM, ankM)) {
      var leg = dist(hipM, ankM) || 0.4;
      var tK = (kneeM.y - hipM.y) / ((ankM.y - hipM.y) || 1);
      var lineXK = hipM.x + (ankM.x - hipM.x) * tK;
      var kDev = (kneeM.x - lineXK) * fwd / leg;
      if (kDev <= -0.025) {
        var kAbs = Math.abs(kDev);
        var sevK = kAbs < 0.05 ? 1 : kAbs < 0.075 ? 2 : 3;
        out.push(issue("knee_hyper", "膝超伸", sevK, "side", [{ l: "膝关节后移", v: (kAbs * 100).toFixed(1) + "% 腿长" }],
          "站立时膝关节向后顶超过中立位，常与股四头肌/小腿后侧紧张、腘绳肌力量不足有关，久站容易膝前不适。",
          { tight: [MU.gastroc, MU.rectusFem], weak: [MU.hamstring, MU.gluteMax] },
          { relax: "放松小腿腓肠肌与股直肌：每侧 30 秒 × 2 组", strength: "俯卧腿弯举、靠墙静蹲（膝盖不锁死）：12 次 × 3 组", daily: "站立时膝盖保持微屈不锁死，重心均匀放在全脚掌" },
          ["俯卧腿弯举", "靠墙静蹲"], avgConf(kneeM, ankM)));
      }
    }
    return out;
  }

  function analyzeBack(j) {
    var out = [];
    var ls = j.leftShoulder, rs = j.rightShoulder, lh = j.leftHip, rh = j.rightHip;
    var neck = j.neck, la = j.leftAnkle, ra = j.rightAnkle;
    if (!okP(ls, rs, lh, rh)) return out;
    var midSh = mid(ls, rs), midHip = mid(lh, rh);
    var sw = Math.abs(ls.x - rs.x) || 0.15;
    var torso = dist(neck || midSh, midHip) || 0.2;
    function cm(d) { return (d / torso * 50).toFixed(1) + " cm（估算）"; }
    var dyS = Math.abs(ls.y - rs.y), angS = Math.atan2(dyS, Math.max(1e-6, sw)) * 180 / Math.PI;
    if (angS >= 2.5) {
      var sevS = angS < 4.5 ? 1 : angS < 7 ? 2 : 3;
      var hiL = ls.y < rs.y;
      out.push(issue("shoulder_tilt", "高低肩", sevS, "back", [{ l: "背面肩线倾斜", v: angS.toFixed(1) + "°" }, { l: "双肩高度差", v: cm(dyS) }],
        "背面看左右肩胛高度不一致，" + (hiL ? "左" : "右") + "侧肩部偏高，常见于单侧用力习惯或上斜方肌紧张。",
        { tight: [hiL ? MU.upperTrapL : MU.upperTrapR, MU.levator], inhib: [MU.lowTrap, MU.rhomboid, MU.serratus] },
        { relax: "放松较高一侧上斜方肌、肩胛提肌：每侧 30 秒 × 2 组", strength: "强化中下斜方肌：肩胛后缩、YTWL 12 次 × 3 组", daily: "少单肩背包，避免长期歪头看手机" },
        ["YTWL 俯身抬臂"], avgConf(ls, rs)));
    }
    var dyH = Math.abs(lh.y - rh.y), angH = Math.atan2(dyH, Math.max(1e-6, Math.abs(lh.x - rh.x))) * 180 / Math.PI;
    if (angH >= 2) {
      var sevH = angH < 3.5 ? 1 : angH < 5.5 ? 2 : 3;
      out.push(issue("pelvic_tilt_lr", "骨盆侧倾", sevH, "back", [{ l: "背面骨盆倾斜", v: angH.toFixed(1) + "°" }],
        "背面看两侧髋部不等高，可能伴随单侧腰方肌紧张、对侧臀中肌无力。",
        { tight: [MU.ql], weak: [MU.gluteMed], attention: [MU.ql] },
        { relax: "放松腰方肌与臀部外侧：每侧 30 秒 × 2 组", strength: "侧卧蚌式、单腿臀桥：12 次 × 3 组", daily: "避免跷二郎腿和重心长期压在一侧腿上" },
        ["侧卧蚌式", "单腿臀桥"], avgConf(lh, rh)));
    }
    var midDev = Math.abs(midSh.x - midHip.x) / sw;
    if (midDev >= 0.05) {
      var sevM = midDev < 0.09 ? 1 : midDev < 0.14 ? 2 : 3;
      var leftD = midSh.x < midHip.x;
      out.push(issue("spine_midline", "脊柱中线偏移（侧弯倾向筛查）", sevM, "back", [{ l: "肩髋中线偏移", v: (midDev * 100).toFixed(0) + "% 肩宽" }],
        "背面看肩部中点与髋部中点不在同一垂线上，躯干向" + (leftD ? "左" : "右") + "偏移。照片筛查只能提示倾向，不能代替医学诊断；如伴随腰背疼痛或不对称加重请咨询医生。",
        { attention: [MU.erector, MU.ql], tight: [leftD ? MU.ql : MU.ql] },
        { relax: "放松腰背紧张侧：猫牛式 10 次 × 2 组", strength: "鸟狗式、侧桥 10 次 × 3 组", daily: "避免长期单侧受力，睡姿与坐姿保持居中" },
        ["鸟狗式", "猫牛式"], avgConf(ls, rs, lh, rh)));
    }
    if (okP(la, ra)) {
      var anMid = mid(la, ra);
      var shift = Math.abs(midSh.x - anMid.x) / sw;
      if (shift >= 0.07) {
        var sevW = shift < 0.11 ? 1 : shift < 0.16 ? 2 : 3;
        out.push(issue("weight_shift", "身体重心偏移", sevW, "back", [{ l: "上身相对脚跟偏移", v: (shift * 100).toFixed(0) + "% 肩宽" }],
          "背面看上身重心偏离双脚中线，常与单腿站立习惯、骨盆侧移有关。",
          { tight: [MU.ql], weak: [MU.gluteMed, MU.transAbs] },
          { relax: "放松腰侧肌群：每侧 30 秒 × 2 组", strength: "死虫、侧桥：12 次 × 3 组", daily: "站立时双脚均匀受力" },
          ["死虫（Dead Bug）"], avgConf(ls, rs, la, ra)));
      }
    }
    return out;
  }

  function mergeIssues(lists) {
    var map = {}, order = [];
    lists.forEach(function (arr) {
      arr.forEach(function (it) {
        if (!map[it.id]) {
          map[it.id] = JSON.parse(JSON.stringify(it));
          map[it.id].views = [it.view];
          order.push(it.id);
          return;
        }
        var cur = map[it.id];
        if (it.sev > cur.sev) { cur.sev = it.sev; cur.sevLabel = it.sevLabel; cur.desc = it.desc; cur.conf = Math.max(cur.conf, it.conf); }
        cur.metrics = cur.metrics.concat((it.metrics || []).map(function (m) { return { l: (it.view === "front" ? "正面·" : it.view === "back" ? "背面·" : "侧面·") + m.l, v: m.v }; }));
        ["tight", "weak", "inhib", "attention"].forEach(function (st) {
          cur.muscles[st] = dedupeMuscles((cur.muscles[st] || []).concat(((it.muscles || {})[st]) || []));
        });
        cur.ex = Array.from(new Set((cur.ex || []).concat(it.ex || [])));
        if (cur.views.indexOf(it.view) < 0) cur.views.push(it.view);
      });
    });
    return order.map(function (id) { return map[id]; }).sort(function (a, b) { return b.sev - a.sev; });
  }

  function buildReport(byPose) {
    var front = byPose.front ? analyzeFront(byPose.front) : [];
    var side = byPose.side ? analyzeSide(byPose.side) : [];
    var back = byPose.back ? analyzeBack(byPose.back) : [];
    var issues = mergeIssues([front, side, back]);
    var penalty = issues.reduce(function (a, it) { return a + (it.sev === 1 ? 4 : it.sev === 2 ? 9 : 15); }, 0);
    var score = clamp(98 - penalty, 35, 98);
    var status = score >= 92 ? "体态良好" : score >= 78 ? "轻度体态偏差" : score >= 60 ? "中度体态偏差" : "较明显体态偏差";
    var severity = clamp((96 - score) / 52, 0.04, 1);
    var highlights = { tight: [], weak: [], inhib: [], attention: [] };
    var weak = { tight: [], weak: [], inhib: [], attention: [] };
    var counts = { tight: 0, weak: 0, inhib: 0, attention: 0 };
    issues.forEach(function (it) {
      ["tight", "weak", "inhib", "attention"].forEach(function (st) {
        (it.muscles[st] || []).forEach(function (m) {
          if (m.kw && highlights[st].indexOf(m.kw) < 0) highlights[st].push(m.kw);
          if (weak[st].indexOf(m.cn) < 0) weak[st].push(m.cn);
        });
      });
    });
    ["tight", "weak", "inhib", "attention"].forEach(function (st) { counts[st] = highlights[st].length; });
    var tags = issues.slice(0, 4).map(function (it) { return it.title.replace(/（.*?）/g, ""); });
    var top = issues.slice(0, 2);
    var advice = "";
    if (top.length) {
      advice = "建议优先：" + top.map(function (it) {
        var f = it.fixes || {};
        return (f.relax ? "放松 " + (it.muscles.tight[0] ? it.muscles.tight[0].cn : "紧张肌群") : "") + (f.strength ? "，强化 " + ((it.muscles.weak[0] || it.muscles.inhib[0] || {}).cn || "薄弱肌群") : "");
      }).join("；") + "。";
    }
    var conf = 0.85;
    Object.keys(byPose).forEach(function (k) {
      var js = byPose[k] || {};
      var vals = Object.keys(js).map(function (n) { return js[n].conf || 0.8; });
      if (vals.length) conf = Math.min(conf, vals.reduce(function (a, b) { return a + b; }, 0) / vals.length);
    });
    var summary = (issues.length ? "发现 " + issues.length + " 项需要关注的体态问题：" + tags.join(" · ") + "。" : "三张照片的关节角度均在正常范围内。") + advice;
    return {
      score: Math.round(score), status: status, severity: severity, summary: summary, tags: tags,
      issues: issues, weak: weak, highlights: highlights, counts: counts,
      confidence: Math.round(clamp(conf * 100, 65, 96)), cloud: null, cloudError: ""
    };
  }

  /* ---------- 云端增强（可选） ---------- */
  /* v111：云端图片先缩到 768px JPEG（每张约 60–100KB）——传得快、token 少、模型也更稳；
     原图只给本机 Vision 用。 */
  function cloudImage(dataUrl) {
    return new Promise(function (res) {
      try {
        var img = new Image();
        img.onload = function () {
          try {
            var max = 768, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            if (!w || !h) { res(dataUrl); return; }
            var sc = Math.min(1, max / Math.max(w, h));
            var c = document.createElement("canvas");
            c.width = Math.max(1, Math.round(w * sc)); c.height = Math.max(1, Math.round(h * sc));
            c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
            var out = c.toDataURL("image/jpeg", 0.72);
            res(out && out.length > 1000 ? out : dataUrl);
          } catch (e) { res(dataUrl); }
        };
        img.onerror = function () { res(dataUrl); };
        img.src = dataUrl;
      } catch (e) { res(dataUrl); }
    });
  }
  /* 模型有时会在 JSON 外面包 ```json 或说一句废话：先去掉围栏，再退一步截取第一个 { 到最后一个 } */
  function extractJson(txt) {
    var t = String(txt || "").trim().replace(/^```(?:json)?/i, "").replace(/```\s*$/i, "").trim();
    try { return JSON.parse(t); } catch (e) {}
    var i = t.indexOf("{"), j = t.lastIndexOf("}");
    if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch (e2) {} }
    return null;
  }
  /* 把原生 / 接口返回的原始错误翻译成能照着改的一句话 */
  function cloudErrText(err) {
    var raw = String(err == null ? "" : err).trim();
    if (!raw) return "云端分析失败";
    var low = raw.toLowerCase();
    if (low === "bad_config") return "接口地址或 API Key 没填对";
    if (low === "bad_request") return "请求组装失败，请检查接口地址";
    if (low === "cloud_failed") return "云端没有返回内容";
    if (/timed?\s?out|超时|-1001/.test(low)) return "请求超时（模型响应太慢）——换更快的视觉小模型，或稍后再试";
    if (/could not connect|could not be found|cannot find host|network connection was lost|not connected|offline|dns|hostname|已断开|无法找到|未能找到|internet connection appears to be offline|-1003|-1004|-1005|-1009/.test(low))
      return "连不上接口地址 —— 国内网络通常访问不了 api.openai.com；请换成国内可访问的 OpenAI 兼容视觉接口（如通义千问兼容模式、智谱 glm-4v、豆包视觉、硅基流动 Qwen-VL）";
    if (/\b401\b|invalid.*api.?key|incorrect api key|unauthorized|authentication|令牌|api key/.test(low) && /invalid|incorrect|unauthorized|authentication|无效|错误|missing|expired|401/.test(low)) return "API Key 无效、过期或没带对（401）";
    if (/\b403\b|forbidden|permission|not have access|未开通|无权/.test(low)) return "没有权限调用这个模型（403），确认账号已开通该模型";
    if (/\b404\b|model.*not.*found|does not exist|invalid.*model|not exist|model_not_found/.test(low)) return "接口地址或模型名称不对（404），检查地址结尾是否为 /chat/completions、模型名是否拼对";
    if (/\b429\b|insufficient|quota|rate.?limit|too many requests|余额|quota|billing|欠费/.test(low)) return "额度不足或请求太频繁（429）";
    if (/not support|unsupported|does not support|图文|vision|image_url|multimodal/.test(low) && /image|vision|multimodal|unsupported|not support|不支持|invalid/.test(low))
      return "这个模型不支持图片输入 —— 请换成视觉模型（如 gpt-4o-mini / qwen-vl-max / glm-4v / 豆包视觉）";
    return raw.length > 90 ? raw.slice(0, 88) + "…" : raw;
  }
  function maybeCloud(report, byPose, dataUrls) {
    var cfg = aiCfg();
    if (!P.cloud || !cfg.key || !hasNative()) return Promise.resolve(report);
    var prompt = "你是一名运动康复与体态评估专家。请根据提供的正面、侧面、背面三张体态照片，输出严格 JSON（不要 markdown）：" +
      '{"summary":"总体评估与优先改善方向(80字内)","issues":[{"title":"问题名称","severity":"轻度|中度|偏高","description":"原因与影响(60字内)","fixes":["具体改善动作或习惯1","2"]}]}。' +
      "只描述能从照片观察到的体态问题（如头前伸、圆肩、高低肩、骨盆前倾、膝内扣等），最多 6 项，不要做医疗诊断。";
    P.progressText = "云端 AI 正在补充分析…";
    return Promise.all((dataUrls || []).map(function (u) { return u ? cloudImage(u) : Promise.resolve(u); })).then(function (small) {
      return nativeCall("aiPosture", {
        url: cfg.url, apiKey: cfg.key, model: cfg.model, prompt: prompt, images: small
      });
    }).then(function (res) {
      if (!res.ok || !res.data || !res.data.text) {
        report.cloudError = cloudErrText(res && res.error);
        return report;
      }
      var j = extractJson(res.data.text);
      if (j && (j.summary || (j.issues && j.issues.length))) {
        report.cloud = {
          summary: j.summary || "",
          issues: (j.issues || []).slice(0, 8).map(function (x) {
            return { title: x.title || "", description: x.description || "", fixes: Array.isArray(x.fixes) ? x.fixes.slice(0, 4) : [] };
          })
        };
      } else {
        report.cloudError = "云端返回的内容不是预期格式（模型没按 JSON 回答）——可换一个更会遵循指令的视觉模型再试";
      }
      return report;
    }).catch(function (e) {
      report.cloudError = cloudErrText(e && e.message) === "云端分析失败" ? "云端分析请求失败" : cloudErrText(e && e.message);
      return report;
    });
  }

  /* ---------- 分析流程 ---------- */
  function poseErrText(code) {
    if (code === "no_body") return "没有识别到完整人体，请用全身照并在光线充足处重拍";
    if (code === "bad_image") return "照片无法读取，请重新选择";
    if (code === "vision_failed") return "本机识别失败，请重试";
    if (code === "timeout") return "识别超时，请重试";
    if (code === "unknown_action" || code === "unsupported")
      return "当前安装的 iOS 壳版本过旧，不包含体态识别功能，请重新构建并安装最新 IPA";
    return code || "识别失败";
  }
  function analyze() {
    if (SLOT_KEYS.some(function (k) { return !P.slots[k]; })) { toast("请先选择正面、侧面、背面三张照片"); return; }
    if (!hasNative()) {
      P.error = "本机体态识别需要在 iPhone 的 AH Fitness App 中使用；也可以点「云端增强分析」配置 API Key 后使用云端分析。";
      P.view = "error"; render(); return;
    }
    P.analyzing = true; P.view = "analyzing"; P.progress = 0; P.progressText = "正在准备照片…"; P.error = "";
    render();
    var byPose = {}, dataUrls = {}, done = 0, chain = Promise.resolve();
    SLOT_KEYS.forEach(function (k) {
      chain = chain.then(function () {
        P.progressText = "正在分析" + LABEL[k] + "照片…"; updateAnalyzing();
        return slotBlob(P.slots[k]).then(function (blob) {
          if (!blob) throw new Error(LABEL[k] + "照片读取失败，请重新选择");
          return blobToDataURL(blob);
        }).then(function (dataUrl) {
          dataUrls[k] = dataUrl;
          return nativeCall("analyzePose", { image: dataUrl, pose: k }).then(function (res) {
            if (!res.ok || !res.data || !res.data.joints) {
              throw new Error(LABEL[k] + "照片：" + poseErrText(res.error || (res.data && res.data.error)));
            }
            byPose[k] = res.data.joints;
            done++; P.progress = done / 3; updateAnalyzing();
          });
        });
      });
    });
    chain.then(function () {
      var report = buildReport(byPose);
      P.progressText = "正在生成 3D 报告…"; updateAnalyzing();
      return maybeCloud(report, byPose, SLOT_KEYS.map(function (k) { return dataUrls[k]; })).then(function (finalReport) {
        P.analyzing = false; P.report = finalReport; P.view = "report";
        render();
      });
    }).catch(function (err) {
      P.analyzing = false; P.view = "error";
      P.error = (err && err.message) || "分析失败，请重试";
      render();
    });
  }

  var EX_ALIAS = {
    "面拉": "反向飞鸟", "面拉（Face Pull）": "反向飞鸟",
    "YTWL 俯身抬臂": "俯身划船", "肩胛骨后缩": "俯身划船", "YTWL": "俯身划船",
    "门框胸肌拉伸": "胸肌拉伸", "胸肌拉伸": "胸肌拉伸",
    "靠墙静蹲": "静蹲", "俯卧腿弯举": "腿弯举", "弓步髋屈肌拉伸": "髋屈肌和股四头肌拉伸",
    "侧桥": "侧平板", "猫牛式": "猫式翻越", "侧卧蚌式": "侧卧", "单腿臀桥": "臀桥",
    "臀桥": "臀桥", "死虫（Dead Bug）": "死虫", "死虫": "死虫"
  };
  function openExerciseByName(name) {
    var list = window.EX_INDEX || [];
    var raw = String(name || "").trim();
    var q = EX_ALIAS[raw] || raw.replace(/（.*?）/g, "").trim();
    function find(term) {
      term = String(term || "").trim();
      if (!term) return null;
      return list.filter(function (r) { return r.z && r.z.indexOf(term) >= 0; })[0] ||
             list.filter(function (r) { return r.n && r.n.toLowerCase().indexOf(term.toLowerCase()) >= 0; })[0] || null;
    }
    var rec = find(q);
    if (!rec) {
      var parts = q.split(/[\s()（）]+/).filter(Boolean);
      for (var i = 0; i < parts.length && !rec; i++) rec = find(parts[i]);
    }
    if (rec) { libExInfoSheet(rec); return; }
    /* 动作库里没有同名动作：给一个内置动作指导，避免点了没反应 */
    var guide = {
      "收下巴（Chin Tuck）": "靠墙站立或坐直，眼睛平视；下巴水平向后收（像挤出双下巴），保持 3 秒后放松。12 次 × 3 组，动作要慢，不要低头。",
      "靠墙收下巴": "后脑勺、上背、臀部贴墙站立，下巴水平向后收，保持 5 秒。10 次 × 3 组，感受颈前深层发力。",
      "弹力带侧向行走": "弹力带套在膝盖上方或脚踝，微蹲保持膝盖对准脚尖，向一侧横向迈步 10–15 步再返回。15 步 × 3 组。",
      "鸟狗式": "四点跪姿，收紧核心；同时伸直对侧手臂和腿，保持躯干不晃 3 秒后还原。每侧 10 次 × 3 组。",
      "侧卧蚌式": "侧卧屈膝、双脚并拢，骨盆保持稳定，上方膝盖向上打开再缓慢合拢。每侧 15 次 × 3 组。",
      "弓步髋屈肌拉伸": "单膝跪地呈弓步，收紧臀部、骨盆微微后倾，身体重心前移感受后侧大腿根拉伸。每侧 30 秒 × 2 组。"
    };
    var txt = guide[raw] || ("这是体态改善建议动作：" + raw + "。请保持动作缓慢可控，配合呼吸，感受目标肌群发力；如出现疼痛请停止。");
    var h = '<div class="card"><div class="card-pad"><h3 style="margin:0 0 8px;font-size:18px">' + esc(raw) + '</h3>' +
      '<p style="margin:0;font-size:14px;line-height:1.75;color:var(--tx2)">' + esc(txt) + '</p></div></div>' +
      '<div class="note keep" style="margin-top:10px">该动作暂未收录在动作库 GIF 中，可到「计划 → 动作库」搜索相似动作查看演示。</div>';
    openSheet("动作指导", h, null, "关闭");
  }

  /* ---------- 事件 ---------- */
  document.addEventListener("click", function (e) {
    if (!isOpen()) return;
    var root = rootEl();
    if (!root.contains(e.target)) return;
    if (e.target.closest("[data-posture-close]")) { close(false); return; }
    if (e.target.closest("[data-posture-backselect]")) {
      if (window.AHPosture3D) { try { window.AHPosture3D.setActive(false); } catch (err) {} }
      P.view = "select"; render(); return;
    }
    var slotBtn = e.target.closest("[data-posture-slot]");
    if (slotBtn) { openSlotChooser(slotBtn.getAttribute("data-posture-slot")); return; }
    var modeBtn = e.target.closest("[data-posture-mode]");
    if (modeBtn) {
      var m = modeBtn.getAttribute("data-posture-mode");
      P.cloud = m === "cloud";
      if (P.cloud && !aiCfg().key) { aiCfgSheet(); return; }
      render(); return;
    }
    if (e.target.closest("[data-posture-cloudcfg]")) { aiCfgSheet(); return; }
    if (e.target.closest("[data-posture-analyze]")) { analyze(); return; }
    if (e.target.closest("[data-posture-retry]")) { analyze(); return; }
    if (e.target.closest("[data-posture-3dretry]")) { if (P._retry3d) P._retry3d(); return; }
    var vbtn = e.target.closest("[data-posture-view]");
    if (vbtn) {
      var v = vbtn.getAttribute("data-posture-view");
      var wrap = vbtn.parentNode;
      Array.prototype.forEach.call(wrap.children, function (b) { b.classList.toggle("on", b === vbtn || (v === "reset" && b === wrap.children[0])); });
      if (window.AHPosture3D) window.AHPosture3D.setView(v);
      return;
    }
    var exBtn = e.target.closest("[data-posture-ex]");
    if (exBtn) { openExerciseByName(exBtn.getAttribute("data-posture-ex")); return; }
  });

  return { open: open, close: close, _state: P };
})();

$("#restPlus").addEventListener("click", function () { Rest.add(30); });
$("#restSkip").addEventListener("click", function () { Rest.stop(); });
$("#lbClose").addEventListener("click", function () { $("#lightbox").hidden = true; });
$("#lightbox").addEventListener("click", function (e) { if (e.target.id === "lightbox") $("#lightbox").hidden = true; });
$("#sheetCancel").addEventListener("click", function () {
  if (sheetOnCancel) {
    var r = sheetOnCancel();
    if (r === "keep") return;
  }
  closeSheet();
});
$("#sheetMask").addEventListener("click", closeSheet);
$("#sheetDone").addEventListener("click", function () {
  /* onDone 返回 "keep" = 它自己又开了一层（比如存完动作回到那一天的列表）。
     这时不能关，否则刚打开的那层会被一起关掉。 */
  var r = sheetOnDone ? sheetOnDone() : null;
  if (r !== "keep") closeSheet();
});

/* v91（F8）：不再拦截两指捏合缩放 —— 低视力用户可以放大阅读。
   viewport 不再写 user-scalable=no / maximum-scale=1；html/body 的
   touch-action:manipulation 仍然允许双指缩放，只去掉双击缩放。
   页面自己的单指左右滑动（日历翻月、计划分段）在第二根手指落下时会主动取消，
   把双指手势让给系统缩放（见上面的 calSwipe / trainSwipe 处理）。 */

/* 键盘 / 辅助开关：带 role="button" 的非 button 元素（动作行、展开、组号等）
   用 Enter / 空格触发同样的点击。 */
document.addEventListener("keydown", function (e) {
  if (e.key !== "Enter" && e.key !== " ") return;
  var t = e.target;
  if (!t || !t.closest) return;
  var kb = t.closest('[role="button"]');
  if (!kb || kb.tagName === "BUTTON" || kb.tagName === "A") return;
  e.preventDefault();
  kb.click();
});

/* 只有内容区滚动；顶栏的「收起」状态也跟着内容区走。 */
var viewScroller = $("#view");
if (viewScroller) {
  viewScroller.addEventListener("scroll", function () {
    $("#hdr").classList.toggle("scrolled", viewScroller.scrollTop > 12);
    if (calPopEl) closeCalPicker(true);
    if (U.tab === "plan" && U.trainSeg === "lib") scheduleThumbScan(600);
  }, { passive: true });
}
window.addEventListener("resize", syncViewScroll, { passive: true });

/* 切到后台暂停动画/毛玻璃重绘，切回前台轻量恢复（原生壳会主动调用这两个函数） */
window.AHAppBackground = function () {
  document.documentElement.classList.add("app-bg");
};
window.AHAppForeground = function () {
  document.documentElement.classList.remove("app-bg");
  if (!$("#restBar").hidden) Rest.add(0);
  if (U.tab === "cal" && U.calSeg === "month") { try { calSyncHeight(false); } catch (e) {} }
  try {
    if (window.AHMusic && AHMusic.getState && AHMusic._state && AHMusic._state.open) AHMusic.getState();
  } catch (e) {}
};
document.addEventListener("visibilitychange", function () {
  if (document.hidden) window.AHAppBackground();
  else window.AHAppForeground();
});

/* 先用默认数据把画面画出来 —— 避免读存储时的白屏等待，
   数据到了再重绘一次。 */
D.plan = JSON.parse(JSON.stringify(DEFAULT_PLAN));
D.settings = Object.assign({}, DEFAULT_SETTINGS);
U.calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
READY = true;
var bootHash = (location.hash || "").replace(/^#\/?/, "");
if (bootHash && (TABS.some(function (t) { return t.id === bootHash; }) || bootHash === "music")) U.tab = bootHash;
render();

loadAll().then(function () {
  render();
  /* 恢复登录态；未登录时按需求先弹登录页（可关闭，关闭后照常本地使用） */
  U.authReady = false;
  if (window.Auth && Auth.enabled()) {
    Auth.boot().then(function () {
      U.authReady = true;
      if (U.tab) render();
      mePaintEntry();
      if (meOpen) meRender();
      if (!Auth.loggedIn() && window.AuthUI) {
        setTimeout(function () {
          if (!Auth.loggedIn() && !meOpen) AuthUI.open();
        }, 450);
      }
    });
  } else {
    U.authReady = true;
  }
  if (!Store.ok()) {
    setTimeout(function () { toast("存储受限：照片功能不可用，但记录仍会保存"); }, 900);
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }
}).catch(function (e) {
  console.warn("load failed", e);
  toast("数据读取失败，已用默认计划");
});

})();
