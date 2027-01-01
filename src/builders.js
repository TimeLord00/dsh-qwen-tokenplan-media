import { DEFAULT_BASE_URL } from './config.js'
import { MediaError } from './http.js'
import { videoPixelSize } from './specs.js'

export function trimSlash(value) {
  return String(value || '').trim().replace(/\/+$/u, '')
}

export function originOf(value) {
  const raw = trimSlash(value || DEFAULT_BASE_URL)
  try {
    return new URL(raw).origin
  } catch {
    throw new MediaError(`渠道 baseURL 不是有效 URL：${raw}`, 'BAD_BASE_URL')
  }
}

export function resolveOrigin(channel) {
  return originOf(channel?.baseURL || DEFAULT_BASE_URL)
}

export function openaiBase(channel) {
  const raw = trimSlash(channel?.baseURL || DEFAULT_BASE_URL)
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new MediaError(`渠道 baseURL 不是有效 URL：${raw}`, 'BAD_BASE_URL')
  }
  const pathName = trimSlash(parsed.pathname)
  if (/\/compatible-mode\/v1$/i.test(pathName) || /\/v1$/i.test(pathName)) return raw
  if (/token-plan\.maas\.qianwenaiapi\.com$/i.test(parsed.hostname)) return `${parsed.origin}/compatible-mode/v1`
  if (pathName === '' || pathName === '/') return `${parsed.origin}/v1`
  return `${raw}/v1`
}

export function nativeEndpoint(channel, kind) {
  const override = trimSlash(channel?.endpoints?.[kind])
  if (override) return override
  const origin = resolveOrigin(channel)
  switch (kind) {
    case 'image':
    case 'transcription':
      return `${origin}/api/v1/services/aigc/multimodal-generation/generation`
    case 'imageAsync':
      return `${origin}/api/v1/services/aigc/text2image/image-synthesis`
    case 'video':
      return `${origin}/api/v1/services/aigc/video-generation/video-synthesis`
    case 'speech':
      return `${origin}/api/v1/services/audio/tts/SpeechSynthesizer`
    default:
      throw new MediaError(`未知原生端点类型：${kind}`, 'BAD_ENDPOINT')
  }
}

export function openaiEndpoint(channel, kind) {
  const map = {
    image: 'openaiImage',
    speech: 'openaiSpeech',
    transcription: 'openaiTranscription',
    video: 'openaiVideo',
  }
  const override = trimSlash(channel?.endpoints?.[map[kind]])
  if (override) return override
  const base = openaiBase(channel)
  switch (kind) {
    case 'image': return `${base}/images/generations`
    case 'speech': return `${base}/audio/speech`
    case 'transcription': return `${base}/audio/transcriptions`
    case 'video': return `${base}/videos`
    default: throw new MediaError(`未知 OpenAI 兼容端点类型：${kind}`, 'BAD_ENDPOINT')
  }
}

export function taskBase(channel) {
  const override = trimSlash(channel?.endpoints?.task)
  return override || `${resolveOrigin(channel)}/api/v1/tasks`
}

export function taskUrl(channel, taskId) {
  return `${taskBase(channel)}/${encodeURIComponent(String(taskId))}`
}

export function buildNativeImageBody({ model, prompt, size, images = [], negative_prompt, seed, watermark, prompt_extend }) {
  const content = []
  for (const image of images) if (typeof image === 'string' && image.trim()) content.push({ image: image.trim() })
  content.push({ text: prompt })
  const parameters = { size, n: 1 }
  if (negative_prompt !== undefined && String(negative_prompt).trim() && model.startsWith('qwen-image-3.')) {
    parameters.negative_prompt = String(negative_prompt).trim().slice(0, 500)
  }
  if (Number.isInteger(seed)) parameters.seed = seed
  if (typeof watermark === 'boolean') parameters.watermark = watermark
  if (typeof prompt_extend === 'boolean') parameters.prompt_extend = prompt_extend
  return { model, input: { messages: [{ role: 'user', content }] }, parameters }
}

