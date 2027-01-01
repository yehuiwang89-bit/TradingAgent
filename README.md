# TradingAgents 本地投研看板

## TradingAgent 桌面版 · Windows x64

将 `dist/TradingAgent-Setup-2.0.0-x64.exe` 单独发给朋友即可。不要转发项目目录、.env、报告目录或分享链接。安装包未做代码签名，Windows 可能提示未知发布者。请在可信来源核对文件后安装。

1. 安装后双击桌面上的 **TradingAgent**。桌面版内置 Node.js 和 TradingAgents，使用系统的 Microsoft Edge WebView2 运行时。若系统缺失该组件，请按启动提示前往微软下载安装。
2. 点击「新建分析」，填写美股代码、截止日期和自己的 DeepSeek API Key。获取数据和调用模型需要联网，模型费用由各自的 DeepSeek 账户支付。无需启动网页服务或公网分享。
3. 可选「在本机记住密钥」，由 Windows 当前账户加密保存。若密钥有误或需要更换，在「使用说明」中清除后重新输入。请在分析结束后再关闭窗口，关闭窗口不会取消已提交的分析。
4. 报告位于 `%LOCALAPPDATA%\TradingAgent\reports`。在「使用说明」里打开报告文件夹，复制旧的 JSON 或 Markdown 报告后将对应代码加入自选。网页版和桌面版本地报告独立保存。卸载时保留报告并移除已保存的密钥。

### 开发者构建

在 Windows x64 下使用 PowerShell 7 运行 `npm ci` 和 `npm run desktop`。当前构建使用 Node.js v24.18.0、全局 tradingagents 1.0.4、.NET Framework 的 csc、NSIS 3、Python Playwright 和 Chrome。脚本会下载并校验 WebView2 SDK 与 Node.js 许可文件。替换 `desktop/logo.svg` 再构建即可更新桌面、安装程序与窗口图标。

## 网页版启动

需要 Node.js 22 或更高版本。本机已经装好依赖，在项目目录执行 `npm start` 即可。首次复制到其他电脑时，先执行 `npm ci`。

```powershell
cd "C:\Users\31275\Desktop\c\vscodevibe\tradingagent"
npm start
```

