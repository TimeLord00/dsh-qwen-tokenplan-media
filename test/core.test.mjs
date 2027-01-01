import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import { ConfigStore } from '../src/store.js'
import {
  KNOWN_MODELS,
  TOKEN_PLAN_PERSONAL_MEDIA_MODELS,
  createDefaultConfig,
  keyRefForChannel,
  normalizeChannel,
} from '../src/config.js'
import { SpecError, askQuestions, sizeFromSpec, validateImageGeometry, validateVideoSpec, videoPixelSize } from '../src/specs.js'
import {
  buildNativeAsrBody,
  buildNativeImageBody,
  buildOpenAIImageBody,
  buildNativeTtsBody,
  buildNativeVideoBody,
  openaiBase,
  openaiEndpoint,
  parseTaskId,
} from '../src/builders.js'
import {
  getClientState,
  generateImage,
  generateVideo,
  listChannels,
  probeChannel,
  saveChannelConfig,
  synthesizeSpeech,
  taskStatus,
  transcribeAudio,
} from '../src/engine.js'
import { registerTools } from '../src/tools.js'
import { registerRoutes } from '../src/routes.js'
import { MediaError, fetchBytes } from '../src/http.js'
import { cleanURL, envFirst, listDshProviders } from '../src/channels.js'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function assertJsonLossless(value, label = 'value') {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(value)), value, `${label} must survive JSON round-trip without losing properties`)
}

