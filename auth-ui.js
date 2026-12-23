/* ============================================================
   登录 + 首次建档（7 屏）
   ------------------------------------------------------------
   依赖 auth.js。只在 window.AH_AUTH_BASE 有值时才启用。
   对外只暴露 AuthUI.open() / AuthUI.close() / AuthUI.accountRows()，
   签名与旧版一致；auth.js、app.js 不动。

   流程：login → name → sex → height → weight → birth → done
   单容器 + 状态机，横向推入 180ms；页面只在第一次打开时建一次。
   ============================================================ */
var AuthUI = (function () {
  "use strict";

  var ORDER = ["login", "name", "sex", "height", "weight", "birth", "done"];
  var STEP = { login: -1, name: 0, sex: 1, height: 2, weight: 3, birth: 4, done: 5 };

  var st = {
    root: null,
    built: false,
    pages: {},
    cur: "login",
    wheels: [],
    phone: "",
    capToken: "",
    capInput: "",
    cd: 0,
    cdT: null,
    capT: null,
    busy: false,
    name: "",
    sex: "",
    height: 175,
    weight: 68.5,
    birth: null,          /* {y,m,d} */
    bYear: null, bMonth: null, bDay: null
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function daysIn(y, m) { return new Date(y, m, 0).getDate(); }
  function today() { var d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; }

  function defaultBirth() {
    var t = today();
    var y = Math.min(1998, t.y), m = 3, d = 12;
    if (y === t.y && m > t.m) m = t.m;
    if (y === t.y && m === t.m && d > t.d) d = t.d;
    return { y: y, m: m, d: d };
  }

  function ageFrom(y, m, d) {
    var t = today();
    var a = t.y - y;
    if (t.m < m || (t.m === m && t.d < d)) a--;
    return a;
  }

  function lsGet(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  /* ---------------- 图形验证码绘制 ----------------
     字符来自服务端 SVG（token 与字符绑定），这里只负责按新的
     视觉规格重画：96×36、currentColor、抖动 + 干扰线 + 噪点。
     不能自己随机 4 个字符 —— 那样服务端校验必然失败。 */
  function captchaSVG(code) {
    var chars = String(code || "").slice(0, 4).split("");
    var W = 96, H = 36;
    var rnd = function (min, max) { return Math.random() * (max - min) + min; };
    var s = '<svg viewBox="0 0 ' + W + " " + H + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">';
    for (var n = 0; n < 3; n++) {
      var x1 = rnd(0, 14), y1 = rnd(0, H), cx = rnd(28, 62), cy = rnd(0, H), x2 = rnd(70, 92), y2 = rnd(0, H);
      s += '<path d="M' + x1.toFixed(1) + " " + y1.toFixed(1) + " Q " + cx.toFixed(1) + " " + cy.toFixed(1) +
        " " + x2.toFixed(1) + " " + y2.toFixed(1) + '" fill="none" stroke="currentColor" stroke-width="1" stroke-opacity=".2"/>';
    }
    for (var i = 0; i < chars.length; i++) {
      var x = 16 + i * 24;
      var y = 25 + rnd(-1.5, 1.5);
      var rot = rnd(-9, 9);
      var size = rnd(18.5, 20.5);
      s += '<text x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" fill="currentColor" font-size="' + size.toFixed(1) +
        '" font-weight="700" font-family="ui-monospace,Menlo,Consolas,monospace" text-anchor="middle" transform="rotate(' +
        rot.toFixed(1) + " " + x + " " + y.toFixed(1) + ')">' + esc(chars[i]) + "</text>";
    }
    for (var k = 0; k < 12; k++) {
      s += '<circle cx="' + rnd(2, W - 2).toFixed(1) + '" cy="' + rnd(2, H - 2).toFixed(1) +
        '" r=".65" fill="currentColor" fill-opacity=".22"/>';
    }
    return s + "</svg>";
  }

  /* 从服务端 SVG 里把字符取出来（每个 <text> 一个字符） */
  function captchaChars(svg) {
    try {
      var doc = new DOMParser().parseFromString(String(svg), "image/svg+xml");
      var out = "";
      Array.prototype.forEach.call(doc.querySelectorAll("text"), function (t) {
        out += (t.textContent || "").trim();
      });
      return out.slice(0, 4);
    } catch (e) {
      return "";
    }
  }

  /* ---------------- 轻提示（流程内用全局 toast，层级 300 高于本层 260） ---------------- */
  function say(msg, ok) {
    var el = $("onbMsg");
    if (!el) return;
    el.textContent = msg || "";
    el.className = "onb-msg" + (ok ? " ok" : "");
  }

  /* ---------------- 构建 DOM（只做一次） ---------------- */
  function build() {
    var root = document.createElement("div");
    root.id = "authWrap";
    root.className = "onb-wrap";
    root.hidden = true;
    root.innerHTML = pagesHTML();
    document.body.appendChild(root);
    st.root = root;

    Array.prototype.forEach.call(root.querySelectorAll(".onb-page"), function (p) {
      st.pages[p.getAttribute("data-page")] = p;
    });

    bindLogin();
    bindBasics();
    bindWheels();
    st.built = true;
  }

  function barsHTML() {
    return '<div class="onb-bars">' +
      '<i></i><i></i><i></i><i></i><i></i>' +
      "</div>";
  }

  function topHTML(step, back) {
    return '<header class="onb-top">' +
      (back ? '<button class="onb-back" data-back="' + back + '" aria-label="返回上一步">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>'
        : "") +
      barsHTML() +
      '<span class="onb-stepno">' + step + "</span></header>";
  }

  function pagesHTML() {
    return "" +
      /* ---------- 00 登录 ---------- */
      '<section class="onb-page on" data-page="login">' +
        '<div class="onb-inner">' +
          '<div class="onb-hero">' +
            '<svg class="onb-hero-mark" viewBox="0 0 451 464" aria-hidden="true"><use href="#ahMark"></use></svg>' +
            '<button class="onb-close" id="onbClose" type="button" aria-label="关闭登录">✕</button>' +
            '<div class="onb-brand"><span class="onb-logo"><svg viewBox="0 0 451 464" aria-hidden="true"><use href="#ahMark"></use></svg></span>' +
              '<span class="onb-wm">AH FITNESS</span></div>' +
            '<h1 class="onb-hero-h1">练得<em>清楚</em>，<br>才练得下去。</h1>' +
            '<div class="onb-hero-foot"><i></i><span>记录 · 身体 · 计划</span></div>' +
          "</div>" +
          '<form class="onb-form" id="onbLoginForm" novalidate>' +
            '<div class="onb-fld"><label for="onbPhone">手机号</label>' +
              '<div class="onb-inp"><input id="onbPhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="11 位手机号"></div></div>' +
            '<div class="onb-fld"><label for="onbCap">图形验证码</label>' +
              '<div class="onb-inp onb-cap"><input id="onbCap" type="text" inputmode="text" autocomplete="off" maxlength="4" placeholder="4 位字符">' +
              '<button class="onb-cap-img" id="onbCapImg" type="button" aria-label="换一张图形验证码"></button></div></div>' +
            '<div class="onb-fld"><label for="onbCode">短信验证码</label>' +
              '<div class="onb-inp onb-code"><input id="onbCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 位数字">' +
              '<span class="onb-divider"></span><button class="onb-send" id="onbSend" type="button" disabled>获取验证码</button></div></div>' +
            '<div class="onb-msg" id="onbMsg" role="status" aria-live="polite"></div>' +
            '<button class="onb-primary" id="onbLogin" type="submit" disabled>登录</button>' +
            '<p class="onb-terms">未注册的手机号将自动创建账号<br>登录即表示同意《用户协议》与《隐私政策》</p>' +
          "</form>" +
        "</div>" +
      "</section>" +

      /* ---------- 01 名字 ---------- */
      '<section class="onb-page" data-page="name">' +
        '<div class="onb-inner">' +
          topHTML("01/05", "login") +
          '<div class="onb-qhead"><h2>怎么称呼你？</h2><p>会出现在首页的问候里，之后随时能改。</p></div>' +
          '<div class="onb-name-block">' +
            '<input class="onb-name" id="onbName" maxlength="12" placeholder="你的名字" autocomplete="nickname" aria-label="你的名字">' +
            '<div class="onb-name-meta"><span>NAME</span><span id="onbNameCount">0 / 12</span></div>' +
          "</div>" +
          '<div class="onb-preview">' +
            '<svg class="onb-pv-mark" viewBox="0 0 451 464" aria-hidden="true"><use href="#ahMark"></use></svg>' +
            '<div class="onb-pv-top"><span class="onb-pv-g">首页问候 · PREVIEW</span><span class="onb-pv-date" id="onbPvDate"></span></div>' +
            '<div class="onb-pv-n"><span id="onbPvGreet">早上好</span>，<span class="onb-pv-nm" id="onbPvName">你</span></div>' +
          "</div>" +
          '<div class="onb-cta"><button class="onb-primary" id="onbToSex" disabled>继续</button></div>' +
        "</div>" +
      "</section>" +

      /* ---------- 02 性别 ---------- */
      '<section class="onb-page" data-page="sex">' +
        '<div class="onb-inner">' +
          topHTML("02/05", "name") +
          '<div class="onb-qhead"><h2>你的性别</h2><p>只用于估算基础代谢，不会展示给其他人。</p></div>' +
          '<div class="onb-sex-grid" id="onbSexGrid">' +
            '<button class="onb-sex" data-sex="male" type="button" aria-pressed="false">' +
              '<span class="onb-tick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
              '<span class="onb-sex-txt"><span class="onb-en">MALE</span><span class="onb-big">男</span><span class="onb-desc">按男性公式估算</span></span></button>' +
            '<button class="onb-sex" data-sex="female" type="button" aria-pressed="false">' +
              '<span class="onb-tick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
              '<span class="onb-sex-txt"><span class="onb-en">FEMALE</span><span class="onb-big">女</span><span class="onb-desc">按女性公式估算</span></span></button>' +
          "</div>" +
          '<div class="onb-note">热量目标会按 <b>Mifflin-St Jeor</b> 计算，之后可在「设置」里修改。</div>' +
          '<div class="onb-cta"><button class="onb-primary" id="onbToHeight" disabled>继续</button></div>' +
        "</div>" +
      "</section>" +

      /* ---------- 03 身高 ---------- */
      '<section class="onb-page" data-page="height">' +
        '<div class="onb-inner">' +
          topHTML("03/05", "sex") +
          '<div class="onb-qhead"><h2>身高</h2></div>' +
          '<button class="onb-readout" id="onbHReadout" type="button" aria-label="身高，点击可直接输入">' +
            '<span class="val">175</span><span class="unit">CM</span></button>' +
          '<div class="onb-wheel-head"><span>120 — 220</span><span>SCROLL</span></div>' +
          '<div class="onb-wheelbox"><div class="onb-band"></div><div class="onb-wheel" id="onbHWheel" tabindex="0" role="listbox" aria-label="身高，厘米"></div></div>' +
          '<div class="onb-cta"><button class="onb-primary" id="onbToWeight">继续</button></div>' +
        "</div>" +
      "</section>" +

      /* ---------- 04 体重 ---------- */
      '<section class="onb-page" data-page="weight">' +
        '<div class="onb-inner">' +
          topHTML("04/05", "height") +
          '<div class="onb-qhead"><h2>体重</h2><p>先用一个大概的数，之后可在「身体」页每天记录。</p></div>' +
          '<button class="onb-readout" id="onbWReadout" type="button" aria-label="体重，点击可直接输入">' +
            '<span class="val">68.5</span><span class="unit">KG</span></button>' +
          '<div class="onb-wheel-head"><span>30.0 — 200.0</span><span>0.1 KG</span></div>' +
          '<div class="onb-wheelbox"><div class="onb-band"></div><div class="onb-wheel" id="onbWWheel" tabindex="0" role="listbox" aria-label="体重，千克"></div></div>' +
          '<p class="onb-wheel-tip">空腹、起床后称，数字更稳定</p>' +
          '<div class="onb-cta"><button class="onb-primary" id="onbToBirth">继续</button></div>' +
        "</div>" +
      "</section>" +

      /* ---------- 05 生日 ---------- */
      '<section class="onb-page" data-page="birth">' +
        '<div class="onb-inner">' +
          topHTML("05/05", "weight") +
          '<div class="onb-qhead"><h2>出生日期</h2>' +
            '<span class="onb-chip"><i></i><span id="onbAge">28 岁</span></span></div>' +
          '<div class="onb-colhead"><span>YEAR</span><span>MONTH</span><span>DAY</span></div>' +
          '<div class="onb-wheelbox"><div class="onb-band"></div><div class="onb-wcols">' +
            '<div class="onb-wcol"><div class="onb-wheel" id="onbYWheel" tabindex="0" role="listbox" aria-label="出生年份"></div></div>' +
            '<div class="onb-wcol"><div class="onb-wheel" id="onbMWheel" tabindex="0" role="listbox" aria-label="出生月份"></div></div>' +
            '<div class="onb-wcol"><div class="onb-wheel" id="onbDWheel" tabindex="0" role="listbox" aria-label="出生日"></div></div>' +
          "</div></div>" +
          '<div class="onb-cta"><button class="onb-primary" id="onbToDone">完成建档</button></div>' +
        "</div>" +
      "</section>" +

      /* ---------- 06 完成 ---------- */
      '<section class="onb-page" data-page="done">' +
        '<div class="onb-inner">' +
          '<div class="onb-done-hero">' +
            '<svg class="onb-hero-mark" viewBox="0 0 451 464" aria-hidden="true"><use href="#ahMark"></use></svg>' +
            '<div class="onb-badge">已建档</div>' +
            '<div class="onb-k">PROFILE READY</div>' +
            '<h2><span id="onbDoneName">你</span>，<br>可以开始了。</h2>' +
            '<div class="onb-meta"><span id="onbDoneMeta">男 · 28 岁</span><span class="dot"></span><span>档案已保存</span></div>' +
          "</div>" +
          '<div class="onb-summary">' +
            '<div class="onb-srow"><span class="sk">身高</span><span class="sv" id="onbSH">175 cm</span></div>' +
            '<div class="onb-srow"><span class="sk">体重</span><span class="sv" id="onbSW">68.5 kg</span></div>' +
            '<div class="onb-srow"><span class="sk">出生日期</span><span class="sv" id="onbSB">1998.03.12</span></div>' +
            '<div class="onb-srow"><span class="sk">账号</span><span class="sv" id="onbSP">138****8888</span></div>' +
          "</div>" +
          '<div class="onb-tdee"><div><span class="lab">每日总消耗 · 估算</span>' +
            '<div class="big"><b id="onbSTdee">2,410</b><em>kcal</em></div></div>' +
            '<div class="side">轻量活动<br>Mifflin-St Jeor</div></div>' +
          '<p class="onb-done-note">这些数据已经写入你的档案，「目标」与「饮食」页会直接复用。<br>身高体重可在「身体」页更新，其余信息在「设置」里改。</p>' +
          '<div class="onb-cta"><button class="onb-primary" id="onbStart">开始第一练</button></div>' +
        "</div>" +
      "</section>";
  }

  /* ---------------- 路由 ---------------- */
  function paintChrome() {
    var idx = STEP[st.cur];
    Array.prototype.forEach.call(st.root.querySelectorAll(".onb-page .onb-bars"), function (bars) {
      Array.prototype.forEach.call(bars.children, function (b, i) {
        b.className = i < idx ? "done" : (i === idx ? "now" : "");
      });
    });
  }

  function go(name, dir) {
    if (!st.pages[name] || name === st.cur) return;
    var cur = st.pages[st.cur];
    var next = st.pages[name];
    var d = dir || (ORDER.indexOf(name) > ORDER.indexOf(st.cur) ? 1 : -1);

    next.scrollTop = 0;
    next.style.transition = "none";
    next.style.transform = "translateX(" + (d * 34) + "px)";
    next.style.opacity = "0";
    next.style.pointerEvents = "none";
    void next.offsetHeight;
    next.style.transition = "";
    next.style.transform = "translateX(0)";
    next.style.opacity = "1";
    next.style.pointerEvents = "auto";

    cur.style.transform = "translateX(" + (-d * 26) + "px)";
    cur.style.opacity = "0";
    cur.style.pointerEvents = "none";
    cur.classList.remove("on");
    next.classList.add("on");
    st.cur = name;
    if (name === "height") st.height = clampNum(st.height, 120, 220, true);
    if (name === "weight") st.weight = Math.round(clampNum(st.weight, 30, 200, false) * 10) / 10;
    paintChrome();
  }

  /* ---------------- 滚轮 ---------------- */
  function readRow() {
    if (!st.root) return 56;
    var v = parseFloat(getComputedStyle(st.root).getPropertyValue("--row"));
    return v > 0 ? v : 56;
  }

  function makeWheel(el, values, fmt, index, onPick) {
    var row = readRow();
    var idx = Math.max(0, Math.min(values.length - 1, index || 0));
    var vals = values;
    var formatter = fmt;
    var cb = onPick;
    var lastTimer = null;

    function paint() {
      var html = "";
      for (var i = 0; i < vals.length; i++) {
        html += '<div class="onb-witem' + (i === idx ? " on" : "") + '" role="option" aria-selected="' +
          (i === idx) + '" data-i="' + i + '">' + formatter(vals[i]) + "</div>";
      }
      el.innerHTML = html;
    }
    function mark() {
      var prev = el.querySelector(".onb-witem.on");
      if (prev) { prev.classList.remove("on"); prev.setAttribute("aria-selected", "false"); }
      var cur = el.children[idx];
      if (cur) { cur.classList.add("on"); cur.setAttribute("aria-selected", "true"); }
    }
    function jump(i, smooth) {
      idx = Math.max(0, Math.min(vals.length - 1, i));
      mark();
      el.scrollTo({ top: idx * row, behavior: smooth ? "smooth" : "auto" });
    }
    function sync() {
      /* 行高正在随屏幕切换时，scrollTop 会被重排改写，这时的滚动事件不可信 */
      if (Math.abs(readRow() - row) > 0.5) return;
      var i = Math.round(el.scrollTop / row);
      var c = Math.max(0, Math.min(vals.length - 1, i));
      if (c !== idx) {
        idx = c;
        mark();
        if (cb) cb(vals[idx], idx);
      }
    }
    el.addEventListener("scroll", function () {
      clearTimeout(lastTimer);
      lastTimer = setTimeout(function () { requestAnimationFrame(sync); }, 60);
    }, { passive: true });

    el.addEventListener("click", function (e) {
      var it = e.target.closest(".onb-witem");
      if (!it) return;
      jump(parseInt(it.getAttribute("data-i"), 10), true);
      /* 点选已经改了 idx，滚动同步不会再触发回调，这里手动通知一次 */
      if (cb) cb(vals[idx], idx);
    });
    el.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); jump(idx + 1, true); }
      else if (e.key === "ArrowUp") { e.preventDefault(); jump(idx - 1, true); }
      else if (e.key === "Home") { e.preventDefault(); jump(0, true); }
      else if (e.key === "End") { e.preventDefault(); jump(vals.length - 1, true); }
    });

    paint();
    el.scrollTop = idx * row;
    var w = {
      el: el,
      jump: jump,
      setValues: function (next, keep, f) {
        vals = next;
        if (f) formatter = f;
        paint();
        jump(Math.max(0, Math.min(vals.length - 1, typeof keep === "number" ? keep : idx)), false);
      },
      relayout: function () { row = readRow(); el.scrollTop = idx * row; },
      get index() { return idx; },
      get value() { return vals[idx]; }
    };
    st.wheels.push(w);
    return w;
  }

  function clampNum(v, lo, hi, int) {
    var n = parseFloat(v);
    if (isNaN(n)) return v;
    n = Math.max(lo, Math.min(hi, n));
    return int ? Math.round(n) : n;
  }

  /* ---------------- 登录 ---------------- */
  function bindLogin() {
    var phone = $("onbPhone"), cap = $("onbCap"), code = $("onbCode");
    var msg = $("onbMsg"), loginBtn = $("onbLogin"), sendBtn = $("onbSend");
    var capImg = $("onbCapImg"), form = $("onbLoginForm");

    function digits() { return phone.value.replace(/\D/g, ""); }
    function validPhone() { return /^1[3-9]\d{9}$/.test(digits()); }
    function fmtPhone(d) {
      if (d.length <= 3) return d;
      if (d.length <= 7) return d.slice(0, 3) + " " + d.slice(3);
      return d.slice(0, 3) + " " + d.slice(3, 7) + " " + d.slice(7);
    }
    function paint() {
      loginBtn.disabled = !(validPhone() && /^\d{6}$/.test(code.value));
      if (st.cd <= 0) sendBtn.disabled = !(validPhone() && cap.value.trim().length >= 4);
    }

    function paintCd() {
      if (st.cd > 0) {
        sendBtn.disabled = true;
        sendBtn.textContent = Math.floor(st.cd / 60) + ":" + pad2(st.cd % 60);
      } else {
        sendBtn.textContent = "获取验证码";
        paint();
      }
    }
    function startCd(sec) {
      st.cd = sec || 60;
      clearInterval(st.cdT);
      paintCd();
      st.cdT = setInterval(function () {
        st.cd--;
        if (st.cd <= 0) { clearInterval(st.cdT); st.cdT = null; st.cd = 0; }
        paintCd();
      }, 1000);
    }
    function stopCd() {
      if (st.cdT) clearInterval(st.cdT);
      st.cdT = null; st.cd = 0;
    }

    function loadCaptcha(force) {
      var p = digits();
      if (!/^1[3-9]\d{9}$/.test(p)) return;
      if (!force && st.capToken) return;
      Auth.captcha(p).then(function (d) {
        st.capToken = d.token;
        var code = captchaChars(d.svg);
        capImg.innerHTML = code.length === 4 ? captchaSVG(code) : d.svg;
        /* 只有用户主动换图才清空输入；自动加载别把已经打好的字抹掉 */
        if (force) {
          cap.value = "";
          st.capInput = "";
          cap.focus();
        }
        paint();
      }).catch(function (e) {
        capImg.innerHTML = '<span class="onb-cap-load">点这里重试</span>';
        say(e.message);
      });
    }

    phone.addEventListener("input", function () {
      var d = digits().slice(0, 11);
      phone.value = fmtPhone(d);
      say("");
      st.capToken = "";
      clearTimeout(st.capT);
      if (/^1[3-9]\d{9}$/.test(d)) {
        st.capT = setTimeout(function () { loadCaptcha(true); }, 420);
      } else {
        capImg.innerHTML = "";
      }
      paint();
    });
    phone.addEventListener("blur", function () {
      if (digits() && !validPhone()) say("手机号格式不对，请检查一下");
    });

    cap.addEventListener("input", function () {
      cap.value = cap.value.replace(/[^0-9a-zA-Z]/g, "").toUpperCase().slice(0, 4);
      say("");
      paint();
    });
    cap.addEventListener("blur", function () {
      if (cap.value.trim().length === 4 && !st.capToken) loadCaptcha(true);
    });
    capImg.addEventListener("click", function () { loadCaptcha(true); });

    code.addEventListener("input", function () {
      code.value = code.value.replace(/\D/g, "").slice(0, 6);
      paint();
    });

    sendBtn.addEventListener("click", function () {
      if (st.busy) return;
      var p = digits();
      if (!/^1[3-9]\d{9}$/.test(p)) { say("先填一个 11 位手机号"); phone.focus(); return; }
      if (!st.capToken) { say("图形码还没加载出来，点一下右边的图"); loadCaptcha(true); return; }
      if (cap.value.trim().length < 4) { say("填一下图形验证码"); cap.focus(); return; }

      st.busy = true;
      sendBtn.disabled = true;
      Auth.sendSms(p, st.capToken, cap.value.trim()).then(function (d) {
        st.busy = false;
        startCd((d && d.resendAfter) || 60);
        say("验证码已发送，5 分钟内有效", true);
        code.focus();
        paint();
      }).catch(function (e) {
        st.busy = false;
        var text = e.retryAfter ? (e.message + "（" + e.retryAfter + " 秒后可重发）") : e.message;
        if (/图形验证码/.test(e.message)) { cap.value = ""; st.capToken = ""; loadCaptcha(true); }
        say(text);
        paint();
      });
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (st.busy || loginBtn.disabled) {
        if (!validPhone()) say("手机号还没填完整");
        else say("填一下短信验证码");
        return;
      }
      st.busy = true;
      loginBtn.disabled = true;
      loginBtn.textContent = "登录中…";
      Auth.verify(digits(), code.value).then(function () {
        st.busy = false;
        loginBtn.textContent = "登录";
        st.phone = digits();
        try { window.dispatchEvent(new Event("ah-auth-changed")); } catch (e) {}
        go("name", 1);
        setTimeout(function () { var el = $("onbName"); if (el) el.focus(); }, 220);
      }).catch(function (err) {
        st.busy = false;
        loginBtn.textContent = "登录";
        paint();
        say(err.message);
      });
    });

    /* 对外暴露给 open() 重置 */
    st._login = { phone: phone, cap: cap, code: code, capImg: capImg, login: loginBtn, send: sendBtn, paint: paint, stopCd: stopCd, loadCaptcha: loadCaptcha };
  }

  /* ---------------- 名字 / 性别 / 跳转 / 完成 ---------------- */
  function bindBasics() {
    var nameEl = $("onbName"), toSex = $("onbToSex");

    function greeting() {
      var h = new Date().getHours();
      if (h < 11) return "早上好";
      if (h < 14) return "中午好";
      if (h < 18) return "下午好";
      return "晚上好";
    }
    function paintName() {
      var v = nameEl.value;
      var now = new Date();
      st.name = v;
      $("onbPvDate").textContent = (now.getMonth() + 1) + "月" + now.getDate() + "日";
      $("onbNameCount").textContent = v.length + " / 12";
      $("onbPvName").textContent = v || "你";
      $("onbPvGreet").textContent = greeting();
      toSex.disabled = v.trim().length === 0;
    }
    nameEl.addEventListener("input", paintName);
    nameEl.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        nameEl.blur();
        if (st.name.trim()) go("sex", 1);
      }
    });
    toSex.addEventListener("click", function () { if (st.name.trim()) go("sex", 1); });

    $("onbSexGrid").addEventListener("click", function (e) {
      var card = e.target.closest(".onb-sex");
      if (!card) return;
      st.sex = card.getAttribute("data-sex");
      Array.prototype.forEach.call(document.querySelectorAll("#onbSexGrid .onb-sex"), function (c) {
        var on = c === card;
        c.classList.toggle("on", on);
        c.setAttribute("aria-pressed", on ? "true" : "false");
      });
      $("onbToHeight").disabled = false;
    });
    $("onbToHeight").addEventListener("click", function () { if (st.sex) go("height", 1); });

    st.root.addEventListener("click", function (e) {
      var b = e.target.closest("[data-back]");
      if (!b) return;
      var backTo = b.getAttribute("data-back");
      /* 编辑档案时没有登录页可回，直接退出 */
      if (st.profileMode && backTo === "login") { close(); return; }
      go(backTo, -1);
    });

    /* 登录页必须留一个出口：设置里点进来，不能被困在全屏流程里 */
    $("onbClose").addEventListener("click", function () { close(); });

    $("onbToWeight").addEventListener("click", function () { go("weight", 1); });
    $("onbToBirth").addEventListener("click", function () { go("birth", 1); });
    $("onbToDone").addEventListener("click", function () { buildDone(); go("done", 1); });

    $("onbStart").addEventListener("click", function () {
      var profile = {
        name: st.name.trim(),
        sex: st.sex,
        height: st.height,
        weight: st.weight,
        birth: st.birth ? (st.birth.y + "-" + pad2(st.birth.m) + "-" + pad2(st.birth.d)) : ""
      };
      lsSet("ah_profile", JSON.stringify(profile));
      try { window.dispatchEvent(new Event("ah-profile-saved")); } catch (e) {}
      close();
      if (typeof toast === "function") toast("档案已保存 · 开始第一练");
    });

    st._name = { el: nameEl, paint: paintName };
  }

  /* ---------------- 身高 / 体重 ---------------- */
  function bindWheels() {
    var hValues = [];
    for (var hv = 120; hv <= 220; hv++) hValues.push(hv);
    st._hWheel = makeWheel($("onbHWheel"), hValues, function (v) { return v; }, st.height - 120, function (v) {
      st.height = v;
      paintHeight();
    });

    var wValues = [];
    for (var wi = 300; wi <= 2000; wi++) wValues.push(wi / 10);
    st._wWheel = makeWheel($("onbWWheel"), wValues, function (v) { return v.toFixed(1); },
      Math.round((st.weight - 30) * 10), function (v) {
        st.weight = v;
        paintWeight();
      });

    function paintHeight() {
      var r = $("onbHReadout");
      if (r && !r.querySelector("input")) r.innerHTML = '<span class="val">' + st.height + '</span><span class="unit">CM</span>';
    }
    function paintWeight() {
      var r = $("onbWReadout");
      if (r && !r.querySelector("input")) r.innerHTML = '<span class="val">' + st.weight.toFixed(1) + '</span><span class="unit">KG</span>';
    }
    st._paintH = paintHeight;
    st._paintW = paintWeight;
    paintHeight();
    paintWeight();

    bindReadout($("onbHReadout"), function () { return st.height; }, 120, 220, true, function (v) {
      st.height = v;
      st._hWheel.jump(v - 120, false);
      paintHeight();
    }, "cm");
    bindReadout($("onbWReadout"), function () { return st.weight; }, 30, 200, false, function (v) {
      st.weight = Math.round(v * 10) / 10;
      st._wWheel.jump(Math.round((st.weight - 30) * 10), false);
      paintWeight();
    }, "kg");

    var resizeT = null;
    window.addEventListener("resize", function () {
      if (resizeT) clearTimeout(resizeT);
      resizeT = setTimeout(function () {
        var row = readRow();
        if (st._lastRow && Math.abs(row - st._lastRow) < 0.5) return;
        st._lastRow = row;
        st.wheels.forEach(function (w) { w.relayout(); });
      }, 140);
    });

    /* 出生日期三列 */
    var t = today();
    var birth = defaultBirth();
    st.birth = birth;

    var years = [];
    for (var y = t.y - 90; y <= t.y; y++) years.push(y);
    st._yWheel = makeWheel($("onbYWheel"), years, function (v) { return v; }, birth.y - (t.y - 90), function (v) {
      st.birth.y = v;
      clampBirth("y");
    });
    st._mWheel = makeWheel($("onbMWheel"), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], pad2, birth.m - 1, function (v) {
      st.birth.m = v;
      clampBirth("m");
    });
    var dVals = [];
    for (var dd = 1; dd <= daysIn(birth.y, birth.m); dd++) dVals.push(dd);
    st._dWheel = makeWheel($("onbDWheel"), dVals, pad2, birth.d - 1, function (v) {
      st.birth.d = v;
      paintAge();
    });
    paintAge();
  }

  function clampBirth(from) {
    var t = today();
    var b = st.birth;
    if (b.y > t.y) b.y = t.y;
    if (b.y === t.y && b.m > t.m) {
      b.m = t.m;
      st._mWheel.jump(b.m - 1, false);
    }
    var maxD = daysIn(b.y, b.m);
    if (b.y === t.y && b.m === t.m && b.d > t.d) b.d = t.d;
    if (b.d > maxD) b.d = maxD;

    var dVals = [];
    for (var i = 1; i <= maxD; i++) dVals.push(i);
    if (st._dWheel.el.children.length !== maxD) {
      st._dWheel.setValues(dVals, b.d - 1, pad2);
    } else if (st._dWheel.index !== b.d - 1) {
      st._dWheel.jump(b.d - 1, false);
    }
    paintAge();
  }

  function paintAge() {
    var el = $("onbAge");
    if (!el || !st.birth) return;
    el.textContent = ageFrom(st.birth.y, st.birth.m, st.birth.d) + " 岁";
  }

  function bindReadout(el, getter, lo, hi, int, onDone, unit) {
    el.addEventListener("click", function () {
      if (el.querySelector("input")) return;
      var cur = getter();
      var val = int ? String(Math.round(cur)) : cur.toFixed(1);
      el.innerHTML = '<input class="val-in" type="number" inputmode="' + (int ? "numeric" : "decimal") +
        '" min="' + lo + '" max="' + hi + '" step="' + (int ? 1 : 0.1) + '" value="' + val + '"><span class="unit">' +
        (unit === "cm" ? "CM" : "KG") + "</span>";
      var inp = el.querySelector("input");
      inp.focus();
      inp.select();
      var done = false;
      function commit() {
        if (done) return;
        done = true;
        var raw = parseFloat(inp.value);
        var v = isNaN(raw) ? cur : (int ? Math.round(Math.max(lo, Math.min(hi, raw))) : Math.round(Math.max(lo, Math.min(hi, raw)) * 10) / 10);
        if (isNaN(raw)) {
          if (typeof toast === "function") toast("请输入数字");
        } else if (Math.abs(raw - v) > 0.001) {
          if (typeof toast === "function") toast((unit === "cm" ? "身高范围 120–220 cm" : "体重范围 30.0–200.0 kg"));
        }
        onDone(v);
        if (int) el.innerHTML = '<span class="val">' + v + '</span><span class="unit">CM</span>';
        else el.innerHTML = '<span class="val">' + v.toFixed(1) + '</span><span class="unit">KG</span>';
      }
      inp.addEventListener("blur", commit);
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); inp.blur(); }
        if (e.key === "Escape") { done = true; onDone(cur); if (int) el.innerHTML = '<span class="val">' + cur + '</span><span class="unit">CM</span>'; else el.innerHTML = '<span class="val">' + cur.toFixed(1) + '</span><span class="unit">KG</span>'; }
      });
    });
  }

  /* ---------------- 完成页 ---------------- */
  function buildDone() {
    var t = st.birth;
    var age = t ? ageFrom(t.y, t.m, t.d) : 0;
    var sexTxt = st.sex === "female" ? "女" : (st.sex === "male" ? "男" : "未填写");
    $("onbDoneName").textContent = st.name.trim() || "你";
    $("onbDoneMeta").textContent = sexTxt + " · " + age + " 岁";
    $("onbSH").textContent = st.height + " cm";
    $("onbSW").textContent = st.weight.toFixed(1) + " kg";
    $("onbSB").textContent = t ? (t.y + "." + pad2(t.m) + "." + pad2(t.d)) : "—";
    var p = st.phone;
    $("onbSP").textContent = p && p.length === 11 ? p.slice(0, 3) + "****" + p.slice(7) : "未登录";

    var bmr = 10 * st.weight + 6.25 * st.height - 5 * age + (st.sex === "female" ? -161 : 5);
    var tdee = Math.round(bmr * 1.375);
    $("onbSTdee").textContent = tdee.toLocaleString("en-US");
  }

  /* ---------------- 打开 / 关闭 ---------------- */
  function resetFlow() {
    st.name = "";
    st.sex = "";
    st.capToken = "";
    st.busy = false;
    st.height = 175;
    st.weight = 68.5;
    var b = defaultBirth();
    st.birth = b;

    st._name.el.value = "";
    st._name.paint();
    Array.prototype.forEach.call(document.querySelectorAll("#onbSexGrid .onb-sex"), function (c) {
      c.classList.remove("on");
      c.setAttribute("aria-pressed", "false");
    });
    $("onbToHeight").disabled = true;

    st._hWheel.jump(175 - 120, false);
    st._wWheel.jump(Math.round((68.5 - 30) * 10), false);
    st._yWheel.jump(b.y - (today().y - 90), false);
    st._mWheel.jump(b.m - 1, false);
    var dVals = [];
    for (var i = 1; i <= daysIn(b.y, b.m); i++) dVals.push(i);
    st._dWheel.setValues(dVals, b.d - 1, pad2);
    paintAge();
    st._paintH();
    st._paintW();
  }

  /* 资料不全 / 编辑档案：已登录时直接从「名字」开始，不要求重新收码 */
  function prefillProfile() {
    var p = null;
    try { p = JSON.parse(lsGet("ah_profile") || "null"); } catch (e) { p = null; }
    if (!p) return;

    if (p.name) {
      st.name = String(p.name);
      st._name.el.value = st.name;
      st._name.paint();
    }
    if (p.sex === "male" || p.sex === "female") {
      st.sex = p.sex;
      Array.prototype.forEach.call(document.querySelectorAll("#onbSexGrid .onb-sex"), function (c) {
        var on = c.getAttribute("data-sex") === p.sex;
        c.classList.toggle("on", on);
        c.setAttribute("aria-pressed", on ? "true" : "false");
      });
      $("onbToHeight").disabled = false;
    }
    var h = parseInt(p.height, 10);
    if (h >= 120 && h <= 220) {
      st.height = h;
      st._hWheel.jump(h - 120, false);
      st._paintH();
    }
    var w = parseFloat(p.weight);
    if (w >= 30 && w <= 200) {
      st.weight = Math.round(w * 10) / 10;
      st._wWheel.jump(Math.round((st.weight - 30) * 10), false);
      st._paintW();
    }
    if (p.birth) {
      var a = String(p.birth).split("-");
      var y = +a[0], m = +a[1], d = +a[2];
      var t = today();
      if (y >= t.y - 90 && y <= t.y && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        if (y === t.y && m > t.m) { m = t.m; d = 1; }
        var maxD = daysIn(y, m);
        if (d > maxD) d = maxD;
        if (y === t.y && m === t.m && d > t.d) d = t.d;
        st.birth = { y: y, m: m, d: d };
        st._yWheel.jump(y - (t.y - 90), false);
        st._mWheel.jump(m - 1, false);
        var dv = [];
        for (var i = 1; i <= daysIn(y, m); i++) dv.push(i);
        st._dWheel.setValues(dv, d - 1, pad2);
        paintAge();
      }
    }
  }

  function open(opts) {
    if (!st.built) build();

    var profileMode = !!(opts && opts.profile && Auth.enabled() && Auth.loggedIn());
    st.profileMode = profileMode;

    var L = st._login;
    L.stopCd();
    L.phone.value = "";
    L.cap.value = "";
    L.code.value = "";
    L.login.textContent = "登录";
    L.send.textContent = "获取验证码";
    L.capImg.innerHTML = "";
    say("");

    var last = Auth.normPhone(lsGet("ah_auth_last_phone"));
    if (last) L.phone.value = last;
    L.paint();
    /* 上一次可能停在完成页；st.cur 还是旧值，go() 才会真正切页 */
    if (!profileMode && st.cur !== "login") go("login", -1);
    paintChrome();

    st.root.hidden = false;
    requestAnimationFrame(function () {
      st.root.classList.add("on");
      /* 滚轮要在可见状态下才能设置 scrollTop，这里统一复位 */
      st.wheels.forEach(function (w) { w.relayout(); });
      resetFlow();
      if (profileMode) {
        prefillProfile();
        go("name", 1);
        setTimeout(function () { var el = $("onbName"); if (el) el.focus(); }, 180);
      }
    });

    if (!profileMode && last && /^1[3-9]\d{9}$/.test(last)) {
      setTimeout(function () { L.loadCaptcha(true); }, 320);
    }
  }

  function close() {
    var w = st.root;
    if (!w) return;
    if (st._login) st._login.stopCd();
    w.classList.remove("on");
    setTimeout(function () { w.hidden = true; }, 220);
  }

  /* 设置里的「账号」区块（保持旧版结构与行为） */
  function accountRows() {
    if (!Auth.enabled()) return "";
    if (Auth.loggedIn()) {
      var u = Auth.user();
      return '<div class="sec"><div class="sec-t">账号</div><div class="card">' +
        '<div class="row"><div class="rl"><div class="rt">已登录</div>' +
          '<div class="rs">' + Auth.maskPhone(u.phone) + ' · 数据仍保存在本机</div></div></div>' +
        '<div class="row" data-act="authLogout"><div class="rl">' +
          '<div class="rt" style="color:var(--red)">退出登录</div>' +
          '<div class="rs">退出不会删除本机记录</div></div></div>' +
        '</div></div>';
    }
    return '<div class="sec"><div class="sec-t">账号</div><div class="card">' +
      '<div class="row" data-act="authOpen"><div class="rl"><div class="rt">手机号登录</div>' +
        '<div class="rs">登录后可在新手机上找回记录</div></div><span class="chev">›</span></div>' +
      "</div></div>";
  }

  return { open: open, close: close, accountRows: accountRows };
})();
