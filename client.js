window.__ModuleLoader__.load({
  id: 'dsh-qwen-tokenplan-media',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const ROUTE_PREFIX = '/api/dsh-qwen-tokenplan-media'
    const MODALITIES = ['image', 'video', 'speech', 'transcription']
    const MODALITY_LABELS = { image: '图片', video: '视频', speech: '语音合成', transcription: '语音转写' }
    // Fallback only; Host state returns the authoritative catalog.  The
    // personal list mirrors the official personal-overview media models.
    const PERSONAL_TOKEN_PLAN_MODEL_HINTS = {
      image: ['qwen-image-3.0-pro', 'qwen-image-3.5', 'wan2.7-image', 'wan2.7-image-pro'],
      video: ['wan3.0-video', 'happyhorse-1.1-t2v', 'happyhorse-1.1-i2v', 'happyhorse-1.1-r2v', 'happywan'],
      speech: ['qwen-audio-3.0-tts-plus'],
      transcription: ['qwen-audio-3.0-asr-flash'],
    }
    const REALTIME_VOICE_MODELS = ['qwen-audio-3.0-realtime-plus']
    const MODEL_HINTS = {
      image: ['qwen-image-3.0-pro', 'qwen-image-3.5', 'wan2.7-image', 'wan2.7-image-pro', 'qwen-image-2.0-pro', 'qwen-image-2.0'],
      video: ['wan3.0-video', 'happyhorse-1.1-t2v', 'happyhorse-1.1-i2v', 'happyhorse-1.1-r2v', 'happywan', 'wan3.0-video-prime'],
      speech: ['qwen-audio-3.0-tts-plus'],
      transcription: ['qwen-audio-3.0-asr-flash', 'qwen-audio-3.1-asr-flash', 'qwen-audio-4-asr', 'paraformer-v2', 'fun-asr'],
    }
    const IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4']
    const IMAGE_RESOLUTIONS = ['1K', '2K', '4K']
    const VIDEO_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16', '4:5', '5:4', '9:21', 'UHD', 'DCI']
    const VIDEO_RESOLUTIONS = ['480P', '720P', '1080P', '4K']
    const IMAGE_PIXEL_HINTS = {
      '1K': { '1:1': '1280×1280', '16:9': '1696×960', '9:16': '960×1696', '4:3': '1472×1104', '3:4': '1104×1472' },
      '2K': { '1:1': '2048×2048', '16:9': '2688×1536', '9:16': '1536×2688', '4:3': '2368×1728', '3:4': '1728×2368' },
      '4K': { '1:1': '4096×4096', '16:9': '4096×2304', '9:16': '2304×4096', '4:3': '4096×3072', '3:4': '3072×4096' },
    }
    const VIDEO_PIXEL_HINTS = {
      '16:9': { '480P': '854×480', '720P': '1280×720', '1080P': '1920×1080', '4K': '3840×2160' },
      '4:3': { '480P': '752×560', '720P': '1112×834', '1080P': '1664×1248', '4K': '3336×2502' },
      '1:1': { '480P': '640×640', '720P': '960×960', '1080P': '1440×1440', '4K': '2880×2880' },
      '3:4': { '480P': '560×752', '720P': '834×1112', '1080P': '1248×1664', '4K': '2502×3336' },
      '9:16': { '480P': '480×854', '720P': '720×1280', '1080P': '1080×1920', '4K': '2160×3840' },
      '21:9': { '480P': '992×432', '720P': '1470×630', '1080P': '2206×946', '4K': '4410×1890' },
      'UHD': { '4K': '3840×2160' },
      'DCI': { '4K': '4096×2160' },
    }

    function imageResolutionsFor(model) {
      const id = String(model || '').trim()
      if (id.startsWith('qwen-image') || id === 'wan2.7-image') return ['1K', '2K']
      return IMAGE_RESOLUTIONS.slice()
    }

    function videoProfileFor(model) {
      const id = String(model || '').trim()
      const baseRatios = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
      if (id.startsWith('happyhorse')) {
        return { family: 'happyhorse', resolutions: ['480P', '720P', '1080P'], ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '4:5', '5:4', '9:21', '21:9'], min: 3, max: 15, auto: false }
      }
      if (id.startsWith('wan3.')) {
        return { family: 'wan3', resolutions: ['480P', '720P', '1080P'], ratios: baseRatios, min: 2, max: 30, auto: true }
      }
      if (id === 'happywan') {
        return { family: 'happywan', resolutions: ['480P', '720P', '1080P'], ratios: baseRatios, min: 2, max: 45, auto: true }
      }
      if (id.startsWith('happywan-prime')) {
        return { family: 'happywan-prime', resolutions: ['480P', '720P', '1080P', '4K'], ratios: [...baseRatios, 'UHD', 'DCI'], min: 2, max: 45, auto: true }
      }
      return { family: 'custom', resolutions: VIDEO_RESOLUTIONS.slice(), ratios: VIDEO_RATIOS.slice(), min: 2, max: 45, auto: true }
    }

    function withCurrentOption(options, value) {
      if (!value || options.some((option) => option.value === value)) return options
      return [{ value, label: value + '（旧值，当前列表不支持）' }, ...options]
    }

    // Keep the suggested defaults inside the new model's capability profile
    // as soon as the user switches models. This avoids leaving a disabled
    // option selected (for example 4K after switching from wan2.7-image-pro
    // to qwen-image-3.5, or DCI/4K after switching to HappyHorse).
    function applyModelDefaults(next, modality) {
      if (!next || !next.models || !next.defaults) return next
      if (modality === 'image' && next.defaults.image) {
        const resolutions = imageResolutionsFor(next.models.image)
        if (!resolutions.includes(next.defaults.image.resolution)) {
          next.defaults.image.resolution = resolutions.includes('2K') ? '2K' : resolutions[0]
        }
      }
      if (modality === 'video' && next.defaults.video) {
        const profile = videoProfileFor(next.models.video)
        const video = next.defaults.video
        if (!profile.resolutions.includes(video.resolution)) {
          video.resolution = profile.resolutions.includes('1080P') ? '1080P' : profile.resolutions[0]
        }
        const special4K = video.aspect_ratio === 'UHD' || video.aspect_ratio === 'DCI'
        if (!profile.ratios.includes(video.aspect_ratio) || (special4K && video.resolution !== '4K')) {
          video.aspect_ratio = profile.ratios.includes('16:9') ? '16:9' : profile.ratios[0]
        }
        const duration = Number(video.duration)
        const durationOk = Number.isInteger(duration) && (duration === -1
          ? profile.auto
          : duration >= profile.min && duration <= profile.max)
        if (!durationOk) video.duration = 5
      }
      return next
    }
    const ENDPOINT_KEYS = [
      ['image', '图片（原生同步）'],
      ['imageAsync', '图片（原生异步）'],
      ['video', '视频（原生）'],
      ['speech', '语音合成（原生）'],
      ['transcription', '语音转写（原生）'],
      ['openaiImage', '图片（OpenAI 兼容）'],
      ['openaiVideo', '视频（OpenAI 兼容）'],
      ['openaiSpeech', 'TTS（OpenAI 兼容）'],
      ['openaiTranscription', 'ASR（OpenAI 兼容）'],
      ['task', '原生任务查询基址'],
    ]

    const S = {
      page: { maxWidth: 1080, padding: '4px 2px 28px', color: 'var(--dsw-alias-label-primary, #1f2329)' },
      header: { marginBottom: 14 },
      title: { margin: 0, fontSize: 18, fontWeight: 650, color: 'var(--dsw-alias-label-primary, #1f2329)' },
      sub: { margin: '5px 0 0', fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, #8a919f)' },
      banner: (kind) => ({
        margin: '10px 0', padding: '9px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.55,
        border: '1px solid ' + (kind === 'error' ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #f53f3f) 30%, transparent)' : kind === 'ok' ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #00b42a) 30%, transparent)' : 'var(--dsw-alias-border-l1, #e5e6eb)'),
        background: kind === 'error' ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #f53f3f) 9%, transparent)' : kind === 'ok' ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #00b42a) 9%, transparent)' : 'var(--dsw-alias-bg-layer-2, #f7f8fa)',
        color: kind === 'error' ? 'var(--dsw-alias-state-error-primary, #f53f3f)' : 'var(--dsw-alias-label-primary, #1f2329)',
        whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      }),
      layout: { display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' },
      sidebar: { width: 252, flex: '0 0 252px', minWidth: 220 },
      card: { border: '1px solid var(--dsw-alias-border-l1, #e5e6eb)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1, #fff)', padding: 12, boxSizing: 'border-box' },
      sideTitle: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #8a919f)', marginBottom: 8 },
      channelButton: (active) => ({
        display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer', marginBottom: 6, padding: '8px 9px',
        borderRadius: 8, border: '1px solid ' + (active ? 'var(--dsw-alias-brand-primary, #6c5ce7)' : 'transparent'),
        background: active ? 'color-mix(in srgb, var(--dsw-alias-brand-primary, #6c5ce7) 9%, transparent)' : 'transparent',
        color: 'var(--dsw-alias-label-primary, #1f2329)',
      }),
      channelName: { fontSize: 13, fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      channelMeta: { marginTop: 3, fontSize: 11, color: 'var(--dsw-alias-label-secondary, #8a919f)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
      editor: { flex: '1 1 520px', minWidth: 0 },
      editorHead: { display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap' },
      sectionTitle: { fontSize: 14, fontWeight: 650, margin: '2px 0 10px' },
      section: { borderTop: '1px solid var(--dsw-alias-border-l1, #e5e6eb)', marginTop: 14, paddingTop: 12 },
      grid2: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 },
      grid3: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 },
      field: { display: 'block', minWidth: 0, marginBottom: 4 },
      label: { display: 'block', fontSize: 12, fontWeight: 550, marginBottom: 5, color: 'var(--dsw-alias-label-secondary, #4e5969)' },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '7px 9px', borderRadius: 7, fontSize: 13,
        border: '1px solid var(--dsw-alias-border-l2, #d9dce3)', background: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label-primary, #1f2329)', outline: 'none',
      },
      hint: { fontSize: 11, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary, #8a919f)', marginTop: 4 },
      actions: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14, alignItems: 'center' },
      button: (kind) => ({
        cursor: 'pointer', padding: '7px 12px', borderRadius: 7, fontSize: 12, fontWeight: 550,
        border: kind === 'primary' || kind === 'danger' ? '1px solid transparent' : '1px solid var(--dsw-alias-border-l2, #d9dce3)',
        background: kind === 'primary' ? 'var(--dsw-alias-brand-primary, #6c5ce7)' : kind === 'danger' ? 'transparent' : 'var(--dsw-alias-bg-base, #fff)',
        color: kind === 'primary' ? '#fff' : kind === 'danger' ? 'var(--dsw-alias-state-error-primary, #f53f3f)' : 'var(--dsw-alias-label-primary, #1f2329)',
        opacity: 1,
      }),
      badge: (kind) => ({
        fontSize: 10, lineHeight: '16px', padding: '0 6px', borderRadius: 999, whiteSpace: 'nowrap',
        background: kind === 'brand' ? 'color-mix(in srgb, var(--dsw-alias-brand-primary, #6c5ce7) 13%, transparent)' : kind === 'ok' ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #00b42a) 12%, transparent)' : kind === 'warn' ? 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #ff7d00) 14%, transparent)' : 'rgba(138,145,159,.14)',
        color: kind === 'brand' ? 'var(--dsw-alias-brand-primary, #6c5ce7)' : kind === 'ok' ? 'var(--dsw-alias-state-success-primary, #00b42a)' : kind === 'warn' ? 'var(--dsw-alias-state-warn-primary, #ff7d00)' : 'var(--dsw-alias-label-secondary, #8a919f)',
      }),
      check: { fontSize: 12, lineHeight: 1.6, padding: '6px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-2, #f7f8fa)', marginBottom: 5 },
      details: { marginTop: 12, fontSize: 12 },
      summary: { cursor: 'pointer', color: 'var(--dsw-alias-label-secondary, #4e5969)', fontWeight: 550, marginBottom: 8 },
      row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
      checkbox: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11, wordBreak: 'break-all' },
    }

    async function api(path, options) {
      const opts = options || {}
      let response
      try {
        response = await fetch(ROUTE_PREFIX + path, {
          method: opts.method || 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json', ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        })
      } catch (error) {
        throw new Error('无法连接插件接口：' + (error && error.message ? error.message : String(error)))
      }
      let data
      try { data = await response.json() } catch { data = undefined }
      if (!data || typeof data !== 'object') throw new Error('插件接口返回了无法解析的响应（HTTP ' + response.status + '）。')
      return data
    }

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function isPersonalTokenPlanBase(baseURL) {
      try {
        const url = new URL(String(baseURL || ''))
        return url.protocol === 'https:' && url.hostname.toLowerCase() === 'token-plan.maas.qianwenaiapi.com'
      } catch {
        return false
      }
    }

    function newCustomChannel(defaultBaseURL) {
      return {
        id: '', name: '新的自定义渠道', source: 'custom', providerId: '',
        baseURL: defaultBaseURL || 'https://token-plan.maas.qianwenaiapi.com', apiKeyRef: '',
        protocol: { image: 'sync', video: 'async', speech: 'sync', transcription: 'sync' },
        models: { image: 'qwen-image-3.0-pro', video: 'wan3.0-video', speech: 'qwen-audio-3.0-tts-plus', transcription: 'qwen-audio-3.0-asr-flash' },
        defaults: {
          image: { aspect_ratio: '1:1', resolution: '1K' },
          video: { aspect_ratio: '16:9', resolution: '480P', duration: 5 },
          speech: { voice: 'longanhuan_v3.6', format: 'mp3', sample_rate: 22050 },
          transcription: { format: 'wav', sample_rate: 16000, language_hints: [] },
        },
        endpoints: {},
      }
    }

    function Field(props) {
      return h('label', { style: S.field },
        h('span', { style: S.label }, props.label),
        props.children,
        props.hint ? h('div', { style: S.hint }, props.hint) : null,
      )
    }

    function TextInput(props) {
      const { value, onChange, ...rest } = props
      return h('input', {
        ...rest,
        style: { ...S.input, ...(props.style || {}) },
        value: value === undefined || value === null ? '' : String(value),
        onChange: (event) => onChange(event.target.value),
      })
    }

    function NumberInput(props) {
      const { value, onChange, ...rest } = props
      return h('input', {
        ...rest, type: 'number',
        style: { ...S.input, ...(props.style || {}) },
        value: value === undefined || value === null ? '' : String(value),
        onChange: (event) => onChange(event.target.value === '' ? '' : Number(event.target.value)),
      })
    }

    function SelectInput(props) {
      const { value, onChange, options, ...rest } = props
      return h('select', {
        ...rest, style: { ...S.input, ...(props.style || {}) },
        value: value === undefined || value === null ? '' : String(value),
        onChange: (event) => onChange(event.target.value),
      }, (options || []).map((option) => {
        const item = typeof option === 'string' ? { value: option, label: option } : option
        return h('option', { key: item.value, value: item.value, disabled: Boolean(item.disabled) }, item.label)
      }))
    }

    function Panel() {
      const [state, setState] = useState(null)
      const [selectedId, setSelectedId] = useState(null)
      const [form, setForm] = useState(null)
      const [keyDraft, setKeyDraft] = useState('')
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(null)
      const [probe, setProbe] = useState(null)
      const [loadError, setLoadError] = useState('')

      function displayChannel(channel, sourceState) {
        if (channel.source !== 'dsh' || channel.baseURL) return channel
        const provider = (sourceState.dshProviders || []).find((item) => item.providerId === channel.providerId)
        return provider && provider.baseURL ? { ...channel, baseURL: provider.baseURL } : channel
      }

      const selectFromState = useCallback((nextState, preferredId) => {
        setState(nextState)
        let id = preferredId
        if (id === undefined) {
          id = selectedId && nextState.channels.some((channel) => channel.id === selectedId) ? selectedId : nextState.defaultChannelId
        }
        if (id && !nextState.channels.some((channel) => channel.id === id)) {
          id = nextState.channels[0] ? nextState.channels[0].id : null
        }
        setSelectedId(id || null)
        if (id) {
          const found = nextState.channels.find((channel) => channel.id === id)
          setForm(clone(displayChannel(found, nextState)))
        } else {
          setForm(null)
        }
        setKeyDraft('')
        setProbe(null)
      }, [selectedId])

      const loadState = useCallback(async (preferredId) => {
        setLoadError('')
        try {
          const data = await api('/state')
          if (!data.ok || !data.state) throw new Error(data.error || '读取插件状态失败。')
          selectFromState(data.state, preferredId)
        } catch (error) {
          setLoadError(error && error.message ? error.message : String(error))
        }
      }, [selectFromState])

      useEffect(() => { loadState() }, [])

      function flash(kind, text) {
        setMessage({ kind, text })
      }

      function update(path, value) {
        setForm((previous) => {
          if (!previous) return previous
          const next = clone(previous)
          const parts = path.split('.')
          let cursor = next
          for (let i = 0; i < parts.length - 1; i += 1) {
            if (!cursor[parts[i]] || typeof cursor[parts[i]] !== 'object') cursor[parts[i]] = {}
            cursor = cursor[parts[i]]
          }
          cursor[parts[parts.length - 1]] = value
          return next
        })
      }

      function changeModel(modality, value) {
        setForm((previous) => {
          if (!previous) return previous
          const next = clone(previous)
          next.models[modality] = value
          return applyModelDefaults(next, modality)
        })
      }

      function changeVideoResolution(value) {
        setForm((previous) => {
          if (!previous) return previous
          const next = clone(previous)
          next.defaults.video.resolution = value
          if ((next.defaults.video.aspect_ratio === 'UHD' || next.defaults.video.aspect_ratio === 'DCI') && value !== '4K') {
            next.defaults.video.aspect_ratio = '16:9'
          }
          return next
        })
      }

      function chooseChannel(channel) {
        setSelectedId(channel.id)
        setForm(clone(displayChannel(channel, state)))
        setKeyDraft('')
        setProbe(null)
        setMessage(null)
      }

      function startNew() {
        setSelectedId('')
        setForm(newCustomChannel(state ? state.baseURLDefault : undefined))
        setKeyDraft('')
        setProbe(null)
        setMessage(null)
      }

      function chooseProvider(providerId) {
        const provider = (state.dshProviders || []).find((item) => item.providerId === providerId)
        setForm((previous) => {
          if (!previous) return previous
          const next = clone(previous)
          next.providerId = providerId
          next.apiKeyRef = ''
          next.dsh = undefined
          if (provider) {
            next.baseURL = provider.baseURL || ''
            if (!next.name || next.name === '新的自定义渠道' || next.name === '新的 DSH 渠道') next.name = provider.displayName + ' · 多模态'
            if (provider.protocols) next.protocol = { ...next.protocol, ...provider.protocols }
          }
          return next
        })
        setProbe(null)
      }

      function chooseSource(value) {
        setForm((previous) => {
          if (!previous) return previous
          const next = clone(previous)
          next.source = value
          next.providerId = ''
          next.apiKeyRef = ''
          next.dsh = undefined
          next.baseURL = value === 'dsh' ? '' : (previous.baseURL || state.baseURLDefault || '')
          return next
        })
        setKeyDraft('')
        setProbe(null)
        setMessage(null)
        if (value === 'dsh' && dshProviders.length === 1) chooseProvider(dshProviders[0].providerId)
      }

      async function saveChannel(andTest) {
        if (!form || busy) return
        if (!form.name || !String(form.name).trim()) { flash('error', '请填写渠道名称。'); return }
        if (form.source === 'dsh' && !form.providerId) { flash('error', '请选择一个 DSH 已配置渠道。'); return }
        setBusy(andTest ? 'save-test' : 'save')
        setMessage(null)
        try {
          const payload = { channel: form, makeDefault: !form.id }
          if (form.source === 'custom' && keyDraft.trim()) payload.apiKey = keyDraft.trim()
          const data = await api('/channels', { method: 'POST', body: payload })
          if (!data.ok) throw new Error(data.error || '保存失败。')
          selectFromState(data.state, data.channel.id)
      flash('ok', '渠道已保存' + (data.keySaved ? '，API Key 已保存到 DSH 凭据存储。' : '。') + (andTest ? '' : ' 可点击“测试渠道”检查可用性。'))
          if (andTest) await runTest(data.channel.id)
        } catch (error) {
          flash('error', error && error.message ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      async function runTest(channelId) {
        const id = channelId || form?.id
        if (!id) { flash('error', '请先保存这个渠道，再测试可用性。'); return }
        setBusy('test')
        setMessage(null)
        try {
          const data = await api('/test', { method: 'POST', body: { channelId: id } })
          if (data.state) setState(data.state)
          setProbe({ channelId: id, result: data.result || { ok: false, checks: [], message: data.error || '测试失败' } })
          flash(data.ok ? 'ok' : 'error', data.result?.message || (data.ok ? '连接测试通过。' : (data.error || '连接测试未通过。')))
        } catch (error) {
          flash('error', error && error.message ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      async function makeDefault(channelId) {
        if (busy) return
        setBusy('default')
        try {
          const data = await api('/default', { method: 'POST', body: { id: channelId } })
          if (!data.ok) throw new Error(data.error || '设置默认渠道失败。')
          setState(data.state)
          setSelectedId(channelId)
          flash('ok', '已设为默认渠道。')
        } catch (error) {
          flash('error', error && error.message ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      async function removeChannel(channelId) {
        if (busy) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('确定删除这个渠道吗？删除渠道不会撤销 DSH 自身的模型配置；本插件保存的该渠道自定义 Key 也会一并清除。')) return
        setBusy('delete')
        try {
          const data = await api('/channels/delete', { method: 'POST', body: { id: channelId } })
          if (!data.ok) throw new Error(data.error || '删除失败。')
          flash('ok', '渠道已删除。')
          selectFromState(data.state, data.state.defaultChannelId)
        } catch (error) {
          flash('error', error && error.message ? error.message : String(error))
        } finally {
          setBusy('')
        }
      }

      function clearKey() {
        if (!form || !form.id || busy) return
        if (!form.apiKeyRef) { flash('error', '该渠道没有可清除的插件自定义 Key。'); return }
        setBusy('key')
        api('/credentials', { method: 'POST', body: { ref: form.apiKeyRef, apiKey: '' } })
          .then((data) => {
            if (!data.ok) throw new Error(data.error || '清除失败。')
            setState(data.state)
            setKeyDraft('')
            flash('ok', '已清除该渠道保存的 API Key。')
          })
          .catch((error) => flash('error', error.message || String(error)))
          .finally(() => setBusy(''))
      }

      if (loadError) {
        return h('div', { style: S.page },
          h('div', { style: S.banner('error') }, '读取插件设置失败：' + loadError),
          h('button', { style: S.button('primary'), onClick: () => loadState() }, '重试'),
        )
      }
      if (!state || !form) {
        return h('div', { style: S.page }, h('div', { style: S.sub }, '正在读取千问多模态插件配置…'))
      }

      const channels = state.channels || []
      const dshProviders = state.dshProviders || []
      const isNew = !form.id
      const isDsh = form.source === 'dsh'
      const savedChannel = form.id ? channels.find((channel) => channel.id === form.id) : undefined
      const selectedProbe = probe && probe.channelId === (form.id || selectedId) ? probe.result : undefined
      const credentialInfo = isDsh
        ? (form.providerId && savedChannel?.providerId === form.providerId ? (form.dsh?.credential || savedChannel?.dsh?.credential) : undefined)
        : (savedChannel?.credential || form.credential)
      const activeSelectedId = form.id || selectedId
      const protocolOptions = state.protocolOptions || [
        { value: 'sync', label: '同步 · 原生接口' },
        { value: 'async', label: '异步任务 · 原生接口' },
        { value: 'openai', label: 'OpenAI 兼容 · 按渠道支持情况' },
      ]
      const personalCatalog = isPersonalTokenPlanBase(form.baseURL)
      const modelHints = personalCatalog
        ? (state.personalModelHints || PERSONAL_TOKEN_PLAN_MODEL_HINTS)
        : (state.modelHints || MODEL_HINTS)
      const imageModel = form.models.image || ''
      const imageResolution = form.defaults.image.resolution || '1K'
      const imageRatio = form.defaults.image.aspect_ratio || '1:1'
      const imageAllowedResolutions = imageResolutionsFor(imageModel)
      const imageRatioOptions = IMAGE_RATIOS.map((item) => ({
        value: item,
        label: item + (IMAGE_PIXEL_HINTS[imageResolution]?.[item] ? ' · ' + IMAGE_PIXEL_HINTS[imageResolution][item] : ''),
      }))
      const imageResolutionOptions = IMAGE_RESOLUTIONS.map((item) => ({
        value: item,
        label: item + (imageAllowedResolutions.includes(item) ? '' : '（当前模型不支持）'),
        disabled: !imageAllowedResolutions.includes(item),
      }))
      const videoModel = form.models.video || ''
      const videoResolution = form.defaults.video.resolution || '480P'
      const videoRatio = form.defaults.video.aspect_ratio || '16:9'
      const videoProfile = videoProfileFor(videoModel)
      const videoRatioOptions = VIDEO_RATIOS.map((item) => {
        let allowed = videoProfile.ratios.includes(item)
        let reason = '当前模型不支持'
        if (allowed && (item === 'UHD' || item === 'DCI') && videoResolution !== '4K') {
          allowed = false
          reason = '仅 4K'
        }
        const pixels = allowed ? VIDEO_PIXEL_HINTS[item]?.[videoResolution] : ''
        return {
          value: item,
          label: allowed ? item + (pixels ? ' · ' + pixels : '') : item + '（' + reason + '）',
          disabled: !allowed,
        }
      })
      const videoResolutionOptions = VIDEO_RESOLUTIONS.map((item) => {
        const allowed = videoProfile.resolutions.includes(item)
        return {
          value: item,
          label: item + (allowed ? '' : (item === '4K' ? '（仅 HappyWan Prime）' : '（当前模型不支持）')),
          disabled: !allowed,
        }
      })
      const videoDurationHint = videoProfile.family === 'happyhorse'
        ? '当前模型支持 3–15 秒。'
        : '当前模型支持 ' + videoProfile.min + '–' + videoProfile.max + ' 秒' + (videoProfile.auto ? '，或 -1（由模型决定）。' : '。')

      const modelField = (modality) => {
        const candidates = modelHints[modality] || MODEL_HINTS[modality]
        const value = form.models[modality] || ''
        const custom = !candidates.includes(value)
        const options = [
          ...candidates.map((id) => ({ value: id, label: id })),
          { value: '__custom__', label: '自定义模型 ID…' },
        ]
        return h(Field, { key: modality, label: MODALITY_LABELS[modality] + '默认模型' },
          h(SelectInput, {
            'aria-label': MODALITY_LABELS[modality] + '默认模型',
            value: custom ? '__custom__' : value,
            options,
            onChange: (next) => changeModel(modality, next === '__custom__' ? '' : next),
          }),
          custom ? h(TextInput, {
            value,
            placeholder: '输入模型 ID',
            'aria-label': MODALITY_LABELS[modality] + '自定义模型 ID',
            onChange: (next) => changeModel(modality, next),
            style: { marginTop: 6 },
          }) : null,
          h('div', { style: S.hint },
            candidates.length <= 1
              ? '个人版官方清单中该类别目前只有 1 个模型；其他渠道模型请选择或保留“自定义模型 ID…”。'
              : '从官方模型清单中选择；其他渠道模型可选“自定义模型 ID…”。'),
        )
      }

      const protocolSelect = (modality) => {
        const options = modality === 'speech'
          ? protocolOptions.filter((option) => option.value !== 'async' || form.protocol[modality] === 'async')
          : protocolOptions
        return h(Field, { key: modality, label: MODALITY_LABELS[modality] + '默认协议' },
          h(SelectInput, {
            value: form.protocol[modality] || (modality === 'video' ? 'async' : 'sync'),
            options, onChange: (value) => update('protocol.' + modality, value),
          }),
          modality === 'speech' ? h('div', { style: S.hint }, 'TTS 没有异步任务接口，仅支持 sync 或 openai。') : null,
          modality === 'transcription' ? h('div', { style: S.hint }, 'Token Plan 官方只支持 sync；async 需标准 DashScope 文件转写渠道与公网 URL。') : null,
        )
      }

      const checkList = selectedProbe ? h('div', { style: { marginTop: 12 } },
        h('div', { style: S.sectionTitle }, '测试结果 · ' + (selectedProbe.ok ? '通过' : '未通过')),
        h('div', { style: S.hint }, selectedProbe.message || ''),
        (selectedProbe.checks || []).map((check, index) => h('div', { key: index, style: S.check },
          (check.ok ? '✓ ' : '✗ ') + (check.name || '检查') + (check.status ? ' · HTTP ' + check.status : '') + ' · ' + (check.detail || ''),
          check.endpoint ? h('div', { style: { ...S.mono, marginTop: 3, color: 'var(--dsw-alias-label-secondary, #8a919f)' } }, check.endpoint) : null,
        )),
      ) : null

      return h('div', { style: S.page },
        h('div', { style: S.header },
          h('h2', { style: S.title }, '千问 TokenPlan 多模态'),
          h('p', { style: S.sub }, '选择 DSH 已配置渠道或添加自定义渠道，配置默认模型、协议与默认规格。对话中由助手调用工具生成图片、视频、语音，或转写音频；图片/视频缺少规格时会先询问用户。'),
        ),
        message ? h('div', { style: S.banner(message.kind) }, message.text) : null,
        h('div', { style: S.layout },
          h('div', { style: S.sidebar },
            h('div', { style: S.card },
              h('div', { style: S.sideTitle }, '已配置渠道（' + channels.length + '）'),
              channels.map((channel) => h('button', {
                key: channel.id, type: 'button', onClick: () => chooseChannel(channel),
                style: S.channelButton(channel.id === activeSelectedId),
              },
                h('div', { style: S.channelName }, channel.name || channel.id),
                h('div', { style: S.channelMeta },
                  h('span', { style: S.badge(channel.source === 'dsh' ? 'brand' : 'neutral') }, channel.source === 'dsh' ? 'DSH 渠道' : '自定义'),
                  channel.id === state.defaultChannelId ? h('span', { style: S.badge('ok') }, '默认') : null,
                  h('span', { style: S.badge(channel.credential?.configured || channel.dsh?.credential?.configured ? 'ok' : 'warn') }, channel.credential?.configured || channel.dsh?.credential?.configured ? 'Key 已配置' : 'Key 未配置'),
                ),
              )),
              h('div', { style: { marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', { type: 'button', style: S.button('primary'), onClick: startNew, disabled: Boolean(busy) }, '+ 新建渠道'),
                h('button', { type: 'button', style: S.button('plain'), onClick: () => loadState(), disabled: Boolean(busy) }, '刷新'),
              ),
              h('div', { style: S.hint }, '提示：测试只做不扣生成额度的连接/鉴权探测，不等同于验证模型生成权限或余额。'),
            ),
          ),
          h('div', { style: { ...S.card, ...S.editor } },
            h('div', { style: S.editorHead },
              h('div', { style: S.row },
                h('div', { style: S.sectionTitle }, isNew ? '新建渠道' : '编辑渠道'),
                isNew ? null : h('span', { style: S.badge('neutral') }, form.id),
                form.id === state.defaultChannelId ? h('span', { style: S.badge('ok') }, '默认渠道') : null,
              ),
              h('div', { style: S.row },
                !isNew && activeSelectedId && form.id !== state.defaultChannelId
                  ? h('button', { type: 'button', style: S.button('plain'), onClick: () => makeDefault(activeSelectedId), disabled: Boolean(busy) }, '设为默认') : null,
                !isNew ? h('button', { type: 'button', style: S.button('danger'), onClick: () => removeChannel(activeSelectedId), disabled: Boolean(busy) || channels.length <= 1 }, '删除渠道') : null,
              ),
            ),
            h('div', { style: S.grid2 },
              h(Field, { label: '渠道名称' },
                h(TextInput, { value: form.name, onChange: (value) => update('name', value), placeholder: '例如：Token Plan 个人版' }),
              ),
              h(Field, { label: '渠道来源', hint: 'DSH 渠道复用 DSH 模型设置中的 baseURL 与凭据，不在本插件保存 Key。' },
                h(SelectInput, {
                  value: form.source || 'custom',
                  options: [{ value: 'custom', label: '自定义渠道（Token Plan / OpenAI 兼容 / 其他）' }, { value: 'dsh', label: 'DSH 已配置的模型渠道' }],
                  onChange: chooseSource,
                }),
              ),
            ),
            isDsh ? h('div', { style: { marginTop: 10 } },
              h('div', { style: S.grid2 },
                h(Field, { label: 'DSH 模型渠道', hint: '列表来自当前 DSH 的模型设置。未列出时可先在 DSH 设置 → 模型中添加提供商，再回来点刷新。' },
                  h('div', { style: S.row },
                    h(SelectInput, {
                      value: form.providerId || '',
                      options: [{ value: '', label: dshProviders.length ? '请选择一个 DSH 渠道' : '暂无 DSH 已配置渠道' }].concat(dshProviders.map((provider) => ({
                        value: provider.providerId,
                        label: provider.displayName + ' (' + provider.providerId + ')' + (provider.baseURL ? ' · ' + provider.baseURL : ''),
                      }))),
                      onChange: chooseProvider,
                    }),
                  ),
                ),
                h(Field, { label: 'DSH 渠道解析结果' },
                  h('div', { style: { ...S.input, background: 'var(--dsw-alias-bg-layer-2, #f7f8fa)', overflowWrap: 'anywhere', fontSize: 12 } },
                    form.providerId
                      ? ((() => {
                        const provider = dshProviders.find((item) => item.providerId === form.providerId)
                        if (!provider) return '找不到该 DSH 渠道（可能已移除）。'
                        return 'baseURL：' + (provider.baseURL || '未配置') + ' · Key 引用：' + (provider.apiKeyEnv || (provider.apiKeyRefs || []).join(' / ') || '未配置') + (provider.error ? ' · 错误：' + provider.error : '')
                      })())
                      : '选择后显示解析到的 baseURL 与凭据引用。',
                  ),
                ),
              ),
              form.id && savedChannel?.dsh?.error ? h('div', { style: S.banner('error') }, 'DSH 渠道当前解析失败：' + savedChannel.dsh.error) : null,
            ) : h('div', { style: { marginTop: 10 } },
              h('div', { style: S.grid2 },
                h(Field, { label: 'Base URL', hint: 'Token Plan 填 https://token-plan.maas.qianwenaiapi.com（不需要带 /v1，插件会推导原生与兼容端点）。' },
                  h(TextInput, { value: form.baseURL, onChange: (value) => update('baseURL', value), placeholder: state.baseURLDefault }),
                ),
                h(Field, {
                  label: 'API Key' + (form.apiKeyRef ? ' · ' + form.apiKeyRef : ''),
                  hint: form.id ? '留空表示保持已保存的 Key 不变。输入新值并保存会替换旧 Key；Key 只写入 DSH 凭据存储，不写入配置文件，也不会回显。' : '可先保存渠道再配置 Key；也可现在输入，保存时一并写入 DSH 凭据存储。',
                },
                  h('div', { style: S.row },
                    h('div', { style: { flex: 1, minWidth: 180 } },
                      h(TextInput, {
                        type: 'password', autoComplete: 'off', value: keyDraft, onChange: setKeyDraft,
                        placeholder: credentialInfo?.configured ? '已保存（' + (credentialInfo.masked || '已隐藏') + '）；留空保持不变' : '输入 API Key（如 sk-sp-… / sk-ws-…）',
                      }),
                    ),
                    !isNew && form.apiKeyRef && credentialInfo?.configured
                      ? h('button', { type: 'button', style: S.button('plain'), onClick: clearKey, disabled: Boolean(busy) }, '清除 Key') : null,
                  ),
                  h('div', { style: S.hint }, credentialInfo?.configured ? 'Key 状态：已配置（状态来自 DSH credentials 服务）' : 'Key 状态：未配置'),
                ),
              ),
            ),
            h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, '默认模型与协议'),
              h('div', { style: S.grid2 }, MODALITIES.map((modality) => modelField(modality))),
              personalCatalog ? h('div', { style: S.hint },
                '候选模型按 Token Plan 个人版官方页面同步：图片 4 个、视频 5 个、语音合成 1 个、语音识别 1 个。'
                + ' 个人版另含实时语音对话模型 ' + REALTIME_VOICE_MODELS.join('、')
                + '，它使用 WebSocket 会话，不接入本插件当前的单向 TTS/ASR 工具，避免被误发到同步接口。') : null,
              h('div', { style: { ...S.grid2, marginTop: 10 } }, MODALITIES.map((modality) => protocolSelect(modality))),
            ),
            h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, '默认规格（仅作为“先询问用户”时的建议值）'),
              h('div', { style: S.hint, marginBottom: 8 }, '插件不会把默认规格当成用户已经确认：若用户没有明确说规格，工具会返回 needs_user_input 让助手先问用户。只有用户明确说“用默认”时，助手才会传 use_defaults=true。'),
              h('div', { style: S.sectionTitle, fontSize: 12 }, '图片'),
              h('div', { style: S.grid3 },
                h(Field, {
                  label: '默认长宽比',
                  hint: '官方推荐像素（当前 ' + imageResolution + '）：' + imageRatio + ' = ' + (IMAGE_PIXEL_HINTS[imageResolution]?.[imageRatio] || '见模型文档') + '。',
                },
                  h(SelectInput, {
                    value: imageRatio,
                    options: withCurrentOption(imageRatioOptions, imageRatio),
                    onChange: (value) => update('defaults.image.aspect_ratio', value),
                  }),
                ),
                h(Field, {
                  label: '默认分辨率',
                  hint: '当前模型可选：' + imageAllowedResolutions.join(' / ') + '；4K 仅 wan2.7-image-pro 无参考图的文生图。',
                },
                  h(SelectInput, {
                    value: imageResolution,
                    options: withCurrentOption(imageResolutionOptions, imageResolution),
                    onChange: (value) => update('defaults.image.resolution', value),
                  }),
                ),
              ),
              h('div', { style: { ...S.sectionTitle, fontSize: 12, marginTop: 12 } }, '视频'),
              h('div', { style: S.grid3 },
                h(Field, {
                  label: '默认长宽比',
                  hint: '官方像素（当前 ' + videoResolution + '）：' + videoRatio + ' = ' + (VIDEO_PIXEL_HINTS[videoRatio]?.[videoResolution] || '按模型能力处理') + '。',
                },
                  h(SelectInput, {
                    value: videoRatio,
                    options: withCurrentOption(videoRatioOptions, videoRatio),
                    onChange: (value) => update('defaults.video.aspect_ratio', value),
                  }),
                ),
                h(Field, {
                  label: '默认分辨率',
                  hint: '480P / 720P / 1080P；4K、UHD、DCI 仅 HappyWan Prime（UHD/DCI 仅 4K）。',
                },
                  h(SelectInput, {
                    value: videoResolution,
                    options: withCurrentOption(videoResolutionOptions, videoResolution),
                    onChange: changeVideoResolution,
                  }),
                ),
                h(Field, { label: '默认时长（秒）', hint: videoDurationHint },
                  h(NumberInput, { value: form.defaults.video.duration, min: -1, max: videoProfile.max, onChange: (value) => update('defaults.video.duration', value) }),
                ),
              ),
              h('div', { style: { ...S.sectionTitle, fontSize: 12, marginTop: 12 } }, '语音合成'),
              h('div', { style: S.grid3 },
                h(Field, { label: '默认音色', hint: '初始官方示例音色 longanhuan_v3.6；需与模型匹配。' },
                  h(TextInput, { value: form.defaults.speech.voice || '', onChange: (value) => update('defaults.speech.voice', value) }),
                ),
                h(Field, { label: '默认格式' },
                  h(SelectInput, { value: form.defaults.speech.format || 'mp3', options: ['mp3', 'pcm', 'wav', 'opus'], onChange: (value) => update('defaults.speech.format', value) }),
                ),
                h(Field, { label: '默认采样率（Hz）' },
                  h(NumberInput, { value: form.defaults.speech.sample_rate, min: 8000, max: 96000, onChange: (value) => update('defaults.speech.sample_rate', value) }),
                ),
              ),
              h('div', { style: { ...S.sectionTitle, fontSize: 12, marginTop: 12 } }, '语音转写'),
              h('div', { style: S.grid3 },
                h(Field, { label: '默认音频格式', hint: '如 wav、mp3、m4a、opus、flac。可省略，由路径推断。' },
                  h(TextInput, { value: form.defaults.transcription.format || '', onChange: (value) => update('defaults.transcription.format', value) }),
                ),
                h(Field, { label: '默认采样率（Hz）' },
                  h(NumberInput, { value: form.defaults.transcription.sample_rate, min: 8000, max: 96000, onChange: (value) => update('defaults.transcription.sample_rate', value) }),
                ),
                h(Field, { label: '语言提示', hint: '逗号分隔，例如 zh,en；可留空。' },
                  h(TextInput, {
                    value: (form.defaults.transcription.language_hints || []).join(','),
                    onChange: (value) => update('defaults.transcription.language_hints', value.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 4)),
                    placeholder: 'zh',
                  }),
                ),
              ),
            ),
            h('details', { style: S.details },
              h('summary', { style: S.summary }, '高级：端点覆盖（可选，留空用自动推导）'),
              h('div', { style: S.hint, marginBottom: 8 }, '自定义网关、非标准路径或 OpenAI 兼容媒体接口在这里覆盖完整 URL。Token Plan 官方文档只确认原生图像/视频/TTS/ASR；OpenAI 兼容媒体通道是否可用取决于你的渠道。'),
              h('div', { style: S.grid2 }, ENDPOINT_KEYS.map(([key, label]) => h(Field, { key, label },
                h(TextInput, { value: form.endpoints?.[key] || '', onChange: (value) => update('endpoints.' + key, value), placeholder: '留空自动推导' }),
              ))),
            ),
            h('div', { style: S.actions },
              h('button', { type: 'button', style: S.button('primary'), onClick: () => saveChannel(false), disabled: Boolean(busy) }, busy === 'save' ? '保存中…' : '保存渠道'),
              h('button', { type: 'button', style: S.button('plain'), onClick: () => saveChannel(true), disabled: Boolean(busy) }, busy === 'save-test' ? '保存并测试中…' : '保存并测试'),
              !isNew ? h('button', { type: 'button', style: S.button('plain'), onClick: () => runTest(), disabled: Boolean(busy) }, busy === 'test' ? '测试中…' : '测试渠道') : null,
              h('span', { style: S.hint }, '测试不消耗生成额度；保存后即可在对话中用工具调用这个渠道。'),
            ),
            checkList,
          ),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'qwen-tokenplan-media-settings',
          order: 70,
          label: '千问多模态',
        }, Panel))
      },
    }
  },
})
