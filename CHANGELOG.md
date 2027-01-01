# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2027-01-01

First public release.

### Added

- `qwen_media_generate_image`, `qwen_media_generate_video`, `qwen_media_text_to_speech`,
  `qwen_media_transcribe_audio`, `qwen_media_task_status`, `qwen_media_list_channels`
  and `qwen_media_test_channel` tools for DeepSeek Harness.
- Qwen Token Plan native media protocols (sync image/TTS/ASR, async video and native
  async image, task polling) plus optional OpenAI-compatible media endpoints.
- Channel management in **Settings → 千问多模态**: the default Token Plan channel,
  custom gateways, and channels that reuse a DSH-configured model provider's base URL
  and credential reference. API keys stay in the DSH credentials service.
- Per-channel default model, protocol, image/video specs, TTS voice/format/sample rate
  and ASR options.
- Spec-first prompting: image and video tools return `needs_user_input` instead of
  guessing aspect ratio, resolution or duration.
- Model-aware spec validation for the Qwen Token Plan personal media catalog, with
  pixel-size tables for official aspect ratio/resolution pairs.
- Settings page HTTP routes (`/api/dsh-qwen-tokenplan-media/*`) registered with
  `auth: "required"` on the DSH web server.
- Offline unit tests using a mocked `fetch`.

### Fixed

- Generated images keep the real file media type in tool results (for example
  `image/png`) instead of replacing it with the DSH attachment's normalized media
  type.
- Tool results stay lossless JSON when optional fields such as `providerId`,
  `taskId` or `taskStatus` are absent.
