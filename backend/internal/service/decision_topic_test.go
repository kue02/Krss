package service

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSplitInterestTopics(t *testing.T) {
	// 去前缀 / 去空 / 去重 / 截断 40 字 / 最多 8 条。
	topics := SplitInterestTopics(`
- 机器学习
• 系统交易
1. 编程实践
12) 独立博客
机器学习
  - 去掉横线
`)
	require.Equal(t, []string{"机器学习", "系统交易", "编程实践", "独立博客", "去掉横线"}, topics)

	// 空段落返回空。
	require.Empty(t, SplitInterestTopics("   \n  "))

	// 超 40 字截断；超 8 条截断。
	long := ""
	for i := 0; i < 50; i++ {
		long += "字"
	}
	many := ""
	for i := 0; i < 10; i++ {
		many += "主题" + string(rune('0'+i)) + "\n"
	}
	parsed := SplitInterestTopics(long)
	require.Len(t, parsed, 1)
	require.Len(t, []rune(parsed[0]), 40)

	parsedMany := SplitInterestTopics(many)
	require.Len(t, parsedMany, 8)
}

func TestParseTopicChoice(t *testing.T) {
	topics := []string{"编程", "交易", "播客"}

	require.Equal(t, "编程", parseTopicChoice(topics, "t0"))
	require.Equal(t, "播客", parseTopicChoice(topics, "t2"))

	// none / 空 / 非法 key / 越界 → 空串。
	require.Empty(t, parseTopicChoice(topics, "none"))
	require.Empty(t, parseTopicChoice(topics, ""))
	require.Empty(t, parseTopicChoice(topics, "t3"))
	require.Empty(t, parseTopicChoice(topics, "x1"))
	require.Empty(t, parseTopicChoice(topics, "t9"))
	require.Empty(t, parseTopicChoice(topics, "NaN"))
}