export function buildOpenAIImageBody({
  model, prompt, width, height, images = [], negative_prompt, seed, watermark, prompt_extend,
}) {
  const body = { model, prompt, n: 1, size: `${width}x${height}` }
  // Qwen-Image's OpenAI-compatible endpoint uses the top-level `image` extension
  // field for image-to-image/editing (string for one image, array for several).
  // It intentionally does not use the multipart /images/edits endpoint.
  const references = Array.isArray(images)
    ? images.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
    : []
  if (references.length === 1) body.image = references[0]
  else if (references.length > 1) body.image = references.slice(0, 10)
  if (negative_prompt !== undefined && String(negative_prompt).trim() && model.startsWith('qwen-image-3.0')) {
    body.negative_prompt = String(negative_prompt).trim().slice(0, 500)
  }
  if (Number.isInteger(seed)) body.seed = seed
  if (typeof prompt_extend === 'boolean') body.prompt_extend = prompt_extend
  if (typeof watermark === 'boolean') body.watermark = watermark
  return body
}

export function buildNativeVideoBody({
  model, prompt, media = [], resolution, ratio, duration, audio, watermark, prompt_extend, seed,
}) {
  const input = { prompt }
  if (Array.isArray(media) && media.length > 0) input.media = media
  const parameters = { resolution, ratio, duration }
  if (typeof audio === 'boolean') parameters.audio = audio
  if (typeof watermark === 'boolean') parameters.watermark = watermark
  if (typeof prompt_extend === 'boolean') parameters.prompt_extend = prompt_extend
  if (Number.isInteger(seed)) parameters.seed = seed
  return { model, input, parameters }
}

export function buildOpenAIVideoBody({ model, prompt, aspect_ratio, resolution, duration, media = [] }) {
  const size = videoPixelSize({ model, aspect_ratio, resolution })
  return {
    model,
    prompt,
    seconds: String(duration),
    ...(size ? { size: `${size.width}x${size.height}` } : {}),
    ...(media.length > 0 ? { media } : {}),
  }
}

export function buildNativeTtsBody({ model, text, voice, format, sample_rate }) {
  return { model, input: { text, voice, format, sample_rate } }
}

export function buildOpenAITtsBody({ model, text, voice, format }) {
  return { model, input: text, voice, response_format: format }
}

export function buildNativeAsrBody({ model, data, format, sample_rate, language_hints, speaker_diarization }) {
  const parameters = { format }
  if (Number.isInteger(sample_rate)) parameters.sample_rate = sample_rate
  if (Array.isArray(language_hints) && language_hints.length > 0) parameters.language_hints = language_hints.slice(0, 4)
  if (speaker_diarization) {
    if (model.startsWith('qwen-audio-3.1-asr-flash')) {
      parameters.speaker_diarization_enabled = true
    } else if (model.startsWith('qwen-audio-4-asr')) {
      parameters.diarization_enabled = true
    } else {
      throw new MediaError(
        `模型 ${model} 不支持说话人分离参数。Token Plan 当前的 ${model} 只做文字转写；分离说话人需要标准 DashScope 的 qwen-audio-3.1-asr-flash（speaker_diarization_enabled）或 qwen-audio-4-asr（diarization_enabled），不是 Token Plan 套餐模型。`,
        'DIARIZATION_UNSUPPORTED',
      )
    }
  }
  return {
    model,
    input: {
      messages: [{
        role: 'user',
        content: [{ type: 'input_audio', input_audio: { data } }],
      }],
    },
    parameters,
  }
}

