# dsh-qwen-tokenplan-media

<p>
  <img src="assets/icon-180.png" width="96" height="96" alt="dsh-qwen-tokenplan-media icon">
</p>

[简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)

A community plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) that gives your agent **image generation, video generation, speech synthesis (TTS) and audio transcription (ASR)**.

It speaks the native media APIs of the **Qwen Token Plan** personal plan, and can also reuse a **DSH-configured model provider** or any **custom OpenAI-compatible gateway**. It is a standalone bundle: it does not change DSH's own model settings and does not modify other plugins.

> Version 0.2.0 · targets DSH `0.4.x` (developed and tested on `0.4.0-rc.2`) · Node.js ≥ 20
> The settings panel UI text is currently in Chinese.

## Highlights

- **One plugin, four modalities** — 7 model-facing tools cover images, video, TTS, ASR, async task polling, channel listing and safe channel probes.
- **Spec-first generation** — when the user has not stated the aspect ratio, resolution or video duration, the tools return `needs_user_input` instead of guessing. Defaults are used only after the user explicitly accepts them (`use_defaults=true`).
- **No duplicate credentials** — API keys are stored only through DSH's `credentials` service. A channel can reuse an existing DSH provider's base URL and credential reference.
- **Model-aware validation** — the plugin checks official aspect-ratio/resolution sizes and each model's pixel, duration and ratio limits before calling a paid API.
- **Workspace-confined output** — generated files are saved inside the current session workspace (`qwen-media-output/` by default), and images are attached to the reply when the active model accepts image input.
- **Lossless tool results** — generated media keeps its real file type (for example `image/png`), while DSH's normalized attachment type is reported separately.

## Features

