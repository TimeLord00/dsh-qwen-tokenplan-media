import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { extname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'
import {
  DEFAULT_VOICE,
  MODALITIES,
  PROTOCOLS,
  keyRefForChannel,
  normalizeChannel,
  publicChannel,
} from './config.js'
import {
  buildNativeAsrBody,
  buildNativeImageBody,
  buildNativeTtsBody,
  buildNativeVideoBody,
  buildOpenAIImageBody,
  buildOpenAITtsBody,
  buildOpenAIVideoBody,
  nativeEndpoint,
  openaiBase,
  openaiEndpoint,
  parseAsrResult,
  parseImageSources,
  parseTaskFailure,
  parseTaskId,
  parseTaskMediaUrl,
  parseTaskStatus,
  parseTtsResult,
  taskBase,
  taskUrl,
} from './builders.js'
import {
  cleanURL,
  clientState,
  findChannel,
  resolveChannelRuntime,
  resolveDshProviderConfig,
} from './channels.js'
import {
  MediaError,
  bearerHeaders,
  extractRequestId,
  fetchBytes,
  fetchJson,
  readResponseBytes,
  sleep,
} from './http.js'
import {
  SpecError,
  askQuestions,
  parseExplicitSize,
  parseRatio,
  sizeFromSpec,
  validateImageGeometry,
  validateVideoSpec,
} from './specs.js'

export const DEFAULT_WAIT_SECONDS = 90
const MAX_INPUT_BYTES = 25 * 1024 * 1024
const MAX_IMAGE_BYTES = 64 * 1024 * 1024
const MAX_VIDEO_BYTES = 512 * 1024 * 1024
const MAX_AUDIO_BYTES = 128 * 1024 * 1024
const MAX_API_JSON_BYTES = 8 * 1024 * 1024
const POLL_INTERVAL_MS = 3000

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
}

function safeStem(value) {
  return String(value || 'media').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'media'
}

function isInside(root, candidate) {
  const rel = relative(resolvePath(root), resolvePath(candidate))
  if (rel === '') return true
  if (isAbsolute(rel)) return false
  return rel.split(sep)[0] !== '..'
}

async function realPathOf(target) {
  try {
    return await realpath(resolvePath(target))
  } catch {
    return resolvePath(target)
  }
}

function checkSampleRate(value, label) {
  if (!Number.isInteger(value) || value < 8000 || value > 96000) {
    throw new MediaError(`${label}的 sample_rate 必须是 8000–96000 之间的整数。`, 'BAD_SAMPLE_RATE')
  }
  return value
}

export async function sessionDirectory(ctx, exec) {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory !== undefined && exec?.agent !== undefined) {
    try {
      return await workingDirectory.ensure(exec.agent, exec.signal)
    } catch {
      // fall through
    }
  }
  const recorded = exec?.agent?.session?.header?.cwd
  return typeof recorded === 'string' && recorded.trim() ? recorded.trim() : process.cwd()
}

export async function outputDirectory(ctx, exec, requested) {
  const session = await sessionDirectory(ctx, exec)
  const leaf = 'qwen-media-output'
  let target
  if (typeof requested === 'string' && requested.trim()) {
    const value = requested.trim()
    target = isAbsolute(value) ? resolvePath(value) : resolvePath(session, value)
  } else {
    target = join(session, leaf)
  }
  if (!isInside(session, target)) {
    throw new MediaError(`output_dir 必须留在当前会话工作区内（${session}）；收到 "${requested}"。`, 'OUTPUT_OUTSIDE_WORKSPACE')
  }
  await mkdir(target, { recursive: true })
  if (!isInside(await realPathOf(session), await realPathOf(target))) {
    throw new MediaError('output_dir 通过符号链接/junction 指向了会话工作区之外，已拒绝写入。', 'OUTPUT_OUTSIDE_WORKSPACE')
  }
  return target
}

async function writeUniqueFile(directory, stem, extension, data) {
  const ext = extension ? (extension.startsWith('.') ? extension : `.${extension}`) : ''
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const file = join(directory, `${safeStem(stem)}${attempt === 1 ? '' : `-${attempt}`}${ext}`)
    try {
      await writeFile(file, data, { flag: 'wx' })
      return file
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  throw new MediaError(`无法在 ${directory} 中生成不冲突的文件名。`, 'NAME_CONFLICT')
}

async function writeTaskFile(directory, stem, extension, data) {
  const ext = extension ? (extension.startsWith('.') ? extension : `.${extension}`) : ''
  const file = join(directory, `${safeStem(stem)}${ext}`)
  // A delivered task id always maps to the same file; polling again refreshes
  // that file instead of accumulating duplicate downloads.
  await writeFile(file, data)
  return file
}

async function readWorkspaceBytes(ctx, exec, requested, maxBytes, label) {
  const session = await sessionDirectory(ctx, exec)
  const value = cleanText(requested)
  if (!value) throw new MediaError(`${label}路径为空。`, 'BAD_PATH')
  const abs = isAbsolute(value) ? resolvePath(value) : resolvePath(session, value)
  if (!isInside(session, abs)) {
    throw new MediaError(`${label}必须位于当前会话工作区内（${session}）；收到 "${requested}"。`, 'PATH_OUTSIDE_WORKSPACE')
  }
  if (!isInside(await realPathOf(session), await realPathOf(abs))) {
    throw new MediaError(`${label}通过符号链接/junction 指向了会话工作区之外，已拒绝读取。`, 'PATH_OUTSIDE_WORKSPACE')
  }
  const data = await readFile(abs)
  if (data.byteLength > maxBytes) {
    throw new MediaError(`${label}超过本地读取上限 ${maxBytes} 字节（实际 ${data.byteLength} 字节）。`, 'INPUT_TOO_LARGE')
  }
  return { data: new Uint8Array(data), ext: extname(abs).slice(1).toLowerCase(), abs }
}

function decodeDataUrl(value) {
  const match = typeof value === 'string' && value.match(/^data:([^;,]+)?((?:;[^,]*)*),(.*)$/s)
  if (!match) return undefined
  const mediaType = match[1] || 'application/octet-stream'
  const isBase64 = /;base64(?:;|$)/i.test(match[2] || '')
  let data
  try {
    data = isBase64 ? new Uint8Array(Buffer.from(match[3], 'base64')) : new Uint8Array(Buffer.from(decodeURIComponent(match[3]), 'utf8'))
  } catch {
    throw new MediaError('data URL 解码失败。', 'BAD_DATA_URL')
  }
  return { data, mediaType }
}

function mimeFromExt(ext) {
  const map = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
    mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/opus', ogg: 'audio/ogg', pcm: 'audio/pcm', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', amr: 'audio/amr', webm: 'audio/webm',
    mp4: 'video/mp4', webm_video: 'video/webm', mov: 'video/quicktime',
  }
  return map[String(ext || '').toLowerCase()] || 'application/octet-stream'
}

function extFromMime(mime, fallback) {
  const value = String(mime || '').toLowerCase().split(';')[0].trim()
  if (value === 'image/png') return 'png'
  if (value === 'image/jpeg' || value === 'image/jpg') return 'jpg'
  if (value === 'image/webp') return 'webp'
  if (value === 'image/gif') return 'gif'
  if (value === 'audio/mpeg' || value === 'audio/mp3') return 'mp3'
  if (value === 'audio/wav' || value === 'audio/x-wav' || value === 'audio/wave') return 'wav'
  if (value === 'audio/opus') return 'opus'
  if (value === 'audio/ogg') return 'ogg'
  if (value === 'audio/pcm' || value === 'audio/l16') return 'pcm'
  if (value === 'audio/flac') return 'flac'
  if (value === 'audio/mp4' || value === 'audio/m4a') return 'm4a'
  if (value === 'audio/aac') return 'aac'
  if (value === 'audio/webm') return 'webm'
  if (value === 'video/mp4') return 'mp4'
  if (value === 'video/webm') return 'webm'
  if (value === 'video/quicktime') return 'mov'
  return fallback || 'bin'
}