打开 [http://127.0.0.1:8767](http://127.0.0.1:8767)。服务仅监听本机。按 Ctrl+C 停止。如果该端口已被占用，在 PowerShell 中先执行 `$env:PORT = "8766"`，再运行 `npm start` 并打开相应端口。

个股行情会联网查询 NAVER 和东方财富。添加自选、手动刷新、查看历史版本均不调用模型。点击「开始分析」「立即生成 AI 深度投研」或「更新 AI 研报」会启动 CLI，可能消耗模型额度。前端无需构建。`npm test` 使用离线测试进程和临时报告目录，不读取真实密钥。

## 配置 DeepSeek 并测试 TSLA

1. 在项目根目录打开 `.env`。若从其他电脑复制项目且文件不存在，先复制 `.env.example` 为 `.env`。只在本机编辑，勿把密钥粘贴到对话、命令行参数或报告里。
2. 在 `DEEPSEEK_API_KEY=` 后填写 [DeepSeek API Key](https://platform.deepseek.com/api_keys)。此项必填。可选的 `TAURIC_API_KEY=` 可留空。看板会直接获取公开数据，填写 [Tauric Key](https://tauric.ai/signup) 后 CLI 还可查询其他资料。
3. 保存文件。服务每次提交任务时重新读取配置，无需重启。在看板点击「新建分析」，输入 `TSLA`，选择截止日期，然后点「开始分析」。无需在网页输入密钥。默认模型为 `deepseek/deepseek-flash`。
4. 看板显示实际运行阶段和已用时间，刷新页面后能继续查看进行中的任务。成功后会自动打开新报告。同一天重复分析使用不同文件名。截止日通过提示词传给模型，历史回溯需自行核对数据的实际日期和引用。

也可以在服务运行时从另一个 PowerShell 窗口发起一次相同的测试。网页和命令行任选一种，避免重复计费。

```powershell
$body = @{ symbol = "TSLA"; date = (Get-Date -Format "yyyy-MM-dd") } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8767/api/tasks" -ContentType "application/json" -Body $body
Invoke-RestMethod "http://127.0.0.1:8767/api/tasks/current"
```

## 本机 CLI

执行 `tradingagents --version` 和 `tradingagents --help` 可检查命令。官方 npm 预编译包 `@tauric/tradingagents@1.0.4` 限定 macOS 和 Linux，Windows 上执行 `npm i -g @tauric/tradingagents` 会返回 EBADPLATFORM。本机使用[同一版本的官方源码](https://github.com/TauricResearch/TradingAgents/tree/v1.0.4)及锁文件编译安装，npm 全局命令链接到 `%LOCALAPPDATA%\Tauric\TradingAgents-1.0.4`，请保留这个目录。

看板在 Windows 上使用 npm 命令对应的 Node 入口，不经 shell。调用参数为 `--model deepseek/deepseek-flash --limit question.time=15m -p "<标的与截止日期等要求>" --json`。直接运行独立 CLI 时，项目的 `.env` 不会由看板代为加载。可参考[模型配置](https://github.com/TauricResearch/TradingAgents/blob/v1.0.4/docs/models.md)和[非交互运行](https://github.com/TauricResearch/TradingAgents/blob/v1.0.4/docs/usage.md)。

看板关闭 CLI 的 Tauric 会话同步，使用独立的本地 CLI 目录 `~/.tauric/tradingagents-dashboard/`。CLI 自身可能保存会话记录。看板将最终回答、来源、公开数据快照、解析出的章节和报告元数据写入 `reports/`。回答标题不符合预期时可查看完整回答。CLI 达到上限、异常退出或没有最终回答时，不写入不完整报告。

## 公开数据与阅读方法

每次分析在调用 CLI 前通过 [public-data.mjs](public-data.mjs) 获取以下资料，无需另购数据服务。历史报告展示当次快照，不自动重查。

- **M1 行情** 来自 Stock Analysis 最近三个月的日线。图表使用实际交易日及美元收盘价，涨跌幅按所选区间首尾计算。模型收到截至所选日期的最近一根日线、单日涨跌幅及可计算的 5、20、50 日均线。行情可能延迟。
- **F1 财务** 读取 Stock Analysis 的最新美元季度财务摘要，保留美元原值，在看板上换算为亿美元。若页面更新日迟于截止日，省略该季度。历史分析不会自动重建更早的披露版本。
- **N1 等新闻** 从 Stock Analysis 和 Yahoo Finance RSS 筛选最近 14 天的相关标题，以纽约日期为准，每个新闻域名最多一条，最多六条。不同媒体可能报道同一事件。模型只收到标题、媒体和日期，页面提供原文链接，部分媒体可能要求订阅。

当公开页面限流、结构变动或没有合适记录时，报告的 `issues` 字段和「分析来源」会列出数据缺口。同一标的同日多次运行时，左侧列表按生成时间区分，新报告排在前面。

## 添加报告

将 UTF-8 文件放在 `reports/` 直属目录。首次加载时从有效、非模拟报告提取代码到 `reports/data/watchlist.json`。之后在自选股中输入代码并按回车或点 +，已加入的代码可用顶栏刷新。手机上点左上角菜单打开自选。移出自选会同步更新财报日历和新闻过滤，保留原文件。重新加入后可在「历史版本」切换。

个股投研在前台时每 20 秒检查价格和分时，休市每 5 分钟检查，切换模块或隐藏标签页时暂停。普通日线缓存 20 分钟，最新报价更新图表末点。盘前盘后显示对应时段的价格与涨跌幅，休市显示最后可得成交及其时段。免费源可能延迟，时间以行情源返回的美东成交时间为准。研报正文、引用和原文保留生成时的快照。

- Markdown 支持 `.md` 和 `.markdown`。建议命名为 `AAPL_2025-06-20.md`。支持标题、列表、表格和代码。文内 HTML、链接、远程图片不执行或加载。可将 [TradingAgents 导出的会话 Markdown](https://github.com/TauricResearch/TradingAgents/blob/v1.0.4/src/cli/transcript-export.ts) 保存到此目录，按原有章节阅读。
- JSON 可参考 [TSLA 示例](reports/TSLA_2025-06-20.json) 和 [NVDA 示例](reports/NVDA_2025-06-18.json)。样例中的价格、评级、置信度和事件均为虚构。导入真实报告时去掉 `demo`，并删除没有来源的字段。
- JSON 格式错误时仍能查看原文。无结构化分析字段的文件按原文显示。日期优先读取报告数据，其次使用文件名中的 YYYY-MM-DD，最后使用文件修改日期（UTC）。只在该目录存放可供本机查看的报告。

### 完整看板的 JSON 字段

| 字段 | 用途 |
| --- | --- |
| `symbol`、`name`、`company`、`exchange`、`date` | 标的代码、中文名、公司名、交易所、YYYY-MM-DD |
| `demo` | 布尔值，设为 true 标记模拟报告 |
| `rating`、`confidence`、`summary` | 评级、0 到 100 的数值、结论摘要 |
| `prices` | 可选。以报告日结束的近 30 个自然日美元价格，按时间先后等间隔排列，30 到 5000 个正数。涨跌幅按所选区间首尾计算 |
| `bull`、`bear` | 多空论点，各为字符串数组或一段文本 |
| `fundamentals`、`technical`、`news`、`sentiment` | 各分区可填文本，或包含 `signal`、`text`、`detail` 的对象 |
| `risk` | 风险提示文本 |

也能读取部分旧版分析状态字段，包括 `company_of_interest`、`trade_date`、`final_trade_decision`、`investment_debate_state.bull_history` 和 `bear_history`、`fundamentals_report`、`market_report`、`news_report`、`sentiment_report`、`risk_debate_state.judge_decision`。支持单个日期键包裹的状态对象。没有显式评级时仅识别结论末句中的明确方向。

## 本地接口

没有评级的报告在列表和核心结论中显示「待评估」，尚无研报时显示「待分析」。点击正文中的引用编号会定位并高亮对应来源，悬停可查看标题。新闻编号旁的 ↗ 会在新标签页打开来源。

详情右上角的「删除」会先列出标的、日期和文件名。确认后永久删除对应的本地文件，不经过回收站。

| 请求 | 行为 |
| --- | --- |
| `GET /api/watchlist` | 返回自选及最新评级、生成时间、归档份数 |
| `POST /api/watchlist` | 传入 `{"symbol":"NVDA"}`，代码自动大写去重 |
| `DELETE /api/watchlist/NVDA` | 仅移出自选 |
| `GET /api/quotes/batch?symbols=NVDA,TSLA` | 批量报价，每批最多 100 个代码 |
| `GET /api/stocks/NVDA/live` | 报价、分时、日线和最近 30 份新闻归档中最多 3 条匹配情报 |
| `GET /api/reports/by-symbol/NVDA` | 按生成时间倒序返回单股历史版本 |
| `GET /api/reports` | 按生成时间倒序返回列表元数据 |
| `GET /api/reports/TSLA_2025-06-20.json` | 按文件名读取。中文文件名使用 encodeURIComponent。返回元数据、原文 raw、解析后的 content 和 Markdown 的渲染结果 html |
| `DELETE /api/reports/{filename}` | 仅允许精确匹配 reports 目录下的普通 Markdown 或 JSON 文件。成功返回 200 和 deleted 文件名，不存在或文件名非法返回 404。接口直接执行删除，二次确认由看板提供 |
| `POST /api/tasks` | 以 application/json 发送 `{"symbol":"TSLA","date":"2025-06-20"}`。受理返回 202，缺密钥或参数错误返回 400，已有正在运行的任务返回 409 |
| `GET /api/tasks/current` | 当前或最近一项任务，状态为 running、completed 或 failed。完成后附 filename，失败时附安全提示。服务重启后任务状态清空，已保存报告保留 |

Tesla、NVIDIA 和 SpaceX 侧栏图标来自 [Simple Icons](https://github.com/simple-icons/simple-icons)，SPCX 详情页使用 [Financial Modeling Prep 的 SpaceX 股票标志](https://financialmodelingprep.com/image-stock/SPCX.png)。商标归相应权利人所有。

## 宏观经济与跨市场行情

打开「宏观经济」后，页面在前台每 15 秒检查行情。免费接口可能延迟，卡片下方显示上游实际报价时间（美东时间）。行情和 AI 定调分开刷新，价格变化不会自动触发付费分析。美股倒计时按 [NYSE 常规交易日历](https://www.nyse.com/trade/hours-calendars) 计算，覆盖 2026–2029 年的节假日和提前收盘日，临时停市以交易所通知为准。倒计时不适用于期货和比特币。

- 标普 500、纳斯达克 100、COMEX 黄金和 NYMEX WTI 原油均为东方财富连续期货报价。涨跌幅按前结算价计算，仅有日线时按前收盘计算。美东 18 点起的夜盘记入下一交易日。连续合约换月可能造成跳空。
- 比特币使用 Coinbase BTC/USD 现货，备用 Bitstamp，日涨跌按同一交易所的 UTC 前收计算。Windows 如已开启本机回环代理，交易所公开请求会使用它，无需提供交易所密钥。交易所不可用时保留上次成交，首次加载无缓存时可回退至 FRED CBBTCUSD 日线。
- 点击任意行情可查看历史趋势、数据来源与 TradingView 链接。五项新增行情独立展示，不改变 AI 宏观定调原有的 E1–E9 证据口径。

## 情报新闻与 Gemini 同步

同步助手 1.2.0 可在指定 Gemini 对话开启「每日自动同步 · 22:20」。保持 Chrome 运行且已登录即可，无需常驻看板。看板关闭时暂存在扩展中，打开新版看板后自动补传，按日期和正文去重。详见[重试机制和使用说明](browser-extension/README.md#每日自动同步)。

启动本机服务后，从「全局设置」复制同步地址。浏览器扩展按 [加载说明](browser-extension/README.md) 安装，也可在「情报新闻」点击加号粘贴原文。网页服务端口由 `PORT` 指定，桌面端由 `TRADINGAGENT_PORT` 指定，默认均为 8767。桌面端端口被占用时自动选择空闲端口，请核对插件地址。

升级后运行 `npm ci` 并重启服务，在扩展页重新加载同步助手。插件按研报日期归档。可直接获取的 PDF 附件按原始字节保存，独立画布和普通回复分别按页面打印样式或正文生成 PDF。打印需要本机 Chrome 或 Edge，使用隔离的无头浏览器，不加载原网页脚本和外部资源。PDF 与每个版本的 JSON 同名保存，仅在本地处理。

新闻模块复用现有 DeepSeek Flash 配置，调用 JSON 接口拆解正文、引用和本机自选代码。归档位于 `reports/news_briefs/`，Windows 桌面端位于 `%LOCALAPPDATA%\TradingAgent\reports\news_briefs\`。原文、来源和结构化结果按日期保留各版本，均为本机明文文件。只向可信的本机页面和扩展开放使用环境。访客分享不提供新闻服务。

- `GET /api/news/health` 返回服务状态与版本。
- `POST /api/news/import` 接收 JSON，包含 `source`、`pageUrl`、`capturedAt`、`reportDate`、`rawMarkdown`、`citations`（每项包含 `title`、`url`）。扩展同步还会发送 `pdf` 对象，`kind` 可选 `original`（`content` 为 Base64）、`canvas`（`content` 为 HTML）、`text`（使用同步正文）。默认返回完整结果。加 `?async=1` 则先保存原文，返回 202 和 `id`，通过 `GET /api/news/status?id=...` 获取进度和条数。
- `GET /api/news/dates` 按日期降序返回列表，`?sync=1` 另含最后一次导入的日期、时间及处理状态。
- `GET /api/news/latest` 返回最近报告日期的最新版本，`GET /api/news/by-date?date=YYYY-MM-DD` 返回指定日期的最新版本。
- `DELETE /api/news/by-date?date=YYYY-MM-DD` 删除指定日期的所有版本。
