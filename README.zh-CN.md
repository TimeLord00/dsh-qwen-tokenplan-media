# dsh-qwen-tokenplan-media

<p>
  <img src="assets/icon-180.png" width="96" height="96" alt="dsh-qwen-tokenplan-media 图标">
</p>

[English](README.md) · [更新日志](CHANGELOG.md) · [许可证](LICENSE)

DeepSeek Harness 的社区媒体生成插件：使用 **千问 Token Plan 渠道**、其他自定义渠道或 **DSH 已配置的模型渠道**，在对话中生成图片、视频、语音，以及转写音频。它是独立插件，不修改 DSH 自身的模型设置，也不改动其他插件。

> 当前版本：0.2.0。面向 DSH `0.4.x`（已在 `0.4.0-rc.2` 上开发和测试），需要 Node.js ≥ 20。设置页面目前为中文界面。

## 功能

- **图片**：原生同步（Token Plan 官方图像接口）、原生异步任务（按渠道支持情况，实验性）、OpenAI 兼容 `/images/generations`（可选通道）。支持 `qwen_media_generate_image` 生成与编辑，最多 3 张参考图（`image_paths` 工作区本地文件或 `image_urls`），按模型支持情况传递 `negative_prompt`、`seed`、`watermark`、`prompt_extend`。
- **视频**：原生异步（Token Plan 推荐，提交后轮询任务）、原生同步（按渠道支持）、OpenAI 兼容 `/videos`（实验性，可用高级端点覆盖）。支持文生视频、首尾帧与参考图/视频/音频生成（模型支持情况取决于渠道，最多 8 项参考素材）。
- **语音合成（TTS）**：原生同步（`qwen-audio-3.0-tts-plus` 等）、OpenAI 兼容 `/audio/speech`。默认音色 `longanhuan_v3.6`、格式 `mp3`、采样率 22050 Hz。
- **语音转写（ASR）**：原生同步（Token Plan 的 `qwen-audio-3.0-asr-flash`，≤5 分钟）、OpenAI 兼容 `/audio/transcriptions`，以及标准 DashScope 文件异步转写（仅支持该端点的非 Token Plan 渠道与公网 URL）。输入支持公网 `audio_url`、当前会话工作区内的 `audio_path` 或 `audio_base64`。
- **说话人分离**：当所选模型为 `qwen-audio-3.1-asr-flash` 或 `qwen-audio-4-asr` 且渠道支持时，`speaker_diarization=true` 会发送对应的分离参数并解析 `speaker_id`。**Token Plan 官方当前只列 `qwen-audio-3.0-asr-flash`，它不支持说话人分离**；需要另建标准 DashScope/百炼按量渠道，或使用本地说话人分离插件。
- **渠道管理**：设置页可以选择 DSH 已配置的模型提供商（复用其 `baseURL` 和凭据引用，不在本插件重复保存 Key），也可以新增自定义渠道。配置后可以一键测试连接与鉴权（不扣生成额度）。
- **默认配置**：每个渠道可分别设置默认模型、默认协议、默认图片规格、默认视频规格、TTS 默认音色/格式/采样率和 ASR 默认参数。
- **先问规格**：当用户未明确说图片长宽比/分辨率或视频长宽比/分辨率/时长时，工具不会擅自生成，而是返回 `needs_user_input`；助手必须先询问用户。默认规格（图片 `1:1`、`1K`；视频 `16:9`、`480P`、`5s`）仅在用户明确接受后通过 `use_defaults=true` 使用，并且都可以在设置页修改。
- **还原真实文件类型**：生成的图片在工具结果中保留实际文件类型（例如 `image/png`），DSH 归一化后的附件类型单独报告，不再把 PNG 标成 `image/jpeg`。

## 安装到 DSH

通过 GitHub 使用 DSH CLI 安装：

```sh
dsh plugin --profile <profile> add github:TimeLord00/dsh-qwen-tokenplan-media
```

需要可复现安装时可以锁定提交：

```sh
dsh plugin --profile <profile> add github:TimeLord00/dsh-qwen-tokenplan-media#<commit-sha>
```

也可以在 DSH 的 **插件 → 添加插件** 中填入 `https://github.com/TimeLord00/dsh-qwen-tokenplan-media`，或选择本地目录添加为 bundle。安装后如未自动启用，请在插件管理中启用。

启用后打开 **设置 → 千问多模态**（插件在 DSH 设置的 `settings.section` 槽中提供页面，面向 DSH 0.4.x）。插件没有构建步骤，源码安装即可用。

本地开发时可直接对目录做语法与逻辑检查：

```powershell
cd dsh-plugins/dsh-qwen-tokenplan-media
npm test
npm run check
```

## 首次配置（推荐步骤）

