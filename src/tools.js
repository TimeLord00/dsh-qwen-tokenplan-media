import {
  DEFAULT_WAIT_SECONDS,
  generateImage,
  generateVideo,
  listChannels,
  probeChannel,
  synthesizeSpeech,
  taskStatus,
  transcribeAudio,
} from './engine.js'

const CHANNEL_ID = {
  type: 'string',
  description: '已配置渠道的 ID（见 qwen_media_list_channels）。省略时使用插件设置中的默认渠道。',
}

const PROTOCOL = {
  type: 'string',
  enum: ['sync', 'async', 'openai'],
  description: '本次调用的协议：sync=原生同步，async=原生异步任务，openai=OpenAI 兼容（是否支持取决于渠道）；省略时使用渠道默认协议。',
}

const WAIT_SECONDS = {
  type: 'integer',
  minimum: 0,
  maximum: 600,
  description: `异步任务本次最多等待多少秒；0 表示提交后立刻返回 task_id（默认 ${DEFAULT_WAIT_SECONDS}）。`,
}

const OUTPUT_DIR = {
  type: 'string',
  description: '保存产物的目录；相对路径相对当前会话工作区，默认 qwen-media-output。不能离开当前会话工作区。',
}

function textBlocks(value) {
  if (value && typeof value === 'object' && value.status === 'needs_user_input') {
    const lines = [value.message]
    for (const question of Array.isArray(value.questions) ? value.questions : []) {
      lines.push(`- ${question.prompt} 可选：${(question.options || []).join(' / ')}；建议默认值：${question.default}`)
    }
    return [{ type: 'text', text: lines.join('\n') }]
  }
  if (value && typeof value === 'object' && value.kind === 'image' && value.status === 'completed' && Array.isArray(value.images)) {
    const lines = [
      `图片生成完成（渠道 ${value.channelId}，模型 ${value.model}，协议 ${value.protocol}）`,
      `规格：${value.size?.aspect_ratio || ''} ${value.size?.resolution || ''}，${value.size?.width || ''}x${value.size?.height || ''}；参数来源：${value.spec_source || 'user'}`,
    ]
    value.images.forEach((image, index) => lines.push(`${index + 1}. ${image.path}（${image.bytes} 字节，${image.mediaType}）`))
    if (value.warning) lines.push(`提示：${value.warning}`)
    const blocks = [{ type: 'text', text: lines.join('\n') }]
    for (const image of value.images) {
      if (!image.attachmentId) continue
      blocks.push({
        type: 'image',
        attachment: {
          attachmentId: image.attachmentId,
          mediaType: image.attachmentMediaType || image.mediaType || 'image/png',
          bytes: image.attachmentBytes ?? image.bytes ?? 0,
          width: image.width ?? 0,
          height: image.height ?? 0,
          name: image.path.split(/[\\/]/u).pop(),
        },
      })
    }
    return blocks
  }
  if (value && typeof value === 'object' && value.kind === 'video' && value.status === 'completed' && value.video) {
    const lines = [
      `视频生成完成（渠道 ${value.channelId}，模型 ${value.model}，协议 ${value.protocol}）`,
      `规格：${value.spec?.aspect_ratio}，${value.spec?.resolution}，${value.spec?.duration} 秒`,
      `文件：${value.video.path}（${value.video.bytes} 字节，${value.video.mediaType}）`,
    ]
    if (value.taskId) lines.push(`任务 ID：${value.taskId}`)
    if (value.warning) lines.push(`提示：${value.warning}`)
    return [{ type: 'text', text: lines.join('\n') }]
  }
  if (value && typeof value === 'object' && value.kind === 'speech' && value.status === 'completed' && value.audio) {
    const lines = [
      `语音合成完成（渠道 ${value.channelId}，模型 ${value.model}，协议 ${value.protocol}）`,
      `音色：${value.voice}；格式：${value.format}；采样率：${value.sample_rate}Hz`,
      `文件：${value.audio.path}（${value.audio.bytes} 字节，${value.audio.mediaType}）`,
    ]
    if (value.warning) lines.push(`提示：${value.warning}`)
    return [{ type: 'text', text: lines.join('\n') }]
  }
  if (value && typeof value === 'object' && value.kind === 'transcription' && value.status === 'completed') {
    const lines = [
      `语音转写完成（渠道 ${value.channelId}，模型 ${value.model}，协议 ${value.protocol}）`,
      `转写文本：\n${value.text || '（空）'}`,
      `检测到的说话人：${Array.isArray(value.speakers) && value.speakers.length ? value.speakers.join('、') : '无'}`,
    ]
    if (value.diarization && Object.keys(value.diarization).length) {
      lines.push(`分离信息：${JSON.stringify(value.diarization)}`)
    }
    if (Array.isArray(value.sentences) && value.sentences.length) {
      lines.push(`分句：\n${JSON.stringify(value.sentences)}`)
    }
    if (value.warning) lines.push(`提示：${value.warning}`)
    return [{ type: 'text', text: lines.join('\n') }]
  }
  if (value && typeof value === 'object' && value.status === 'pending') {
    return [{
      type: 'text',
      text: `${value.message || '任务尚未完成。'}\n${JSON.stringify({
        kind: value.kind,
        taskId: value.taskId,
        taskStatus: value.taskStatus,
        channelId: value.channelId,
        protocol: value.protocol,
        resume: value.resume,
      }, null, 2)}`,
    }]
  }
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

const FLEX_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: true,
    description: '插件返回的结构化结果；图片/视频缺失规格时为 needs_user_input，异步任务未完成时为 pending。',
  },
  render: (_args, value) => textBlocks(value),
}

