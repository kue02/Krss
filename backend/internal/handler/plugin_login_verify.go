package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/labstack/echo/v4"

	"krss/backend/internal/service"
)

const pluginLoginVerifyMaxBody = 4 << 20

type pluginLoginVerifyResumeRequest struct {
	Token string `json:"token"`
}

// RegisterVerifyPublicRoutes 注册内嵌登录安全验证的公开代理路由（不走 JWT）。
//
// 授权靠会话创建接口签发的 256 位随机 token；iframe 用 sandbox（不含 allow-same-origin）
// 加载代理页，页面内请求同源代理时带 Origin: null，所以响应统一回 Access-Control-Allow-Origin: *。
func (h *PluginHandler) RegisterVerifyPublicRoutes(e *echo.Echo) {
	e.GET("/api/plugin-login-verify/:token", h.LoginVerifyPage)
	e.Any("/api/plugin-login-verify/:token/*", h.LoginVerifyProxy)
}

// CreateLoginVerifySession 为一个插件签发内嵌登录安全验证会话（JWT 路由）。
func (h *PluginHandler) CreateLoginVerifySession(c echo.Context) error {
	svc, ok := h.service.(service.PluginLoginVerifyService)
	if !ok {
		return c.JSON(http.StatusNotImplemented, errorResponse{Error: "login verify not supported"})
	}
	var desc service.PluginLoginVerifyDescriptor
	if err := c.Bind(&desc); err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request"})
	}
	info, err := svc.CreateLoginVerifySession(c.Request().Context(), strings.TrimSpace(c.Param("id")), desc)
	if err != nil {
		return writeServiceError(c, err)
	}
	return c.JSON(http.StatusOK, info)
}

// ResumeLoginVerify 验证完成后用同一登录会话重新拉起二维码（JWT 路由）。
func (h *PluginHandler) ResumeLoginVerify(c echo.Context) error {
	svc, ok := h.service.(service.PluginLoginVerifyService)
	if !ok {
		return c.JSON(http.StatusNotImplemented, errorResponse{Error: "login verify not supported"})
	}
	var req pluginLoginVerifyResumeRequest
	if err := c.Bind(&req); err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request"})
	}
	token := strings.TrimSpace(req.Token)
	if token == "" {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "token is required"})
	}
	result, err := svc.ResumeLoginVerify(c.Request().Context(), strings.TrimSpace(c.Param("id")), token)
	if err != nil {
		return writeInvokeServiceError(c, err, strings.TrimSpace(c.Param("id")), "login.resume")
	}
	return c.JSON(http.StatusOK, result)
}

// LoginVerifyPage 代理验证页首屏（路径取会话描述里的 entryPath）。
func (h *PluginHandler) LoginVerifyPage(c echo.Context) error {
	svc, ok := h.service.(service.PluginLoginVerifyService)
	if !ok {
		return loginVerifyErrorPage(c, http.StatusNotImplemented, "当前版本不支持内嵌安全验证，请升级插件或 Krss。")
	}
	token := strings.TrimSpace(c.Param("token"))
	resp, err := svc.ProxyLoginVerify(c.Request().Context(), token, http.MethodGet, "", c.Request().Header, nil)
	if err != nil {
		return loginVerifyProxyErrorPage(c, err)
	}
	return writeVerifyProxyResponse(c, token, resp)
}

// LoginVerifyProxy 代理验证页里的接口调用与子导航；响应里的 Cookie 由插件会话 jar 吸收，不回写浏览器。
func (h *PluginHandler) LoginVerifyProxy(c echo.Context) error {
	// CORS 预检：不进入插件代理，直接按请求头应答。
	if c.Request().Method == http.MethodOptions {
		setVerifyCORSHeaders(c)
		c.Response().Header().Set("Access-Control-Max-Age", "600")
		return c.NoContent(http.StatusNoContent)
	}
	svc, ok := h.service.(service.PluginLoginVerifyService)
	if !ok {
		return loginVerifyErrorPage(c, http.StatusNotImplemented, "当前版本不支持内嵌安全验证，请升级插件或 Krss。")
	}
	token := strings.TrimSpace(c.Param("token"))
	body, err := io.ReadAll(io.LimitReader(c.Request().Body, pluginLoginVerifyMaxBody+1))
	if err != nil {
		return loginVerifyErrorPage(c, http.StatusBadRequest, "请求读取失败，请重试。")
	}
	if len(body) > pluginLoginVerifyMaxBody {
		return loginVerifyErrorPage(c, http.StatusRequestEntityTooLarge, "请求内容过大。")
	}
	path := "/" + c.Param("*")
	if rawQuery := c.QueryString(); rawQuery != "" {
		path += "?" + rawQuery
	}
	resp, err := svc.ProxyLoginVerify(c.Request().Context(), token, c.Request().Method, path, c.Request().Header, body)
	if err != nil {
		return loginVerifyProxyErrorPage(c, err)
	}
	return writeVerifyProxyResponse(c, token, resp)
}

