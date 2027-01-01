import {
  DEFAULT_BASE_URL,
  KNOWN_MODELS,
  MODALITIES,
  PROTOCOL_OPTIONS,
  PROTOCOLS,
  TOKEN_PLAN_PERSONAL_MEDIA_MODELS,
  publicChannel,
} from './config.js'
import { MediaError } from './http.js'
import { trimSlash } from './builders.js'
import {
  IMAGE_PIXEL_SIZES,
  IMAGE_RATIOS,
  IMAGE_RESOLUTIONS,
  VIDEO_PIXEL_SIZES,
  VIDEO_RATIOS,
  VIDEO_RESOLUTIONS,
} from './specs.js'

function rowsOf(described) {
  if (Array.isArray(described)) return described
  return described?.namespaces || described?.descriptors || described?.entries || described?.rows || []
}

function findPath(root, segments) {
  let current = root
  if (!Array.isArray(segments)) return current
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined
    current = current[segment]
  }
  return current
}

function profileOf(providerId, info, rows) {
  const direct = rows.find((row) => row?.ns === info?.settingsNs)
  if (direct) {
    const value = findPath(direct.value, info?.settingsPath)
    if (value && typeof value === 'object') return value
    const nested = direct.value?.providers?.[providerId]
    if (nested && typeof nested === 'object') return nested
  }
  for (const row of rows) {
    const value = row?.value?.providers?.[providerId]
    if (value && typeof value === 'object') return value
    if (row?.value?.provider === providerId || row?.value?.id === providerId) {
      if (row.value && typeof row.value === 'object') return row.value
    }
  }
  return {}
}

export function cleanURL(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const url = new URL(value.trim())
    if (!/^https?:$/.test(url.protocol)) return ''
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return trimSlash(url.toString())
  } catch {
    return ''
  }
}

export function envFirst(value) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string' || !item.trim()) continue
      const resolved = process.env[item.trim()]
      if (typeof resolved === 'string' && resolved.trim()) return resolved.trim()
    }
  }
  return ''
}

function explicitRefs(value) {
  const items = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
  const out = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const ref = item.trim()
    if (/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(ref) && !out.includes(ref)) out.push(ref)
  }
  return out
}

// Read only credential references the DSH host explicitly declares. In
// particular, do not guess from names like *_KEY: some providers use multiple
// credentials and an unrelated variable would be sent as a bearer token.
function keyRefsOf(profile, info) {
  const direct = explicitRefs(profile?.apiKeyEnv)
  if (direct.length > 0) return direct
  const legacy = explicitRefs(profile?.apiKeyEnvRef ?? profile?.apiKeyRef)
  if (legacy.length > 0) return legacy
  const native = info?.nativeAuth
  if (native && typeof native === 'object' && !Array.isArray(native)) return explicitRefs(native.env)
  return []
}

function keyRefOf(profile, info) {
  return keyRefsOf(profile, info)[0] || ''
}

export async function describeRows(ctx) {
  const settings = ctx.get('settings')
  if (!settings || typeof settings.describe !== 'function') return []
  try {
    // Secret-shaped fields are never needed here; ask the host to redact them
    // instead of relying on each provider schema to omit them.
    return rowsOf(await settings.describe({ redactSecrets: true }))
  } catch {
    return []
  }
}

export async function resolveDshProviderConfig(ctx, providerId) {
  const target = String(providerId || '').trim()
  if (!target) throw new MediaError('选择了 DSH 渠道但没有指定 providerId。', 'DSH_PROVIDER_MISSING')
  const llm = ctx.get('llm')
  if (!llm || typeof llm.listConfigurableProviders !== 'function') {
    throw new MediaError('当前宿主没有提供 llm.listConfigurableProviders，无法读取 DSH 已配置渠道。', 'DSH_LLM_UNAVAILABLE')
  }
  let infos = []
  try {
    infos = await llm.listConfigurableProviders()
  } catch (error) {
    throw new MediaError(`读取 DSH 模型渠道失败：${error?.message || String(error)}`, 'DSH_LLM_FAILED')
  }
  const info = (Array.isArray(infos) ? infos : []).find((item) => item?.provider === target)
  if (!info) throw new MediaError(`DSH 里找不到已配置的模型渠道 "${target}"，它可能尚未配置或已被移除。`, 'DSH_PROVIDER_NOT_FOUND')
  const rows = await describeRows(ctx)
  const profile = profileOf(target, info, rows)
  let baseURL = cleanURL(profile?.baseURL || profile?.baseUrl || profile?.base_url)
  if (!baseURL) baseURL = cleanURL(info?.defaultBaseURL)
  if (!baseURL && info?.baseURLEnv) baseURL = cleanURL(envFirst(info.baseURLEnv))
  if (!baseURL) {
    throw new MediaError(
      `DSH 渠道 "${target}" 没有可用的 baseURL；请在 DSH 模型设置里补全端点，或改用自定义渠道并手填 baseURL。`,
      'DSH_BASEURL_MISSING',
    )
  }
  const apiKeyRefs = keyRefsOf(profile, info)
  return {
    providerId: target,
    displayName: info.displayName || target,
    baseURL,
    api: typeof profile?.api === 'string' ? profile.api : '',
    apiKeyEnv: apiKeyRefs[0] || '',
    apiKeyRefs,
    settingsNs: info.settingsNs,
    settingsPath: info.settingsPath,
  }
}

