export const ROUTE_PREFIX = '/api/dsh-qwen-tokenplan-media'
export const MODALITIES = ['image', 'video', 'speech', 'transcription']
export const PROTOCOLS = ['sync', 'async', 'openai']

export const DEFAULT_BASE_URL = 'https://token-plan.maas.qianwenaiapi.com'
export const DEFAULT_API_KEY_REF = 'QWEN_TOKENPLAN_MEDIA_API_KEY'
export const DEFAULT_VOICE = 'longanhuan_v3.6'

// Snapshot of the media models listed for the personal Token Plan overview
// (https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview,
// checked 2027-01-01).  Keep only image/video/audio models here; text and
// vision chat models are configured in DSH's normal model settings.
export const TOKEN_PLAN_PERSONAL_MEDIA_MODELS = Object.freeze({
  image: Object.freeze([
    'qwen-image-3.0-pro',
    'qwen-image-3.5',
    'wan2.7-image',
    'wan2.7-image-pro',
  ]),
  video: Object.freeze([
    'wan3.0-video',
    'happyhorse-1.1-t2v',
    'happyhorse-1.1-i2v',
    'happyhorse-1.1-r2v',
    'happywan',
  ]),
  speech: Object.freeze(['qwen-audio-3.0-tts-plus']),
  transcription: Object.freeze(['qwen-audio-3.0-asr-flash']),
  // WebSocket realtime conversation model.  It is intentionally not part of
  // MODALITIES or connected to the one-shot TTS/ASR endpoints.
  realtime: Object.freeze(['qwen-audio-3.0-realtime-plus']),
})

// The wider list remains available for custom gateways, team plans and
// standard pay-as-you-go DashScope channels.
export const KNOWN_MODELS = Object.freeze({
  image: Object.freeze([
    ...TOKEN_PLAN_PERSONAL_MEDIA_MODELS.image,
    'qwen-image-2.0-pro',
    'qwen-image-2.0',
  ]),
  video: Object.freeze([
    ...TOKEN_PLAN_PERSONAL_MEDIA_MODELS.video,
    'wan3.0-video-prime',
  ]),
  speech: TOKEN_PLAN_PERSONAL_MEDIA_MODELS.speech,
  transcription: Object.freeze([
    ...TOKEN_PLAN_PERSONAL_MEDIA_MODELS.transcription,
    'qwen-audio-3.1-asr-flash',
    'qwen-audio-4-asr',
    'qwen-audio-3.1-asr-flash-filetrans',
    'paraformer-v2',
    'fun-asr',
  ]),
  realtime: TOKEN_PLAN_PERSONAL_MEDIA_MODELS.realtime,
})

export const PROTOCOL_OPTIONS = Object.freeze([
  { value: 'sync', label: '同步 · 原生接口' },
  { value: 'async', label: '异步任务 · 原生接口' },
  { value: 'openai', label: 'OpenAI 兼容 · 按渠道支持情况' },
])

const ENDPOINT_FIELDS = [
  'image',
  'imageAsync',
  'video',
  'speech',
  'transcription',
  'openaiImage',
  'openaiSpeech',
  'openaiTranscription',
  'openaiVideo',
  'task',
]

function str(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function intIn(value, fallback, min, max) {
  const n = Number(value)
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

function oneOf(value, fallback, allowed) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

function normalizeLanguages(value, fallback) {
  if (!Array.isArray(value)) return fallback
  const out = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !out.includes(item.trim())) out.push(item.trim())
    if (out.length >= 4) break
  }
  return out
}

export function defaultKeyRef(channelId) {
  const suffix = String(channelId || 'channel').replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()
  return `QWEN_MEDIA_KEY_${suffix}`
}

// Only these plugin-owned credential names may be written or deleted by this
// bundle. A deterministic name per channel also prevents one channel from
// removing another channel's key (or a shared DSH credential) on deletion.
export function keyRefForChannel(channelId) {
  const id = String(channelId || '').trim()
  return id === 'tokenplan' ? DEFAULT_API_KEY_REF : defaultKeyRef(id || 'channel')
}

export function createDefaultChannel() {
  return {
    id: 'tokenplan',
    name: '千问 Token Plan（自定义渠道）',
    source: 'custom',
    providerId: '',
    baseURL: DEFAULT_BASE_URL,
    apiKeyRef: DEFAULT_API_KEY_REF,
    protocol: { image: 'sync', video: 'async', speech: 'sync', transcription: 'sync' },
    models: {
      image: 'qwen-image-3.0-pro',
      video: 'wan3.0-video',
      speech: 'qwen-audio-3.0-tts-plus',
      transcription: 'qwen-audio-3.0-asr-flash',
    },
    defaults: {
      image: { aspect_ratio: '1:1', resolution: '1K' },
      video: { aspect_ratio: '16:9', resolution: '480P', duration: 5 },
      speech: { voice: DEFAULT_VOICE, format: 'mp3', sample_rate: 22050 },
      transcription: { format: 'wav', sample_rate: 16000, language_hints: [] },
    },
    endpoints: Object.fromEntries(ENDPOINT_FIELDS.map((key) => [key, ''])),
  }
}

