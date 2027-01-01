export class MediaError extends Error {
  constructor(message, code = 'MEDIA_ERROR', status) {
    super(message)
    this.name = 'MediaError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

function headerValue(headers, name) {
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  const found = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase())
  return found ? headers[found] : undefined
}

export async function readResponseBytes(response, maxBytes, label = '响应') {
  const stated = Number(headerValue(response.headers, 'content-length'))
  if (Number.isFinite(stated) && stated > maxBytes) {
    throw new MediaError(`${label}过大：${stated} 字节，超过上限 ${maxBytes} 字节。`, 'RESPONSE_TOO_LARGE')
  }
  if (!response.body) {
    const data = new Uint8Array(await response.arrayBuffer())
    if (data.byteLength > maxBytes) throw new MediaError(`${label}超过上限 ${maxBytes} 字节。`, 'RESPONSE_TOO_LARGE')
    return data
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new MediaError(`${label}超过上限 ${maxBytes} 字节。`, 'RESPONSE_TOO_LARGE')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function parseErrorPayload(body, text) {
  const candidates = [
    body?.error?.message,
    body?.message,
    body?.output?.message,
    body?.error,
    body?.output?.code,
    body?.code,
    typeof text === 'string' && text.trim() ? text.trim().slice(0, 500) : undefined,
  ]
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return '服务没有返回错误说明'
}

async function combinedSignal(signal, timeoutMs) {
  const controller = new AbortController()
  let timer
  const onAbort = () => controller.abort(signal?.reason ?? new Error('请求已取消'))
  if (signal?.aborted) controller.abort(signal.reason)
  else signal?.addEventListener('abort', onAbort, { once: true })
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(new Error(`请求超过 ${timeoutMs}ms 未完成`)), timeoutMs)
  }
  return {
    signal: controller.signal,
    cleanup() {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
    timedOut: () => controller.signal.aborted && !signal?.aborted,
  }
}

export async function fetchBytes({
  url,
  method = 'GET',
  headers = {},
  body,
  timeoutMs = 120000,
  signal,
  maxBytes = 64 * 1024 * 1024,
  label = '请求',
}) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new MediaError(`${label}地址无效：${String(url).slice(0, 160)}`, 'BAD_URL')
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new MediaError(`${label}地址必须是 http(s) URL。`, 'BAD_URL')
  }
  let current = parsed
  let currentMethod = method
  let currentHeaders = headers
  let currentBody = body
  for (let redirects = 0; ; redirects += 1) {
    const combo = await combinedSignal(signal, timeoutMs)
    let response
    try {
      // Redirects are followed explicitly so Authorization is never handed to
      // a different origin by the platform fetch implementation.
      response = await fetch(current, {
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        redirect: 'manual',
        signal: combo.signal,
      })
    } catch (error) {
      combo.cleanup()
      if (signal?.aborted) throw new MediaError('操作已取消。', 'ABORTED')
      if (combo.timedOut() || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new MediaError(`${label}超时（${timeoutMs}ms）；如涉及生成，任务可能已提交，请先不要重复提交。`, 'TIMEOUT')
      }
      throw new MediaError(`${label}网络错误：${error?.message || String(error)}`, 'NETWORK')
    }
    const status = response.status
    const location = status >= 300 && status < 400 ? headerValue(response.headers, 'location') : undefined
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      try { await response.body?.cancel?.() } catch { /* ignore */ }
      combo.cleanup()
      if (redirects >= 5) throw new MediaError(`${label}重定向次数过多。`, 'TOO_MANY_REDIRECTS')
      let next
      try {
        next = new URL(location, current)
      } catch {
        throw new MediaError(`${label}返回了无效的重定向地址。`, 'BAD_REDIRECT')
      }
      if (!/^https?:$/.test(next.protocol)) {
        throw new MediaError(`${label}重定向到了非 http(s) 地址，已拒绝。`, 'BAD_REDIRECT')
      }
      if (next.origin !== current.origin) {
        const safe = {}
        for (const [key, value] of Object.entries(currentHeaders || {})) {
          if (!/^(authorization|proxy-authorization|cookie)$/i.test(key)) safe[key] = value
        }
        currentHeaders = safe
      }
      if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET'
        currentBody = undefined
        const safe = {}
        for (const [key, value] of Object.entries(currentHeaders || {})) {
          if (!/^(content-type|content-length)$/i.test(key)) safe[key] = value
        }
        currentHeaders = safe
      }
      current = next
      continue
    }
    try {
      const data = await readResponseBytes(response, maxBytes, label)
      return { response, data, contentType: headerValue(response.headers, 'content-type') || '' }
    } catch (error) {
      if (signal?.aborted) throw new MediaError('操作已取消。', 'ABORTED')
      if (error instanceof MediaError) throw error
      throw new MediaError(`${label}读取失败：${error?.message || String(error)}`, 'READ_FAILED')
    } finally {
      combo.cleanup()
    }
  }
}

export async function fetchJson({
  url,
  method = 'GET',
  headers = {},
  body,
  timeoutMs = 120000,
  signal,
  maxBytes = 8 * 1024 * 1024,
  label = '请求',
  allowNonJson = false,
}) {
  const { response, data, contentType } = await fetchBytes({
    url, method, headers, body, timeoutMs, signal, maxBytes, label,
  })
  const text = new TextDecoder().decode(data)
  let parsed
  try {
    parsed = text.trim() ? JSON.parse(text) : {}
  } catch {
    parsed = undefined
  }
  if (!response.ok) {
    const detail = parseErrorPayload(parsed, text)
    let hint = ''
    if (response.status === 401 || response.status === 403) hint = '（请检查 API Key、渠道凭据和该渠道对模型的权限）'
    else if (response.status === 429) hint = '（可能触发渠道限流，请稍后重试）'
    throw new MediaError(`${label}失败：HTTP ${response.status} ${detail}${hint}`, response.status === 401 || response.status === 403 ? 'FORBIDDEN' : 'HTTP_ERROR', response.status)
  }
  if (parsed === undefined) {
    if (allowNonJson) return { body: undefined, text, contentType, status: response.status }
    throw new MediaError(`${label}返回的不是 JSON（Content-Type: ${contentType || '未知'}）：${text.trim().slice(0, 200)}`, 'BAD_RESPONSE')
  }
  return { body: parsed, text, contentType, status: response.status }
}

export function bearerHeaders(apiKey, extra = {}) {
  const headers = { ...extra }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  return headers
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new MediaError('操作已取消。', 'ABORTED'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new MediaError('操作已取消。', 'ABORTED'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function extractRequestId(body, headers) {
  if (typeof body?.request_id === 'string') return body.request_id
  if (typeof body?.requestId === 'string') return body.requestId
  return headerValue(headers, 'x-request-id') || undefined
}
