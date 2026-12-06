/* ============================================================
   手机号验证码登录（可选）
   ------------------------------------------------------------
   后端不在这个仓库里：它是 skill 里的零依赖 Node 服务，
   部署后把地址填在 index.html 的 window.AH_AUTH_BASE 里。
   没填 = 不启用登录，App 保持原来纯本地的用法。
   ============================================================ */
var Auth = (function () {
  var API = (window.AH_AUTH_BASE || "").replace(/\/+$/, "");
  var K_ACCESS = "ah_auth_access";
  var K_REFRESH = "ah_auth_refresh";
  var K_DEVICE = "ah_auth_device";
  var K_USER = "ah_auth_user";
  var K_CODE_TOKEN = "ah_auth_code_token";

  var S = {
    user: null,          // { id, phone }
    access: "",
    refresh: "",
    ready: false,
    refreshing: null
  };

  function enabled() { return !!API; }

  function lsGet(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function lsSet(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {} }

  function deviceId() {
    var d = lsGet(K_DEVICE);
    if (d) return d;
    d = "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    lsSet(K_DEVICE, d);
    return d;
  }

  /* 手机号归一化：全角数字、空格、横线、+86 前缀都处理掉 */
  function normPhone(raw) {
    var s = String(raw == null ? "" : raw)
      .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[\s\-()（）]/g, "");
    if (s.indexOf("+86") === 0) s = s.slice(3);
    else if (s.indexOf("0086") === 0) s = s.slice(4);
    else if (s.length === 13 && s.indexOf("86") === 0) s = s.slice(2);
    return s;
  }
  function validPhone(p) { return /^1[3-9]\d{9}$/.test(normPhone(p)); }
  function maskPhone(p) {
    p = normPhone(p);
    return p.length === 11 ? p.slice(0, 3) + "****" + p.slice(7) : p;
  }

  function req(method, path, body, token) {
    var opt = {
      method: method,
      headers: { "content-type": "application/json" },
      cache: "no-store"
    };
    if (token) opt.headers.authorization = "Bearer " + token;
    if (body) opt.body = JSON.stringify(body);
    return fetch(API + path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.ok === false) {
          var e = new Error(j.error || ("请求失败 " + r.status));
          e.status = r.status;
          e.retryAfter = j.retryAfter;
          throw e;
        }
        return j;
      });
    }).catch(function (e) {
      if (e && e.status) throw e;
      throw new Error("连不上登录服务，请检查网络或稍后再试");
    });
  }

  function persist(data) {
    if (data.accessToken) { S.access = data.accessToken; lsSet(K_ACCESS, data.accessToken); }
    if (data.refreshToken) { S.refresh = data.refreshToken; lsSet(K_REFRESH, data.refreshToken); }
    if (data.user) { S.user = data.user; lsSet(K_USER, JSON.stringify(data.user)); }
  }
  function clear() {
    S.access = ""; S.refresh = ""; S.user = null;
    lsSet(K_ACCESS, ""); lsSet(K_REFRESH, ""); lsSet(K_USER, "");
  }
  function loggedIn() { return !!(S.access && S.user); }

  /* 用保存的 refresh 换新的 access；失败清空登录态 */
  function refreshNow() {
    if (!S.refresh) return Promise.reject(new Error("没有登录"));
    if (S.refreshing) return S.refreshing;
    S.refreshing = req("POST", "/auth/refresh", { refreshToken: S.refresh, deviceId: deviceId() })
      .then(function (d) {
        persist(d);
        S.refreshing = null;
        return d;
      })
      .catch(function (e) {
        S.refreshing = null;
        /* 401 才清；网络错误保留 token，下次联网再试 */
        if (e.status === 401) clear();
        throw e;
      });
    return S.refreshing;
  }

  /* 启动时恢复登录态（断网也能进 App） */
  function boot() {
    S.access = lsGet(K_ACCESS);
    S.refresh = lsGet(K_REFRESH);
    try { S.user = JSON.parse(lsGet(K_USER) || "null"); } catch (e) { S.user = null; }
    if (!S.access) S.user = null;
    S.ready = true;
    /* 有网时顺手验一次，失败也无所谓（不挡 App） */
    if (S.refresh && navigator.onLine) {
      refreshNow().catch(function () {});
    }
    return Promise.resolve();
  }

  function sendSms(phone, captchaToken, captchaCode) {
    try { localStorage.setItem("ah_auth_last_phone", normPhone(phone)); } catch (e) {}
    return req("POST", "/auth/sms/send", {
      phone: normPhone(phone), captchaToken: captchaToken,
      captchaCode: captchaCode, deviceId: deviceId()
    }).then(function (d) {
      /* 无状态服务把验证码凭证放在响应里，校验时原样带回 */
      if (d && d.codeToken) lsSet(K_CODE_TOKEN, d.codeToken);
      return d;
    });
  }
  function verify(phone, code) {
    var payload = {
      phone: normPhone(phone), code: String(code || "").trim(), deviceId: deviceId()
    };
    var ct = lsGet(K_CODE_TOKEN);
    if (ct) payload.codeToken = ct;
    return req("POST", "/auth/sms/verify", payload).then(function (d) {
      lsSet(K_CODE_TOKEN, "");
      persist(d);
      return d;
    });
  }
  function logout() {
    var rt = S.refresh;
    clear();
    if (!rt) return Promise.resolve();
    return req("POST", "/auth/logout", { refreshToken: rt }).catch(function () {});
  }
  function captcha(phone) {
    return req("GET", "/auth/captcha?phone=" + encodeURIComponent(normPhone(phone)));
  }

  return {
    enabled: enabled, boot: boot, normPhone: normPhone, validPhone: validPhone,
    maskPhone: maskPhone, loggedIn: loggedIn, user: function () { return S.user; },
    sendSms: sendSms, verify: verify, logout: logout, captcha: captcha,
    refreshNow: refreshNow, clear: clear
  };
})();