export class SpecError extends Error {
  constructor(message, code = 'INVALID_SPEC') {
    super(message)
    this.name = 'SpecError'
    this.code = code
  }
}

// Official Token Plan / DashScope image generation examples use these five
// aspect ratios. The pixel table below is the "recommended size" table rather
// than a formula: e.g. 2K 16:9 is 2688x1536, not 2048x1152.
export const IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4']
export const IMAGE_RESOLUTIONS = ['1K', '2K', '4K']
export const IMAGE_PIXEL_SIZES = {
  '1K': {
    '1:1': [1280, 1280],
    '16:9': [1696, 960],
    '9:16': [960, 1696],
    '4:3': [1472, 1104],
    '3:4': [1104, 1472],
  },
  '2K': {
    '1:1': [2048, 2048],
    '16:9': [2688, 1536],
    '9:16': [1536, 2688],
    '4:3': [2368, 1728],
    '3:4': [1728, 2368],
  },
  '4K': {
    '1:1': [4096, 4096],
    '16:9': [4096, 2304],
    '9:16': [2304, 4096],
    '4:3': [4096, 3072],
    '3:4': [3072, 4096],
  },
}

// Union of the official video options. Individual models only accept a subset
// (see videoModelLimits); UHD/DCI are special 4K-only ratios for HappyWan Prime.
export const VIDEO_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16', '4:5', '5:4', '9:21', 'UHD', 'DCI']
export const VIDEO_RESOLUTIONS = ['480P', '720P', '1080P', '4K']
export const VIDEO_PIXEL_SIZES = {
  '16:9': { '480P': [854, 480], '720P': [1280, 720], '1080P': [1920, 1080], '4K': [3840, 2160] },
  '4:3': { '480P': [752, 560], '720P': [1112, 834], '1080P': [1664, 1248], '4K': [3336, 2502] },
  '1:1': { '480P': [640, 640], '720P': [960, 960], '1080P': [1440, 1440], '4K': [2880, 2880] },
  '3:4': { '480P': [560, 752], '720P': [834, 1112], '1080P': [1248, 1664], '4K': [2502, 3336] },
  '9:16': { '480P': [480, 854], '720P': [720, 1280], '1080P': [1080, 1920], '4K': [2160, 3840] },
  '21:9': { '480P': [992, 432], '720P': [1470, 630], '1080P': [2206, 946], '4K': [4410, 1890] },
  'UHD': { '4K': [3840, 2160] },
  'DCI': { '4K': [4096, 2160] },
}

function gcd(a, b) {
  let x = Math.abs(Math.trunc(a))
  let y = Math.abs(Math.trunc(b))
  while (y) [x, y] = [y, x % y]
  return x || 1
}

export function parseRatio(value) {
  if (typeof value !== 'string') return undefined
  const match = value.trim().match(/^(\d{1,3})\s*[:/xX×]\s*(\d{1,3})$/)
  if (!match) return undefined
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  const divisor = gcd(w, h)
  return { w: w / divisor, h: h / divisor, value: `${w / divisor}:${h / divisor}`, ratio: w / h }
}

function canonicalText(text) {
  return String(text ?? '').trim()
}

function canonicalVideoRatio(value) {
  const raw = canonicalText(value).toLowerCase()
  if (raw === 'adaptive') return 'adaptive'
  const normalized = raw.replace(/\s+/g, '').replace(/[x×/]/g, ':')
  if (normalized === 'uhd') return 'UHD'
  if (normalized === 'dci' || normalized === '17:9') return 'DCI'
  // Do not simplify through parseRatio here: 21:9 would become 7:3 and 9:21
  // would become 3:7, neither of which is the ratio token the API expects.
  for (const candidate of VIDEO_RATIOS) {
    if (candidate.toLowerCase() === normalized) return candidate
  }
  return parseRatio(normalized)?.value
}

export function imageResolutionLimits(model, { hasImageInput = false } = {}) {
  const id = canonicalText(model)
  if (id.startsWith('qwen-image')) {
    return {
      family: 'qwen-image',
      resolutions: ['1K', '2K'],
      minArea: 512 * 512,
      maxArea: 2048 * 2048,
      maxSide: 8192,
      maxAspect: 8,
    }
  }
  if (id === 'wan2.7-image') {
    return {
      family: 'wan2.7-image',
      resolutions: ['1K', '2K'],
      minArea: 768 * 768,
      maxArea: 2048 * 2048,
      maxSide: 8192,
      maxAspect: 8,
    }
  }
  if (id.startsWith('wan2.7-image-pro')) {
    return {
      family: 'wan2.7-image-pro',
      resolutions: hasImageInput ? ['1K', '2K'] : ['1K', '2K', '4K'],
      minArea: 768 * 768,
      maxArea: (hasImageInput ? 2048 * 2048 : 4096 * 4096),
      maxSide: 8192,
      maxAspect: 8,
    }
  }
  return {
    family: 'custom',
    resolutions: ['1K', '2K', '4K'],
    minArea: 64 * 64,
    maxArea: 4096 * 4096,
    maxSide: 8192,
    maxAspect: 16,
  }
}

