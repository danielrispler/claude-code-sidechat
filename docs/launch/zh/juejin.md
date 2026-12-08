# 掘金

- 形式: 文章（技术分享）。发在掘金创作者中心。
- 规则来源: 掘金基本法（存档页）https://juejin.cn/post/6844903448794808328 。该页已标"存档"，最新版指向 https://juejin.cn/book/6844733795329900551 ，那是付费小册，我读不到。所以**下面的规则只按存档页核对，发之前请你对照现行规则再看一遍**。
- 存档页上的要点:
  - 任何推广（招聘、广告、SEO 等）一律禁止，违者删除并处罚。所以不能写成宣传稿，要写成"我做了什么、怎么做的"的技术文。
  - 标题简洁、不夸张、不做标题党；技术名词放在前面，意图在后。
  - 标签要具体，数量适度，依据文章核心内容，而非标题关键词；编辑可能改标签和分类。
  - 原创文章才标"原创"。
- 标签数量: 2021 年官方公告写的是 Lv2/Lv3 最多 2 个、Lv4 以上最多 3 个（https://juejin.cn/post/6981748496491626532），可能已变，以编辑器为准。建议标签: Claude Code、开源、i18n（以编辑器里实际可选的为准）。
- 活跃度: 平台活跃（社区治理公告和近期文章都在更新）。

## 标题

Claude Code 侧边窗口实践：用 Node 本地服务做会话实时翻译与离主上下文提问

## 正文

### 起因

用 Claude Code 写代码时，模型输出和工具调用都是英文。母语不是英文的话，读一遍再追问，往往要切到翻译软件，思路被打断。所以我想在会话旁边开一个窗口，用我的语言同步显示每一轮，也能在那里提问，问答不进主会话的上下文。

### 结构

sidechat 是一个 Claude Code mod（hooks 模块加一个本地 Node 服务）：

1. mod 在每个终端里读取会话的每一轮，交给后台进程。
2. 每个用户一个 daemon，只监听 127.0.0.1，把浏览器窗口的页面和事件流送出去；多个终端的会话在同一个窗口里以标签页展示。
3. 翻译（Mirror）有两条路：macOS 26+ 上用 Apple 本机翻译（Fast，数据不出机器）；Smart 用 Claude Haiku 或 OpenAI 兼容接口。
4. 追问（Ask）走 Claude Fork、Haiku、OpenAI 兼容接口或你自己的命令行工具；还有一个只读的 Investigate，让 Claude 在项目目录里用 Read/Grep/Glob 查代码再回答。

### 几个取舍

- 追问另开一个线程，主会话的上下文不会因此变长。
- 自动翻译默认关闭，要你先同意；换引擎或换 key 时会再问一次，免得在你不知情时花掉额度。
- 哪些内容会发给谁，写在 README 的 "What Sidechat runs, sends and stores" 一节，按功能和引擎列了表。

### 安装

/plugin install sidechat --marketplace danielrispler/claude-code-sidechat

然后在 Claude Code 里输入 /sidechat，在 Language 菜单选语言。

中文 README: https://github.com/danielrispler/claude-code-sidechat/blob/main/README.zh-CN.md
源码（MIT）: https://github.com/danielrispler/claude-code-sidechat

欢迎提 issue 和建议，中文也可以。