export function inferProtocols({ providerId, baseURL, api }) {
  const isTokenPlan = /token-plan\.maas\.qianwenaiapi\.com/i.test(baseURL || '') || /qwen-token-plan/i.test(providerId || '')
  if (isTokenPlan) return { image: 'sync', video: 'async', speech: 'sync', transcription: 'sync' }
  return { image: 'openai', video: 'openai', speech: 'openai', transcription: 'openai' }
}

export async function listDshProviders(ctx) {
  const llm = ctx.get('llm')
  if (!llm || typeof llm.listConfigurableProviders !== 'function') return []
  let infos = []
  try {
    infos = await llm.listConfigurableProviders()
  } catch {
    return []
  }
  const rows = await describeRows(ctx)
  const out = []
  for (const info of Array.isArray(infos) ? infos : []) {
    if (!info?.provider) continue
    const profile = profileOf(info.provider, info, rows)
    let baseURL = cleanURL(profile?.baseURL || profile?.baseUrl || profile?.base_url)
    if (!baseURL) baseURL = cleanURL(info.defaultBaseURL)
    if (!baseURL && info.baseURLEnv) baseURL = cleanURL(envFirst(info.baseURLEnv))
    const apiKeyRefs = keyRefsOf(profile, info)
    let modelIds = []
    if (typeof llm.listModels === 'function') {
      try {
        const models = await llm.listModels(info.provider)
        modelIds = (Array.isArray(models) ? models : []).map((model) => typeof model === 'string' ? model : model?.id).filter(Boolean)
      } catch {
        modelIds = []
      }
    }
    out.push({
      providerId: info.provider,
      displayName: info.displayName || info.provider,
      baseURL: baseURL || '',
      api: typeof profile?.api === 'string' ? profile.api : '',
      apiKeyEnv: apiKeyRefs[0] || '',
      apiKeyRefs,
      declared: Boolean(info.declared),
      error: info.error || undefined,
      models: modelIds,
      protocols: inferProtocols({ providerId: info.provider, baseURL, api: profile?.api }),
    })
  }
  return out
}

export function findChannel(config, channelId) {
  const id = channelId && String(channelId).trim() ? String(channelId).trim() : config.defaultChannelId
  const channel = config.channels.find((item) => item.id === id)
  if (!channel) {
    const available = config.channels.map((item) => `${item.id}（${item.name}）`).join('、')
    throw new MediaError(`找不到渠道 "${id}"；当前可用：${available || '无'}。可在插件设置页添加渠道，或调用 qwen_media_list_channels 查看。`, 'CHANNEL_NOT_FOUND')
  }
  return channel
}

export async function resolveCredential(ctx, ref) {
  if (!ref) return undefined
  const credentials = ctx.get('credentials')
  if (credentials && typeof credentials.resolve === 'function') {
    let hit
    try {
      hit = await credentials.resolve(ref)
    } catch {
      throw new MediaError(`读取凭据 ${ref} 失败；请检查 DSH 的凭据配置。`, 'CREDENTIAL_READ_FAILED')
    }
    if (typeof hit === 'string' && hit.trim()) return hit.trim()
    if (hit && typeof hit.value === 'string' && hit.value.trim()) return hit.value.trim()
    return undefined
  }
  // Only hosts without a credentials service (for example a minimal test
  // context) use the process environment directly. DSH itself resolves the
  // credential through its service, including env-backed personal keys.
  const fromEnv = process.env[ref]
  return typeof fromEnv === 'string' && fromEnv.trim() ? fromEnv.trim() : undefined
}

