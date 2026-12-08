# HelloGitHub

- 入口: 官网 https://hellogithub.com/ 的"提交项目"（仓库的 issue 配置把提交指向官网，见 https://github.com/521xueweihan/HelloGitHub/blob/master/.github/ISSUE_TEMPLATE/config.yml ；issue 表单 `submit-cn.yaml` 仍在，字段相同）。
- 规则来源:
  - 仓库 README https://github.com/521xueweihan/HelloGitHub : "欢迎推荐或自荐项目"，月刊每月 28 日发布。
  - 提交表单 https://github.com/521xueweihan/HelloGitHub/blob/master/.github/ISSUE_TEMPLATE/submit-cn.yaml : 仅收录 GitHub 开源项目；项目标题最多 50 字，用 20 个左右的字说清它做什么；项目描述 32 到 256 字符；亮点必填；示例代码、截图可选；**请勿使用复制的内容作为项目描述**；先到网站搜索确认没被推荐过。
  - 审核标准 https://github.com/521xueweihan/HelloGitHub/issues/271 : 文档必须有项目介绍、特性、快速开始、版权/协议（README 都有）；自荐项目 star 数是可选标准；Insights 活跃度必选参考。
- 类别下拉里选 "人工智能" 或 "其它"（表单选项: C、C#、C++、CSS、Go、Java、JS、Kotlin、Objective-C、PHP、Python、Ruby、Rust、Swift、其它、书籍、人工智能）。建议 "其它"，因为它是 Claude Code 的辅助工具而不是 AI 项目本身；你可以改。
- 活跃度: 月刊已到第 128 期；仓库 2026-11-27 仍有提交；提交 issue 当天仍在新增（#4817 至 #4819 为 2026-12-08）。
- 提示: 项目创建才几天、star 很少，收录由编辑判断，可能不通过。最早提交日期: 译文 README 合并之后即可；不需要等待期，但 Insights 看活跃度，建议至少等到 2026-12-18，和 awesome-claude-code 同一天。

## 填写内容

**项目地址:** https://github.com/danielrispler/claude-code-sidechat

**类别:** 其它

**项目标题**（34 字）: Claude Code 侧边窗口：用母语实时看会话，追问不进主上下文

**项目描述**（136 字，限 32 到 256）: sidechat 是 Claude Code 的一个插件，在会话旁边开一个浏览器侧边窗口，把每一轮对话实时翻成你选的语言。你可以在窗口里追问，回答不会进入主会话的上下文。macOS 26 以上可用 Apple 本机翻译，也可换成 Claude 或 OpenAI 兼容接口。

**亮点:**
- 追问和翻译都在旁边的窗口里进行，主会话的上下文不增加。
- 任意语言，包括阿拉伯语、希伯来语这类从右到左的文字。
- 每个终端的会话在同一个窗口里按标签页并存；自动翻译默认关闭，换引擎或换 key 会再次征求同意。
- README 里单独一节说明它运行什么、发送什么给谁、保存什么。
- 中文说明: https://github.com/danielrispler/claude-code-sidechat/blob/main/README.zh-CN.md

**示例代码:**

```
/plugin install sidechat --marketplace danielrispler/claude-code-sidechat
/sidechat
```

**截图:** docs/assets/sidechat-window.png（仓库里已有）。