1. 在 **设置 → 千问多模态**，选择左侧默认的“千问 TokenPlan（自定义渠道）”，填写 API Key。Token Plan 模型调用使用 `sk-sp-` 开头的 Key（会扣套餐 Credits）；如果改用 Harness 权益 MCP，则按官方要求用 `sk-ws-` 按量 Key，两者不要混用。
2. 点击 **保存渠道** 或 **保存并测试**。Key 只写入 DSH 的凭据服务 `credentials`（具体存储方式由 DSH 凭据服务决定），不写入插件配置文件，也不会回显；插件设置文件只有渠道结构、模型、协议和默认规格。
3. 点击 **测试渠道**：插件只做不消耗生成额度的安全检查（OpenAI `/models` 和/或原生任务查询伪 ID），显示连接、鉴权和 DSH 凭据解析结果。它不能验证某个模型的生成权限或余额；第一次真实生成才验证这些。
4. 若要使用 DSH 已经配置的模型渠道，点击 **+ 新建渠道**，把“渠道来源”改为 **DSH 已配置的模型渠道**，选择对应的 DSH 提供商并保存。插件会读取该渠道的 baseURL 与凭据引用；不会复制或导出 Key。
5. 需要其他网关时新增自定义渠道，填写 Base URL 和 API Key；非标准路径可在“高级：端点覆盖”中指定完整 URL。

### 协议与模型说明

#### Token Plan 个人版媒体模型清单

以下清单按 [Token Plan 个人版订阅与权益](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview) 页面当前列出的模型同步（2027-01-01 核对）。在 **设置 → 千问多模态** 中选择 Token Plan 默认渠道时，四个模型字段使用下拉框，只显示这份个人版清单，并附带“自定义模型 ID…”入口；团队版、按量付费渠道及其他自定义网关仍可填写自己的模型 ID。

| 类别 | 模型 ID | 插件能力 |
| --- | --- | --- |
| 图片 | `qwen-image-3.0-pro`、`qwen-image-3.5`、`wan2.7-image`、`wan2.7-image-pro` | 图片生成 / 编辑（`qwen_media_generate_image`） |
| 视频 | `wan3.0-video`、`happyhorse-1.1-t2v`、`happyhorse-1.1-i2v`、`happyhorse-1.1-r2v`、`happywan` | 视频生成（`qwen_media_generate_video`） |
| 语音合成 | `qwen-audio-3.0-tts-plus` | 单向 TTS（`qwen_media_text_to_speech`） |
| 语音识别 | `qwen-audio-3.0-asr-flash` | ≤5 分钟音频转写（`qwen_media_transcribe_audio`，不支持说话人分离） |
| 实时语音对话 | `qwen-audio-3.0-realtime-plus` | 已纳入模型目录供识别；使用 WebSocket 实时会话，**不接入**当前单向 TTS/ASR 工具，避免误发到同步接口 |

个人版页面里的纯文本/视觉模型（`auto`、`qwen4-*`、`qwen3.*`、DeepSeek、GLM、`decision-model` 等）继续在 DSH 的模型设置里配置，不由本媒体插件管理。

| 能力 | 原生同步 | 原生异步 | OpenAI 兼容 |
| --- | --- | --- | --- |
| 图片 | ✅ Token Plan 官方确认 | 按渠道支持，实验性；默认推导到 `text2image/image-synthesis`，可覆盖 | `/images/generations`，实验性，取决于网关；参考图以顶层 `image` 扩展字段发送，不使用 `/images/edits` multipart |
| 视频 | 按渠道支持 | ✅ Token Plan 官方确认（`/video-generation/video-synthesis` + 任务轮询） | `/videos`，实验性，取决于网关 |
| TTS | ✅ Token Plan 官方确认 | ❌（插件会提示不支持） | `/audio/speech`，取决于网关 |
| ASR | ✅ Token Plan 官方确认（3.0，≤5 分钟，无说话人分离） | 仅标准 DashScope 文件转写等支持异步的渠道（需要公网 URL）；Token Plan 无此端点 | `/audio/transcriptions`，取决于网关 |

Token Plan 官方文档确认的媒体接口是原生图像、原生视频、原生 TTS 和原生 ASR；**官方仅确认文本模型的 OpenAI/Anthropic 兼容接入，未确认 OpenAI 兼容媒体端点**。因此 OpenAI 兼容媒体通道在界面和工具结果中标记为实验性/按渠道支持。选择通道前请以实际渠道文档为准。Qwen 图像模型经 OpenAI 兼容网关调用时，文生图与参考图编辑共用 `/images/generations`：传参考图时在顶层放 `image`（单图为字符串，多图为字符串数组；URL 或 `data:{MIME};base64,{data}`，Qwen-Image 3.0 最多 3 张），不要把 multipart 表单发到 `/images/edits`。`qwen-image-3.0*/3.5/2.1` 的输出总面积上限为 2048×2048，编辑时不要选择 4K。

