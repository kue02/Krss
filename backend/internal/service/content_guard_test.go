package service

import "testing"

func TestIsErrorOrEmptyContent(t *testing.T) {
	if !IsErrorOrEmptyContent("正常标题", "") {
		t.Fatal("空正文应跳过")
	}
	if !IsErrorOrEmptyContent("正常标题", "<p> </p><script>x</script>") {
		t.Fatal("去标签后为空应跳过")
	}
	if !IsErrorOrEmptyContent("404 Not Found", "<p>页面走丢了</p>") {
		t.Fatal("错误页标题 + 短正文应跳过")
	}
	if !IsErrorOrEmptyContent("正常标题", "<p>请完成验证码后继续访问</p>") {
		t.Fatal("短正文含验证码标记应跳过")
	}
	if !IsErrorOrEmptyContent("正常标题", "<p>Please enable JavaScript to continue.</p>") {
		t.Fatal("短正文含 JS 拦截标记应跳过")
	}
	// 正常长文里讨论 404 / 验证码不应误伤。
	longBody := "<p>本文详细讨论了 HTTP 404、验证码和页面不存在等错误页的设计历史与排查方法。</p>"
	for i := 0; i < 8; i++ {
		longBody += "<p>这是一段正常正文，包含足够多的文字来通过长度判断，避免被误判成错误页。</p>"
	}
	if IsErrorOrEmptyContent("HTTP 404 排查", longBody) {
		t.Fatal("正常长文不应被误判为错误页")
	}
	if IsErrorOrEmptyContent("正常标题", "<p>这是一段正常的短内容，只有几十个字，但没有错误标记。</p>") {
		t.Fatal("正常短正文不应被误判为错误页")
	}
	if !IsErrorOrEmptyContent("正常标题", "<p>点击这里 阅读原文 关注我们 扫码领取优惠码</p>") {
		t.Fatal("纯导航/互动诱导噪声页应跳过")
	}
	if IsErrorOrEmptyContent("教程：Go 并发入门", "<p>教程：Go 并发入门</p>") {
		t.Fatal("带冒号的短真实正文不应被纯噪声规则误伤")
	}
	// 长文里出现一次促销/版权词，不能因为整篇被压成一行匹配噪声规则就误判为纯噪声。
	article := "<p>这是一篇正常的深度评测文章，开头介绍测试环境与方法。</p>" +
		"<p>作者还提到商家目前有限时优惠，但这只是正文中的一句背景信息。</p>" +
		"<p>随后文章详细比较了五款设备的续航、性能与实际体验，并给出了明确结论。</p>"
	if IsErrorOrEmptyContent("五款设备深度评测", article) {
		t.Fatal("含促销词的长真实正文不应被误判为纯噪声")
	}
}