function imageMimeOf(data, contentType) {
  const bytes = data
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (typeof contentType === 'string' && /^image\//i.test(contentType)) return contentType.split(';')[0].trim().toLowerCase()
  return 'image/png'
}

function videoMimeOf(contentType) {
  const value = String(contentType || '').toLowerCase()
  if (value.includes('webm')) return 'video/webm'
  if (value.includes('quicktime')) return 'video/quicktime'
  return 'video/mp4'
}

function formatIsValid(value) {
  return typeof value === 'string' && /^[a-z0-9]{2,10}$/i.test(value)
}

function waitSecondsOf(value, fallback = DEFAULT_WAIT_SECONDS) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < 0 || value > 600) {
    throw new MediaError('wait_seconds 必须是 0–600 的整数（0 表示提交后立刻返回任务 ID）。', 'INVALID_WAIT')
  }
  return value
}

function protocolOf(value, fallback) {
  const chosen = value === undefined ? fallback : value
  if (!PROTOCOLS.includes(chosen)) throw new MediaError(`protocol 必须是 ${PROTOCOLS.join(' / ')} 之一。`, 'BAD_PROTOCOL')
  return chosen
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function runtimeOf(ctx, store, channelId) {
  const config = store.load()
  const channel = findChannel(config, channelId)
  return resolveChannelRuntime(ctx, channel)
}

async function mediaBytesFromSource(source, maxBytes, label = '媒体', signal) {
  if (typeof source !== 'string' || !source.trim()) throw new MediaError(`${label}来源为空。`, 'BAD_SOURCE')
  const value = source.trim()
  if (value.startsWith('data:')) {
    const parsed = decodeDataUrl(value)
    if (parsed.data.byteLength > maxBytes) throw new MediaError(`${label}超过上限 ${maxBytes} 字节。`, 'RESPONSE_TOO_LARGE')
    return { data: parsed.data, mediaType: parsed.mediaType }
  }
  if (/^https?:\/\//i.test(value)) {
    const fetched = await fetchBytes({ url: value, maxBytes, timeoutMs: 180000, label: `${label}下载`, signal })
    if (fetched.response.status < 200 || fetched.response.status >= 300) {
      throw new MediaError(`${label}下载失败：HTTP ${fetched.response.status}`, 'DOWNLOAD_FAILED', fetched.response.status)
    }
    return { data: fetched.data, mediaType: fetched.contentType }
  }
  if (/^[A-Za-z0-9+/=\r\n]{80,}$/.test(value)) {
    const data = new Uint8Array(Buffer.from(value, 'base64'))
    return { data, mediaType: '' }
  }
  throw new MediaError(`${label}来源必须是 http(s) URL、data URL 或 base64。`, 'BAD_SOURCE')
}

async function routeAcceptsImages(ctx, exec) {
  try {
    const llm = ctx.get('llm')
    if (!llm || exec?.agent === undefined) return false
    const routed = exec.agent.session?.requestHeader?.()?.config
    const provider = routed?.provider ?? exec.agent.options?.provider
    const model = routed?.model ?? exec.agent.options?.model
    if (!provider || !model) return false
    const info = await llm.resolveModelInfo(provider, model, exec.signal)
    return Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
  } catch {
    return false
  }
}

async function saveImages(ctx, exec, args, sources, meta) {
  const directory = await outputDirectory(ctx, exec, args.output_dir)
  const attachments = ctx.get('attachments')
  const canAttach = attachments && typeof attachments.saveImage === 'function' && await routeAcceptsImages(ctx, exec)
  const images = []
  for (let index = 0; index < sources.length; index += 1) {
    const media = await mediaBytesFromSource(sources[index], MAX_IMAGE_BYTES, '生成图片', exec?.signal)
    const mediaType = imageMimeOf(media.data, media.mediaType)
    const ext = extFromMime(mediaType, 'png')
    const file = await writeUniqueFile(directory, `qwen-image-${stamp()}-${index + 1}`, ext, media.data)
    const item = { path: file, bytes: media.data.byteLength, mediaType }
    if (canAttach) {
      try {
        const ref = await attachments.saveImage({ data: media.data, mediaType, name: file.split(/[\\/]/u).pop() })
        if (ref?.attachmentId) {
          item.attachmentId = ref.attachmentId
          item.attachmentBytes = ref.bytes ?? ref.size ?? item.bytes
          if (ref.mediaType) item.attachmentMediaType = ref.mediaType
          if (ref.width !== undefined) item.width = ref.width
          if (ref.height !== undefined) item.height = ref.height
        }
      } catch {
        // A missing attachment should not discard the saved file.
      }
    }
    images.push(item)
  }
  return { directory, images }
}

function successStatus(status) {
  return ['SUCCEEDED', 'SUCCESS', 'SUCCESSFUL', 'COMPLETED', 'COMPLETE', 'DONE', 'FINISHED'].includes(status)
}

function failureStatus(status) {
  return ['FAILED', 'FAILURE', 'CANCELED', 'CANCELLED', 'ERROR', 'EXPIRED', 'TIMEOUT'].includes(status)
}

async function queryTask(runtime, taskId, taskProtocol, signal) {
  let url
  if (taskProtocol === 'openai') {
    const override = cleanText(runtime.endpoints?.task)
    url = override
      ? `${override.replace(/\/+$/u, '')}/${encodeURIComponent(String(taskId))}`
      : `${openaiEndpoint(runtime, 'video')}/${encodeURIComponent(String(taskId))}`
  } else {
    url = taskUrl(runtime, taskId)
  }
  const { body } = await fetchJson({
    url,
    headers: bearerHeaders(runtime.resolvedApiKey, { Accept: 'application/json' }),
    timeoutMs: 30000,
    signal,
    maxBytes: MAX_API_JSON_BYTES,
    label: '查询任务',
  })
  return body
}

async function pollTask({ runtime, taskId, taskProtocol, waitSeconds, signal }) {
  const deadline = Date.now() + waitSeconds * 1000
  let last = { taskStatus: 'UNKNOWN', body: undefined }
  for (;;) {
    const body = await queryTask(runtime, taskId, taskProtocol, signal)
    const status = parseTaskStatus(body)
    last = { taskStatus: status, body }
    if (successStatus(status)) return { status: 'succeeded', ...last }
    if (failureStatus(status)) throw new MediaError(`任务 ${taskId} 失败（${status}）：${parseTaskFailure(body)}`, 'TASK_FAILED')
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { status: 'pending', ...last }
    await sleep(Math.min(POLL_INTERVAL_MS, remaining), signal)
  }
}

function pendingResult({ kind, runtime, taskId, taskStatus, model, protocol, extra, resumeArgs: extraResumeArgs }) {
  const resumeArgs = {
    task_id: taskId,
    channel_id: runtime.id,
    task_protocol: protocol === 'openai' ? 'openai' : 'async',
    ...(extraResumeArgs || {}),
  }
  if (kind && kind !== 'auto') resumeArgs.kind = kind
  if (model && !resumeArgs.model) resumeArgs.model = model
  return {
    ok: true,
    kind,
    status: 'pending',
    channelId: runtime.id,
    model,
    protocol,
    taskId,
    taskStatus: taskStatus || 'UNKNOWN',
    message: `任务已提交但尚未完成（当前状态 ${taskStatus || 'UNKNOWN'}）。请调用 qwen_media_task_status 查询；如已返回结果，它会自动下载到工作区。不要重复提交同一任务。`,
    resume: {
      tool: 'qwen_media_task_status',
      arguments: resumeArgs,
    },
    ...(extra || {}),
  }
}

export async function listChannels(ctx, store) {
  const config = store.load()
  const channels = config.channels.map((channel) => ({
    id: channel.id,
    name: channel.name,
    source: channel.source,
    ...(channel.providerId ? { providerId: channel.providerId } : {}),
    protocol: channel.protocol,
    models: channel.models,
    defaults: channel.defaults,
    hasAPIKeyRef: Boolean(channel.apiKeyRef || channel.source === 'dsh'),
  }))
  return {
    ok: true,
    defaultChannelId: config.defaultChannelId,
    channels,
    message: '使用 qwen_media_generate_image / generate_video / synthesize_speech / transcribe_audio 时，通过 channel_id 选择渠道；省略则用 defaultChannelId。',
  }
}

export async function generateImage(ctx, store, args, exec) {
  if (!isPlainObject(args)) throw new MediaError('参数必须是对象。', 'BAD_ARGS')
  const config = store.load()
  const channel = findChannel(config, args.channel_id)
  const model = cleanText(args.model) || channel.models.image
  const defaults = { ...channel.defaults.image }
  const useDefaults = args.use_defaults === true
  let spec
  let specSource = 'user'
  const explicit = args.size !== undefined || args.width !== undefined || args.height !== undefined
  if (explicit) {
    let width
    let height
    if (args.size !== undefined) {
      const parsed = parseExplicitSize(args.size)
      if (!parsed) throw new SpecError('size 必须是类似 "1024*1024" 或 "1024x1024" 的宽高像素表达式；也可以分别传 width 和 height。')
      width = parsed.width
      height = parsed.height
    } else {
      if (!Number.isInteger(args.width) || !Number.isInteger(args.height)) {
        throw new SpecError('width 和 height 必须同时提供，且都为整数像素。')
      }
      width = args.width
      height = args.height
    }
    const geometry = validateImageGeometry({ model, width, height })
    spec = { ...geometry, aspect_ratio: parseRatio(`${width}:${height}`)?.value || `${width}:${height}`, resolution: 'custom' }
  } else {
    const ratio = cleanText(args.aspect_ratio)
    const resolution = cleanText(args.resolution)
    const missing = []
    const finalRatio = ratio || (useDefaults ? defaults.aspect_ratio : '')
    const finalResolution = resolution || (useDefaults ? defaults.resolution : '')
    if (!finalRatio) missing.push('aspect_ratio')
    if (!finalResolution) missing.push('resolution')
    if (missing.length > 0) {
      return askQuestions({
        missing,
        defaults,
        modality: 'image',
        model,
      })
    }
    spec = sizeFromSpec({ model, aspect_ratio: finalRatio, resolution: finalResolution })
    if (!ratio || !resolution) specSource = 'defaults'
  }
  const prompt = cleanText(args.prompt)
  if (!prompt) throw new MediaError('prompt 不能为空；请描述想生成的图片内容。', 'BAD_ARGS')
  const protocol = protocolOf(args.protocol, channel.protocol.image)
  const runtime = await resolveChannelRuntime(ctx, channel)
  const waitSeconds = waitSecondsOf(args.wait_seconds)
  const images = []
  if (args.image_urls !== undefined) {
    if (!Array.isArray(args.image_urls) || args.image_urls.length > 3 || args.image_urls.some((item) => typeof item !== 'string' || !item.trim())) {
      throw new MediaError('image_urls 必须是 1–3 个非空 URL/data URL 的数组。', 'BAD_ARGS')
    }
    for (const item of args.image_urls) images.push(item.trim())
  }
  if (args.image_paths !== undefined) {
    if (images.length > 0) throw new MediaError('image_urls 和 image_paths 不能同时传入。', 'BAD_ARGS')
    if (!Array.isArray(args.image_paths) || args.image_paths.length > 3 || args.image_paths.some((item) => typeof item !== 'string' || !item.trim())) {
      throw new MediaError('image_paths 必须是 1–3 个会话工作区内的本地文件路径。', 'BAD_ARGS')
    }
    for (const file of args.image_paths) {
      const loaded = await readWorkspaceBytes(ctx, exec, file, MAX_INPUT_BYTES, '参考图片')
      const mime = imageMimeOf(loaded.data, mimeFromExt(loaded.ext))
      images.push(`data:${mime};base64,${Buffer.from(loaded.data).toString('base64')}`)
    }
  }
  // Re-check with knowledge of whether reference images are present. In
  // particular wan2.7-image-pro only supports 4K for text-to-image without
  // reference images; image editing/reference generation is limited to 2K.
  spec = { ...spec, ...validateImageGeometry({ model, width: spec.width, height: spec.height, hasImageInput: images.length > 0 }) }
  const common = {
    model,
    prompt,
    size: spec.size,
    images,
    negative_prompt: args.negative_prompt,
    seed: args.seed,
    watermark: args.watermark,
    prompt_extend: args.prompt_extend,
  }
  let sources = []
  let usage = {}
  let requestId
  let taskId = args.task_id
  let taskStatus
  if (protocol === 'sync') {
    const { body } = await fetchJson({
      url: nativeEndpoint(runtime, 'image'),
      method: 'POST',
      headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(buildNativeImageBody(common)),
      timeoutMs: 180000,
      signal: exec?.signal,
      maxBytes: MAX_API_JSON_BYTES,
      label: '图片生成',
    })
    sources = parseImageSources(body)
    usage = body?.usage || {}
    requestId = body?.request_id
    if (sources.length === 0) throw new MediaError('图片接口返回成功，但没有找到图片 URL 或 base64 数据。', 'EMPTY_IMAGE_RESPONSE')
  } else if (protocol === 'async') {
    if (taskId === undefined) {
      const { body } = await fetchJson({
        url: nativeEndpoint(runtime, 'imageAsync'),
        method: 'POST',
        headers: bearerHeaders(runtime.resolvedApiKey, {
          'Content-Type': 'application/json',
          'X-DashScope-Async': 'enable',
        }),
        body: JSON.stringify({
          model,
          input: {
            prompt,
            ...(images.length > 0 ? { images } : {}),
            ...(args.negative_prompt ? { negative_prompt: args.negative_prompt } : {}),
          },
          parameters: {
            size: spec.size,
            n: 1,
            ...(Number.isInteger(args.seed) ? { seed: args.seed } : {}),
            ...(typeof args.watermark === 'boolean' ? { watermark: args.watermark } : {}),
            ...(typeof args.prompt_extend === 'boolean' ? { prompt_extend: args.prompt_extend } : {}),
          },
        }),
        timeoutMs: 120000,
        signal: exec?.signal,
        maxBytes: MAX_API_JSON_BYTES,
        label: '异步图片提交',
      })
      requestId = body?.request_id
      taskId = parseTaskId(body)
      sources = parseImageSources(body)
      usage = body?.usage || {}
      if (sources.length === 0 && !taskId) throw new MediaError('异步图片提交成功，但没有返回 task_id 或直接结果。', 'NO_TASK_ID')
    }
    if (sources.length === 0) {
      const polled = await pollTask({ runtime, taskId, taskProtocol: 'async', waitSeconds, signal: exec?.signal })
      taskStatus = polled.taskStatus
      if (polled.status === 'pending') {
        return pendingResult({
          kind: 'image',
          runtime,
          taskId,
          taskStatus,
          model,
          protocol,
          extra: { size: spec },
          resumeArgs: {
            model,
            ...(typeof args.output_dir === 'string' && args.output_dir.trim() ? { output_dir: args.output_dir.trim() } : {}),
          },
        })
      }
      const url = parseTaskMediaUrl(polled.body)
      if (!url) throw new MediaError('图片任务成功，但没有返回可下载的图片 URL。', 'EMPTY_IMAGE_RESPONSE')
      sources = [url]
      usage = polled.body?.usage || {}
      requestId = polled.body?.request_id || requestId
    }
  } else {
    const { body } = await fetchJson({
      url: openaiEndpoint(runtime, 'image'),
      method: 'POST',
      headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(buildOpenAIImageBody({ ...common, width: spec.width, height: spec.height })),
      timeoutMs: 180000,
      signal: exec?.signal,
      maxBytes: MAX_API_JSON_BYTES,
      label: 'OpenAI 兼容图片生成',
    })
    sources = parseImageSources(body)
    usage = body?.usage || {}
    requestId = body?.request_id
    if (sources.length === 0) throw new MediaError('OpenAI 兼容图片接口没有返回 data[].url 或 data[].b64_json。', 'EMPTY_IMAGE_RESPONSE')
  }
  const saved = await saveImages(ctx, exec, args, sources, { channelId: runtime.id, model, size: spec })
  const result = {
    ok: true,
    kind: 'image',
    status: 'completed',
    channelId: runtime.id,
    model,
    protocol,
    size: spec,
    spec_source: specSource,
    images: saved.images,
    output_dir: saved.directory,
    usage,
    ...(requestId ? { requestId } : {}),
    ...(args.task_id ? { taskId: args.task_id } : {}),
  }
  if (protocol === 'openai') result.warning = 'OpenAI 兼容图片端点属于可选/实验通道；Token Plan 官方当前只确认原生同步图像接口。参考图通过顶层 image 扩展字段发送，需网关与所选模型支持；若上游不支持，请改用协议 sync。'
  if (protocol === 'async') result.warning = '原生异步图片端点属于按渠道支持的可选通道；Token Plan 官方文档只确认同步图像生成。若该模型不支持异步，请改用协议 sync。'
  return result
}

export async function generateVideo(ctx, store, args, exec) {
  if (!isPlainObject(args)) throw new MediaError('参数必须是对象。', 'BAD_ARGS')
  const config = store.load()
  const channel = findChannel(config, args.channel_id)
  const model = cleanText(args.model) || channel.models.video
  const defaults = { ...channel.defaults.video }
  const useDefaults = args.use_defaults === true
  const missing = []
  const ratio = cleanText(args.aspect_ratio) || (useDefaults ? defaults.aspect_ratio : '')
  const resolution = cleanText(args.resolution) || (useDefaults ? defaults.resolution : '')
  let duration = args.duration
  if (duration === undefined) duration = useDefaults ? defaults.duration : undefined
  if (!ratio) missing.push('aspect_ratio')
  if (!resolution) missing.push('resolution')
  if (duration === undefined) missing.push('duration')
  if (missing.length > 0) {
    return askQuestions({ missing, defaults, modality: 'video', model })
  }
  const spec = validateVideoSpec({ model, aspect_ratio: ratio, resolution, duration })
  const prompt = cleanText(args.prompt)
  const media = []
  if (args.media !== undefined) {
    if (!Array.isArray(args.media) || args.media.length > 8) {
      throw new MediaError('media 必须是 {type,url} 数组，最多 8 项。', 'BAD_ARGS')
    }
    const types = ['first_frame', 'last_frame', 'reference_image', 'reference_video', 'reference_audio']
    for (const item of args.media) {
      if (!isPlainObject(item) || !types.includes(item.type) || typeof item.url !== 'string' || !item.url.trim()) {
        throw new MediaError(`media 的每一项必须为 {type,url}，type 取 ${types.join(' / ')}。`, 'BAD_ARGS')
      }
      media.push({ type: item.type, url: item.url.trim() })
    }
  }
  if (!prompt && media.length === 0) throw new MediaError('视频生成需要 prompt，或至少一个 media 参考项。', 'BAD_ARGS')
  const protocol = protocolOf(args.protocol, channel.protocol.video)
  const runtime = await resolveChannelRuntime(ctx, channel)
  const waitSeconds = waitSecondsOf(args.wait_seconds)
  let taskId = args.task_id
  let taskStatus
  let videoURL
  let requestId
  let usage = {}
  if (protocol === 'openai') {
    if (!taskId) {
      const { body } = await fetchJson({
        url: openaiEndpoint(runtime, 'video'),
        method: 'POST',
        headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(buildOpenAIVideoBody({ model, prompt, ...spec, media })),
        timeoutMs: 180000,
        signal: exec?.signal,
        maxBytes: MAX_API_JSON_BYTES,
        label: 'OpenAI 兼容视频提交',
      })
      requestId = body?.request_id
      taskId = parseTaskId(body)
      videoURL = parseTaskMediaUrl(body)
      taskStatus = parseTaskStatus(body)
    }
  } else {
    const url = nativeEndpoint(runtime, 'video')
    const headers = bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' })
    if (protocol === 'async') headers['X-DashScope-Async'] = 'enable'
    if (!taskId) {
      const { body } = await fetchJson({
        url,
        method: 'POST',
        headers,
        body: JSON.stringify(buildNativeVideoBody({
          model,
          prompt,
          media,
          ratio: spec.aspect_ratio,
          resolution: spec.resolution,
          duration: spec.duration,
          audio: args.audio,
          watermark: args.watermark,
          prompt_extend: args.prompt_extend,
          seed: args.seed,
        })),
        timeoutMs: 180000,
        signal: exec?.signal,
        maxBytes: MAX_API_JSON_BYTES,
        label: '视频提交',
      })
      requestId = body?.request_id
      taskId = parseTaskId(body)
      videoURL = parseTaskMediaUrl(body)
      taskStatus = parseTaskStatus(body)
      usage = body?.usage || {}
    }
  }
  if (!videoURL && !taskId) throw new MediaError('视频提交成功，但响应中没有视频 URL，也没有 task_id。', 'NO_TASK_ID')
  if (!videoURL && taskId) {
    const polled = await pollTask({
      runtime,
      taskId,
      taskProtocol: protocol === 'openai' ? 'openai' : 'async',
      waitSeconds,
      signal: exec?.signal,
    })
    taskStatus = polled.taskStatus
    if (polled.status === 'pending') {
      return pendingResult({
        kind: 'video',
        runtime,
        taskId,
        taskStatus,
        model,
        protocol,
        extra: { spec, task_protocol: protocol === 'openai' ? 'openai' : 'async' },
        resumeArgs: {
          model,
          ...(typeof args.output_dir === 'string' && args.output_dir.trim() ? { output_dir: args.output_dir.trim() } : {}),
        },
      })
    }
    videoURL = parseTaskMediaUrl(polled.body)
    usage = polled.body?.usage || usage
    requestId = polled.body?.request_id || requestId
    if (!videoURL) throw new MediaError('视频任务成功，但没有返回可下载的视频 URL。', 'EMPTY_VIDEO_RESPONSE')
  }
  const mediaBytes = await mediaBytesFromSource(videoURL, MAX_VIDEO_BYTES, '生成视频', exec?.signal)
  const mediaType = mediaBytes.mediaType && /^video\//i.test(mediaBytes.mediaType) ? mediaBytes.mediaType.split(';')[0].trim() : videoMimeOf(mediaBytes.mediaType)
  const directory = await outputDirectory(ctx, exec, args.output_dir)
  const file = await writeUniqueFile(directory, `qwen-video-${stamp()}`, extFromMime(mediaType, 'mp4'), mediaBytes.data)
  return {
    ok: true,
    kind: 'video',
    status: 'completed',
    channelId: runtime.id,
    model,
    protocol,
    spec,
    ...(taskId ? { taskId } : {}),
    ...(taskStatus ? { taskStatus } : {}),
    video: { path: file, bytes: mediaBytes.data.byteLength, mediaType },
    output_dir: directory,
    usage,
    ...(requestId ? { requestId } : {}),
    ...(protocol === 'openai' ? { warning: 'OpenAI 兼容视频提交/查询属于实验通道，不同网关的 /videos 协议可能不一致；Token Plan 官方只确认原生视频接口。可用渠道 endpoints.openaiVideo 覆盖提交地址。' } : {}),
  }
}

export async function synthesizeSpeech(ctx, store, args, exec) {
  if (!isPlainObject(args)) throw new MediaError('参数必须是对象。', 'BAD_ARGS')
  const config = store.load()
  const channel = findChannel(config, args.channel_id)
  const text = cleanText(args.text)
  if (!text) throw new MediaError('text 不能为空；请提供要合成的文本。', 'BAD_ARGS')
  const model = cleanText(args.model) || channel.models.speech
  const voice = cleanText(args.voice) || channel.defaults.speech.voice || DEFAULT_VOICE
  const format = (cleanText(args.format) || channel.defaults.speech.format || 'mp3').toLowerCase()
  if (!['mp3', 'pcm', 'wav', 'opus'].includes(format)) {
    throw new MediaError('语音格式必须是 mp3、pcm、wav、opus 之一。', 'BAD_FORMAT')
  }
  const sampleRate = checkSampleRate(Number.isInteger(args.sample_rate) ? args.sample_rate : channel.defaults.speech.sample_rate, '语音合成')
  const protocol = protocolOf(args.protocol, channel.protocol.speech)
  if (protocol === 'async') {
    throw new MediaError('语音合成当前支持 sync（原生）和 openai 两种协议；Token Plan 官方语音合成是同步接口，没有异步任务模式。请把该渠道的语音默认协议改为 sync 或 openai。', 'ASYNC_SPEECH_UNSUPPORTED')
  }
  const runtime = await resolveChannelRuntime(ctx, channel)
  let audioBytes
  let mediaType
  let usage = {}
  let requestId
  let expiresAt
  if (protocol === 'sync') {
    const { body } = await fetchJson({
      url: nativeEndpoint(runtime, 'speech'),
      method: 'POST',
      headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(buildNativeTtsBody({ model, text, voice, format, sample_rate: sampleRate })),
      timeoutMs: 120000,
      signal: exec?.signal,
      maxBytes: MAX_API_JSON_BYTES,
      label: '语音合成',
    })
    const parsed = parseTtsResult(body)
    if (!parsed) throw new MediaError('语音合成响应里没有 output.audio.url 或 output.audio.data。', 'EMPTY_AUDIO_RESPONSE')
    usage = body?.usage || {}
    requestId = body?.request_id
    expiresAt = parsed.expiresAt
    if (parsed.url) {
      const downloaded = await mediaBytesFromSource(parsed.url, MAX_AUDIO_BYTES, '合成语音', exec?.signal)
      audioBytes = downloaded.data
      mediaType = downloaded.mediaType || mimeFromExt(format)
    } else {
      audioBytes = decodeDataUrl(parsed.data)?.data || new Uint8Array(Buffer.from(parsed.data, 'base64'))
      mediaType = parsed.mediaType || mimeFromExt(format)
    }
  } else {
    const fetched = await fetchBytes({
      url: openaiEndpoint(runtime, 'speech'),
      method: 'POST',
      headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(buildOpenAITtsBody({ model, text, voice, format })),
      timeoutMs: 120000,
      signal: exec?.signal,
      maxBytes: MAX_AUDIO_BYTES,
      label: 'OpenAI 兼容语音合成',
    })
    if (fetched.response.status < 200 || fetched.response.status >= 300) {
      const textBody = new TextDecoder().decode(fetched.data).slice(0, 500)
      throw new MediaError(`OpenAI 兼容语音合成失败：HTTP ${fetched.response.status} ${textBody}`, 'HTTP_ERROR', fetched.response.status)
    }
    const contentType = String(fetched.contentType || '').toLowerCase()
    if (contentType.includes('application/json') || contentType.includes('text/json')) {
      let body
      try { body = JSON.parse(new TextDecoder().decode(fetched.data)) } catch { body = undefined }
      const parsed = parseTtsResult(body)
      if (parsed?.url) {
        const downloaded = await mediaBytesFromSource(parsed.url, MAX_AUDIO_BYTES, '合成语音', exec?.signal)
        audioBytes = downloaded.data
        mediaType = downloaded.mediaType || mimeFromExt(format)
      } else if (parsed?.data) {
        audioBytes = new Uint8Array(Buffer.from(parsed.data, 'base64'))
        mediaType = parsed.mediaType || mimeFromExt(format)
      } else {
        throw new MediaError('OpenAI 兼容语音接口返回 JSON，但没有音频 URL/data。', 'EMPTY_AUDIO_RESPONSE')
      }
      usage = body?.usage || {}
      requestId = body?.request_id
    } else {
      audioBytes = fetched.data
      mediaType = fetched.contentType || mimeFromExt(format)
    }
  }
  if (!audioBytes || audioBytes.byteLength === 0) throw new MediaError('语音合成返回了空音频。', 'EMPTY_AUDIO_RESPONSE')
  const directory = await outputDirectory(ctx, exec, args.output_dir)
  const file = await writeUniqueFile(directory, `qwen-speech-${stamp()}`, format, audioBytes)
  return {
    ok: true,
    kind: 'speech',
    status: 'completed',
    channelId: runtime.id,
    model,
    protocol,
    voice,
    format,
    sample_rate: sampleRate,
    audio: { path: file, bytes: audioBytes.byteLength, mediaType: mediaType || mimeFromExt(format) },
    output_dir: directory,
    usage,
    ...(requestId ? { requestId } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(protocol === 'openai' ? { warning: 'OpenAI 兼容语音端点属于可选/实验通道；Token Plan 官方当前只确认原生同步 TTS 接口。' } : {}),
  }
}

function parseFiletransPayload(payload) {
  const collected = []
  const pushSentences = (list) => {
    if (!Array.isArray(list)) return
    for (const item of list) {
      collected.push({
        text: typeof item?.text === 'string' ? item.text : '',
        begin_time: item?.begin_time ?? item?.beginTime,
        end_time: item?.end_time ?? item?.endTime,
        speaker_id: item?.speaker_id ?? item?.speakerId ?? null,
      })
    }
  }
  const roots = [payload, payload?.output, payload?.data].filter(Boolean)
  for (const root of roots) {
    if (Array.isArray(root.transcripts)) {
      for (const transcript of root.transcripts) {
        if (typeof transcript?.text === 'string' && !transcript.sentences) collected.push({ text: transcript.text, speaker_id: null })
        pushSentences(transcript?.sentences)
      }
    }
    pushSentences(root.sentences)
  }
  let text = ''
  for (const root of roots) if (typeof root.text === 'string' && root.text.trim()) { text = root.text; break }
  if (!text) text = collected.map((item) => item.text).filter(Boolean).join('\n')
  const speakers = [...new Set(collected.map((item) => item.speaker_id).filter((id) => id !== null && id !== undefined))]
  return { text, sentences: collected, speakers }
}

function transcriptDocument(parsed) {
  const labelled = parsed.sentences.filter((item) => item.speaker_id !== null && item.speaker_id !== undefined && item.text)
  if (labelled.length > 0) {
    return labelled.map((item) => `[说话人 ${item.speaker_id}] ${item.text}`).join('\n') + '\n'
  }
  return `${parsed.text || ''}\n`
}

export async function transcribeAudio(ctx, store, args, exec) {
  if (!isPlainObject(args)) throw new MediaError('参数必须是对象。', 'BAD_ARGS')
  const config = store.load()
  const channel = findChannel(config, args.channel_id)
  const model = cleanText(args.model) || channel.models.transcription
  const protocol = protocolOf(args.protocol, channel.protocol.transcription)
  const runtime = await resolveChannelRuntime(ctx, channel)
  const speakerDiarization = args.speaker_diarization === true
  if (speakerDiarization && protocol === 'openai') {
    throw new MediaError('OpenAI 兼容转写协议没有统一的说话人分离字段；请改用原生同步协议（模型需为 qwen-audio-3.1-asr-flash 或 qwen-audio-4-asr，且这些模型不在 Token Plan 套餐中）。', 'DIARIZATION_UNSUPPORTED')
  }
  let format = (cleanText(args.format) || '').toLowerCase()
  let sourceURL
  let localBytes
  let localMediaType
  let inputKind
  if (args.audio_url !== undefined) {
    sourceURL = cleanText(args.audio_url)
    if (!/^https?:\/\//i.test(sourceURL)) throw new MediaError('audio_url 必须是公网 http(s) URL。', 'BAD_ARGS')
    inputKind = 'url'
  } else if (args.audio_path !== undefined) {
    const loaded = await readWorkspaceBytes(ctx, exec, args.audio_path, MAX_INPUT_BYTES, '音频')
    localBytes = loaded.data
    format = format || loaded.ext
    localMediaType = mimeFromExt(loaded.ext)
    inputKind = 'file'
  } else if (args.audio_base64 !== undefined) {
    if (typeof args.audio_base64 !== 'string' || !args.audio_base64.trim()) throw new MediaError('audio_base64 不能为空。', 'BAD_ARGS')
    const raw = args.audio_base64.trim()
    const parsed = raw.startsWith('data:') ? decodeDataUrl(raw) : undefined
    localBytes = parsed ? parsed.data : new Uint8Array(Buffer.from(raw, 'base64'))
    localMediaType = parsed?.mediaType || ''
    if (parsed) format = format || extFromMime(parsed.mediaType, '')
    if (localBytes.byteLength > MAX_INPUT_BYTES) throw new MediaError(`音频超过输入上限 ${MAX_INPUT_BYTES} 字节。`, 'INPUT_TOO_LARGE')
    inputKind = 'base64'
  } else {
    throw new MediaError('请提供 audio_url、audio_path 或 audio_base64 之一。', 'BAD_ARGS')
  }
  if (!format && sourceURL) {
    try {
      const pathname = new URL(sourceURL).pathname
      const match = pathname.match(/\.([a-z0-9]{2,6})$/i)
      if (match) format = match[1].toLowerCase()
    } catch { /* ignore */ }
  }
  format = format || channel.defaults.transcription.format || 'wav'
  if (!formatIsValid(format)) throw new MediaError(`无法识别音频格式 "${format}"，请显式传 format（如 wav、mp3）。`, 'BAD_FORMAT')
  let sampleRate = Number.isInteger(args.sample_rate) ? args.sample_rate : channel.defaults.transcription.sample_rate
  if (sampleRate !== undefined && sampleRate !== null) sampleRate = checkSampleRate(sampleRate, '语音识别')
  const languageHints = Array.isArray(args.language_hints)
    ? args.language_hints.filter((item) => typeof item === 'string' && item.trim()).slice(0, 4)
    : channel.defaults.transcription.language_hints
  if (protocol === 'async') {
    if (/token-plan\.maas\.qianwenaiapi\.com/i.test(runtime.baseURL)) {
      throw new MediaError('Token Plan 官方只提供同步的 qwen-audio-3.0-asr-flash，单次不超过 5 分钟，没有异步文件转写端点。请把转录协议改成 sync；长音频异步分离转写请新建“标准 DashScope/百炼按量”自定义渠道并配置合适的 filetrans 模型。', 'ASYNC_ASR_UNSUPPORTED')
    }
    if (inputKind !== 'url') {
      throw new MediaError('异步转写协议需要公网可访问的 audio_url；本地文件或 base64 请改用同步协议，或先上传到公网可读地址。', 'ASYNC_NEEDS_URL')
    }
    const endpoint = cleanText(channel.endpoints.transcription) || `${new URL(runtime.baseURL).origin}/api/v1/services/audio/asr/transcription`
    const parameters = {}
    if (speakerDiarization) parameters.diarization_enabled = true
    if (sampleRate) parameters.sample_rate = sampleRate
    if (languageHints?.length) parameters.language_hints = languageHints
    const { body } = await fetchJson({
      url: endpoint,
      method: 'POST',
      headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' }),
      body: JSON.stringify({ model, input: { file_urls: [sourceURL] }, parameters }),
      timeoutMs: 120000,
      signal: exec?.signal,
      maxBytes: MAX_API_JSON_BYTES,
      label: '异步转写提交',
    })
    const taskId = parseTaskId(body)
    if (!taskId) throw new MediaError('异步转写提交成功，但没有返回 task_id。', 'NO_TASK_ID')
    const waitSeconds = waitSecondsOf(args.wait_seconds)
    const polled = await pollTask({ runtime, taskId, taskProtocol: 'async', waitSeconds, signal: exec?.signal })
    if (polled.status === 'pending') {
      return pendingResult({
        kind: 'transcription',
        runtime,
        taskId,
        taskStatus: polled.taskStatus,
        model,
        protocol,
        extra: { task_protocol: 'async' },
        resumeArgs: {
          ...(speakerDiarization ? { speaker_diarization: true } : {}),
          ...(typeof args.output_dir === 'string' && args.output_dir.trim() ? { output_dir: args.output_dir.trim() } : {}),
        },
      })
    }
    const out = polled.body?.output || {}
    let transcriptURL
    for (const item of Array.isArray(out.results) ? out.results : []) {
      if (typeof item?.transcription_url === 'string') { transcriptURL = item.transcription_url; break }
    }
    transcriptURL ||= out.transcription_url
    let parsed
    if (transcriptURL) {
      const { body: payload } = await fetchJson({ url: transcriptURL, timeoutMs: 60000, signal: exec?.signal, maxBytes: MAX_API_JSON_BYTES, label: '转写结果下载' })
      parsed = parseFiletransPayload(payload)
    } else {
      parsed = parseFiletransPayload(polled.body)
    }
    return {
      ok: true,
      kind: 'transcription',
      status: 'completed',
      channelId: runtime.id,
      model,
      protocol,
      taskId,
      taskStatus: polled.taskStatus,
      text: parsed.text,
      sentences: parsed.sentences,
      speakers: parsed.speakers,
      diarization: { requested: speakerDiarization, detected: parsed.speakers.length > 0, supported: parsed.speakers.length > 0 },
    }
  }
  if (protocol === 'sync') {
    let inputData
    if (inputKind === 'url') inputData = sourceURL
    else {
      const mime = localMediaType || mimeFromExt(format)
      inputData = `data:${mime};base64,${Buffer.from(localBytes).toString('base64')}`
    }
    let body
    try {
      body = buildNativeAsrBody({ model, data: inputData, format, sample_rate: sampleRate, language_hints: languageHints, speaker_diarization: speakerDiarization })
    } catch (error) {
      throw error
    }
    const { body: response } = await fetchJson({
      url: nativeEndpoint(runtime, 'transcription'),
      method: 'POST',
      headers: bearerHeaders(runtime.resolvedApiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      timeoutMs: 300000,
      signal: exec?.signal,
      maxBytes: MAX_API_JSON_BYTES,
      label: '语音识别',
    })
    const parsed = parseAsrResult(response)
    return {
      ok: true,
      kind: 'transcription',
      status: 'completed',
      channelId: runtime.id,
      model,
      protocol,
      text: parsed.text,
      sentences: parsed.sentences,
      speakers: parsed.speakers,
      diarization: {
        requested: speakerDiarization,
        detected: parsed.speakers.length > 0,
        supported: parsed.speakers.length > 0,
        ...(speakerDiarization && /token-plan\.maas\.qianwenaiapi\.com/i.test(runtime.baseURL) ? { warning: 'Token Plan 官方只列 qwen-audio-3.0-asr-flash（不支持分离）；3.1/4 分离参数只适用于标准 DashScope 按量渠道。' } : {}),
      },
      usage: parsed.usage,
      ...(parsed.requestId ? { requestId: parsed.requestId } : {}),
    }
  }
  let bytes
  let mime
  if (inputKind === 'url') {
    const downloaded = await mediaBytesFromSource(sourceURL, MAX_INPUT_BYTES, '音频下载', exec?.signal)
    bytes = downloaded.data
    mime = downloaded.mediaType || mimeFromExt(format)
  } else {
    bytes = localBytes
    mime = localMediaType || mimeFromExt(format)
  }
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), `audio.${format}`)
  form.append('model', model)
  if (languageHints?.length) form.append('language', languageHints[0])
  form.append('response_format', 'json')
  const { body } = await fetchJson({
    url: openaiEndpoint(runtime, 'transcription'),
    method: 'POST',
    headers: bearerHeaders(runtime.resolvedApiKey),
    body: form,
    timeoutMs: 300000,
    signal: exec?.signal,
    maxBytes: MAX_API_JSON_BYTES,
    label: 'OpenAI 兼容语音识别',
  })
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  const segments = Array.isArray(body?.segments) ? body.segments.map((item) => ({
    text: typeof item?.text === 'string' ? item.text : '',
    begin_time: item?.start,
    end_time: item?.end,
    speaker_id: item?.speaker_id ?? null,
  })) : []
  const speakers = [...new Set(segments.map((item) => item.speaker_id).filter((id) => id !== null && id !== undefined))]
  return {
    ok: true,
    kind: 'transcription',
    status: 'completed',
    channelId: runtime.id,
    model,
    protocol,
    text,
    sentences: segments,
    speakers,
    diarization: { requested: speakerDiarization, detected: speakers.length > 0, supported: false },
    usage: body?.usage || {},
    ...(body?.request_id ? { requestId: body.request_id } : {}),
    warning: 'OpenAI 兼容转写端点属于可选/实验通道；Token Plan 官方当前只确认原生同步 ASR 接口。',
  }
}

export async function taskStatus(ctx, store, args, exec) {
  if (!isPlainObject(args)) throw new MediaError('参数必须是对象。', 'BAD_ARGS')
  const taskId = cleanText(args.task_id)
  if (!taskId) throw new MediaError('task_id 不能为空。', 'BAD_ARGS')
  const runtime = await runtimeOf(ctx, store, args.channel_id)
  let taskProtocol = args.task_protocol || args.protocol
  if (!taskProtocol) {
    taskProtocol = runtime.protocol.video === 'openai' || runtime.protocol.image === 'openai' ? 'openai' : 'async'
  }
  if (!['async', 'openai'].includes(taskProtocol)) taskProtocol = 'async'
  const waitSeconds = waitSecondsOf(args.wait_seconds, 60)
  const polled = await pollTask({ runtime, taskId, taskProtocol, waitSeconds, signal: exec?.signal })
  const requestedKind = cleanText(args.kind) || 'auto'
  if (polled.status === 'pending') {
    const kind = requestedKind === 'auto' ? 'video' : requestedKind
    const model = cleanText(args.model) || ({
      image: runtime.models.image,
      video: runtime.models.video,
      audio: runtime.models.speech,
      transcription: runtime.models.transcription,
    }[kind] || runtime.models.video)
    return pendingResult({
      kind: args.kind || 'auto',
      runtime,
      taskId,
      taskStatus: polled.taskStatus,
      model,
      protocol: taskProtocol === 'openai' ? 'openai' : 'async',
      extra: { task_protocol: taskProtocol },
      resumeArgs: {
        ...(args.speaker_diarization === true ? { speaker_diarization: true } : {}),
        ...(typeof args.output_dir === 'string' && args.output_dir.trim() ? { output_dir: args.output_dir.trim() } : {}),
      },
    })
  }
  const url = parseTaskMediaUrl(polled.body)
  const kind = requestedKind === 'auto' && !url ? 'transcription' : requestedKind
  if (kind === 'transcription') {
    const output = polled.body?.output || polled.body || {}
    let transcriptURL
    for (const item of Array.isArray(output.results) ? output.results : []) {
      if (typeof item?.transcription_url === 'string') { transcriptURL = item.transcription_url; break }
    }
    transcriptURL ||= output.transcription_url
    let parsed
    if (transcriptURL) {
      const { body: payload } = await fetchJson({
        url: transcriptURL,
        timeoutMs: 60000,
        signal: exec?.signal,
        maxBytes: MAX_API_JSON_BYTES,
        label: '转写结果下载',
      })
      parsed = parseFiletransPayload(payload)
    } else {
      parsed = parseFiletransPayload(polled.body)
    }
    if (!parsed.text && parsed.sentences.length === 0) {
      throw new MediaError(`任务 ${taskId} 已完成，但没有返回转写文本或 transcription_url。`, 'EMPTY_TASK_RESPONSE')
    }
    const speakerDiarization = args.speaker_diarization === true
    const directory = await outputDirectory(ctx, exec, args.output_dir)
    const textBody = transcriptDocument(parsed)
    const file = await writeTaskFile(directory, `qwen-transcript-${safeStem(taskId)}`, 'txt', Buffer.from(textBody, 'utf8'))
    return {
      ok: true,
      kind: 'transcription',
      status: 'completed',
      channelId: runtime.id,
      model: cleanText(args.model) || runtime.models.transcription,
      protocol: taskProtocol === 'openai' ? 'openai' : 'async',
      taskId,
      taskStatus: polled.taskStatus,
      text: parsed.text,
      sentences: parsed.sentences,
      speakers: parsed.speakers,
      diarization: {
        requested: speakerDiarization,
        detected: parsed.speakers.length > 0,
        supported: parsed.speakers.length > 0,
      },
      transcript: { path: file, bytes: Buffer.byteLength(textBody), mediaType: 'text/plain' },
      output_dir: directory,
    }
  }
  if (!url) throw new MediaError(`任务 ${taskId} 已完成，但没有返回可下载的媒体 URL。`, 'EMPTY_TASK_RESPONSE')
  const bytes = await mediaBytesFromSource(url, MAX_VIDEO_BYTES, '任务产物', exec?.signal)
  const finalKind = kind === 'auto' ? 'video' : kind
  const contentType = bytes.mediaType || ''
  let mediaType
  let ext
  if (finalKind === 'image') {
    mediaType = imageMimeOf(bytes.data, contentType)
    ext = extFromMime(mediaType, 'png')
  } else if (finalKind === 'audio') {
    mediaType = contentType || 'audio/mpeg'
    ext = extFromMime(mediaType, 'mp3')
  } else {
    mediaType = videoMimeOf(contentType)
    ext = extFromMime(mediaType, 'mp4')
  }
  const directory = await outputDirectory(ctx, exec, args.output_dir)
  const prefix = finalKind === 'image' ? 'qwen-image' : finalKind === 'audio' ? 'qwen-audio' : 'qwen-video'
  const file = await writeTaskFile(directory, `${prefix}-${safeStem(taskId)}`, ext, bytes.data)
  return {
    ok: true,
    kind: finalKind,
    status: 'completed',
    channelId: runtime.id,
    taskId,
    taskStatus: polled.taskStatus,
    media: { path: file, bytes: bytes.data.byteLength, mediaType },
    output_dir: directory,
    ...(finalKind === 'image' ? { images: [{ path: file, bytes: bytes.data.byteLength, mediaType }] } : {}),
    ...(finalKind === 'video' ? { video: { path: file, bytes: bytes.data.byteLength, mediaType } } : {}),
    ...(finalKind === 'audio' ? { audio: { path: file, bytes: bytes.data.byteLength, mediaType } } : {}),
  }
}

export async function probeChannel(ctx, store, channelId) {
  let channel
  try {
    channel = findChannel(store.load(), channelId)
  } catch (error) {
    return { ok: false, channelId, checks: [], message: error?.message || String(error) }
  }
  const checks = []
  let runtime
  try {
    runtime = channel.source === 'dsh' ? await resolveChannelRuntime(ctx, channel) : await resolveChannelRuntime(ctx, channel)
    checks.push({ name: 'channel', ok: true, detail: `${channel.source === 'dsh' ? 'DSH 渠道 ' + channel.providerId : '自定义渠道'}：${runtime.baseURL}` })
    checks.push({ name: 'credential', ok: true, detail: runtime.apiKeyRef ? `已解析凭据 ${runtime.apiKeyRef}` : '已解析渠道凭据' })
  } catch (error) {
    checks.push({ name: 'channel', ok: false, detail: error?.message || String(error) })
    return { ok: false, channelId: channel.id, checks, message: '渠道配置或凭据不完整，无法继续探测。' }
  }
  const tryJsonModels = async () => {
    const url = `${openaiBase(runtime)}/models`
    try {
      const res = await fetchBytes({
        url,
        headers: bearerHeaders(runtime.resolvedApiKey, { Accept: 'application/json' }),
        timeoutMs: 20000,
        maxBytes: 1024 * 1024,
        label: 'OpenAI 兼容 /models 探测',
      })
      if (res.response.status === 200) {
        let parsed
        try { parsed = JSON.parse(new TextDecoder().decode(res.data)) } catch { parsed = undefined }
        const looksJSON = parsed !== null && typeof parsed === 'object'
          && (Array.isArray(parsed) || Array.isArray(parsed.data) || typeof parsed.object === 'string')
        if (looksJSON) return { ok: true, status: 200, detail: 'GET /models 成功，网络与鉴权握手通过；模型权限和额度仍需实际生成验证。', endpoint: url }
        return { ok: false, status: res.response.status, detail: 'GET /models 返回 200 但不是模型 JSON（可能是网页回退），继续探测原生任务接口。', endpoint: url }
      }
      if (res.response.status === 401 || res.response.status === 403) {
        return { ok: false, status: res.response.status, detail: `GET /models 被拒绝（HTTP ${res.response.status}），API Key 或渠道权限可能无效。`, endpoint: url, fatalAuth: true }
      }
      return { ok: false, status: res.response.status, detail: `GET /models 返回 HTTP ${res.response.status}。`, endpoint: url }
    } catch (error) {
      return { ok: false, status: 0, detail: error?.message || String(error), endpoint: url }
    }
  }
  const tryNativeTaskProbe = async () => {
    const url = taskUrl(runtime, '00000000-0000-0000-0000-000000000000')
    try {
      const res = await fetchBytes({
        url,
        headers: bearerHeaders(runtime.resolvedApiKey, { Accept: 'application/json' }),
        timeoutMs: 20000,
        maxBytes: 1024 * 1024,
        label: '原生任务接口探测',
      })
      const status = res.response.status
      if (status === 401 || status === 403) {
        return { ok: false, status, detail: `任务接口探测被拒绝（HTTP ${status}），API Key 或渠道权限可能无效。`, endpoint: url, fatalAuth: true }
      }
      if (status === 200 || [400, 404, 405, 422].includes(status)) {
        let parsed
        try { parsed = JSON.parse(new TextDecoder().decode(res.data)) } catch { parsed = undefined }
        const looksTaskResponse = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
          && ['code', 'message', 'request_id', 'task_id', 'task_status', 'output', 'status'].some((key) => key in parsed)
        if (!looksTaskResponse) {
          return { ok: false, status, detail: `任务接口返回 HTTP ${status}，但响应不是可识别的任务 API JSON；请检查 baseURL 或改用 OpenAI 兼容探测。`, endpoint: url }
        }
        return { ok: true, status, detail: `GET /api/v1/tasks/<probe-id> 返回 HTTP ${status} 的任务 JSON，服务可达且未当场拒绝鉴权（未消耗生成额度；模型权限/额度仍需实际生成验证）。`, endpoint: url }
      }
      return { ok: false, status, detail: `任务接口探测返回 HTTP ${status}。`, endpoint: url }
    } catch (error) {
      return { ok: false, status: 0, detail: error?.message || String(error), endpoint: url }
    }
  }
  const looksOpenAI = /(^|:)\/?(?:compatible-mode\/)?v1\/?$/i.test(runtime.baseURL) || /compatible-mode\/v1/i.test(runtime.baseURL) || MODALITIES.some((modality) => runtime.protocol?.[modality] === 'openai')
  let chosen = null
  if (looksOpenAI) {
    const modelProbe = await tryJsonModels()
    checks.push({ name: 'openai_models', ok: modelProbe.ok, ...(modelProbe.status ? { status: modelProbe.status } : {}), detail: modelProbe.detail, endpoint: modelProbe.endpoint })
    chosen = modelProbe
    if (!modelProbe.ok && !modelProbe.fatalAuth) {
      const nativeProbe = await tryNativeTaskProbe()
      checks.push({ name: 'native_task', ok: nativeProbe.ok, ...(nativeProbe.status ? { status: nativeProbe.status } : {}), detail: nativeProbe.detail, endpoint: nativeProbe.endpoint })
      if (nativeProbe.ok) chosen = nativeProbe
    }
  } else {
    const nativeProbe = await tryNativeTaskProbe()
    checks.push({ name: 'native_task', ok: nativeProbe.ok, ...(nativeProbe.status ? { status: nativeProbe.status } : {}), detail: nativeProbe.detail, endpoint: nativeProbe.endpoint })
    chosen = nativeProbe
  }
  return {
    ok: Boolean(chosen?.ok),
    channelId: channel.id,
    name: channel.name,
    checks,
    message: chosen?.ok
      ? '测试通过：连接和鉴权握手可用。该测试不调用收费生成接口，不等同于验证具体模型的生成权限与额度。'
      : '测试未通过：请查看下方检查项（常见原因：baseURL、协议类型、API Key 或网络）。',
    safe_probe: true,
  }
}

export function saveChannelConfig(store, payload) {
  const input = isPlainObject(payload) ? payload : {}
  const channelInput = isPlainObject(input.channel) ? input.channel : input
  const rawProtocol = isPlainObject(channelInput.protocol) ? channelInput.protocol : {}
  for (const modality of MODALITIES) {
    if (rawProtocol[modality] !== undefined && !PROTOCOLS.includes(rawProtocol[modality])) {
      throw new MediaError(`${modality} 的协议只能是 sync、async 或 openai。`, 'BAD_PROTOCOL')
    }
  }
  const current = store.load()
  const rawId = cleanText(channelInput.id)
  const id = rawId || `channel-${randomBytes(3).toString('hex')}`
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new MediaError('渠道 ID 只能包含字母、数字、下划线和连字符，长度 1–64。', 'BAD_CHANNEL_ID')
  const existing = current.channels.find((item) => item.id === id)
  const normalized = normalizeChannel({ ...channelInput, id }, existing, id)
  if (normalized.source === 'custom') {
    normalized.apiKeyRef = keyRefForChannel(id)
    if (!normalized.baseURL) throw new MediaError('自定义渠道需要填写 baseURL（例如 https://token-plan.maas.qianwenaiapi.com）。', 'BAD_BASE_URL')
    try {
      const parsed = new URL(normalized.baseURL)
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('protocol')
      if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('embedded-credentials-or-query')
      }
    } catch {
      throw new MediaError('自定义渠道的 baseURL 必须是有效的 http(s) URL，且不能包含内嵌凭据、查询参数或片段。', 'BAD_BASE_URL')
    }
    normalized.baseURL = cleanURL(normalized.baseURL)
  } else if (!normalized.providerId) {
    throw new MediaError('DSH 渠道需要选择一个已配置的模型提供商。', 'DSH_PROVIDER_MISSING')
  }
  for (const modality of MODALITIES) {
    if (!normalized.models[modality] || !String(normalized.models[modality]).trim()) {
      throw new MediaError(`${modality} 的默认模型不能为空。`, 'BAD_MODEL')
    }
  }
  try {
    sizeFromSpec({ model: normalized.models.image, aspect_ratio: normalized.defaults.image.aspect_ratio, resolution: normalized.defaults.image.resolution })
  } catch (error) {
    throw new MediaError(`默认图片规格无效：${error.message}`, 'BAD_DEFAULT_SPEC')
  }
  try {
    validateVideoSpec({ model: normalized.models.video, ...normalized.defaults.video })
  } catch (error) {
    throw new MediaError(`默认视频规格无效：${error.message}`, 'BAD_DEFAULT_SPEC')
  }
  if (normalized.protocol.speech === 'async') {
    throw new MediaError('语音合成没有异步任务接口，默认协议只能设为 sync 或 openai。', 'BAD_PROTOCOL')
  }
  const isTokenPlan = normalized.source === 'dsh'
    ? /(?:qwen[-_]?)?token[-_]?plan/i.test(normalized.providerId || '')
    : normalized.baseURL.toLowerCase().startsWith('https://token-plan.maas.qianwenaiapi.com')
  if (normalized.protocol.transcription === 'async' && isTokenPlan) {
    throw new MediaError('Token Plan 的语音转写只有同步接口；异步文件转写仅适用于标准 DashScope 文件转写渠道。', 'BAD_PROTOCOL')
  }
  for (const [field, value] of Object.entries(normalized.endpoints)) {
    if (!value) continue
    let parsed
    try {
      parsed = new URL(value)
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('protocol')
      if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('embedded-credentials-or-query')
      }
    } catch {
      throw new MediaError(`端点覆盖 ${field} 必须是有效的 http(s) URL，且不能包含内嵌凭据、查询参数或片段。`, 'BAD_ENDPOINT')
    }
    normalized.endpoints[field] = cleanURL(value)
  }
  normalized.apiKeyRef = normalized.source === 'dsh' ? '' : normalized.apiKeyRef
  const channels = existing
    ? current.channels.map((item) => item.id === id ? normalized : item)
    : [...current.channels, normalized]
  const next = { ...current, channels }
  if (input.makeDefault === true || current.channels.length === 1) next.defaultChannelId = id
  store.save(next)
  return normalized
}

export async function testChannel(ctx, store, channelId) {
  return probeChannel(ctx, store, channelId)
}

export async function getClientState(ctx, store) {
  return clientState(ctx, store)
}

export { resolveDshProviderConfig }
