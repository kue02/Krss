package service

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
)

// 插件包签名校验（P4 安全加固 · 签名校验）。
//
// 信任模型：装插件 = 信任作者（见设计文档 §10.1），签名不是沙箱，而是给市场分发链补上
// 「包确实由被信任的作者签发、且索引/CDN/中间人没能调换」这一层。sha256 只防包被改坏，
// 签名防作者身份被冒充；两者都过才允许落盘。
//
// 签名方案：ed25519（ detached 签名，签名串不写进包内 manifest，只挂在 registry 的平台条目上）。
// 被签名的规范串（canonical message）固定为：
//
//	krss-plugin/v1\n
//	plugin=<插件 id>\n
//	version=<源版本>\n
//	platform=<本机平台键，如 darwin-arm64>\n
//	sha256=<包字节 sha256 小写 hex>\n
//
// 签名 = base64url(ed25519.Sign(私钥, canonical))；公钥按 keyId 从宿主信任列表取。
// 规范串里带上平台与 sha256，是为了防止「把 A 插件/别的平台/别的版本的有效签名包挪到 B 条目下」。

// 签名 / 降级相关错误哨兵。
var (
	// ErrPluginSignatureMissing 条目/包没有签名（仅强制策略下拒绝）。
	ErrPluginSignatureMissing = errors.New("插件包缺少签名")
	// ErrPluginSignatureInvalid 签名字段存在但校验不通过（坏签名 / alg 不支持 / 编码非法）。
	ErrPluginSignatureInvalid = errors.New("插件包签名校验失败")
	// ErrPluginSignatureUnknownKey 签名对应的 keyId 不在宿主信任列表里。
	ErrPluginSignatureUnknownKey = errors.New("插件包签名密钥未被信任")
	// ErrPluginDowngradeBlocked 拒绝把已装插件降到更旧的版本。
	ErrPluginDowngradeBlocked = errors.New("拒绝安装比已装版本更旧的插件")
)

// 签名策略取值（settings `plugin.signing_policy` / 环境变量 `KRSS_PLUGIN_SIGN_POLICY`）。
const (
	// signingPolicyOff 不做签名要求：有无签名都放行（只记 debug）。
	signingPolicyOff = "off"
	// signingPolicyWarn 默认值：未签名放行并记 warn；签名存在但不可信/不通过一律拒绝。
	signingPolicyWarn = "warn"
	// signingPolicyEnforce 强制：未签名也拒绝；签名不可信/不通过同样拒绝。
	signingPolicyEnforce = "enforce"
)

// packageSignature registry 平台条目上的 detached 签名。
type packageSignature struct {
	// Alg 签名算法，目前只认 "ed25519"。
	Alg string `json:"alg"`
	// KeyId 信任列表里的公钥标识，宿主按它查公钥。
	KeyID string `json:"keyId"`
	// Signature base64url（无填充）的 ed25519 签名，64 字节。
	Signature string `json:"signature"`
}

// signingPolicy 归一化策略值；未知取值回落到 warn（默认安全口径）。
func normalizeSigningPolicy(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case signingPolicyOff, signingPolicyWarn, signingPolicyEnforce:
		return strings.ToLower(strings.TrimSpace(v))
	default:
		return signingPolicyWarn
	}
}

// resolveSigningPolicy 本次安装用的签名策略：环境变量优先，其次设置项，缺省 warn。
func (s *pluginService) resolveSigningPolicy(ctx context.Context) string {
	if env := strings.TrimSpace(os.Getenv("KRSS_PLUGIN_SIGN_POLICY")); env != "" {
		return normalizeSigningPolicy(env)
	}
	if s.settings != nil {
		if st, err := s.settings.Get(ctx, "plugin.signing_policy"); err == nil && st != nil {
			if v := strings.TrimSpace(st.Value); v != "" {
				return normalizeSigningPolicy(v)
			}
		}
	}
	return signingPolicyWarn
}

// resolveTrustedKeys 合并宿主信任的签名公钥：设置 `plugin.signing_keys` 打底，
// 环境变量 `KRSS_PLUGIN_SIGN_KEYS` 同名 keyId 覆盖。两份都是 JSON 对象：
// `{ "<keyId>": "<base64url 32 字节 ed25519 公钥>" }`。
func (s *pluginService) resolveTrustedKeys(ctx context.Context) map[string]ed25519.PublicKey {
	keys := map[string]ed25519.PublicKey{}
	if s.settings != nil {
		if st, err := s.settings.Get(ctx, "plugin.signing_keys"); err == nil && st != nil {
			mergeSigningKeys(keys, st.Value)
		}
	}
	if raw := strings.TrimSpace(os.Getenv("KRSS_PLUGIN_SIGN_KEYS")); raw != "" {
		mergeSigningKeys(keys, raw)
	}
	return keys
}