export function createDefaultConfig() {
  const channel = createDefaultChannel()
  return { version: 1, defaultChannelId: channel.id, channels: [channel] }
}

export function normalizeChannel(raw, existing, fallbackId = 'channel') {
  const input = raw && typeof raw === 'object' ? raw : {}
  const base = existing ?? createDefaultChannel()
  let id = str(input.id, str(base.id, fallbackId))
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) id = fallbackId
  const source = input.source === 'dsh' ? 'dsh' : 'custom'
  const sourceChanged = existing !== undefined && existing.source !== source
  const baseModels =
    sourceChanged || existing === undefined
      ? createDefaultChannel().models
      : base.models ?? createDefaultChannel().models
  const models = {}
  for (const modality of MODALITIES) {
    models[modality] = str(input.models?.[modality], str(baseModels[modality]))
  }
  const baseDefaults =
    sourceChanged || existing === undefined
      ? createDefaultChannel().defaults
      : base.defaults ?? createDefaultChannel().defaults
  const d = input.defaults ?? {}
  const defaults = {
    image: {
      aspect_ratio: str(d.image?.aspect_ratio, str(baseDefaults.image?.aspect_ratio, '1:1')),
      resolution: str(d.image?.resolution, str(baseDefaults.image?.resolution, '1K')),
    },
    video: {
      aspect_ratio: str(d.video?.aspect_ratio, str(baseDefaults.video?.aspect_ratio, '16:9')),
      resolution: str(d.video?.resolution, str(baseDefaults.video?.resolution, '480P')),
      duration: intIn(d.video?.duration, intIn(baseDefaults.video?.duration, 5, -1, 45), -1, 45),
    },
    speech: {
      voice: str(d.speech?.voice, str(baseDefaults.speech?.voice, DEFAULT_VOICE)),
      format: str(d.speech?.format, str(baseDefaults.speech?.format, 'mp3')),
      sample_rate: intIn(d.speech?.sample_rate, intIn(baseDefaults.speech?.sample_rate, 22050, 8000, 96000), 8000, 96000),
    },
    transcription: {
      format: str(d.transcription?.format, str(baseDefaults.transcription?.format, 'wav')),
      sample_rate: intIn(d.transcription?.sample_rate, intIn(baseDefaults.transcription?.sample_rate, 16000, 8000, 96000), 8000, 96000),
      language_hints: normalizeLanguages(
        d.transcription?.language_hints,
        Array.isArray(baseDefaults.transcription?.language_hints) ? baseDefaults.transcription.language_hints : [],
      ),
    },
  }
  const protocol = {}
  const baseProtocol =
    sourceChanged || existing === undefined
      ? createDefaultChannel().protocol
      : base.protocol ?? createDefaultChannel().protocol
  for (const modality of MODALITIES) {
    const fallback = modality === 'video' ? 'async' : 'sync'
    protocol[modality] = oneOf(input.protocol?.[modality], oneOf(baseProtocol[modality], fallback, PROTOCOLS), PROTOCOLS)
  }
  const endpoints = {}
  const baseEndpoints =
    sourceChanged || existing === undefined
      ? {}
      : base.endpoints ?? {}
  for (const field of ENDPOINT_FIELDS) endpoints[field] = str(input.endpoints?.[field], str(baseEndpoints[field]))
  return {
    id,
    name: str(input.name, str(base.name, id)),
    source,
    providerId: source === 'dsh' ? str(input.providerId, str(base.providerId)) : '',
    baseURL: source === 'custom' ? str(input.baseURL, str(base.baseURL, DEFAULT_BASE_URL)) : '',
    apiKeyRef: source === 'dsh' ? '' : keyRefForChannel(id),
    protocol,
    models,
    defaults,
    endpoints,
  }
}

export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const channels = []
  const seen = new Set()
  if (Array.isArray(input.channels)) {
    for (const candidate of input.channels) {
      const id = str(candidate?.id)
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || seen.has(id)) continue
      seen.add(id)
      channels.push(normalizeChannel(candidate, undefined, id))
    }
  }
  if (channels.length === 0) channels.push(createDefaultChannel())
  const defaultChannelId = channels.some((channel) => channel.id === input.defaultChannelId)
    ? input.defaultChannelId
    : channels[0].id
  return { version: 1, defaultChannelId, channels }
}

export function publicChannel(channel) {
  return JSON.parse(JSON.stringify(channel))
}