### 规格校验与已知限制

- 图片默认规格下拉框使用官方五组宽高比 `1:1 / 16:9 / 9:16 / 4:3 / 3:4` 和 `1K / 2K / 4K`，实际请求直接使用官方推荐像素表（不再按长边做近似缩放）：例如 `16:9` 的 1K 是 `1696x960`、2K 是 `2688x1536`；`1:1` 的 1K/2K/4K 分别是 `1280x1280`、`2048x2048`、`4096x4096`。也可以通过 `size` 或 `width`+`height` 直接指定像素，但仍会校验模型的总像素范围、比例范围与是否带参考图。
- 图片模型限制：`qwen-image-*` 支持 `1K/2K`，总像素 `512×512–2048×2048`、比例 `1:8–8:1`；`wan2.7-image` 支持 `1K/2K`，总像素 `768×768–2048×2048`、比例 `1:8–8:1`；`wan2.7-image-pro` 只有**无参考图的文生图**支持 `4K`（总像素 `768×768–4096×4096`），带参考图/编辑最高 `2K`。未知自定义模型按更宽松的上限校验，但仍建议遵守模型文档。
- 视频：`HappyHorse` 支持 `480P/720P/1080P`、3–15 秒，比例 `16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 4:5 / 5:4 / 9:21 / 21:9`（不支持 `adaptive`）；`wan3.0-video` 支持 `480P/720P/1080P`、`-1` 或 2–30 秒，比例 `adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16`；`happywan` 支持 `480P/720P/1080P`、`-1` 或 2–45 秒，比例同 wan3；`happywan-prime` / `happywan-prime-us` 另支持 `4K`，且只有 4K 可选 `UHD`、`DCI`（17:9）比例。设置页会列出完整的官方规格并把当前模型不支持的选项置灰；未知自定义模型按四档分辨率与完整列表校验。
- 视频像素参考表来自 HappyWan：例如 `16:9` 的 480P/720P/1080P/4K 为 `854x480 / 1280x720 / 1920x1080 / 3840x2160`，`1:1` 的 1080P 为 `1440x1440`，`DCI 4K` 为 `4096x2160`；该表用于 OpenAI 兼容视频请求体的 `size` 推导，原生接口按官方 `resolution` + `ratio` 传参。
- 切换模型或视频分辨率时，设置页会自动把不再受支持的默认项调整为当前模型的合法值（例如从 `wan2.7-image-pro` 切到 `qwen-image-3.5` 时从 `4K` 收敛到 `2K`；从 4K 切到 1080P 时把 `UHD`/`DCI` 收敛回 `16:9`），避免保存时才被后端拒绝。
- Token Plan 的 ASR 是同步、单次 ≤5 分钟；较长或需要说话人分离的音频请使用标准 DashScope 按量渠道（`qwen-audio-3.1-asr-flash` / `qwen-audio-4-asr` / 文件转写）或 `dsh-voice-to-text` 等本地/多引擎插件。本插件不会把 `qwen-audio-3.0-asr-flash` 的结果标成已做说话人分离。
- 异步任务在等待时间（默认 90 秒，可传 `wait_seconds` 0–600）内未完成时，工具返回 `status: "pending"`、`taskId` 与 `resume` 指引；之后用 `qwen_media_task_status` 查询，不要重复提交同一生成请求。标准 DashScope 文件转写的 `transcription` 任务同样支持续查与说话人结果解析；Token Plan 原生 ASR 是同步接口，不支持异步任务。
- 媒体文件默认保存到当前会话工作区的 `qwen-media-output/`，可用 `output_dir` 改到会话工作区内的其他目录；拒绝写到工作区外。生成图片在支持图片的对话模型下会同时以附件形式展示。
- 返回的临时媒体 URL 下载时不携带 API Key，避免把凭据发送到第三方 CDN。
- 媒体下载仅允许 `http(s)` 重定向且最多 5 跳；跨域跳转会移除 `Authorization`、`Proxy-Authorization` 和 `Cookie`，读取响应与等待任务都响应取消信号。
- 图片、视频、TTS、ASR 的采样率限制为 `8000–96000` 的整数；不支持的协议组合（例如 TTS 异步、Token Plan 转写异步）、空模型名、非 `http(s)` 或含内嵌凭据/查询参数的 URL 会在保存渠道时被拒绝。异步任务完成产物按任务 ID 使用确定性文件名，重复查询不会重复生成副本。

## 对话中如何使用

安装并配置渠道后，直接对助手说，例如：