export async function resolveChannelRuntime(ctx, channel) {
  let baseURL = channel.baseURL
  let apiKeyRef = channel.apiKeyRef
  let apiKeyRefs = apiKeyRef ? [apiKeyRef] : []
  let dsh = undefined
  if (channel.source === 'dsh') {
    dsh = await resolveDshProviderConfig(ctx, channel.providerId)
    baseURL = dsh.baseURL
    apiKeyRef = dsh.apiKeyEnv
    apiKeyRefs = dsh.apiKeyRefs
  }
  if (!cleanURL(baseURL)) {
    throw new MediaError(`渠道 "${channel.name || channel.id}" 的 baseURL 无效或为空；请在插件设置页填写 http(s) 地址。`, 'BAD_BASE_URL')
  }
  let apiKey
  for (const ref of apiKeyRefs) {
    const value = await resolveCredential(ctx, ref)
    if (value) {
      apiKey = value
      apiKeyRef = ref
      break
    }
  }
  if (!apiKey) {
    const refNote = apiKeyRefs.length ? `（凭据引用：${apiKeyRefs.join(' / ')}）` : ''
    throw new MediaError(
      `渠道 "${channel.name || channel.id}" 还没有可用的 API Key${refNote}。请打开 设置 → 千问多模态，填写或保存该渠道的 Key；或检查 DSH 模型设置里的密钥。`,
      'NO_API_KEY',
    )
  }
  return { ...channel, baseURL, apiKeyRef, resolvedApiKey: apiKey, dsh }
}

async function credentialStatus(ctx, ref) {
  if (!ref) return { configured: false, writable: true }
  const credentials = ctx.get('credentials')
  if (credentials && typeof credentials.describe === 'function') {
    try {
      const info = await credentials.describe(ref)
      const item = info && typeof info === 'object' && typeof info.configured !== 'boolean' && ref in info
        ? info[ref]
        : info
      if (item && typeof item === 'object') {
        return {
          configured: Boolean(item.configured),
          writable: item.writable !== false,
          ...(typeof item.masked === 'string' ? { masked: item.masked } : {}),
        }
      }
      return { configured: false, writable: true }
    } catch {
      return { configured: false, writable: false, error: '凭据状态读取失败' }
    }
  }
  return { configured: Boolean(process.env[ref]), writable: true }
}

async function credentialStatusAny(ctx, refs) {
  if (!Array.isArray(refs) || refs.length === 0) return { configured: false, writable: true }
  let last = { configured: false, writable: true }
  for (const ref of refs) {
    const status = await credentialStatus(ctx, ref)
    if (status.configured) return { ...status, ref }
    last = status
  }
  return last
}

export async function clientState(ctx, store) {
  const config = store.load()
  const channels = []
  for (const channel of config.channels) {
    const item = publicChannel(channel)
    if (channel.source === 'dsh') {
      try {
        const resolved = await resolveDshProviderConfig(ctx, channel.providerId)
        item.dsh = {
          displayName: resolved.displayName,
          baseURL: resolved.baseURL,
          api: resolved.api,
          apiKeyEnv: resolved.apiKeyEnv,
          apiKeyRefs: resolved.apiKeyRefs,
          credential: await credentialStatusAny(ctx, resolved.apiKeyRefs),
          error: undefined,
        }
      } catch (error) {
        item.dsh = { error: error?.message || String(error), credential: { configured: false, writable: false } }
      }
    } else {
      item.credential = await credentialStatus(ctx, channel.apiKeyRef)
    }
    channels.push(item)
  }
  return {
    channels,
    defaultChannelId: config.defaultChannelId,
    dshProviders: await listDshProviders(ctx),
    protocolOptions: PROTOCOL_OPTIONS,
    modalities: MODALITIES,
    protocols: PROTOCOLS,
    baseURLDefault: DEFAULT_BASE_URL,
    modelHints: KNOWN_MODELS,
    personalModelHints: TOKEN_PLAN_PERSONAL_MEDIA_MODELS,
    specHints: {
      image: { ratios: IMAGE_RATIOS, resolutions: IMAGE_RESOLUTIONS, pixelSizes: IMAGE_PIXEL_SIZES },
      video: { ratios: VIDEO_RATIOS, resolutions: VIDEO_RESOLUTIONS, pixelSizes: VIDEO_PIXEL_SIZES },
    },
  }
}
