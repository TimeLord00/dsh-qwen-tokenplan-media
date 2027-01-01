import { ROUTE_PREFIX, keyRefForChannel } from './config.js'
import {
  getClientState,
  probeChannel,
  saveChannelConfig,
  testChannel,
} from './engine.js'
import { listDshProviders } from './channels.js'
import { MediaError } from './http.js'

function publicErrorMessage(error) {
  let text = typeof error?.message === 'string' ? error.message : String(error)
  text = text
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, 'sk-***')
    .replace(/\b(Bearer)\s+[^\s"']+/gi, '$1 ***')
  return text.slice(0, 500)
}

function sendJson(res, status, value) {
  if (!res) return
  if (res.writableEnded) return
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      total += chunk.length
      if (total > maxBytes) {
        fail(new MediaError('请求体过大。', 'REQUEST_TOO_LARGE'))
        try { req.destroy() } catch { /* ignore */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('error', fail)
    req.on('end', () => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        const parsed = JSON.parse(text)
        resolve(parsed && typeof parsed === 'object' ? parsed : {})
      } catch {
        reject(new MediaError('请求体不是有效 JSON。', 'BAD_JSON'))
      }
    })
  })
}

async function setDefaultChannel(store, id) {
  const current = store.load()
  if (!current.channels.some((channel) => channel.id === id)) {
    throw new MediaError(`找不到渠道 "${id}"。`, 'CHANNEL_NOT_FOUND')
  }
  store.save({ ...current, defaultChannelId: id })
}

async function deleteChannel(ctx, store, id) {
  const current = store.load()
  const target = current.channels.find((channel) => channel.id === id)
  if (!target) throw new MediaError(`找不到渠道 "${id}"。`, 'CHANNEL_NOT_FOUND')
  if (current.channels.length <= 1) throw new MediaError('至少需要保留一个渠道；请先添加其他渠道，再删除最后一个渠道。', 'LAST_CHANNEL')
  const channels = current.channels.filter((channel) => channel.id !== id)
  const defaultChannelId = current.defaultChannelId === id ? channels[0].id : current.defaultChannelId
  store.save({ ...current, channels, defaultChannelId })
  const stillUsed = channels.some((channel) => channel.source === 'custom' && channel.apiKeyRef === target.apiKeyRef)
  if (target.source === 'custom' && target.apiKeyRef
    && target.apiKeyRef === keyRefForChannel(target.id) && !stillUsed) {
    const credentials = ctx.get('credentials')
    if (credentials && typeof credentials.unset === 'function') {
      try { await credentials.unset(target.apiKeyRef) } catch { /* non-fatal */ }
    }
  }
}

async function setCredential(ctx, store, payload) {
  const ref = typeof payload.ref === 'string' ? payload.ref.trim() : ''
  if (!ref) throw new MediaError('缺少凭据引用名（ref）。', 'BAD_ARGS')
  const config = store.load()
  const channel = config.channels.find((item) =>
    item.source === 'custom' && item.apiKeyRef === ref && keyRefForChannel(item.id) === ref)
  if (!channel) {
    throw new MediaError('该凭据引用名不属于本插件中的自定义渠道；请先在渠道配置里选择对应渠道。', 'UNKNOWN_CREDENTIAL_REF')
  }
  const credentials = ctx.get('credentials')
  if (!credentials || typeof credentials.set !== 'function') {
    throw new MediaError('当前宿主没有提供可写的凭据服务；无法保存 API Key。', 'CREDENTIALS_UNAVAILABLE')
  }
  const raw = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : ''
  if (!raw) {
    if (typeof credentials.unset === 'function') await credentials.unset(ref)
    return getClientState(ctx, store)
  }
  await credentials.set(ref, raw)
  return getClientState(ctx, store)
}