func loginVerifyProxyErrorPage(c echo.Context, err error) error {
	if err == service.ErrPluginLoginVerifySessionExpired {
		return loginVerifyErrorPage(c, http.StatusGone, "验证会话已过期，请关闭验证窗口重新扫码。")
	}
	return loginVerifyErrorPage(c, http.StatusBadGateway, "安全验证页加载失败，请稍后重试或重新扫码。")
}

func writeVerifyProxyResponse(c echo.Context, token string, resp *service.PluginLoginVerifyProxyResponse) error {
	prefix := "/api/plugin-login-verify/" + url.PathEscape(token)
	headers := c.Response().Header()
	setVerifyCORSHeaders(c)
	headers.Set("Cache-Control", "no-store")
	headers.Set("X-Content-Type-Options", "nosniff")
	// 验证页 URL 里带会话 token：任何外链请求都不带 Referer，避免泄漏能力地址。
	headers.Set("Referrer-Policy", "no-referrer")
	if resp.Location != "" {
		rewritten, ok := rewriteVerifyLocation(resp.Location, resp.Origin, prefix)
		if !ok {
			return loginVerifyErrorPage(c, http.StatusBadGateway, "安全验证页尝试跳转到站外，已阻止。请关闭验证窗口后重新扫码。")
		}
		headers.Set("Location", rewritten)
	}
	contentType := resp.ContentType
	body := resp.Body
	if strings.Contains(strings.ToLower(contentType), "text/html") {
		if contentType == "" {
			contentType = "text/html; charset=utf-8"
		}
		body = rewriteVerifyBodyURLs(body, prefix, resp.Origin)
		body = injectPluginVerifyScript(body, prefix, token, resp.Origin, resp.SuccessTexts)
	}
	return c.Blob(resp.Status, contentType, body)
}

func setVerifyCORSHeaders(c echo.Context) {
	headers := c.Response().Header()
	headers.Set("Access-Control-Allow-Origin", "*")
	headers.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS")
	allowHeaders := c.Request().Header.Get("Access-Control-Request-Headers")
	if strings.TrimSpace(allowHeaders) == "" {
		allowHeaders = "Content-Type, Accept, Accept-Language, X-Requested-With"
	}
	headers.Set("Access-Control-Allow-Headers", allowHeaders)
}

func loginVerifyErrorPage(c echo.Context, status int, message string) error {
	setVerifyCORSHeaders(c)
	html := `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;color:#52525b;font:13px/1.7 system-ui,-apple-system,sans-serif;padding:24px;text-align:center}</style><body><div>` + message + `</div></body></html>`
	c.Response().Header().Set("Cache-Control", "no-store")
	c.Response().Header().Set("Referrer-Policy", "no-referrer")
	c.Response().Header().Set("X-Content-Type-Options", "nosniff")
	return c.HTML(status, html)
}

// rewriteVerifyLocation 把上游同源重定向改写到当前验证会话的代理前缀下。
// 站外地址返回 ok=false（调用方阻止跳转，防止把带 token 的验证会话带出去）。
func rewriteVerifyLocation(location, origin, prefix string) (string, bool) {
	location = strings.TrimSpace(location)
	if location == "" {
		return "", true
	}
	if strings.HasPrefix(location, "/") && !strings.HasPrefix(location, "//") {
		return prefix + location, true
	}
	base, err := url.Parse(origin)
	if err != nil || base.Host == "" {
		return "", false
	}
	target, err := url.Parse(location)
	if err != nil || target.Host == "" || target.User != nil {
		return "", false
	}
	// 只允许 http / https（含协议相对 //host/...），且主机必须与验证页同源。
	if target.Scheme == "" && !strings.HasPrefix(location, "//") {
		return "", false
	}
	if target.Scheme != "" && target.Scheme != "http" && target.Scheme != "https" {
		return "", false
	}
	if !strings.EqualFold(target.Host, base.Host) {
		return "", false
	}
	path := target.EscapedPath()
	if path == "" {
		path = "/"
	}
	rest := path
	if target.RawQuery != "" {
		rest += "?" + target.RawQuery
	}
	if target.Fragment != "" {
		rest += "#" + target.EscapedFragment()
	}
	return prefix + rest, true
}