| Capability | What the plugin does |
| --- | --- |
| **Images** | Generate and edit images. Native synchronous API (Qwen Token Plan's confirmed image endpoint), native asynchronous tasks (experimental, depends on the channel), and OpenAI-compatible `/images/generations` (experimental, depends on the gateway). Up to 3 reference images via `image_paths` (workspace-local) or `image_urls`. Supports `negative_prompt`, `seed`, `watermark` and `prompt_extend` where the model supports them. |
| **Video** | Text-to-video, first/last-frame and reference image/video/audio generation (model dependent, up to 8 media items). Native async submit-and-poll (recommended for Token Plan), native sync (depends on the channel), and OpenAI-compatible `/videos` (experimental). |
| **Speech synthesis** | Native sync TTS (`qwen-audio-3.0-tts-plus` and others) and OpenAI-compatible `/audio/speech`. Defaults: voice `longanhuan_v3.6`, format `mp3`, 22050 Hz. |
| **Transcription** | Native sync ASR (`qwen-audio-3.0-asr-flash`, ≤ 5 minutes), OpenAI-compatible `/audio/transcriptions`, and standard DashScope asynchronous file transcription (non-Token-Plan channels with a public URL only). Inputs: public `audio_url`, workspace `audio_path`, or `audio_base64`. |
| **Speaker diarization** | Requested with `speaker_diarization=true`; only works with `qwen-audio-3.1-asr-flash` or `qwen-audio-4-asr` on a channel that supports the corresponding parameter. **Token Plan's `qwen-audio-3.0-asr-flash` does not support diarization.** |
| **Channel management** | Settings page for the default Token Plan channel, custom channels, and channels backed by an existing DSH provider. Per-channel defaults for model, protocol, image/video specs, TTS voice/format/sample rate and ASR options. Includes non-billing connectivity/auth tests. |

## Requirements

- DeepSeek Harness `0.4.x` (tested on `0.4.0-rc.2`), in a profile with the Web server (for the settings page).
- Node.js ≥ 20.
- A Qwen Token Plan API key, or credentials for another OpenAI-compatible/DashScope gateway. Use the key type required by your plan; do not mix plan key types.
- No external npm dependencies: the plugin only uses Node.js built-ins and the DSH host APIs.

## Installation

Install from GitHub with the DSH CLI:

```sh
dsh plugin --profile <profile> add github:TimeLord00/dsh-qwen-tokenplan-media
```

Pin a specific commit if you want reproducible installs:

```sh
dsh plugin --profile <profile> add github:TimeLord00/dsh-qwen-tokenplan-media#<commit-sha>
```

Alternatively, open **Plugins → Add plugin** in DSH and enter `https://github.com/TimeLord00/dsh-qwen-tokenplan-media` (or a local checkout directory). Enable the bundle if it is not enabled automatically.

After installation:

1. Open **Settings → 千问多模态** (the label is in Chinese).
2. Configure a channel as described below.
3. Ask the agent to generate an image, video or speech, or to transcribe audio.

Updating: install the newer commit/version again with `dsh plugin add`; no build step is required.

## First-time configuration

1. **Token Plan channel** — the default channel is “千问 TokenPlan（自定义渠道）”. Enter your API key and click **保存渠道** (Save) or **保存并测试** (Save & test). The key is written to DSH's credential store under the reference `QWEN_TOKENPLAN_MEDIA_API_KEY` (not into the plugin config, and it is never returned to the UI or the model).
2. **Test the channel** — click **测试渠道** (Test channel). The probe uses non-billing requests (`/models` and/or a pseudo task lookup) and shows connectivity, authentication and whether the credential reference resolves. It does **not** prove that a specific model is allowed or that quota is available; the first real generation proves that.
3. **Reuse a DSH provider** — click **+ 新建渠道** (New channel), set the source to **DSH 已配置的模型渠道** (DSH-configured model provider), pick a provider, and save. The plugin reads that provider's base URL and credential reference; it never copies or exports the key.
4. **Custom gateway** — choose the custom source, enter a Base URL and API key. Under **高级：端点覆盖** (Advanced endpoint overrides) you can override full URLs for non-standard paths or OpenAI-compatible media endpoints.

The plugin stores only channel structure, model IDs, protocols and defaults in `<DSH_HOME>/storages/dsh-qwen-tokenplan-media/config.json`.

## Token Plan personal media models

The catalog below mirrors the [Qwen Token Plan personal plan overview](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview) as checked on **2027-01-01**. When the Token Plan base URL is used, the settings page offers these models as dropdowns (plus a “custom model ID” entry); other gateways can use their own model IDs.

| Modality | Model IDs | Tool |
| --- | --- | --- |
| Image | `qwen-image-3.0-pro`, `qwen-image-3.5`, `wan2.7-image`, `wan2.7-image-pro` | `qwen_media_generate_image` |
| Video | `wan3.0-video`, `happyhorse-1.1-t2v`, `happyhorse-1.1-i2v`, `happyhorse-1.1-r2v`, `happywan` | `qwen_media_generate_video` |
| Speech synthesis | `qwen-audio-3.0-tts-plus` | `qwen_media_text_to_speech` |
| Speech recognition | `qwen-audio-3.0-asr-flash` | `qwen_media_transcribe_audio` |
| Realtime voice | `qwen-audio-3.0-realtime-plus` | Listed for reference only; realtime WebSocket conversations are **not** wired into the one-shot TTS/ASR tools. |

Text and vision-language models (`qwen4-*`, `qwen3.*`, DeepSeek, GLM, etc.) stay in DSH's own model settings and are not managed by this plugin.

### Protocol support

| Modality | Native sync | Native async | OpenAI-compatible |
| --- | --- | --- | --- |
| Image | ✅ Token Plan's confirmed endpoint | Depends on channel; experimental; defaults to `text2image/image-synthesis` (overrideable) | `/images/generations`, experimental, gateway-dependent. Reference images use the top-level `image` extension field, **not** multipart `/images/edits` |
| Video | Depends on channel | ✅ Token Plan's confirmed endpoint (`/video-generation/video-synthesis` + task polling) | `/videos`, experimental, gateway-dependent |
| TTS | ✅ Token Plan's confirmed endpoint | ❌ (the plugin reports unsupported) | `/audio/speech`, gateway-dependent |
| ASR | ✅ Token Plan's confirmed endpoint (3.0, ≤ 5 min, no diarization) | Standard DashScope file transcription on channels that support it (needs a public URL); not available on Token Plan | `/audio/transcriptions`, gateway-dependent |

Token Plan's official documentation confirms native image, video, TTS and ASR endpoints. It only confirms OpenAI/Anthropic-compatible access for **text** models, so OpenAI-compatible **media** endpoints are marked experimental in the UI and tool results. Check your gateway's documentation before choosing a protocol.

## Tools

The model calls these automatically; you do not need to construct HTTP requests.

| Tool | Purpose |
| --- | --- |
| `qwen_media_list_channels` | List configured channels and their default model, protocol and specs. Never returns API keys. |
| `qwen_media_generate_image` | Generate or edit images. Returns `needs_user_input` when the spec is missing; returns an attachment for display when supported. |
| `qwen_media_generate_video` | Generate video (text-to-video, first/last frame, reference media). Returns `needs_user_input` for a missing spec; returns `pending` for async tasks. |
| `qwen_media_text_to_speech` | Synthesize speech into an audio file in the workspace. |
| `qwen_media_transcribe_audio` | Transcribe audio from URL, local file or base64; optional diarization on supporting models/channels; async file transcription may return `pending`. |
| `qwen_media_task_status` | Poll a pending image/video/audio/transcription task; download and parse the result when it completes. |
| `qwen_media_test_channel` | Run a non-billing connectivity/authentication probe for a channel. |

### Examples

- “Draw an orange cat sleeping in a sunny windowsill.” — the assistant will first ask for aspect ratio and resolution if you did not say them; or say “1:1, 2K” up front.
- “Generate an 8-second, 16:9, 720P video of a seaside sunset.”
- “Use the default spec to generate one image.” — defaults are only applied after you explicitly accept them.
- “Transcribe this audio: `https://example.com/meeting.wav` (language: Chinese).” — Token Plan 3.0 returns text only.

## Specifications and known limits

- **Image specs** — official ratios `1:1 / 16:9 / 9:16 / 4:3 / 3:4` and resolutions `1K / 2K / 4K`, mapped to official recommended pixel sizes (not approximate long-edge scaling): for example `16:9` is `1696×960` at 1K and `2688×1536` at 2K; `1:1` is `1280×1280`, `2048×2048`, `4096×4096` at 1K/2K/4K. `size` or `width` + `height` can be given directly but are still validated.
- **Image model limits** — `qwen-image-*`: `1K/2K`, total pixels `512×512`–`2048×2048`, ratio `1:8`–`8:1`. `wan2.7-image`: `1K/2K`, total pixels `768×768`–`2048×2048`. `wan2.7-image-pro`: `4K` only for text-to-image with no reference (total pixels `768×768`–`4096×4096`); with reference images/editing the maximum is `2K`. `qwen-image-3.0` accepts at most 3 reference images and its output area cap is `2048×2048`, so do not pick 4K for editing. Unknown custom models get the more permissive checks.
- **Video limits** — HappyHorse: `480P/720P/1080P`, 3–15 seconds, ratios `16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 4:5 / 5:4 / 9:21 / 21:9` (no `adaptive`). `wan3.0-video`: `480P/720P/1080P`, duration `-1` or 2–30 s, ratios `adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16`. `happywan`: `480P/720P/1080P`, duration `-1` or 2–45 s, same ratios as wan3. `happywan-prime` / `happywan-prime-us`: add `4K`, and only at 4K are `UHD` / `DCI` (17:9) available. Unknown custom models accept all four resolutions and the full ratio list.
- **Video pixel table** — used to derive `size` for OpenAI-compatible video requests; the native API sends official `resolution` + `ratio`. Example: `16:9` is `854x480 / 1280x720 / 1920x1080 / 3840x2160` for 480P/720P/1080P/4K; `1:1` at 1080P is `1440x1440`; DCI 4K is `4096x2160`.
- **Model switching** — when you change model or video resolution, the settings page clamps unsupported defaults to valid values (for example `wan2.7-image-pro` → `qwen-image-3.5` clamps `4K` to `2K`).
- **ASR** — Token Plan sync ASR is limited to 5 minutes per request and has no speaker diarization. For longer audio or diarization, use a standard DashScope pay-as-you-go channel (`qwen-audio-3.1-asr-flash`, `qwen-audio-4-asr`, or file transcription) or a local multi-engine plugin such as `dsh-voice-to-text`.
- **Async tasks** — if an async task does not complete within the wait window (default 90 s, `wait_seconds` 0–600), the tool returns `status: "pending"`, the `taskId` and a `resume` hint. Poll with `qwen_media_task_status` instead of resubmitting. Completed async artifacts use deterministic filenames per task ID, so repeated polls do not create duplicate copies.
- **Audio inputs** — `audio_path` is read from the current session workspace, encoded as a data URL (≤ 25 MB) and is subject to the provider's duration limits (5 minutes for the sync endpoint). `sample_rate` must be an integer in 8000–96000.
- **Output location** — files default to `qwen-media-output/` inside the current session workspace; `output_dir` may choose another directory inside that workspace and is rejected if it escapes it.
- **Validation** — unsupported protocol combinations (for example async TTS or async transcription on Token Plan), empty model names, non-`http(s)` URLs, and URLs containing embedded credentials or query parameters are rejected when saving a channel.
- **Redirects** — media downloads accept only `http(s)` redirects, at most 5 hops; cross-origin redirects drop `Authorization`, `Proxy-Authorization` and `Cookie`. Temporary media URL downloads do not send the API key.

## Architecture

```
dsh-qwen-tokenplan-media/
  index.js              Host entry (tools + protected same-origin routes)
  client.js             Settings page (React.createElement, no JSX/bundler)
  cordis.patch.yml      Bundle insertion row
  package.json          DSH bundle/client metadata
  locale/zh.json        Plugin metadata (Chinese)
  locale/en.json        Plugin metadata (English)
  src/config.js         Channel/model/protocol/default structures and normalization
  src/store.js          Atomic plugin config JSON read/write (~/.dsh/storages/...)
  src/channels.js       DSH provider resolution, credential state, client state
  src/builders.js       Endpoint URLs, request bodies and response parsers per protocol
  src/http.js           Bounded network reads, timeout/cancellation, error handling
  src/specs.js          Image/video spec maps, validation, clarifying questions
  src/engine.js         Generation, polling, download, TTS, ASR, safe probes
  src/tools.js          The 7 model tools and output rendering
  src/routes.js         Same-origin JSON API used by the settings page
  test/core.test.mjs    Offline unit tests (mocked fetch)
  assets/               Raster icons rendered from icon.svg
```

The settings API lives under `/api/dsh-qwen-tokenplan-media/*` and is registered on the DSH web server with `auth: "required"`; it is a same-origin authenticated route, not an anonymous cross-origin API.

## Development and testing

```sh
npm test          # offline unit tests, mocked fetch, no API calls or quota spent
npm run check     # syntax check of index.js/client.js + unit tests
```

The tests cover config normalization and save validation, spec mapping and clarification, request/response handling for native and compatible protocols, sync/async generation flows, async transcription polling and speaker parsing, TTS/ASR, redacted settings reads, credential isolation, redirect credential stripping, deterministic task artifacts, HTML false-positive probing, and settings routes.

## Security notes

- Never put API keys in `config.json`, chats, logs or code. The plugin only hands keys to DSH's `credentials` service; the UI receives masked/configured status only.
- `qwen_media_test_channel` does not invoke billable generation, but the generation tools call your configured provider for real and are billed according to that provider's terms. Check the channel and quota before generating images/video.
- Plugins run with your user's permissions. Review the source before installing and use a dedicated key/project for experiments.
- Custom project credential references are derived from the channel ID (`QWEN_TOKENPLAN_MEDIA_API_KEY` for the default channel, `QWEN_MEDIA_KEY_<ID>` for others). The plugin refuses to use or delete external credential references (such as a DSH provider's key) and never overwrites other secrets.
- Prompts, reference media and audio are sent to the provider you configured. Review that provider's data-handling terms before sending sensitive content.

## Disclaimer

This is an unofficial community plugin, not affiliated with or endorsed by DeepSeek or Alibaba Cloud/Qwen. Qwen Token Plan model catalogs, limits and API endpoints may change; the tables here reflect the documentation as of 2027-01-01. Verify against the official docs before relying on a specific model or quota.

## License

[MIT](LICENSE) © 2027 TimeLord00

中文文档见 [README.zh-CN.md](README.zh-CN.md)。
