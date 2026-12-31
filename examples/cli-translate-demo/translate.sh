#!/bin/sh
# cli-json 示例命令：翻译通道（contract = translate）。
#
# 宿主在每次调用时短生命周期拉起本脚本：
#   - 请求 JSON 从 stdin 读入，报文形状：
#       { "request": { "texts": [...], "targetLang": "...", "sourceLang": "..." },
#         "settings": { ...插件自己的 settings.json... } }
#   - 响应 JSON 写到 stdout：
#       { "texts": ["译文一", "译文二"] }
#     失败时可写 { "errorCode": "upstream_error", "error": "可读原因" }；
#     非零退出码 + stderr 也会被映射成结构化错误。
#
# 演示脚本不依赖外部 JSON 工具：把 stdin 读完（丢弃），回一条固定示例译文。
# 真实命令可在这里调本地翻译二进制 / 本机已装的翻译 CLI。
cat >/dev/null

printf '{"texts":["示例译文：来自 cli-json 演示命令"]}\n'