// mergeSigningKeys 把一段 JSON 对象（keyId → base64url 公钥）并入 out；坏条目跳过并记日志，
// 不让一把坏公钥拖垮整个信任列表。
func mergeSigningKeys(out map[string]ed25519.PublicKey, raw string) {
	var parsed map[string]string
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		slog.Warn("plugin signing: 解析信任公钥 JSON 失败，跳过", "err", err)
		return
	}
	for keyID, enc := range parsed {
		pub, err := decodeSigningPublicKey(enc)
		if err != nil {
			slog.Warn("plugin signing: 信任公钥解码失败，跳过", "keyId", keyID, "err", err)
			continue
		}
		out[keyID] = pub
	}
}

// decodeSigningPublicKey 解码 base64url（兼容带填充的标准编码）的 32 字节 ed25519 公钥。
func decodeSigningPublicKey(enc string) (ed25519.PublicKey, error) {
	raw, err := decodeBase64Flexible(enc)
	if err != nil {
		return nil, err
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("公钥长度 %d 字节，应为 %d", len(raw), ed25519.PublicKeySize)
	}
	return ed25519.PublicKey(raw), nil
}

// decodeBase64Flexible 先按 base64url（无填充）解，失败再按标准编码解，兼容两种写法。
func decodeBase64Flexible(enc string) ([]byte, error) {
	enc = strings.TrimSpace(enc)
	if raw, err := base64.RawURLEncoding.DecodeString(enc); err == nil {
		return raw, nil
	}
	if raw, err := base64.StdEncoding.DecodeString(enc); err == nil {
		return raw, nil
	}
	return nil, errors.New("非法 base64")
}

// signatureCanonical 生成被签名的规范串：字段顺序固定、LF 换行、末尾一个换行；
// 任何空白/字段顺序差异都会导致验签失败，发布方必须照这份格式签。
func signatureCanonical(pluginID, version, platformKey, sha256Hex string) string {
	return fmt.Sprintf("krss-plugin/v1\nplugin=%s\nversion=%s\nplatform=%s\nsha256=%s\n",
		pluginID, version, platformKey, sha256Hex)
}

// verifyPackageSignature 校验平台条目上的 detached 签名。
//
// pkg 是已下载的包字节；sha256Hex 为其小写 hex（调用方在 downloadAndVerify 阶段算过同一值）。
// 返回 nil = 验签通过；签名缺失/不可信/不通过分别返回对应哨兵。
func verifyPackageSignature(keys map[string]ed25519.PublicKey, sig *packageSignature,
	pluginID, version, platformKey, sha256Hex string, pkg []byte) error {
	if sig == nil || strings.TrimSpace(sig.Signature) == "" {
		return ErrPluginSignatureMissing
	}
	if sig.Alg != "ed25519" {
		return fmt.Errorf("%w: 不支持的算法 %q", ErrPluginSignatureInvalid, sig.Alg)
	}
	pub, ok := keys[sig.KeyID]
	if !ok {
		return fmt.Errorf("%w: keyId=%q", ErrPluginSignatureUnknownKey, sig.KeyID)
	}
	raw, err := decodeBase64Flexible(sig.Signature)
	if err != nil {
		return fmt.Errorf("%w: 签名编码非法: %v", ErrPluginSignatureInvalid, err)
	}
	if len(raw) != ed25519.SignatureSize {
		return fmt.Errorf("%w: 签名长度 %d 字节，应为 %d", ErrPluginSignatureInvalid, len(raw), ed25519.SignatureSize)
	}
	msg := []byte(signatureCanonical(pluginID, version, platformKey, sha256Hex))
	if !ed25519.Verify(pub, msg, raw) {
		return fmt.Errorf("%w: 签名与规范串不匹配", ErrPluginSignatureInvalid)
	}
	return nil
}

// verifyMarketPackage 市场安装落盘前的签名门禁。
//
// 必须在归档旧版本之前调用：签名不过 → 旧版本原样保留，不进安装/回滚流程。
// 策略口径：
//   - 签名缺失：enforce 拒绝；warn 放行并记一条 warn；off 静默放行。
//   - 签名存在但无效 / keyId 未信任：任何策略都拒绝（被签过的包验不过，说明被调换或伪造）。
func (s *pluginService) verifyMarketPackage(ctx context.Context, platform MarketPlatform, pluginID, version string, pkg []byte) error {
	policy := s.resolveSigningPolicy(ctx)
	keys := s.resolveTrustedKeys(ctx)
	sha256Hex := strings.ToLower(strings.TrimSpace(platform.SHA256))
	err := verifyPackageSignature(keys, platform.Signature, pluginID, version, platformKey(), sha256Hex, pkg)
	switch {
	case errors.Is(err, ErrPluginSignatureMissing):
		if policy == signingPolicyEnforce {
			return err
		}
		if policy == signingPolicyWarn {
			slog.Warn("plugin market: 包未签名，按 warn 策略放行", "plugin", pluginID)
		}
		return nil
	case err != nil:
		return err
	}
	return nil
}
