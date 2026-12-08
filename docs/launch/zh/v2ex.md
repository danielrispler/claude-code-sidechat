# V2EX 分享创造

- 节点: https://www.v2ex.com/go/create
- 规则页: https://www.v2ex.com/about (最后修订 2025-07-27)
- 活跃度: 节点页显示 40,108 个主题，最新帖子在几小时内发出，多数是作者自己发的独立工具。
- 对本帖相关的规则: 不全文转载只发链接；尊重原创；"请不要把 AI 生成的内容发送到这里"。节点页没有单独的自荐规定。
- 标题长度: 规则页没有写；以下标题控制在 30 字内。
- **发之前**: 这份草稿由代理起草。V2EX 不接受 AI 生成的内容，请用自己的话改写后再发。

## 标题

做了个 Claude Code 插件：在侧边窗口里用母语看会话，还能随口追问

## 正文

读英文输出的 Claude Code 会话，我自己常常要在翻译器和终端之间来回切。所以做了 sidechat，一个 Claude Code 的 mod。

装好之后在会话里输入 /sidechat，浏览器里会弹出一个侧边窗口：

- 每一轮对话都会翻成你选的语言，中文、西语、阿拉伯语都行，从右到左的文字也能正常排版。
- 可以在窗口里直接追问"刚才那段为什么这么改"，回答不会写进主会话的上下文。
- macOS 26 以上可以用 Apple 自带的本地翻译，数据不出本机，也不花钱；也可以换成 Claude Haiku 或任意 OpenAI 兼容接口。追问还能交给你已经在用的命令行工具。

它会读你的会话内容，所以我把"运行了什么、发给了谁、存了什么"单独写成了 README 里的一节，服务只监听 127.0.0.1。没选的引擎不会收到任何内容。

安装: /plugin install sidechat --marketplace danielrispler/claude-code-sidechat

中文说明: https://github.com/danielrispler/claude-code-sidechat/blob/main/README.zh-CN.md
仓库: https://github.com/danielrispler/claude-code-sidechat

MIT 协议。欢迎用中文提 issue。