export function validateImageGeometry({ model, width, height, hasImageInput = false }) {
  const limits = imageResolutionLimits(model, { hasImageInput })
  const w = Number(width)
  const h = Number(height)
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 64 || h < 64) {
    throw new SpecError('图片尺寸必须是正整数宽高（像素），例如 width=1280, height=1280。')
  }
  const area = w * h
  if (limits.family === 'wan2.7-image-pro' && hasImageInput && area > 2048 * 2048) {
    throw new SpecError('wan2.7-image-pro 只有无参考图的文生图支持 4K；有参考图或图片编辑时最高为 2K。')
  }
  const long = Math.max(w, h)
  const short = Math.min(w, h)
  if (long / short > limits.maxAspect) {
    throw new SpecError(`模型 ${model} 支持的最大宽高比约为 ${limits.maxAspect}:1；当前 ${w}x${h} 超出范围。`)
  }
  if (limits.family === 'qwen-image' && area < 512 * 512 || limits.family === 'wan2.7-image' && area < 768 * 768 || limits.family === 'wan2.7-image-pro' && area < 768 * 768) {
    throw new SpecError(`模型 ${model} 的总像素不能低于 ${limits.minArea}（当前 ${w}x${h}，共 ${area}）。`)
  }
  if (area > limits.maxArea || w > limits.maxSide || h > limits.maxSide) {
    const hint = limits.family === 'wan2.7-image-pro' && !hasImageInput ? '无参考图的文生图最高 4K' : '请降低分辨率档位或换用支持更高分辨率的模型'
    throw new SpecError(`模型 ${model} 不支持 ${w}x${h} 的输出尺寸（总像素上限 ${limits.maxArea}；${hint}）。`)
  }
  return { width: w, height: h, size: `${w}*${h}` }
}

export function parseExplicitSize(value) {
  if (typeof value !== 'string') return undefined
  const match = value.trim().match(/^(\d{2,5})\s*[*xX×]\s*(\d{2,5})$/)
  if (!match) return undefined
  return { width: Number(match[1]), height: Number(match[2]) }
}

export function sizeFromSpec({ model, aspect_ratio, resolution }) {
  const ratio = parseRatio(aspect_ratio)?.value
  if (!ratio || !IMAGE_RATIOS.includes(ratio)) {
    throw new SpecError(`图片长宽比必须从官方示例 ${IMAGE_RATIOS.join('、')} 中选择；收到 "${aspect_ratio}"。`)
  }
  const res = canonicalText(resolution).toUpperCase()
  const limits = imageResolutionLimits(model)
  if (!IMAGE_RESOLUTIONS.includes(res) || !limits.resolutions.includes(res)) {
    throw new SpecError(`模型 ${model} 支持的图片分辨率档位为 ${limits.resolutions.join(' / ')}；收到 "${resolution}"。`)
  }
  const pixels = IMAGE_PIXEL_SIZES[res]?.[ratio]
  if (!pixels) throw new SpecError(`没有 ${res} ${ratio} 的官方推荐像素配置。`)
  const geometry = validateImageGeometry({ model, width: pixels[0], height: pixels[1] })
  return {
    ...geometry,
    aspect_ratio: ratio,
    resolution: res,
    pixel_budget: res === '1K' ? 1280 : res === '2K' ? 2048 : 4096,
  }
}

export function videoModelLimits(model) {
  const id = canonicalText(model)
  const baseRatios = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
  if (id.startsWith('happyhorse')) {
    return {
      family: 'happyhorse',
      resolutions: ['480P', '720P', '1080P'],
      ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '4:5', '5:4', '9:21', '21:9'],
      minDuration: 3,
      maxDuration: 15,
      allowAutoDuration: false,
      supports4K: false,
    }
  }
  if (id.startsWith('wan3.')) {
    return {
      family: 'wan3',
      resolutions: ['480P', '720P', '1080P'],
      ratios: baseRatios,
      minDuration: 2,
      maxDuration: 30,
      allowAutoDuration: true,
      supports4K: false,
    }
  }
  if (id === 'happywan') {
    return {
      family: 'happywan',
      resolutions: ['480P', '720P', '1080P'],
      ratios: baseRatios,
      minDuration: 2,
      maxDuration: 45,
      allowAutoDuration: true,
      supports4K: false,
    }
  }
  if (id.startsWith('happywan-prime')) {
    return {
      family: 'happywan-prime',
      resolutions: ['480P', '720P', '1080P', '4K'],
      ratios: [...baseRatios, 'UHD', 'DCI'],
      minDuration: 2,
      maxDuration: 45,
      allowAutoDuration: true,
      supports4K: true,
    }
  }
  return {
    family: 'custom',
    resolutions: [...VIDEO_RESOLUTIONS],
    ratios: [...VIDEO_RATIOS],
    minDuration: 2,
    maxDuration: 45,
    allowAutoDuration: true,
    supports4K: true,
  }
}