export function registerRoutes(ctx, store) {
  const webServer = ctx.get('webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const dispose = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const pathname = url.pathname.replace(/\/+$/u, '') || '/'
        const method = String(req.method || 'GET').toUpperCase()
        if (method === 'GET' && pathname === `${ROUTE_PREFIX}/state`) {
          return sendJson(res, 200, { ok: true, state: await getClientState(ctx, store) })
        }
        if (method === 'GET' && pathname === `${ROUTE_PREFIX}/dsh-providers`) {
          return sendJson(res, 200, { ok: true, providers: await listDshProviders(ctx) })
        }
        if (method === 'POST' && pathname === `${ROUTE_PREFIX}/channels`) {
          const payload = await readJson(req)
          const previousConfig = store.load()
          const channel = saveChannelConfig(store, payload)
          let keySaved = false
          if (typeof payload.apiKey === 'string' && payload.apiKey.trim() && channel.source === 'custom') {
            const credentials = ctx.get('credentials')
            if (!credentials || typeof credentials.set !== 'function') {
              store.save(previousConfig)
              return sendJson(res, 400, {
                ok: false,
                error: '当前宿主没有可写的凭据服务，API Key 与渠道配置均未保存。',
                code: 'CREDENTIALS_UNAVAILABLE',
              })
            }
            try {
              await credentials.set(channel.apiKeyRef, payload.apiKey.trim())
            } catch {
              try { store.save(previousConfig) } catch { /* keep original key-save failure */ }
              throw new MediaError('API Key 保存失败，渠道配置已回滚；请检查 DSH 凭据服务后重试。', 'CREDENTIAL_SAVE_FAILED')
            }
            keySaved = true
          }
          return sendJson(res, 200, {
            ok: true,
            channel,
            keySaved,
            state: await getClientState(ctx, store),
          })
        }
        if (method === 'POST' && pathname === `${ROUTE_PREFIX}/channels/delete`) {
          const payload = await readJson(req)
          const id = typeof payload.id === 'string' ? payload.id.trim() : ''
          if (!id) throw new MediaError('缺少渠道 ID。', 'BAD_ARGS')
          await deleteChannel(ctx, store, id)
          return sendJson(res, 200, { ok: true, state: await getClientState(ctx, store) })
        }
        if (method === 'POST' && pathname === `${ROUTE_PREFIX}/default`) {
          const payload = await readJson(req)
          const id = typeof payload.id === 'string' ? payload.id.trim() : ''
          if (!id) throw new MediaError('缺少渠道 ID。', 'BAD_ARGS')
          await setDefaultChannel(store, id)
          return sendJson(res, 200, { ok: true, state: await getClientState(ctx, store) })
        }
        if (method === 'POST' && pathname === `${ROUTE_PREFIX}/credentials`) {
          const payload = await readJson(req)
          const state = await setCredential(ctx, store, payload)
          return sendJson(res, 200, { ok: true, state })
        }
        if (method === 'POST' && pathname === `${ROUTE_PREFIX}/test`) {
          const payload = await readJson(req)
          const channelId = typeof payload.channelId === 'string'
            ? payload.channelId.trim()
            : typeof payload.channel_id === 'string' ? payload.channel_id.trim() : ''
          if (!channelId) throw new MediaError('缺少要测试的渠道 ID。', 'BAD_ARGS')
          const result = await testChannel(ctx, store, channelId)
          return sendJson(res, 200, { ok: Boolean(result.ok), result, state: await getClientState(ctx, store) })
        }
        if (method === 'POST' && pathname === `${ROUTE_PREFIX}/probe`) {
          const payload = await readJson(req)
          const channelId = typeof payload.channelId === 'string'
            ? payload.channelId.trim()
            : typeof payload.channel_id === 'string' ? payload.channel_id.trim() : ''
          if (!channelId) throw new MediaError('缺少要探测的渠道 ID。', 'BAD_ARGS')
          const result = await probeChannel(ctx, store, channelId)
          return sendJson(res, 200, { ok: Boolean(result.ok), result })
        }
        return sendJson(res, 404, { ok: false, error: '未知的插件接口。', code: 'NOT_FOUND' })
      } catch (error) {
        const code = error instanceof MediaError ? error.code : 'INTERNAL_ERROR'
        return sendJson(res, 400, { ok: false, error: publicErrorMessage(error), code })
      }
    },
  })
  return dispose
}