- “用千问多模态画一只在窗台晒太阳的橘猫。”（由于没提规格，助手会先问你图片长宽比与分辨率；也可以直接说“1:1、2K”。）
- “帮我生成一段 8 秒、16:9、720P 的海边日落视频。”
- “用默认规格生成一张图。”当用户明确说“用默认”时，助手才会传 `use_defaults=true`。
- “把这段音频转成文字：`https://.../meeting.wav`，识别语言为中文。”（Token Plan 3.0 只转写文字，不区分说话人。）

工具列表（助手自动调用，无需手动拼 HTTP 请求）：

| 工具 | 用途 |
| --- | --- |
| `qwen_media_list_channels` | 列出已配置渠道、默认模型/协议/规格 |
| `qwen_media_generate_image` | 图片生成/编辑；缺规格返回 `needs_user_input` |
| `qwen_media_generate_video` | 视频生成/参考素材；缺规格返回 `needs_user_input`；异步 pending 可续查 |
| `qwen_media_text_to_speech` | TTS，保存音频文件 |
| `qwen_media_transcribe_audio` | 音频转写（URL/本地文件/base64）；可选说话人分离（需支持模型与渠道）；标准异步文件转写返回 pending |
| `qwen_media_task_status` | 查询 pending 的图片、视频、音频或转写任务并下载/解析产物到工作区 |
| `qwen_media_test_channel` | 对渠道做不扣生成额度的连接/鉴权测试 |

## 文件与架构

```
dsh-qwen-tokenplan-media/
  index.js              Host 入口（tools + 同源受保护 routes）
  client.js             设置页（React.createElement，无 JSX/打包依赖）
  cordis.patch.yml      bundle 插入行
  package.json          DSH bundle/client 元数据
  locale/zh.json, en.json
  src/config.js         渠道/模型/协议/默认值结构与归一化
  src/store.js          插件配置 JSON 原子读写（~/.dsh/storages/...）
  src/channels.js       DSH provider 解析、凭据状态、客户端状态
  src/builders.js       各协议的 URL/请求体构造与响应解析
  src/http.js           有界网络读取、超时/取消、错误处理
  src/specs.js          图片/视频规格映射、校验、追问结果
  src/engine.js         生成、轮询、下载、TTS、ASR、安全探测
  src/tools.js          7 个模型工具及输出渲染
  src/routes.js         设置页使用的同源 JSON API（auth: required）
  test/core.test.mjs    离线单元测试（模拟 fetch）
  assets/               由 icon.svg 渲染的位图图标
  README.md             英文说明
  README.zh-CN.md       中文说明
  CHANGELOG.md          更新日志
  LICENSE               MIT 许可证
```

设置页接口位于 `/api/dsh-qwen-tokenplan-media/*`，由 DSH Web 服务以 `auth: "required"` 注册，要求已登录的同源会话；不提供跨域匿名访问。

## 安全注意事项

- 不要把 API Key 写入 `config.json`、对话、日志或代码。插件只把 Key 交给 DSH `credentials` 服务；UI 只拿掩码/已配置状态。
- 测试接口不会真调用计费生成；但生成接口会真实调用所配置的渠道并按其计费规则扣费，请确认渠道与额度。
- Token Plan 套餐的 `sk-sp-` Key 仅用于交互式智能体调用；不要把该 Key 用于自定义应用后端或批量脚本。视频/图片生成前请留意额度与用户意图。
- 若在共享机器上使用，自定义项目凭据引用名由插件按渠道 ID 生成（默认渠道为 `QWEN_TOKENPLAN_MEDIA_API_KEY`，其它渠道为 `QWEN_MEDIA_KEY_<ID>`）；插件拒绝使用或删除外部凭据引用（如 DSH 渠道的 Key），不会覆盖其他密钥。
- 提示词、参考素材和音频会发送到你所配置的提供商，请先阅读其数据处理条款，再决定是否发送敏感内容。

## 测试

`test/` 下的 Node 单元测试使用模拟 `fetch`，不访问真实 API、不消耗真实额度。覆盖配置归一化与保存校验、规格映射/追问、原生/兼容协议请求体与解析、同步/异步生成流程、异步转写续查与说话人解析、TTS/ASR、脱敏设置读取与凭据隔离、跨域重定向不转发凭据、确定性任务产物、HTML 假阳性探测和设置路由。

```powershell
npm test
npm run check
```

## 免责声明与许可证

本插件是非官方社区项目，与 DeepSeek、阿里云/千问官方无隶属或背书关系。Token Plan 的模型目录、限制与接口可能变化，本说明中的表格为 2027-01-01 核对结果，请以官方文档为准。

[MIT](LICENSE) © 2027 TimeLord00