// rewriteVerifyBodyURLs 把上游 HTML 里指向自身 origin 的绝对 URL（https://host、http://host、
// //host）改写到当前会话代理前缀下。
//
// 为什么要改正文而不只改请求拦截：像知乎安全验证页会用内联脚本 window.location.replace('http://host/...')
// 或 <meta http-equiv="refresh"> 做整页跳转，脚本拦截（fetch/XHR/anchor）覆盖不到 location 赋值，
// 一旦跳出代理前缀，验证会话 cookie 与后续请求就带不回宿主了。改写同源绝对地址后，跳转仍留在
// 代理会话里，由宿主统一转发给插件上游。
func rewriteVerifyBodyURLs(body []byte, prefix, origin string) []byte {
	base, err := url.Parse(strings.TrimSpace(origin))
	if err != nil || base.Host == "" {
		return body
	}
	s := string(body)
	// 先替换带协议的绝对地址，再替换协议相对地址；代理前缀本身不含 //host，不会二次命中。
	for _, target := range []string{"https://" + base.Host, "http://" + base.Host, "//" + base.Host} {
		s = strings.ReplaceAll(s, target, prefix)
	}
	return []byte(s)
}

const verifyInjectScriptTemplate = `(function () {
  var P = "__PREFIX__", T = "__TOKEN__", O = "__ORIGIN__", S = __TEXTS__;
  var H = O.replace(/^https?:\/\//, "");
  var O2 = O.indexOf("https:") === 0 ? "http:" + O.slice(6) : O;
  function M(u) {
    if (typeof u !== "string" || !u) return u;
    try {
      if (u.indexOf(O + "/") === 0) return P + u.slice(O.length);
      if (u.indexOf(O2 + "/") === 0) return P + u.slice(O2.length);
      if (u === O || u === O2) return P + "/";
      if (u.indexOf("//" + H) === 0) return P + u.slice(2 + H.length);
      if (u.charAt(0) === "/" && u.indexOf("//") !== 0 && u.indexOf(P + "/") !== 0 && u !== P) return P + u;
    } catch (e) {}
    return u;
  }
  try {
    var OF = window.fetch;
    if (OF) {
      window.fetch = function (input, init) {
        try {
          if (typeof input === "string") {
            input = M(input);
          } else if (input && input.url) {
            var nu = M(input.url);
            if (nu !== input.url) {
              init = init || {};
              init.method = init.method || input.method;
              if (!init.headers) init.headers = input.headers;
              if (!init.body && input.body) init.body = input.body;
              input = nu;
            }
          }
        } catch (e) {}
        return OF.call(this, input, init);
      };
    }
  } catch (e) {}
  try {
    var OO = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      try { arguments[1] = M(arguments[1]); } catch (e) {}
      return OO.apply(this, arguments);
    };
  } catch (e) {}
  try {
    if (navigator.sendBeacon) {
      var OS = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (u, d) {
        try { return OS(M(u), d); } catch (e) { return OS(u, d); }
      };
    }
  } catch (e) {}
  try {
    var HP = history.pushState;
    if (HP) history.pushState = function () {
      try { arguments[2] = M(arguments[2]); } catch (e) {}
      return HP.apply(this, arguments);
    };
    var HR = history.replaceState;
    if (HR) history.replaceState = function () {
      try { arguments[2] = M(arguments[2]); } catch (e) {}
      return HR.apply(this, arguments);
    };
  } catch (e) {}
  try {
    if (typeof Location !== "undefined" && Location.prototype) {
      var LR = Location.prototype.replace;
      if (LR) Location.prototype.replace = function (u) { return LR.call(this, M(String(u))); };
      var LA = Location.prototype.assign;
      if (LA) Location.prototype.assign = function (u) { return LA.call(this, M(String(u))); };
      var HD = Object.getOwnPropertyDescriptor(Location.prototype, "href");
      if (HD && HD.set) {
        Object.defineProperty(Location.prototype, "href", {
          get: HD.get,
          set: function (u) { HD.set.call(this, M(String(u))); },
          configurable: true
        });
      }
    }
  } catch (e) {}
  try {
    var WO = window.open;
    if (WO) window.open = function (u) {
      var args = [M(u)];
      for (var i = 1; i < arguments.length; i++) args.push(arguments[i]);
      return WO.apply(window, args);
    };
  } catch (e) {}
  document.addEventListener("click", function (e) {
    try {
      var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      var h = a.getAttribute("href");
      if (!h || h.charAt(0) === "#" || h.indexOf("javascript:") === 0) return;
      var m = M(h);
      if (m !== h) { e.preventDefault(); window.location.href = m; }
    } catch (e) {}
  }, true);
  document.addEventListener("submit", function (e) {
    try {
      var f = e.target;
      if (!f || !f.getAttribute) return;
      var a = f.getAttribute("action");
      if (!a) return;
      var m = M(a);
      if (m !== a) f.setAttribute("action", m);
    } catch (e) {}
  }, true);
  var sent = false;
  function check() {
    if (sent) return;
    var t = (document.body && document.body.innerText) || "";
    for (var i = 0; i < S.length; i++) {
      if (S[i] && t.indexOf(S[i]) >= 0) {
        sent = true;
        try { parent.postMessage({ type: "krss-login-verified", token: T }, "*"); } catch (e) {}
        return;
      }
    }
  }
  setInterval(check, 300);
  check();
})();
`