export function registerTools(ctx, store) {
  const disposers = []
  const register = (definition) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  register({
    name: 'qwen_media_list_channels',
    description: '列出本插件已配置的渠道（DSH 已配置模型渠道或自定义渠道）、这些渠道的默认模型、默认规格、默认协议和默认渠道。不会返回任何 API Key。生成媒体前如果不知道有哪些渠道，可先调用它。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async () => listChannels(ctx, store),
  })

  register({
    name: 'qwen_media_generate_image',
    description: '使用已配置渠道生成图片（Token Plan 或其他自定义/DSH 渠道），保存到当前会话工作区并返回文件。支持原生同步（Token Plan 官方图像接口）、原生异步任务和 OpenAI 兼容图像接口（参考图通过顶层 image 扩展字段发送，需网关与所选模型支持）。'
      + '重要：如果用户还没明确说出希望的长宽比和分辨率（或精确宽高像素），你在调用本工具前必须先询问用户，不能自行假定。'
      + '若参数中缺少 aspect_ratio 或 resolution（且未提供 size/width+height），本工具会返回 status="needs_user_input" 与建议默认值；看到这个结果时请把问题转问用户。'
      + '只有用户明确接受默认值后，才可传 use_defaults=true；默认值可在插件设置中配置（初始为 1:1、1K）。提供 size 或 width+height 表示用户已明确规格，不需要再问。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        channel_id: CHANNEL_ID,
        model: { type: 'string', description: '图片模型；省略时使用渠道默认图片模型。Token Plan 个人版：qwen-image-3.0-pro、qwen-image-3.5、wan2.7-image、wan2.7-image-pro；其他自定义渠道可填自己的模型 id。' },
        prompt: { type: 'string', description: '完整的图片生成或编辑描述。' },
        aspect_ratio: { type: 'string', description: '官方图片长宽比：1:1、16:9、9:16、4:3、3:4。与 resolution 一起使用；缺失时工具会先追问用户。' },
        resolution: { type: 'string', description: '分辨率档位：1K、2K 或 4K（Qwen-Image 与 wan2.7-image 支持 1K/2K；4K 仅 wan2.7-image-pro 无参考图文生图）。缺失时工具会先追问用户。' },
        size: { type: 'string', description: '精确像素尺寸，例如 "1280*1280" 或 "2688*1536"。与 aspect_ratio/resolution 二选一；传了它表示规格已明确，仍需符合模型像素范围与比例。' },
        width: { type: 'integer', description: '精确宽度像素，需和 height 一起传。' },
        height: { type: 'integer', description: '精确高度像素，需和 width 一起传。' },
        protocol: PROTOCOL,
        use_defaults: { type: 'boolean', description: '仅当用户已经明确同意使用默认规格时传 true，用于把缺失的长宽比/分辨率替换为渠道默认值。不能自行替用户决定。' },
        wait_seconds: WAIT_SECONDS,
        task_id: { type: 'string', description: '续查用：已有异步图片任务 ID（通常不直接调用，优先用 qwen_media_task_status）。' },
        image_urls: { type: 'array', items: { type: 'string' }, description: '1–3 个参考图/编辑图的 http(s) URL 或 data URL。OpenAI 兼容图片接口按 Qwen Images 的顶层 image 扩展字段发送（需网关支持）；原生接口发送到 messages。' },
        image_paths: { type: 'array', items: { type: 'string' }, description: '1–3 个当前会话工作区内的本地参考图路径，插件会读取并编码为 data URL。不能与 image_urls 同时传。' },
        negative_prompt: { type: 'string', description: '反向提示词；仅 qwen-image-3.* 生效，其余模型忽略。' },
        seed: { type: 'integer', minimum: 0, maximum: 2147483647, description: '随机种子。' },
        watermark: { type: 'boolean', description: '是否添加水印（由模型支持情况决定）。' },
        prompt_extend: { type: 'boolean', description: '是否让服务自动扩写提示词（由模型支持情况决定）。' },
        output_dir: OUTPUT_DIR,
      },
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 240000,
    execute: async (args, exec) => generateImage(ctx, store, args, exec),
  })

  register({
    name: 'qwen_media_generate_video',
    description: '使用已配置渠道生成视频（文生视频、首尾帧、参考图/视频/音频生成；模型支持情况取决于渠道），保存到当前会话工作区并返回文件。支持原生异步任务（Token Plan 推荐）、原生同步和 OpenAI 兼容视频提交。'
      + '重要：如果用户还没明确说出希望的画面比例、分辨率和视频时长（秒），你在调用本工具前必须先询问用户，不能自行假定。'
      + '若缺少 aspect_ratio/resolution/duration，本工具会返回 status="needs_user_input" 与建议默认值；看到该结果时请把问题转问用户。只有用户明确接受默认值后，才可传 use_defaults=true；默认值可在插件设置中配置（初始为 16:9、480P、5 秒）。'
      + '若任务返回 status="pending"，请用 qwen_media_task_status 续查，不要重复提交。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        channel_id: CHANNEL_ID,
        model: { type: 'string', description: '视频模型；省略时使用渠道默认视频模型。Token Plan 个人版：wan3.0-video、happyhorse-1.1-t2v、happyhorse-1.1-i2v、happyhorse-1.1-r2v、happywan；其他自定义渠道可填自己的模型 id。' },
        prompt: { type: 'string', description: '视频画面描述；当提供 media 参考素材时可以为空字符串或省略。' },
        aspect_ratio: { type: 'string', description: '视频比例（按模型）：HappyHorse 支持 16:9、9:16、1:1、4:3、3:4、4:5、5:4、9:21、21:9；Wan3.0/HappyWan 支持 adaptive、21:9、16:9、4:3、1:1、3:4、9:16；HappyWan Prime 4K 另支持 UHD、DCI。缺失时工具会先追问用户。' },
        resolution: { type: 'string', description: '视频分辨率：480P、720P、1080P；4K 仅 HappyWan Prime 支持。缺失时工具会先追问用户。' },
        duration: { type: 'integer', description: '视频时长（整数秒）。缺失时工具会先追问用户。HappyHorse 支持 3–15 秒；wan3.0-video 支持 -1 或 2–30 秒；HappyWan/Prime 支持 -1 或 2–45 秒；自定义模型按 2–45 秒或 -1 校验。' },
        protocol: PROTOCOL,
        use_defaults: { type: 'boolean', description: '仅当用户已经明确同意使用默认规格时传 true。不能自行替用户决定。' },
        wait_seconds: WAIT_SECONDS,
        task_id: { type: 'string', description: '续查用已有异步任务 ID；通常优先用 qwen_media_task_status。' },
        media: {
          type: 'array',
          description: '参考素材，最多 8 项；每项 type 取 first_frame、last_frame、reference_image、reference_video、reference_audio，url 为公开 http(s) URL。不同模型/模式支持的媒体类型不同。',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'url'],
            properties: {
              type: { type: 'string', enum: ['first_frame', 'last_frame', 'reference_image', 'reference_video', 'reference_audio'] },
              url: { type: 'string' },
            },
          },
        },
        audio: { type: 'boolean', description: '是否生成音频（仅支持该参数的模型，如 happywan）。' },
        watermark: { type: 'boolean', description: '是否添加水印（由模型支持情况决定）。' },
        prompt_extend: { type: 'boolean', description: '是否自动扩写提示词（由模型支持情况决定）。' },
        seed: { type: 'integer', minimum: 0, maximum: 2147483647, description: '随机种子（由模型支持情况决定）。' },
        output_dir: OUTPUT_DIR,
      },
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 700000,
    execute: async (args, exec) => generateVideo(ctx, store, args, exec),
  })

  register({
    name: 'qwen_media_text_to_speech',
    description: '把文本合成为语音（TTS），保存为音频文件并返回工作区路径。支持原生同步（Token Plan 个人版的 qwen-audio-3.0-tts-plus）和 OpenAI 兼容 /audio/speech。语音不需要先问规格：可省略 voice/format，使用渠道默认值（初始音色 longanhuan_v3.6、mp3、22050Hz）。实时语音对话模型 qwen-audio-3.0-realtime-plus 使用 WebSocket 会话，不属于此单向 TTS 工具。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        channel_id: CHANNEL_ID,
        model: { type: 'string', description: 'TTS 模型；省略时使用渠道默认 TTS 模型（Token Plan 为 qwen-audio-3.0-tts-plus）。' },
        text: { type: 'string', description: '需要朗读的文本。' },
        voice: { type: 'string', description: '音色；省略时使用渠道默认音色（初始 longanhuan_v3.6）。音色需与模型匹配。' },
        format: { type: 'string', enum: ['mp3', 'pcm', 'wav', 'opus'], description: '输出音频格式，省略时使用渠道默认值。' },
        sample_rate: { type: 'integer', minimum: 8000, maximum: 96000, description: '采样率（Hz）；省略时使用渠道默认值（原生初始 22050）。' },
        protocol: { type: 'string', enum: ['sync', 'openai'], description: 'sync=原生同步接口，openai=OpenAI 兼容音频接口；省略时使用渠道默认语音协议。' },
        output_dir: OUTPUT_DIR,
      },
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 240000,
    execute: async (args, exec) => synthesizeSpeech(ctx, store, args, exec),
  })

  register({
    name: 'qwen_media_transcribe_audio',
    description: '转写音频里的语音并返回文本、分句和时间信息。接受公网 audio_url、会话工作区内的 audio_path 或 audio_base64。支持原生同步（Token Plan 的 qwen-audio-3.0-asr-flash，≤5 分钟）、OpenAI 兼容 /audio/transcriptions，以及标准 DashScope 文件异步转写（仅限支持该端点的自定义渠道和公网 URL）。'
      + '说话人分离：仅当所选模型是支持分离的 qwen-audio-3.1-asr-flash 或 qwen-audio-4-asr 且渠道支持对应参数时，可传 speaker_diarization=true，返回 speakers 与每条分句的 speaker_id。Token Plan 套餐当前只列 qwen-audio-3.0-asr-flash，本身不支持说话人分离；此时需要另建标准 DashScope 按量渠道，或使用本地说话人分离插件。不要声称 3.0 的结果区分了说话人。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        channel_id: CHANNEL_ID,
        model: { type: 'string', description: 'ASR 模型；省略时使用渠道默认转写模型。Token Plan 个人版：qwen-audio-3.0-asr-flash；支持分离的 qwen-audio-3.1-asr-flash/qwen-audio-4-asr 属于标准 DashScope 模型，需相应渠道与权限。' },
        audio_url: { type: 'string', description: '公网可访问的音频 URL（原生和异步 filetrans 使用）。与 audio_path/audio_base64 三选一。' },
        audio_path: { type: 'string', description: '当前会话工作区内的本地音频文件路径，例如 qwen-media-output/recording.wav。插件会读取并编码为 data URL（≤25MB；同步接口官方限制 5 分钟）。' },
        audio_base64: { type: 'string', description: '音频数据的 base64 或 data:audio/...;base64 URL。与另外两个输入三选一；适合小音频。' },
        protocol: { type: 'string', enum: ['sync', 'async', 'openai'], description: 'sync=原生同步（Token Plan 仅支持此模式），async=标准 DashScope 文件异步转写（非 Token Plan，需要公网 URL），openai=OpenAI 兼容 /audio/transcriptions。省略时使用渠道默认转录协议。' },
        format: { type: 'string', description: '音频格式，例如 wav、mp3、m4a、opus、flac。省略时会从路径/URL 推断，或使用渠道默认值。' },
        sample_rate: { type: 'integer', minimum: 8000, maximum: 96000, description: '音频采样率（Hz），可选。' },
        language_hints: { type: 'array', items: { type: 'string' }, description: '可选语言提示数组，例如 ["zh"]、["en"]；开启 3.1 说话人分离时该模型的语言提示不生效。' },
        speaker_diarization: { type: 'boolean', description: '是否请求说话人分离（默认 false）。仅 qwen-audio-3.1-asr-flash（speaker_diarization_enabled）和 qwen-audio-4-asr（diarization_enabled）生效；Token Plan 3.0 模型会报不支持。' },
        wait_seconds: WAIT_SECONDS,
        output_dir: OUTPUT_DIR,
      },
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 360000,
    execute: async (args, exec) => transcribeAudio(ctx, store, args, exec),
  })

  register({
    name: 'qwen_media_task_status',
    description: '查询图片、视频或异步文件转写返回的 pending 任务；任务完成后自动下载产物（视频/图片/音频）或转写文本到当前会话工作区。若仍 pending，继续等待或稍后再查，不要重复提交原生成请求。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['task_id'],
      properties: {
        task_id: { type: 'string', description: '待查询的任务 ID。' },
        channel_id: CHANNEL_ID,
        task_protocol: { type: 'string', enum: ['async', 'openai'], description: '任务协议：async=原生任务查询 /api/v1/tasks/{id}；openai=OpenAI 风格视频任务查询。优先使用 pending 结果 resume.arguments 里的值。' },
        kind: { type: 'string', enum: ['video', 'image', 'audio', 'transcription', 'auto'], description: '任务产物类型（默认 video；请使用 pending 结果 resume.arguments 里的 kind。transcription 用于异步文件转写，auto 会按结果推断）。' },
        speaker_diarization: { type: 'boolean', description: '异步转写续查时可选传 true，用于标注 diarization.requested；最终以返回的 speakers 为准。' },
        wait_seconds: { type: 'integer', minimum: 0, maximum: 600, description: '本次最多等待多少秒（默认 60）。' },
        output_dir: OUTPUT_DIR,
      },
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 700000,
    execute: async (args, exec) => taskStatus(ctx, store, args, exec),
  })

  register({
    name: 'qwen_media_test_channel',
    description: '测试一个已配置渠道是否可达、凭据是否可用。使用不消耗生成额度的安全探测（OpenAI /models 和/或原生任务查询伪 ID），不会真正生成媒体；不等同于验证某个模型的具体生成权限或余额。返回各项检查结果，不返回 API Key。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { channel_id: CHANNEL_ID },
    },
    output: FLEX_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 60000,
    execute: async (args) => probeChannel(ctx, store, args?.channel_id),
  })

  return () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch { /* host teardown */ }
    }
  }
}