export function parseImageSources(body) {
  const out = []
  const choices = body?.output?.choices
  if (Array.isArray(choices)) {
    for (const choice of choices) {
      const content = choice?.message?.content
      if (!Array.isArray(content)) continue
      for (const part of content) {
        if (typeof part?.image === 'string' && part.image.trim()) out.push(part.image.trim())
      }
    }
  }
  const results = body?.output?.results ?? body?.results
  if (Array.isArray(results)) {
    for (const item of results) {
      const value = item?.url || item?.image || item?.b64_json
      if (typeof value === 'string' && value.trim()) out.push(value.trim())
    }
  }
  const data = body?.data
  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item?.url === 'string' && item.url.trim()) out.push(item.url.trim())
      else if (typeof item?.b64_json === 'string' && item.b64_json.trim()) out.push(`data:image/png;base64,${item.b64_json.trim()}`)
      else if (typeof item?.image === 'string' && item.image.trim()) out.push(item.image.trim())
    }
  }
  if (out.length === 0) {
    for (const key of ['image', 'url']) {
      const value = body?.output?.[key]
      if (typeof value === 'string' && value.trim()) out.push(value.trim())
    }
  }
  return [...new Set(out)]
}

export function parseTaskId(body) {
  // A request_id is a tracing identifier, not a polling handle. Falling back to
  // it turns a successful submission without a task into a misleading poll loop.
  const candidates = [body?.output?.task_id, body?.task_id, body?.id, body?.output?.id]
  for (const value of candidates) if (typeof value === 'string' && value.trim()) return value.trim()
  return undefined
}

export function parseTaskStatus(body) {
  const candidates = [body?.output?.task_status, body?.task_status, body?.status, body?.output?.status, body?.data?.status]
  for (const value of candidates) if (typeof value === 'string' && value.trim()) return value.trim().toUpperCase()
  return 'UNKNOWN'
}

export function parseTaskFailure(body) {
  const code = body?.output?.code ?? body?.code ?? body?.error?.code
  const message = body?.output?.message ?? body?.message ?? body?.error?.message
  return [code, message].filter((item) => typeof item === 'string' && item.trim()).join(': ') || '渠道没有返回失败原因'
}

export function parseTaskMediaUrl(body) {
  const output = body?.output ?? {}
  const candidates = [
    output.video_url,
    output.video?.url,
    body?.video_url,
    body?.video?.url,
    output.url,
    output.results?.[0]?.url,
    output.video_results?.[0]?.url,
    body?.data?.[0]?.url,
    body?.url,
  ]
  for (const value of candidates) if (typeof value === 'string' && value.trim()) return value.trim()
  return undefined
}

export function parseTtsResult(body) {
  const audio = body?.output?.audio
  if (typeof audio?.url === 'string' && audio.url.trim()) return { url: audio.url.trim(), expiresAt: audio.expires_at }
  if (typeof audio?.data === 'string' && audio.data.trim()) {
    return { data: audio.data.trim(), mediaType: audio.mime_type || 'audio/mpeg', expiresAt: audio.expires_at }
  }
  if (typeof body?.output?.url === 'string' && body.output.url.trim()) return { url: body.output.url.trim(), expiresAt: body.output.expires_at }
  return undefined
}

export function parseAsrResult(body) {
  const output = body?.output ?? {}
  const sentences = []
  if (Array.isArray(output.sentences)) {
    for (const item of output.sentences) {
      sentences.push({
        text: typeof item?.text === 'string' ? item.text : '',
        begin_time: item?.begin_time ?? item?.beginTime,
        end_time: item?.end_time ?? item?.endTime,
        speaker_id: item?.speaker_id ?? item?.speakerId ?? null,
      })
    }
  } else if (output.sentence && typeof output.sentence === 'object') {
    const item = output.sentence
    sentences.push({
      text: typeof item.text === 'string' ? item.text : '',
      begin_time: item.begin_time ?? item.beginTime,
      end_time: item.end_time ?? item.endTime,
      speaker_id: item.speaker_id ?? item.speakerId ?? null,
    })
  }
  const text = typeof output.text === 'string'
    ? output.text
    : sentences.map((item) => item.text).filter(Boolean).join('\n')
  const speakers = [...new Set(sentences.map((item) => item.speaker_id).filter((id) => id !== null && id !== undefined))]
  return { text, sentences, speakers, usage: body?.usage ?? {}, requestId: body?.request_id }
}