// injectPluginVerifyScript 给代理回来的验证页注入路径改写与验证成功通知脚本。
//
// 站点无关：只依赖会话里的 origin / 代理前缀 / token / 成功文案。脚本把目标站点的 fetch、
// XHR、sendBeacon、history 与 a/form 导航改写到当前会话代理前缀下，检测到成功文案后用
// postMessage 通知宿主弹窗自动续扫二维码。
func injectPluginVerifyScript(body []byte, prefix, token, origin string, successTexts []string) []byte {
	if len(successTexts) == 0 {
		successTexts = []string{"验证成功", "验证通过"}
	}
	prefixLiteral, _ := json.Marshal(prefix)
	tokenLiteral, _ := json.Marshal(token)
	originLiteral, _ := json.Marshal(origin)
	textsLiteral, _ := json.Marshal(successTexts)
	scriptBody := strings.NewReplacer(
		`"__PREFIX__"`, string(prefixLiteral),
		`"__TOKEN__"`, string(tokenLiteral),
		`"__ORIGIN__"`, string(originLiteral),
		`__TEXTS__`, string(textsLiteral),
	).Replace(verifyInjectScriptTemplate)
	script := "<script>" + scriptBody + "</script>"
	out := make([]byte, 0, len(body)+len(script)+64)
	inserted := false
	lower := strings.ToLower(string(body))
	if i := strings.Index(lower, "<head"); i >= 0 {
		if j := strings.IndexByte(string(body)[i:], '>'); j >= 0 {
			pos := i + j + 1
			out = append(out, body[:pos]...)
			out = append(out, []byte(script)...)
			out = append(out, body[pos:]...)
			inserted = true
		}
	}
	if !inserted {
		out = append(out, []byte(script)...)
		out = append(out, body...)
	}
	return out
}

// writeInvokeServiceError 把动作调用错误映射成与 InvokePluginAction 一致的状态码。
func writeInvokeServiceError(c echo.Context, err error, pluginID, actionID string) error {
	switch {
	case errors.Is(err, service.ErrPluginActionNotFound):
		return c.JSON(http.StatusNotFound, errorResponse{Error: err.Error()})
	case errors.Is(err, service.ErrPluginActionNotInvokable), errors.Is(err, service.ErrPluginSurfaceUndeclared):
		return c.JSON(http.StatusBadRequest, errorResponse{Error: err.Error()})
	case errors.Is(err, service.ErrPluginCapabilityNotGranted),
		errors.Is(err, service.ErrPluginCredentialPermissionUndeclared),
		errors.Is(err, service.ErrPluginCredentialSiteUndeclared):
		return c.JSON(http.StatusForbidden, errorResponse{Error: err.Error()})
	case errors.Is(err, service.ErrPluginCredentialStoreUnavailable):
		return c.JSON(http.StatusInternalServerError, errorResponse{Error: "plugin credential store unavailable"})
	case errors.Is(err, service.ErrPluginLoginVerifySessionExpired):
		return c.JSON(http.StatusGone, errorResponse{Error: err.Error()})
	case errors.Is(err, service.ErrPluginNotFound), errors.Is(err, service.ErrPluginDisabled), errors.Is(err, service.ErrInvalid):
		return writeServiceError(c, err)
	case errors.Is(err, service.ErrPluginUnreachable):
		return c.JSON(http.StatusBadGateway, errorResponse{Error: "插件没有响应（它可能没在运行）"})
	default:
		var actionErr service.PluginActionError
		if errors.As(err, &actionErr) {
			return c.JSON(http.StatusUnprocessableEntity, errorResponse{Error: actionErr.Reason})
		}
		return c.JSON(http.StatusBadGateway, errorResponse{Error: err.Error()})
	}
}
