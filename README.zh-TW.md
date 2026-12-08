[English](README.md) · [简体中文](README.zh-CN.md) · [Español](README.es.md) · [Português](README.pt-BR.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Русский](README.ru.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [العربية](README.ar.md) · 繁體中文 · [עברית](README.he.md)

# claude-code-sidechat

![Sidechat 視窗與 Claude Code 工作階段並排](docs/assets/sidechat-window.png)

Sidechat 是 Claude Code 的即時翻譯、側邊瀏覽器視窗，以及不汙染主工作階段的問答助手：支援任何語言，也支援由右至左的文字。它會在側邊視窗以你的語言（或簡單英文）映照每一輪對話，並回答關於目前工作階段的追問，且不會在主工作階段的上下文中加入任何內容。

## 安裝

```
/plugin install sidechat --marketplace danielrispler/claude-code-sidechat
```

接著在 Claude Code 中執行 `/sidechat`，視窗就會開啟。在 **Language** 選單中依母語名稱選擇目標語言，或選擇 **Other…** 後輸入語言名稱或代碼。

其餘內容（引擎、傳送與儲存的資料、設定）請見[英文 README](README.md)。

譯自英文；歡迎指正。 歡迎以繁體中文提交 issue。