function makeContext(dir, options = {}) {
  const secrets = new Map([[keyRefForChannel('tokenplan'), options.key || 'sk-test']])
  const registeredTools = []
  const routes = []
  const calls = []
  const credentialDescribeCalls = []
  const settingsDescribeCalls = []
  const credentials = {
    async resolve(ref) { return secrets.has(ref) ? { value: secrets.get(ref) } : undefined },
    async set(ref, value) { secrets.set(ref, value) },
    async unset(ref) { secrets.delete(ref) },
    async describe(refs) {
      credentialDescribeCalls.push(refs)
      const one = (ref) => ({
        configured: secrets.has(ref), writable: true, masked: secrets.has(ref) ? '***' : '', source: 'memory',
      })
      if (Array.isArray(refs)) return Object.fromEntries(refs.map((ref) => [ref, one(ref)]))
      return one(refs)
    },
  }
  const ctx = {
    secrets,
    calls,
    credentials,
    credentialDescribeCalls,
    settingsDescribeCalls,
    registeredTools,
    tools: {
      register(definition) {
        registeredTools.push(definition)
        return () => {}
      },
    },
    routes,
    logger: { warn() {} },
    get(name) {
      if (name === 'credentials') return credentials
      if (name === 'workingDirectory') return { async ensure() { return dir } }
      if (name === 'llm') {
        return {
          async listConfigurableProviders() { return options.providers || [] },
          async listModels() { return [] },
          async resolveModelInfo() { return { inputModalities: ['text'] } },
        }
      }
      if (name === 'settings') {
        return {
          async describe(describeOptions) {
            settingsDescribeCalls.push(describeOptions)
            return options.settingsRows || []
          },
        }
      }
      if (name === 'webServer') {
        return {
          register(route) {
            routes.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
  }
  return ctx
}

function setup(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qwen-media-test-'))
  const store = new ConfigStore(join(dir, 'config.json'))
  const config = createDefaultConfig()
  if (options.protocol) config.channels[0].protocol = { ...config.channels[0].protocol, ...options.protocol }
  if (options.baseURL) config.channels[0].baseURL = options.baseURL
  store.save(config)
  const ctx = makeContext(dir, options)
  const exec = { agent: { session: { header: { cwd: dir } } }, signal: new AbortController().signal }
  return { dir, store, ctx, exec }
}

test('config and spec defaults are normalized and validated', () => {
  const config = createDefaultConfig()
  const channel = config.channels[0]
  assert.equal(channel.defaults.image.aspect_ratio, '1:1')
  assert.equal(channel.defaults.image.resolution, '1K')
  assert.equal(channel.defaults.video.aspect_ratio, '16:9')
  assert.equal(channel.defaults.video.resolution, '480P')
  assert.equal(channel.defaults.video.duration, 5)

  const normalized = normalizeChannel({ id: 'custom', name: 'Custom', source: 'custom', baseURL: 'https://example.com/v1', apiKeyRef: 'X', defaults: { video: { duration: '7' } } })
  assert.equal(normalized.apiKeyRef, keyRefForChannel('custom'))
  assert.notEqual(normalized.apiKeyRef, 'X')
  assert.equal(normalizeChannel({ id: 'tokenplan', source: 'custom' }).apiKeyRef, 'QWEN_TOKENPLAN_MEDIA_API_KEY')
  assert.equal(normalized.defaults.video.duration, 7)
  assert.equal(normalized.defaults.image.aspect_ratio, '1:1')

  const spec = sizeFromSpec({ model: 'qwen-image-3.0-pro', aspect_ratio: '16:9', resolution: '1K' })
  assert.equal(spec.width, 1696)
  assert.equal(spec.height, 960)
  assert.equal(spec.size, '1696*960')
  assert.throws(() => sizeFromSpec({ model: 'qwen-image-3.0-pro', aspect_ratio: '1:1', resolution: '4K' }), SpecError)
  assert.throws(() => validateVideoSpec({ model: 'happyhorse-1.1-t2v', aspect_ratio: '16:9', resolution: '480P', duration: 2 }), SpecError)
  const question = askQuestions({
    missing: ['aspect_ratio', 'resolution', 'duration'],
    defaults: { aspect_ratio: '16:9', resolution: '480P', duration: 5 },
    modality: 'video', model: 'wan3.0-video',
  })
  assert.equal(question.status, 'needs_user_input')
  assert.equal(question.questions.length, 3)
  assert.match(question.message, /use_defaults=true/)
})

test('image and video specs follow official model-specific size tables', () => {
  assert.deepEqual(sizeFromSpec({ model: 'qwen-image-3.0-pro', aspect_ratio: '1:1', resolution: '1K' }), {
    width: 1280, height: 1280, size: '1280*1280', aspect_ratio: '1:1', resolution: '1K', pixel_budget: 1280,
  })
  assert.equal(sizeFromSpec({ model: 'qwen-image-3.5', aspect_ratio: '16:9', resolution: '2K' }).size, '2688*1536')
  assert.equal(sizeFromSpec({ model: 'qwen-image-2.0', aspect_ratio: '9:16', resolution: '2K' }).size, '1536*2688')
  assert.equal(sizeFromSpec({ model: 'wan2.7-image', aspect_ratio: '4:3', resolution: '2K' }).size, '2368*1728')
  assert.equal(sizeFromSpec({ model: 'wan2.7-image-pro', aspect_ratio: '16:9', resolution: '4K' }).size, '4096*2304')
  assert.equal(sizeFromSpec({ model: 'wan2.7-image-pro', aspect_ratio: '3:4', resolution: '1K' }).size, '1104*1472')
  assert.throws(() => sizeFromSpec({ model: 'wan2.7-image', aspect_ratio: '16:9', resolution: '4K' }), SpecError)
  assert.throws(() => sizeFromSpec({ model: 'qwen-image-3.0-pro', aspect_ratio: '21:9', resolution: '2K' }), SpecError)
  assert.throws(() => validateImageGeometry({ model: 'qwen-image-3.0-pro', width: 512, height: 400 }), SpecError)
  assert.throws(() => validateImageGeometry({ model: 'qwen-image-3.0-pro', width: 4096, height: 2048 }), SpecError)
  assert.throws(() => validateImageGeometry({ model: 'wan2.7-image-pro', width: 4096, height: 4096, hasImageInput: true }), SpecError)
  assert.equal(validateImageGeometry({ model: 'wan2.7-image-pro', width: 4096, height: 4096, hasImageInput: false }).size, '4096*4096')

  assert.deepEqual(validateVideoSpec({ model: 'wan3.0-video', aspect_ratio: '16:9', resolution: '1080P', duration: 30 }), {
    aspect_ratio: '16:9', resolution: '1080P', duration: 30,
  })
  assert.equal(validateVideoSpec({ model: 'wan3.0-video', aspect_ratio: 'adaptive', resolution: '720P', duration: -1 }).duration, -1)
  assert.throws(() => validateVideoSpec({ model: 'wan3.0-video', aspect_ratio: '16:9', resolution: '1080P', duration: 31 }), SpecError)
  assert.equal(validateVideoSpec({ model: 'happyhorse-1.1-t2v', aspect_ratio: '4:5', resolution: '720P', duration: 15 }).aspect_ratio, '4:5')
  assert.throws(() => validateVideoSpec({ model: 'happyhorse-1.1-t2v', aspect_ratio: 'adaptive', resolution: '720P', duration: 5 }), SpecError)
  assert.throws(() => validateVideoSpec({ model: 'happyhorse-1.1-t2v', aspect_ratio: '16:9', resolution: '4K', duration: 5 }), SpecError)
  assert.throws(() => validateVideoSpec({ model: 'happywan', aspect_ratio: '16:9', resolution: '4K', duration: 5 }), SpecError)
  assert.equal(validateVideoSpec({ model: 'happywan', aspect_ratio: '21:9', resolution: '1080P', duration: -1 }).duration, -1)
  assert.equal(validateVideoSpec({ model: 'happywan-prime', aspect_ratio: 'UHD', resolution: '4K', duration: 45 }).aspect_ratio, 'UHD')
  assert.equal(validateVideoSpec({ model: 'happywan-prime-us', aspect_ratio: 'DCI', resolution: '4K', duration: 5 }).aspect_ratio, 'DCI')
  assert.throws(() => validateVideoSpec({ model: 'happywan-prime', aspect_ratio: 'UHD', resolution: '1080P', duration: 5 }), SpecError)

  assert.deepEqual(videoPixelSize({ model: 'happywan', aspect_ratio: '16:9', resolution: '720P' }), { width: 1280, height: 720 })
  assert.deepEqual(videoPixelSize({ model: 'happywan', aspect_ratio: '1:1', resolution: '1080P' }), { width: 1440, height: 1440 })
  assert.deepEqual(videoPixelSize({ model: 'happywan-prime', aspect_ratio: 'DCI', resolution: '4K' }), { width: 4096, height: 2160 })
  assert.equal(videoPixelSize({ model: 'happywan-prime', aspect_ratio: 'adaptive', resolution: '1080P' }), undefined)

  const imageQuestion = askQuestions({ missing: ['aspect_ratio', 'resolution'], defaults: { aspect_ratio: '1:1', resolution: '1K' }, modality: 'image', model: 'qwen-image-3.0-pro' })
  assert.deepEqual(imageQuestion.questions[0].options, ['1:1', '16:9', '9:16', '4:3', '3:4'])
  assert.deepEqual(imageQuestion.questions[1].options, ['1K', '2K'])
  const proQuestion = askQuestions({ missing: ['resolution'], defaults: { resolution: '4K' }, modality: 'image', model: 'wan2.7-image-pro' })
  assert.deepEqual(proQuestion.questions[0].options, ['1K', '2K', '4K'])
  const videoQuestion = askQuestions({ missing: ['aspect_ratio', 'resolution', 'duration'], defaults: { aspect_ratio: '16:9', resolution: '480P', duration: 5 }, modality: 'video', model: 'happywan' })
  assert.ok(videoQuestion.questions[0].options.includes('adaptive'))
  assert.ok(!videoQuestion.questions[0].options.includes('4:5'))
  assert.deepEqual(videoQuestion.questions[1].options, ['480P', '720P', '1080P'])
  assert.ok(videoQuestion.questions[2].options.includes(-1))
  const primeQuestion = askQuestions({ missing: ['aspect_ratio', 'resolution'], defaults: { aspect_ratio: 'UHD', resolution: '4K' }, modality: 'video', model: 'happywan-prime' })
  assert.ok(primeQuestion.questions[0].options.includes('DCI'))
  assert.ok(primeQuestion.questions[1].options.includes('4K'))
  const horseQuestion = askQuestions({ missing: ['aspect_ratio', 'duration'], defaults: { aspect_ratio: '16:9', duration: 5 }, modality: 'video', model: 'happyhorse-1.1-t2v' })
  assert.ok(horseQuestion.questions[0].options.includes('4:5'))
  assert.ok(!horseQuestion.questions[0].options.includes('adaptive'))
  assert.deepEqual(horseQuestion.questions[1].options, [3, 5, 8, 10, 15])
})

test('personal Token Plan model catalog covers every image, video and audio model from the overview', () => {
  assert.deepEqual(TOKEN_PLAN_PERSONAL_MEDIA_MODELS.image, [
    'qwen-image-3.0-pro', 'qwen-image-3.5', 'wan2.7-image', 'wan2.7-image-pro',
  ])
  assert.deepEqual(TOKEN_PLAN_PERSONAL_MEDIA_MODELS.video, [
    'wan3.0-video', 'happyhorse-1.1-t2v', 'happyhorse-1.1-i2v', 'happyhorse-1.1-r2v', 'happywan',
  ])
  assert.deepEqual(TOKEN_PLAN_PERSONAL_MEDIA_MODELS.speech, ['qwen-audio-3.0-tts-plus'])
  assert.deepEqual(TOKEN_PLAN_PERSONAL_MEDIA_MODELS.transcription, ['qwen-audio-3.0-asr-flash'])
  assert.deepEqual(TOKEN_PLAN_PERSONAL_MEDIA_MODELS.realtime, ['qwen-audio-3.0-realtime-plus'])
  for (const [modality, ids] of Object.entries(TOKEN_PLAN_PERSONAL_MEDIA_MODELS)) {
    assert.ok(Array.isArray(KNOWN_MODELS[modality]))
    for (const id of ids) assert.ok(KNOWN_MODELS[modality].includes(id), `${modality}: ${id}`)
  }
  // The realtime model is WebSocket-only and must not be offered as TTS/ASR.
  assert.ok(!KNOWN_MODELS.speech.includes('qwen-audio-3.0-realtime-plus'))
  assert.ok(!KNOWN_MODELS.transcription.includes('qwen-audio-3.0-realtime-plus'))
})

test('envFirst tries every variable name in an array', () => {
  const previous = process.env.QWEN_MEDIA_TEST_SECOND
  delete process.env.QWEN_MEDIA_TEST_FIRST
  process.env.QWEN_MEDIA_TEST_SECOND = 'fallback-key'
  try {
    assert.equal(envFirst(['QWEN_MEDIA_TEST_FIRST', 'QWEN_MEDIA_TEST_SECOND']), 'fallback-key')
    assert.equal(envFirst(['QWEN_MEDIA_TEST_MISSING']), '')
  } finally {
    if (previous === undefined) delete process.env.QWEN_MEDIA_TEST_SECOND
    else process.env.QWEN_MEDIA_TEST_SECOND = previous
  }
})

test('DSH provider discovery uses redacted settings and single-ref credential status calls', async (t) => {
  const { dir, store, ctx } = setup({
    providers: [{
      provider: 'dshqwen',
      displayName: 'DSH Qwen',
      settingsNs: 'llm-pi-ai',
      settingsPath: ['providers', 'dshqwen'],
      baseURL: 'https://declared.example',
      nativeAuth: { env: ['DASHSCOPE_API_KEY'], oauth: false },
    }],
    settingsRows: [{
      ns: 'llm-pi-ai',
      value: { providers: { dshqwen: { apiKeyEnv: 'QWEN_DSH_KEY', baseURL: 'https://override.example' } } },
    }],
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const providers = await listDshProviders(ctx)
  assert.equal(ctx.settingsDescribeCalls.length, 1)
  assert.equal(ctx.settingsDescribeCalls[0].redactSecrets, true)
  const provider = providers.find((item) => item.providerId === 'dshqwen')
  assert.ok(provider)
  assert.equal(provider.baseURL, 'https://override.example')
  assert.equal(provider.apiKeyEnv, 'QWEN_DSH_KEY')
  assert.deepEqual(provider.apiKeyRefs, ['QWEN_DSH_KEY'])
  assert.equal('literalApiKey' in provider, false)
  assert.equal('hasLiteralKey' in provider, false)

  const state = await getClientState(ctx, store)
  assert.equal(state.channels[0].credential.configured, true)
  assert.deepEqual(state.personalModelHints, TOKEN_PLAN_PERSONAL_MEDIA_MODELS)
  assert.deepEqual(state.modelHints, KNOWN_MODELS)
  assert.deepEqual(state.specHints.image.ratios, ['1:1', '16:9', '9:16', '4:3', '3:4'])
  assert.deepEqual(state.specHints.video.resolutions, ['480P', '720P', '1080P', '4K'])
  assert.deepEqual(state.specHints.video.pixelSizes['DCI']['4K'], [4096, 2160])
  assert.ok(ctx.credentialDescribeCalls.length > 0)
  assert.ok(ctx.credentialDescribeCalls.every((arg) => typeof arg === 'string'))
  assert.ok(!JSON.stringify(state).includes('sk-test'))
})

test('HTTP redirects are followed manually and never forward authorization cross-origin', async (t) => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (calls.length === 1) {
      return new Response(null, { status: 302, headers: { location: 'https://cdn.example/file.mp3' } })
    }
    return new Response(new Uint8Array([7, 8]), { status: 200, headers: { 'content-type': 'audio/mpeg' } })
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const fetched = await fetchBytes({
    url: 'https://api.example/audio',
    headers: { Authorization: 'Bearer secret-token', Cookie: 'sid=1', Accept: 'audio/mpeg' },
    maxBytes: 1024,
    timeoutMs: 5000,
    label: 'redirect test',
    signal: new AbortController().signal,
  })
  assert.deepEqual([...fetched.data], [7, 8])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.redirect, 'manual')
  assert.equal(calls[1].init.redirect, 'manual')
  assert.equal(calls[1].init.headers.Authorization, undefined)
  assert.equal(calls[1].init.headers.Cookie, undefined)
  assert.equal(calls[1].init.headers.Accept, 'audio/mpeg')
})

test('channel URL and polling handle validation reject misleading inputs', () => {
  assert.equal(cleanURL('ftp://example.com/v1'), '')
  assert.equal(cleanURL('javascript:alert(1)'), '')
  assert.equal(cleanURL('https://user:password@example.com/v1/?token=secret#frag'), 'https://example.com/v1')
  assert.equal(cleanURL('http://localhost:3000/v1'), 'http://localhost:3000/v1')
  assert.equal(parseTaskId({ request_id: 'req-only' }), undefined)
  assert.equal(parseTaskId({ output: { task_id: 'task-1' }, request_id: 'req-1' }), 'task-1')
})

test('builders emit the documented native and OpenAI-compatible shapes', () => {
  const image = buildNativeImageBody({ model: 'qwen-image-3.0-pro', prompt: '猫', size: '1024*1024', images: ['https://example.com/a.png'], negative_prompt: '模糊' })
  assert.equal(image.model, 'qwen-image-3.0-pro')
  assert.equal(image.parameters.size, '1024*1024')
  assert.equal(image.parameters.negative_prompt, '模糊')
  assert.deepEqual(image.input.messages[0].content[0], { image: 'https://example.com/a.png' })
  assert.deepEqual(image.input.messages[0].content[1], { text: '猫' })
  const openaiImage = buildOpenAIImageBody({
    model: 'qwen-image-3.0-pro', prompt: '改成设定图', width: 2368, height: 1728,
    images: ['https://example.com/a.png'], negative_prompt: '模糊', seed: 42, prompt_extend: false,
  })
  assert.equal(openaiImage.image, 'https://example.com/a.png')
  assert.equal(openaiImage.size, '2368x1728')
  assert.equal(openaiImage.n, 1)
  assert.equal(openaiImage.negative_prompt, '模糊')
  assert.equal(openaiImage.seed, 42)
  assert.equal(openaiImage.prompt_extend, false)
  const multiRef = buildOpenAIImageBody({ model: 'qwen-image-3.0-pro', prompt: 'x', width: 1280, height: 1280, images: ['https://example.com/a.png', 'https://example.com/b.png'] })
  assert.deepEqual(multiRef.image, ['https://example.com/a.png', 'https://example.com/b.png'])

  const video = buildNativeVideoBody({ model: 'wan3.0-video', prompt: '海', media: [{ type: 'first_frame', url: 'https://example.com/f.png' }], resolution: '480P', ratio: '16:9', duration: 5, audio: true })
  assert.equal(video.parameters.resolution, '480P')
  assert.equal(video.parameters.duration, 5)
  assert.equal(video.parameters.audio, true)
  assert.equal(video.input.media[0].type, 'first_frame')

  assert.equal(buildNativeTtsBody({ model: 'qwen-audio-3.0-tts-plus', text: '嗨', voice: 'longanhuan_v3.6', format: 'mp3', sample_rate: 22050 }).input.voice, 'longanhuan_v3.6')
  assert.equal(buildNativeAsrBody({ model: 'qwen-audio-3.1-asr-flash', data: 'https://example.com/a.wav', format: 'wav', speaker_diarization: true }).parameters.speaker_diarization_enabled, true)
  assert.equal(buildNativeAsrBody({ model: 'qwen-audio-4-asr', data: 'https://example.com/a.wav', format: 'wav', speaker_diarization: true }).parameters.diarization_enabled, true)
  assert.throws(() => buildNativeAsrBody({ model: 'qwen-audio-3.0-asr-flash', data: 'https://example.com/a.wav', format: 'wav', speaker_diarization: true }), (error) => error instanceof MediaError && error.code === 'DIARIZATION_UNSUPPORTED')

  const channel = { baseURL: 'https://token-plan.maas.qianwenaiapi.com', endpoints: {} }
  assert.equal(openaiBase(channel), 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1')
  assert.equal(openaiEndpoint(channel, 'image'), 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/images/generations')
})

test('image generation asks for missing specs before calling the API, then saves a native sync image', async (t) => {
  const { dir, store, ctx, exec } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return jsonResponse({
      request_id: 'req-image',
      output: { choices: [{ message: { content: [{ image: `data:image/png;base64,${PNG}` }] } }] },
      usage: { image_count: 1 },
    })
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const asked = await generateImage(ctx, store, { prompt: '橘猫' }, exec)
  assert.equal(asked.ok, false)
  assert.equal(asked.status, 'needs_user_input')
  assert.equal(calls.length, 0)

  const result = await generateImage(ctx, store, { prompt: '橘猫', aspect_ratio: '1:1', resolution: '1K' }, exec)
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'image')
  assert.equal(result.size.width, 1280)
  assert.equal(result.images.length, 1)
  assert.ok(existsSync(result.images[0].path))
  assert.equal(readFileSync(result.images[0].path).byteLength, Buffer.from(PNG, 'base64').byteLength)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/v1\/services\/aigc\/multimodal-generation\/generation$/)
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test')
  const sent = JSON.parse(calls[0].init.body)
  assert.equal(sent.parameters.size, '1280*1280')
  assert.equal(sent.input.messages[0].content[0].text, '橘猫')
})

test('image metadata keeps the file media type while the attachment reports its normalized type', async (t) => {
  const { dir, store, ctx } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  const savedAttachments = []
  globalThis.fetch = async () => jsonResponse({
    request_id: 'req-image',
    output: { choices: [{ message: { content: [{ image: `data:image/png;base64,${PNG}` }] } }] },
  })
  t.after(() => { globalThis.fetch = originalFetch })
  const baseGet = ctx.get.bind(ctx)
  ctx.get = (name) => {
    if (name === 'attachments') {
      return {
        async saveImage(input) {
          savedAttachments.push(input)
          return { attachmentId: 'sha256:normalized', mediaType: 'image/jpeg', bytes: 2, width: 1, height: 1 }
        },
      }
    }
    if (name === 'llm') return { async resolveModelInfo() { return { inputModalities: ['image'] } } }
    return baseGet(name)
  }
  const dispose = registerTools(ctx, store)
  t.after(() => dispose())
  const exec = {
    agent: { session: { header: { cwd: dir }, requestHeader: () => ({ config: { provider: 'vision', model: 'vision-1' } }) } },
    signal: new AbortController().signal,
  }
  const result = await generateImage(ctx, store, { prompt: '角色设定图', aspect_ratio: '1:1', resolution: '1K' }, exec)
  assert.equal(result.ok, true)
  assert.equal(result.images[0].mediaType, 'image/png')
  assert.equal(result.images[0].attachmentMediaType, 'image/jpeg')
  assert.equal(result.images[0].attachmentId, 'sha256:normalized')
  assert.equal(savedAttachments.length, 1)
  assert.equal(savedAttachments[0].mediaType, 'image/png')
  assert.ok(savedAttachments[0].name.endsWith('.png'))
  assertJsonLossless(result, 'image result')
  const tool = ctx.registeredTools.find((item) => item.name === 'qwen_media_generate_image')
  const blocks = tool.output.render({}, result)
  assert.match(blocks[0].text, /image\/png/)
  assert.equal(blocks[1].attachment.mediaType, 'image/jpeg')
})

test('async video submits, polls, and downloads; a short wait returns a resumable pending result', async (t) => {
  const { dir, store, ctx, exec } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  let pending = false
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const value = String(url)
    calls.push({ url: value, init })
    if (value.endsWith('/video-generation/video-synthesis')) {
      return jsonResponse({ request_id: 'req-video', output: { task_id: 'vid-1', task_status: 'PENDING' } })
    }
    if (value.endsWith('/api/v1/tasks/vid-1')) {
      return jsonResponse(pending
        ? { output: { task_status: 'PENDING' } }
        : { output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.example/result.mp4' } })
    }
    if (value === 'https://cdn.example/result.mp4') {
      return new Response(new Uint8Array([0, 1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    throw new Error('unexpected URL: ' + value)
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const asked = await generateVideo(ctx, store, { prompt: '海边' }, exec)
  assert.equal(asked.status, 'needs_user_input')
  assert.equal(asked.questions.length, 3)
  assert.equal(calls.length, 0)

  const result = await generateVideo(ctx, store, { prompt: '海边', use_defaults: true, wait_seconds: 5 }, exec)
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'video')
  assert.equal(result.protocol, 'async')
  assert.ok(existsSync(result.video.path))
  assert.match(result.video.path, /\.mp4$/)
  const sent = JSON.parse(calls[0].init.body)
  assert.equal(calls[0].init.headers['X-DashScope-Async'], 'enable')
  assert.equal(sent.parameters.resolution, '480P')
  assert.equal(sent.parameters.ratio, '16:9')
  assert.equal(sent.parameters.duration, 5)

  pending = true
  calls.length = 0
  const short = await generateVideo(ctx, store, { prompt: '海边', aspect_ratio: '1:1', resolution: '480P', duration: 5, wait_seconds: 0, output_dir: 'videos' }, exec)
  assert.equal(short.status, 'pending')
  assert.equal(short.taskId, 'vid-1')
  assert.equal(short.resume.tool, 'qwen_media_task_status')
  assert.equal(short.resume.arguments.kind, 'video')
  assert.equal(short.resume.arguments.model, 'wan3.0-video')
  assert.equal(short.resume.arguments.output_dir, 'videos')

  pending = false
  const resumed = await taskStatus(ctx, store, { ...short.resume.arguments, wait_seconds: 2 }, exec)
  assert.equal(resumed.status, 'completed')
  assert.ok(existsSync(resumed.video.path))
  assert.equal(resumed.output_dir, join(dir, 'videos'))
  assertJsonLossless(result, 'async video result')
  assertJsonLossless(resumed, 'resumed video result')
  const repeated = await taskStatus(ctx, store, { ...short.resume.arguments, wait_seconds: 0 }, exec)
  assert.equal(repeated.video.path, resumed.video.path)
})

test('completed sync video and failed probes stay lossless when optional fields are absent', async (t) => {
  const { dir, store, ctx, exec } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const value = String(url)
    if (value.endsWith('/video-generation/video-synthesis')) {
      return jsonResponse({ request_id: 'req-video-sync', output: { video_url: 'https://cdn.example/sync.mp4' } })
    }
    if (value === 'https://cdn.example/sync.mp4') {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    throw new Error('network down for probe')
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const video = await generateVideo(ctx, store, { prompt: 'x', use_defaults: true, protocol: 'sync' }, exec)
  assert.equal(video.ok, true)
  assert.equal(video.status, 'completed')
  assert.equal(Object.hasOwn(video, 'taskId'), false)
  assert.equal(video.taskStatus, 'UNKNOWN')
  assertJsonLossless(video, 'sync video result')
  const probe = await probeChannel(ctx, store, 'tokenplan')
  assert.equal(probe.ok, false)
  assert.ok(probe.checks.length >= 2)
  for (const check of probe.checks) assert.equal(Object.hasOwn(check, 'status'), false)
  assertJsonLossless(probe, 'probe result')
})

test('native TTS saves audio and ASR parses text; unsupported diarization is rejected locally', async (t) => {
  const { dir, store, ctx, exec } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const value = String(url)
    calls.push({ url: value, init })
    if (value.endsWith('/audio/tts/SpeechSynthesizer')) {
      return jsonResponse({ request_id: 'req-tts', output: { audio: { url: 'https://cdn.example/a.mp3', expires_at: '2099-01-01T00:00:00Z' } }, usage: { characters: 2 } })
    }
    if (value === 'https://cdn.example/a.mp3') {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } })
    }
    if (value.endsWith('/multimodal-generation/generation')) {
      return jsonResponse({ request_id: 'req-asr', output: { text: '你好', sentence: { text: '你好', begin_time: 0, end_time: 1000 } }, usage: { duration: 1 } })
    }
    throw new Error('unexpected URL: ' + value)
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const speech = await synthesizeSpeech(ctx, store, { text: '你好' }, exec)
  assert.equal(speech.ok, true)
  assert.equal(speech.format, 'mp3')
  assert.equal(speech.voice, 'longanhuan_v3.6')
  assert.ok(existsSync(speech.audio.path))
  const ttsSent = JSON.parse(calls[0].init.body)
  assert.equal(ttsSent.model, 'qwen-audio-3.0-tts-plus')
  assert.equal(ttsSent.input.sample_rate, 22050)
  const callsBeforeBadRate = calls.length
  await assert.rejects(
    synthesizeSpeech(ctx, store, { text: '你好', sample_rate: 1000 }, exec),
    (error) => error instanceof MediaError && error.code === 'BAD_SAMPLE_RATE',
  )
  await assert.rejects(
    transcribeAudio(ctx, store, { audio_url: 'https://example.com/record.wav', sample_rate: 1000 }, exec),
    (error) => error instanceof MediaError && error.code === 'BAD_SAMPLE_RATE',
  )
  assert.equal(calls.length, callsBeforeBadRate)

  calls.length = 0
  const asr = await transcribeAudio(ctx, store, { audio_url: 'https://example.com/record.wav', language_hints: ['zh'] }, exec)
  assert.equal(asr.ok, true)
  assert.equal(asr.text, '你好')
  assert.deepEqual(asr.speakers, [])
  const asrSent = JSON.parse(calls[0].init.body)
  assert.equal(asrSent.model, 'qwen-audio-3.0-asr-flash')
  assert.equal(asrSent.parameters.format, 'wav')
  assert.deepEqual(asrSent.parameters.language_hints, ['zh'])

  const before = calls.length
  await assert.rejects(
    transcribeAudio(ctx, store, { audio_url: 'https://example.com/record.wav', speaker_diarization: true }, exec),
    (error) => error instanceof MediaError && error.code === 'DIARIZATION_UNSUPPORTED',
  )
  assert.equal(calls.length, before)
})

test('async file transcription returns a resumable pending task and parses diarized transcript', async (t) => {
  const { dir, store, ctx, exec } = setup({
    protocol: { transcription: 'async' },
    baseURL: 'https://dashscope.aliyuncs.com',
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  let finished = false
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const value = String(url)
    calls.push({ url: value, init })
    if (value.endsWith('/api/v1/services/audio/asr/transcription')) {
      return jsonResponse({ output: { task_id: 'asr-task-1', task_status: 'PENDING' } })
    }
    if (value.endsWith('/api/v1/tasks/asr-task-1')) {
      return jsonResponse({
        output: finished
          ? { task_status: 'SUCCEEDED', results: [{ transcription_url: 'https://cdn.example/transcript.json' }] }
          : { task_status: 'PENDING' },
      })
    }
    if (value === 'https://cdn.example/transcript.json') {
      return jsonResponse({
        file_url: 'https://example.com/a.wav',
        transcripts: [{
          text: '大家好，我是小千。很高兴见到你。',
          sentences: [
            { begin_time: 0, end_time: 1200, text: '大家好，我是小千。', speaker_id: 1 },
            { begin_time: 1200, end_time: 2400, text: '很高兴见到你。', speaker_id: 2 },
          ],
        }],
      })
    }
    throw new Error('unexpected URL: ' + value)
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const pending = await transcribeAudio(ctx, store, {
    audio_url: 'https://example.com/a.wav',
    protocol: 'async',
    speaker_diarization: true,
    wait_seconds: 0,
  }, exec)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.kind, 'transcription')
  assert.equal(pending.resume.arguments.kind, 'transcription')
  assert.equal(pending.resume.arguments.speaker_diarization, true)
  const submitted = JSON.parse(calls[0].init.body)
  assert.equal(submitted.input.file_urls[0], 'https://example.com/a.wav')
  assert.equal(submitted.parameters.diarization_enabled, true)

  finished = true
  const result = await taskStatus(ctx, store, { ...pending.resume.arguments, wait_seconds: 0 }, exec)
  assert.equal(result.status, 'completed')
  assert.equal(result.kind, 'transcription')
  assert.equal(result.text, '大家好，我是小千。\n很高兴见到你。')
  assert.deepEqual(result.speakers, [1, 2])
  assert.equal(result.sentences[0].speaker_id, 1)
  assert.equal(result.sentences[1].speaker_id, 2)
  assert.equal(result.diarization.detected, true)
  assert.ok(existsSync(result.transcript.path))
  assert.match(readFileSync(result.transcript.path, 'utf8'), /小千/)
})

test('OpenAI-compatible protocol uses compatible-mode endpoints for image, speech and transcription', async (t) => {
  const { dir, store, ctx, exec } = setup({ protocol: { image: 'openai', speech: 'openai', transcription: 'openai' } })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const value = String(url)
    calls.push({ url: value, init })
    if (value.endsWith('/compatible-mode/v1/images/generations')) return jsonResponse({ data: [{ b64_json: PNG }] })
    if (value.endsWith('/compatible-mode/v1/audio/speech')) return new Response(new Uint8Array([8, 9]), { headers: { 'content-type': 'audio/mpeg' } })
    if (value.endsWith('/compatible-mode/v1/audio/transcriptions')) return jsonResponse({ text: 'compatible transcript' })
    if (value === 'https://example.com/a.wav') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/wav' } })
    throw new Error('unexpected URL: ' + value)
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const image = await generateImage(ctx, store, { prompt: 'x', use_defaults: true }, exec)
  assert.equal(image.protocol, 'openai')
  assert.match(image.warning, /OpenAI 兼容/)
  const imageSent = JSON.parse(calls[0].init.body)
  assert.equal(imageSent.size, '1280x1280')
  writeFileSync(join(dir, 'ref.png'), Buffer.from(PNG, 'base64'))
  const edited = await generateImage(ctx, store, {
    prompt: '基于参考图编辑', use_defaults: true, image_paths: ['ref.png'], negative_prompt: '模糊', seed: 7, prompt_extend: false,
  }, exec)
  assert.equal(edited.kind, 'image')
  const editCall = calls.find((call) => call.url.endsWith('/compatible-mode/v1/images/generations')
    && JSON.parse(call.init.body).image)
  const editSent = JSON.parse(editCall.init.body)
  assert.equal(editSent.image, `data:image/png;base64,${PNG}`)
  assert.equal(editSent.size, '1280x1280')
  assert.equal(editSent.negative_prompt, '模糊')
  assert.equal(editSent.seed, 7)
  assert.equal(editSent.prompt_extend, false)

  const speech = await synthesizeSpeech(ctx, store, { text: '你好', protocol: 'openai' }, exec)
  assert.equal(speech.protocol, 'openai')
  assert.ok(existsSync(speech.audio.path))
  const speechCall = calls.find((call) => call.url.endsWith('/compatible-mode/v1/audio/speech'))
  assert.equal(JSON.parse(speechCall.init.body).response_format, 'mp3')

  const asr = await transcribeAudio(ctx, store, { audio_url: 'https://example.com/a.wav' }, exec)
  assert.equal(asr.text, 'compatible transcript')
  const transcriptionCall = calls.find((call) => call.url.endsWith('/compatible-mode/v1/audio/transcriptions'))
  assert.equal(transcriptionCall.url, 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/audio/transcriptions')
})

test('tools register seven model-facing definitions and channel listing hides credentials', async () => {
  const { dir, store, ctx } = setup()
  const dispose = registerTools(ctx, store)
  const names = ctx.registeredTools.map((tool) => tool.name).sort()
  assert.deepEqual(names, [
    'qwen_media_generate_image',
    'qwen_media_generate_video',
    'qwen_media_list_channels',
    'qwen_media_task_status',
    'qwen_media_test_channel',
    'qwen_media_text_to_speech',
    'qwen_media_transcribe_audio',
  ])
  const listed = await listChannels(ctx, store)
  assert.equal(listed.ok, true)
  assert.equal(listed.channels.length, 1)
  assert.equal(listed.channels[0].id, 'tokenplan')
  assert.equal(Object.hasOwn(listed.channels[0], 'providerId'), false)
  assertJsonLossless(listed, 'listChannels output')
  assert.ok(!JSON.stringify(listed).includes('sk-test'))
  for (const tool of ctx.registeredTools) {
    const rendered = tool.output.render({}, { message: '测试', ok: true })
    assert.ok(Array.isArray(rendered))
  }
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('probeChannel checks native task endpoint without calling a paid generation API', async (t) => {
  const { dir, store, ctx } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('/api/v1/tasks/00000000-0000-0000-0000-000000000000')) {
      return jsonResponse({ code: 'NotFound', message: 'probe never creates a task' }, 404)
    }
    throw new Error('unexpected URL: ' + String(url))
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const result = await probeChannel(ctx, store, 'tokenplan')
  assert.equal(result.ok, true)
  assert.equal(result.safe_probe, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method || 'GET', 'GET')
  assert.ok(!JSON.stringify(result).includes('sk-test'))
})

test('probeChannel does not treat an HTML 404 page as a working task API', async (t) => {
  const { dir, store, ctx } = setup()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('<html>not found</html>', {
    status: 404,
    headers: { 'content-type': 'text/html' },
  })
  t.after(() => { globalThis.fetch = originalFetch })
  const result = await probeChannel(ctx, store, 'tokenplan')
  assert.equal(result.ok, false)
  assert.equal(result.checks.find((item) => item.name === 'native_task').ok, false)
})

test('saving a channel rejects unsupported protocol/model combinations and unsafe URLs', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qwen-media-save-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConfigStore(join(dir, 'config.json'))
  const hasCode = (expected) => (error) => error instanceof MediaError && error.code === expected

  assert.throws(() => saveChannelConfig(store, { channel: { id: 'tokenplan', protocol: { image: 'bogus' } } }), hasCode('BAD_PROTOCOL'))
  assert.throws(() => saveChannelConfig(store, { channel: { id: 'tokenplan', models: { image: '' } } }), hasCode('BAD_MODEL'))
  assert.throws(() => saveChannelConfig(store, { channel: { id: 'tokenplan', protocol: { speech: 'async' } } }), hasCode('BAD_PROTOCOL'))
  assert.throws(() => saveChannelConfig(store, { channel: { id: 'tokenplan', protocol: { transcription: 'async' } } }), hasCode('BAD_PROTOCOL'))
  assert.throws(() => saveChannelConfig(store, { channel: {
    id: 'tokenplan', baseURL: 'https://user:secret@token-plan.maas.qianwenaiapi.com',
  } }), hasCode('BAD_BASE_URL'))
  assert.throws(() => saveChannelConfig(store, { channel: {
    id: 'tokenplan', endpoints: { image: 'ftp://example.com/generate' },
  } }), hasCode('BAD_ENDPOINT'))
  assert.throws(() => saveChannelConfig(store, { channel: {
    id: 'tokenplan', defaults: { image: { resolution: '4K' } },
  } }), hasCode('BAD_DEFAULT_SPEC'))
  assert.throws(() => saveChannelConfig(store, { channel: {
    id: 'tokenplan', defaults: { video: { resolution: '4K' } },
  } }), hasCode('BAD_DEFAULT_SPEC'))

  const standard = saveChannelConfig(store, { channel: {
    name: '标准 DashScope 文件转写',
    id: 'dashscope-standard',
    source: 'custom',
    baseURL: 'https://dashscope.aliyuncs.com/api/v1/',
    protocol: { transcription: 'async' },
    models: { transcription: 'qwen-audio-3.1-asr-flash-filetrans' },
    endpoints: { task: 'https://dashscope.aliyuncs.com/api/v1/tasks/' },
  } })
  assert.equal(standard.protocol.transcription, 'async')
  assert.equal(standard.baseURL, 'https://dashscope.aliyuncs.com/api/v1')
  assert.equal(standard.endpoints.task, 'https://dashscope.aliyuncs.com/api/v1/tasks')
})

test('settings routes save channels and keys without putting secrets in config JSON, then test with auth required', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qwen-media-routes-'))
  const store = new ConfigStore(join(dir, 'config.json'))
  const ctx = makeContext(dir)
  registerRoutes(ctx, store)
  assert.equal(ctx.routes.length, 1)
  const route = ctx.routes[0]
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/api/dsh-qwen-tokenplan-media')
  assert.equal(route.auth, 'required')

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/v1/tasks/00000000-0000-0000-0000-000000000000')) {
      return jsonResponse({ code: 'NotFound' }, 404)
    }
    throw new Error('unexpected URL: ' + String(url))
  }
  t.after(() => { globalThis.fetch = originalFetch; rmSync(dir, { recursive: true, force: true }) })

  const invoke = async (method, path, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method
    req.url = path
    const out = { status: 0, payload: undefined, writableEnded: false }
    const res = {
      writableEnded: false,
      writeHead(status) { out.status = status },
      end(data) { out.payload = data ? JSON.parse(String(data)) : undefined; out.writableEnded = true; this.writableEnded = true },
    }
    await route.handler(req, res)
    return out
  }

  const initial = await invoke('GET', '/api/dsh-qwen-tokenplan-media/state')
  assert.equal(initial.status, 200)
  assert.equal(initial.payload.state.channels.length, 1)
  assert.equal(initial.payload.state.channels[0].id, 'tokenplan')

  const created = await invoke('POST', '/api/dsh-qwen-tokenplan-media/channels', {
    channel: {
      name: '我的 TokenPlan', source: 'custom', baseURL: 'https://token-plan.maas.qianwenaiapi.com',
      protocol: { image: 'sync', video: 'async', speech: 'sync', transcription: 'sync' },
    },
    apiKey: 'sk-sp-route-test-secret',
  })
  assert.equal(created.status, 200)
  assert.equal(created.payload.ok, true)
  assert.equal(created.payload.keySaved, true)
  const createdId = created.payload.channel.id
  assert.ok(createdId)
  assert.equal(created.payload.channel.apiKeyRef, keyRefForChannel(createdId))
  assert.equal(ctx.secrets.get(created.payload.channel.apiKeyRef), 'sk-sp-route-test-secret')
  assert.ok(!JSON.stringify(store.load()).includes('sk-sp-route-test-secret'))
  assert.ok(!JSON.stringify(created.payload.state).includes('sk-sp-route-test-secret'))

  const tested = await invoke('POST', '/api/dsh-qwen-tokenplan-media/test', { channelId: createdId })
  assert.equal(tested.status, 200)
  assert.equal(tested.payload.ok, true)
  assert.equal(tested.payload.result.checks.some((check) => check.name === 'credential' && check.ok), true)
  assert.ok(!JSON.stringify(tested.payload).includes('sk-sp-route-test-secret'))

  const bad = await invoke('POST', '/api/dsh-qwen-tokenplan-media/channels', { channel: { name: 'bad', source: 'custom', baseURL: 'not-a-url' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.payload.ok, false)

  // A failed credential write rolls back the just-saved channel so the UI can
  // safely retry without leaving an untracked half-configured channel behind.
  const beforeFailedKey = store.load().channels.length
  const setKey = ctx.credentials.set
  ctx.credentials.set = async () => { throw new Error('simulated credential backend failure') }
  const keyFailed = await invoke('POST', '/api/dsh-qwen-tokenplan-media/channels', {
    channel: { name: 'key-write-fails', source: 'custom', baseURL: 'https://example.com' },
    apiKey: 'sk-sp-must-not-leak',
  })
  ctx.credentials.set = setKey
  assert.equal(keyFailed.status, 400)
  assert.equal(keyFailed.payload.code, 'CREDENTIAL_SAVE_FAILED')
  assert.equal(store.load().channels.length, beforeFailedKey)
  assert.ok(!JSON.stringify(keyFailed.payload).includes('sk-sp-must-not-leak'))

  // A caller cannot point a new channel at another plugin's credential or
  // overwrite/delete it through the credentials endpoint.
  ctx.secrets.set('CCX_API_KEY', 'shared-dsh-secret')
  const forged = await invoke('POST', '/api/dsh-qwen-tokenplan-media/channels', {
    channel: {
      name: '伪造引用', source: 'custom', baseURL: 'https://example.com',
      apiKeyRef: 'CCX_API_KEY',
    },
  })
  assert.equal(forged.status, 200)
  assert.equal(forged.payload.channel.apiKeyRef, keyRefForChannel(forged.payload.channel.id))
  assert.notEqual(forged.payload.channel.apiKeyRef, 'CCX_API_KEY')
  const savedOwn = await invoke('POST', '/api/dsh-qwen-tokenplan-media/credentials', {
    ref: forged.payload.channel.apiKeyRef, apiKey: 'forged-channel-own-key',
  })
  assert.equal(savedOwn.status, 200)
  const steal = await invoke('POST', '/api/dsh-qwen-tokenplan-media/credentials', { ref: 'CCX_API_KEY', apiKey: 'overwritten' })
  assert.equal(steal.status, 400)
  assert.equal(steal.payload.code, 'UNKNOWN_CREDENTIAL_REF')
  assert.equal(ctx.secrets.get('CCX_API_KEY'), 'shared-dsh-secret')

  // Deleting the plugin's channel removes only that channel's own key.
  const removed = await invoke('POST', '/api/dsh-qwen-tokenplan-media/channels/delete', { id: createdId })
  assert.equal(removed.status, 200)
  assert.equal(ctx.secrets.get(forged.payload.channel.apiKeyRef), 'forged-channel-own-key')
  assert.equal(ctx.secrets.has(created.payload.channel.apiKeyRef), false)
  assert.equal(ctx.secrets.get('CCX_API_KEY'), 'shared-dsh-secret')
})
