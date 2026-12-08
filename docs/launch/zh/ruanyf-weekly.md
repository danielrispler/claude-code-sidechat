# 阮一峰《科技爱好者周刊》

- 入口: 在 https://github.com/ruanyf/weekly/issues 新开 issue。
- 规则来源: 仓库 README https://github.com/ruanyf/weekly : "欢迎投稿文章/软件/资源，请提交 issue"。**没有写更细的规则或模板**（`.github` 目录不存在）。标题格式是我从最近的 issue 观察到的约定，不是明文规则: 以"【开源自荐】名称：一句话"或"【工具自荐】…"开头，例如 #14541、#14540。正文用项目地址、简介、主要特性几段。
- 活跃度: 每周五发布，最新为第 422 期；2026-12-08 当天仍有新的自荐 issue（#14540 至 #14542）。
- 注意: 周刊是编辑精选，不保证收录；已有 Claude Code 相关自荐可见。每个项目一条 issue。
- 最早日期: 译文 README 合并后即可；不设等待期。

## 标题

【开源自荐】sidechat：在 Claude Code 旁边开个窗口，用母语看会话、随口追问

## 正文

- **项目地址**：https://github.com/danielrispler/claude-code-sidechat
- **中文说明**：https://github.com/danielrispler/claude-code-sidechat/blob/main/README.zh-CN.md
- **开源协议**：MIT

### 项目简介

sidechat 是 Claude Code 的一个 mod（插件）。在会话里输入 /sidechat，会在浏览器里打开一个侧边窗口：每一轮对话实时翻成你选的语言，任意语言都行，阿拉伯语等从右到左的文字会自动反向排版；窗口里还有一个提问框，用来追问刚才发生的事，问答不会进入主会话的上下文。

### 主要特性

- **Mirror（镜像）**：逐轮翻译。Fast 在 macOS 26 以上用 Apple 本机翻译，数据不出本机；Smart 用 Claude Haiku 或 OpenAI 兼容接口。
- **Ask（追问）**：由 Claude Fork、Haiku、OpenAI 兼容接口，或你已经在用的命令行工具回答。
- **Investigate（查代码）**：只读地翻看项目文件再回答。
- **会话标签页**：多个终端的会话在同一个窗口里并存。
- **透明**：README 单独一节写明运行什么、发送给谁、保存什么；本地服务只监听 127.0.0.1。

### 安装

```
/plugin install sidechat --marketplace danielrispler/claude-code-sidechat
```
