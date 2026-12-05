/* ============================================================
   登录页 / 账号入口
   依赖 auth.js。只在 window.AH_AUTH_BASE 有值时才启用。
   ============================================================ */
var AuthUI = (function () {
  var st = { phone: "", code: "", captchaToken: "", captchaSvg: "", captchaCode: "", capDebug: "", capT: null, cd: 0, cdT: null, busy: false };

  function el(html) {
    var d = document.createElement("div");
    d.innerHTML = html;
    return d.firstElementChild;
  }

  function fmtCd(n) {
    var m = Math.floor(n / 60), s = n % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function paintCodeBtn() {
    var b = document.getElementById("auSend");
    if (!b) return;
    if (st.cd > 0) { b.disabled = true; b.textContent = fmtCd(st.cd); }
    else { b.disabled = false; b.textContent = "获取验证码"; }
  }
  function startCd(sec) {
    st.cd = sec || 60;
    clearInterval(st.cdT);
    paintCodeBtn();
    st.cdT = setInterval(function () {
      st.cd--;
      if (st.cd <= 0) { clearInterval(st.cdT); st.cdT = null; paintCodeBtn(); }
      else paintCodeBtn();
    }, 1000);
  }
  function stopCd() {
    if (st.cdT) clearInterval(st.cdT);
    st.cdT = null; st.cd = 0;
  }

  function err(msg) {
    var e = document.getElementById("auErr");
    if (!e) return;
    e.textContent = msg || "";
    e.hidden = !msg;
  }

  function paintCaptcha() {
    var box = document.getElementById("auCapSvg");
    if (!box) return;
    if (st.captchaSvg) { box.innerHTML = st.captchaSvg; box.hidden = false; }
    else { box.innerHTML = ""; box.hidden = true; }
    var wrap = document.getElementById("auCapWrap");
    if (wrap) wrap.hidden = !st.captchaSvg;
  }

  function loadCaptcha(force) {
    var p = Auth.normPhone(document.getElementById("auPhone").value);
    if (!Auth.validPhone(p)) {
      err("先填一个 11 位手机号");
      var wrap0 = document.getElementById("auCapWrap");
      if (wrap0) wrap0.hidden = true;   /* 号没填好就别占着一行空格子 */
      return;
    }
    if (!force && st.captchaSvg) return;
    err("");
    Auth.captcha(p).then(function (d) {
      st.captchaToken = d.token;
      st.captchaSvg = d.svg;
      st.captchaCode = "";
      /* 后端开了 EXPOSE_DEBUG_CODE 才会带这两个字段；生产环境没有，前端也用不到 */
      st.capDebug = d.debugCaptcha || "";
      window.__auCapDebug = st.capDebug;
      paintCaptcha();
      var ci = document.getElementById("auCapCode");
      if (ci) ci.value = "";
    }).catch(function (e) {
      err(e.message);
      var wrap1 = document.getElementById("auCapWrap");
      if (wrap1) wrap1.hidden = false;
      var box = document.getElementById("auCapSvg");
      if (box) box.innerHTML = '<span class="au-cap-load">点这里重试</span>';
    });
  }

  function send() {
    if (st.busy) return;
    var p = Auth.normPhone(document.getElementById("auPhone").value);
    if (!Auth.validPhone(p)) { err("手机号格式不对"); return; }
    if (st.cd > 0) { err("请等倒计时结束再发"); return; }
    var cap = (document.getElementById("auCapCode").value || "").trim();
    if (!st.captchaToken) { err("图形码还没加载出来，点一下右边的图"); loadCaptcha(true); return; }
    if (!cap) { err("填一下图形验证码"); return; }
    err("");
    var hint0 = document.getElementById("auHint");
    if (hint0) hint0.hidden = true;
    st.busy = true;
    var b = document.getElementById("auSend");
    if (b) b.disabled = true;
    Auth.sendSms(p, st.captchaToken, cap).then(function (d) {
      startCd((d && d.resendAfter) || 60);
      /* 发一次就换一张图：旧的 token 已经用掉了。
         不把整行隐藏 —— 用户重发时还要填这张图。 */
      st.captchaSvg = "";
      st.captchaToken = "";
      var capInp = document.getElementById("auCapCode");
      if (capInp) capInp.value = "";
      loadCaptcha(true);
      var hint = document.getElementById("auHint");
      if (hint) { hint.textContent = "验证码已发送，5 分钟内有效"; hint.hidden = false; }
      var ci = document.getElementById("auCode");
      if (ci) ci.focus();
      st.busy = false;
    }).catch(function (e) {
      st.busy = false;
      if (b) b.disabled = st.cd > 0;
      var msg = e.retryAfter ? (e.message + "（" + e.retryAfter + " 秒后可重发）") : e.message;
      loadCaptcha(true);      /* 换一张图会清掉提示，所以先换图再写错误 */
      err(msg);
    });
  }

  function doLogin() {
    if (st.busy) return;
    var p = Auth.normPhone(document.getElementById("auPhone").value);
    var code = (document.getElementById("auCode").value || "").trim();
    if (!Auth.validPhone(p)) { err("手机号格式不对"); return; }
    if (!/^\d{4,8}$/.test(code)) { err("填一下短信里的验证码"); return; }
    err("");
    st.busy = true;
    var btn = document.getElementById("auLogin");
    if (btn) { btn.disabled = true; btn.textContent = "登录中…"; }
    Auth.verify(p, code).then(function () {
      st.busy = false;
      close();
      toast("已登录 " + Auth.maskPhone(Auth.user().phone));
      render();
    }).catch(function (e) {
      st.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = "登录"; }
      err(e.message);
    });
  }

  function close() {
    stopCd();
    var w = document.getElementById("authWrap");
    if (!w) return;
    w.classList.remove("on");
    setTimeout(function () {
      if (w) w.hidden = true;
    }, 260);
    st.captchaSvg = ""; st.captchaToken = ""; st.captchaCode = "";
    st.phone = ""; st.code = ""; st.busy = false;
  }

  function open() {
    var w = document.getElementById("authWrap");
    if (!w) {
      w = el(
        '<div class="auth-wrap" id="authWrap" hidden>' +
          '<div class="auth-mask" data-auclose="1"></div>' +
          '<div class="auth-sheet">' +
            '<div class="auth-grip"></div>' +
            '<div class="auth-hd"><b>手机号登录</b><button class="auth-x" data-auclose="1" aria-label="关闭">✕</button></div>' +
            '<div class="auth-sub">用手机号登录后，换手机也能找回你的记录</div>' +
            '<div class="auth-fld"><label for="auPhone">手机号</label>' +
              '<input id="auPhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="11 位手机号"></div>' +
            '<div class="auth-fld au-cap" id="auCapWrap" hidden>' +
              '<label for="auCapCode">图形验证码</label>' +
              '<input id="auCapCode" type="text" autocomplete="off" maxlength="6" placeholder="图上字母">' +
              '<button class="au-cap-img" id="auCapSvg" type="button" aria-label="换一张图形码"></button>' +
            '</div>' +
            '<div class="auth-fld au-code">' +
              '<label for="auCode">短信验证码</label>' +
              '<input id="auCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="6 位数字">' +
              '<button class="au-send" id="auSend" type="button">获取验证码</button>' +
            '</div>' +
            '<div class="auth-hint" id="auHint" hidden></div>' +
            '<div class="auth-err" id="auErr" hidden></div>' +
            '<button class="auth-main" id="auLogin" type="button">登录</button>' +
            '<div class="auth-foot">登录即表示同意：手机号仅用于账号登录与本机数据找回，不会用于其他用途。</div>' +
          '</div>' +
        '</div>'
      );
      document.body.appendChild(w);

      /* 图片码是服务端返回的 SVG，点一下换一张 */
      var img = document.getElementById("auCapSvg");
      img.innerHTML = '<span class="au-cap-load">加载图形码</span>';
      img.addEventListener("click", function () { loadCaptcha(true); });
      document.getElementById("auPhone").addEventListener("blur", function () {
        var p = Auth.normPhone(this.value);
        if (Auth.validPhone(p) && !st.captchaToken) loadCaptcha();
      });

      document.getElementById("auSend").addEventListener("click", send);
      document.getElementById("auLogin").addEventListener("click", doLogin);
      w.addEventListener("click", function (e) {
        if (e.target.closest("[data-auclose]")) close();
      });
      document.getElementById("auPhone").addEventListener("input", function () {
        st.captchaSvg = ""; st.captchaToken = ""; paintCaptcha();
        var im = document.getElementById("auCapSvg");
        if (im) im.innerHTML = '<span class="au-cap-load">加载图形码</span>';
        err("");
        /* 号码打全了就自动拉一张图，不用非得离开输入框
           （有些 WebView / 无焦点环境里 blur 不触发） */
        clearTimeout(st.capT);
        var self = this;
        st.capT = setTimeout(function () {
          if (Auth.validPhone(self.value) && !st.captchaToken) loadCaptcha();
        }, 400);
      });
      document.getElementById("auCode").addEventListener("input", function () {
        if (this.value.length >= 6) doLogin();
      });
      /* 第一次打开就先拿一张图形码 */
      var p0 = Auth.normPhone(localStorage.getItem("ah_auth_last_phone") || "");
      if (p0) document.getElementById("auPhone").value = p0;
    }
    err("");
    paintCaptcha();
    paintCodeBtn();
    var p = Auth.normPhone(document.getElementById("auPhone").value);
    if (Auth.validPhone(p)) loadCaptcha();
    w.hidden = false;
    requestAnimationFrame(function () { w.classList.add("on"); });
    setTimeout(function () {
      var pi = document.getElementById("auPhone");
      if (pi && !pi.value) pi.focus();
    }, 320);
  }

  /* 设置里的「账号」那一行 */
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
      '</div></div>';
  }

  return { open: open, close: close, accountRows: accountRows };
})();