export function validateVideoSpec({ model, aspect_ratio, resolution, duration }) {
  const limits = videoModelLimits(model)
  const ratio = canonicalVideoRatio(aspect_ratio)
  if (!ratio || !limits.ratios.includes(ratio)) {
    throw new SpecError(`模型 ${model} 支持视频长宽比 ${limits.ratios.join('、')}；收到 "${aspect_ratio}"。`)
  }
  const res = canonicalText(resolution).toUpperCase()
  if (!VIDEO_RESOLUTIONS.includes(res) || !limits.resolutions.includes(res)) {
    const hint = limits.supports4K ? `${limits.resolutions.join(' / ')}` : `${limits.resolutions.join(' / ')}（4K 仅 HappyWan Prime）`
    throw new SpecError(`模型 ${model} 支持的视频分辨率为 ${hint}；收到 "${resolution}"。`)
  }
  if ((ratio === 'UHD' || ratio === 'DCI') && res !== '4K') {
    throw new SpecError(`${ratio} 仅支持 4K 分辨率；收到 ${res}。`)
  }
  const n = Number(duration)
  if (!Number.isInteger(n) || n === 0) {
    throw new SpecError('视频时长必须是整数秒，例如 5；HappyWan/Wan3.0 也支持 -1 表示由模型决定。')
  }
  if (n === -1) {
    if (!limits.allowAutoDuration) throw new SpecError(`${model} 不支持 duration=-1；支持 ${limits.minDuration}–${limits.maxDuration} 秒。`)
  } else if (n < limits.minDuration || n > limits.maxDuration) {
    const hint = limits.allowAutoDuration ? `，或 -1（由模型决定）` : ''
    throw new SpecError(`${model} 的时长支持 ${limits.minDuration}–${limits.maxDuration} 秒${hint}；收到 ${n} 秒。`)
  }
  return { aspect_ratio: ratio, resolution: res, duration: n }
}

export function videoPixelSize({ model, aspect_ratio, resolution }) {
  const ratio = canonicalVideoRatio(aspect_ratio)
  const res = canonicalText(resolution).toUpperCase()
  if (!ratio || ratio === 'adaptive') return undefined
  const official = VIDEO_PIXEL_SIZES[ratio]?.[res]
  if (official) return { width: official[0], height: official[1] }
  const parsed = parseRatio(ratio)
  if (!parsed) return undefined
  const short = { '480P': 480, '720P': 720, '1080P': 1080, '4K': 2160 }[res]
  if (!short) return undefined
  const even = (value) => Math.max(2, Math.round(value / 2) * 2)
  if (parsed.ratio >= 1) return { width: even(short * parsed.ratio), height: even(short) }
  return { width: even(short), height: even(short / parsed.ratio) }
}

export function askQuestions({ missing, defaults, modality, model }) {
  const questions = []
  const imageLimits = modality === 'image' ? imageResolutionLimits(model) : undefined
  const videoLimits = modality === 'video' ? videoModelLimits(model) : undefined
  const videoDurationOptions = videoLimits
    ? videoLimits.family === 'happyhorse'
      ? [3, 5, 8, 10, 15]
      : videoLimits.allowAutoDuration
        ? [-1, 2, 5, 10, 15, 30, 45]
        : [videoLimits.minDuration, 5, 10, 15]
    : [3, 5, 8, 10, 15]
  const meta = {
    aspect_ratio: {
      prompt: modality === 'image'
        ? '这张图片希望使用什么长宽比？'
        : '这段视频希望使用什么画面比例？',
      options: modality === 'image' ? IMAGE_RATIOS : videoLimits.ratios,
      defaultValue: defaults.aspect_ratio,
    },
    resolution: {
      prompt: modality === 'image'
        ? '这张图片希望使用哪个分辨率档位？'
        : '这段视频希望使用哪个清晰度？',
      options: modality === 'image' ? imageLimits.resolutions : videoLimits.resolutions,
      defaultValue: defaults.resolution,
    },
    duration: {
      prompt: '这段视频需要多少秒？',
      options: videoDurationOptions,
      defaultValue: defaults.duration,
    },
  }
  for (const field of missing) {
    const item = meta[field]
    if (!item) continue
    questions.push({
      field,
      prompt: item.prompt,
      options: item.options,
      default: item.defaultValue,
    })
  }
  const labels = { aspect_ratio: '长宽比', resolution: '分辨率', duration: '时长（秒）' }
  const asked = missing.map((field) => labels[field] || field).join('、')
  return {
    ok: false,
    status: 'needs_user_input',
    questions,
    defaults: { ...defaults },
    message:
      `生成${modality === 'image' ? '图片' : '视频'}前需要先向用户确认制作规格，尚未发起生成请求。`
      + `请先询问用户：${asked}。`
      + `可把以下默认值作为建议（不是替用户做决定）：`
      + `长宽比 ${defaults.aspect_ratio}、分辨率 ${defaults.resolution}`
      + (modality === 'video' ? `、时长 ${defaults.duration} 秒` : '')
      + `。只有用户明确接受默认值后，重试本工具时才可传 use_defaults=true；如果用户给出了具体规格，请把对应字段填入后重试。`,
  }
}
