/**
 * Browser settings section for the Google One bundle.
 * Loaded by DSH ModuleLoader; React is provided by the shell (do not bundle Node).
 *
 * Transport notes (verified against the installed shell contract, not guessed):
 * - `remote.settings.describe()` returns `{ writable, namespaces: [{ ns, value, revision }] }`.
 * - `remote.settings.mutate(entryId, ops, revision)` writes; ops are `{ op: 'set', path, value }`.
 * - `remote.llm.listProviders()` reports registration. Each provider exposes its
 *   own catalog reader through `agyAistudio.models` or `agyVertex.models`.
 *
 * Inject contract (verified against the installed shell, 2026-10-16): each
 * `remote.<namespace>` face is its own injectable service. Reading it without a
 * matching entry in `inject` throws `cannot get property "remote.<ns>" without
 * inject` (Cordis ReflectService), which crashes this card inside the
 * `settings.section` slot and blanks the settings page. The shell's own client
 * plugins declare it the same way (`inject = ["remote", "remote.settings"]`).
 */
window.__ModuleLoader__.load({
  id: 'dsh-google-one',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    /* @include client-i18n/en-ui.js */
    /* @include client-i18n/en-host.js */
    /* @include client-i18n/core.js */
    const VERTEX_MODEL_PREFIX = 'vertex-ai-'
    const VERTEX_MODEL_PATTERN = /^gemini-[a-z0-9](?:[a-z0-9.-]{0,119}[a-z0-9])?$/u
    /** Settings namespace projected from Config's volatile fields in src/settings.ts. */
    const ENTRY_ID = 'google-one'
    const VERTEX_AUTH_MODES = [
      { value: 'auto', label: msg('自动检测') }, { value: 'service-account', label: msg('服务账号 JSON 文件') },
      { value: 'environment', label: msg('宿主 GOOGLE_APPLICATION_CREDENTIALS') }, { value: 'gcloud', label: msg('gcloud ADC') },
    ]
    const VERTEX_AUTH_SOURCES = {
      'service-account': msg('服务账号 JSON 文件'), environment: msg('宿主 GOOGLE_APPLICATION_CREDENTIALS'),
      'adc-file': msg('本机默认 ADC 文件'), gcloud: msg('gcloud ADC'),
    }
    const VERTEX_CONNECTION_FIELDS = ['vertexProject', 'vertexLocation', 'vertexAuthMode', 'vertexServiceAccountKey', 'proxyUrl', 'proxyBypass']
    /** Live fields owned by this card; ordinary fields stay in the host config editor. */
    const FIELDS = [
      { key: 'aistudioEnabled', group: 'aistudio', checkbox: true, label: msg('使用 AI Studio'), hint: msg('启用并保存后，可在对话的模型选择器中使用已勾选的 AI Studio 模型。') },
      { key: 'aistudioCredentialRef', group: 'aistudio', label: msg('AI Studio 凭据引用名'), placeholder: 'AISTUDIO_API_KEY', hint: msg('宿主用于查找 API key 的名称，可沿用 AISTUDIO_API_KEY。') },
      { key: 'vertexEnabled', group: 'vertex', checkbox: true, label: msg('使用 Vertex AI'), hint: msg('启用并保存后，可在对话的模型选择器中使用已勾选的 Vertex AI 模型。') },
      { key: 'vertexProject', group: 'vertex', label: msg('Google Cloud 项目'), placeholder: 'example-project' },
      { key: 'vertexLocation', group: 'vertex', label: msg('Vertex AI 区域'), placeholder: 'global' },
      { key: 'vertexAuthMode', group: 'vertex', label: msg('凭据来源'), options: VERTEX_AUTH_MODES },
      { key: 'vertexModels', group: 'vertex', lines: true, hidden: true, label: msg('Vertex AI 模型列表') },
      { key: 'vertexServiceAccountKey', group: 'vertex', label: msg('服务账号密钥文件路径'), placeholder: '%APPDATA%\\gcloud\\vertex-runner.json', hint: msg('输入 DSH 宿主上的 JSON 文件绝对路径。Windows 支持 %APPDATA%。') },
      { key: 'proxyUrl', group: 'network', label: msg('出网代理'), placeholder: 'http://127.0.0.1:7890', hint: msg('留空继承宿主代理环境。') },
    ]

    /**
     * 普通（非 volatile）配置：并发、二进制与各段超时。
     *
     * 宿主只把 volatile 字段投影进 `settings.describe()`，并拒绝用 `mutate` 写非
     * volatile 路径（`Config field "X" is not volatile`）。把它们渲染成可编辑输入
     * 框只会得到「值不是真值、保存整批失败」，所以这里只在卡片上给出指引，实际
     * 修改走插件的普通配置编辑器，保存后由宿主重载生效。
     */

    /** 逐模型设置：键是 DSH 选择器里的模型 ID，值是开关、默认档位、显示名与官方 ID 映射。 */
    const OVERRIDES_KEY = 'modelOverrides'
    const OVERRIDES_LABEL = msg('模型列表设置')
    const EFFORT_OPTIONS = [
      { value: '', label: msg('跟随官方') },
      { value: 'low', label: msg('低') },
      { value: 'medium', label: msg('中') },
      { value: 'high', label: msg('高') },
    ]
    const EFFORT_IDS = new Set(EFFORT_OPTIONS.map((entry) => entry.value).filter(Boolean))
    const MODALITY_LABELS = { text: msg('文本'), image: msg('图片'), audio: msg('音频'), video: msg('视频'), file: msg('文件') }

    /**
     * 官方公告即将下线的模型家族，须与 src/adapter/model-retirement.ts 保持一致
     * （一致性由 tests/client-loader.test.ts 锁定）。client 不能 import TS，内置同份表。
     */
    const MODEL_RETIREMENTS = [
      { familyId: 'gemini-4-argon', name: 'Gemini 4 Argon', retireAt: '2026-11-30', migration: 'Gemini 4 Hydrogen' },
      { familyId: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', retireAt: '2026-11-30', migration: 'Gemini 4 Hydrogen' },
      { familyId: 'gpt-oss-120b', name: 'GPT-OSS 120B', retireAt: '2026-11-18' },
    ]
    const RETIREMENT_BY_FAMILY = new Map(MODEL_RETIREMENTS.map((entry) => [entry.familyId, entry]))
    function retirementFamilyKey(id) {
      return String(id ?? '').trim().replace(/^antigravity-/, '').replace(/-(?:low|medium|high|xhigh|minimal)$/, '')
    }
    function retirementForModel(id) {
      return RETIREMENT_BY_FAMILY.get(retirementFamilyKey(id))
    }
    /**
     * 官方下线日（本地日历日）当天结束后即为已退役：徽章文案与「已退役家族移出列表、
     * 随保存清理配置键」共用这一个判定。
     */
    function isRetired(retiring) {
      const endOfDay = new Date(`${retiring.retireAt}T00:00:00`)
      endOfDay.setDate(endOfDay.getDate() + 1)
      return endOfDay.getTime() <= Date.now()
    }
    /** 该 ID（家族或档位 ID）是否属于已过官方下线日的家族。 */
    function isRetiredModel(id) {
      const retiring = retirementForModel(id)
      return retiring !== undefined && isRetired(retiring)
    }
    /* @include-catalog-policy */

    /** 已退役家族不自动启用，除非用户显式配置。 */
    function defaultEnabledFor(id) {
      const routeId = String(id ?? '')
      const direct = routeId.startsWith('aistudio-') || routeId.startsWith(VERTEX_MODEL_PREFIX)
      return defaultChatModelEnabled(routeId) && (direct || !retirementForModel(id))
    }
    /** 生效启用态：显式配置优先；未配置时按链路默认（退役家族 / AI Studio 非 4 系默认关闭）。 */
    function effectiveEnabled(overrides, id) {
      const stored = overrideFor(overrides, id).enabled
      return stored !== undefined ? stored : defaultEnabledFor(id)
    }

    /** 只保留有意义的字段：启用是默认值，空串等于未设置；退役家族的显式启用需要落盘。 */
    function canonicalOverride(id, row) {
      const source = row && typeof row === 'object' ? row : {}
      const result = {}
      if (source.enabled === false) result.enabled = false
      else if (source.enabled === true && !defaultEnabledFor(id)) result.enabled = true
      if (EFFORT_IDS.has(source.effort)) result.effort = source.effort
      const name = typeof source.name === 'string' ? source.name.trim() : ''
      if (name) result.name = name
      const target = typeof source.target === 'string' ? source.target.trim() : ''
      if (target) result.target = target
      for (const [key, minimum, limit] of [['contextWindow', 2, 10000000], ['maxTokens', 1, 1000000]]) {
        if (Number.isSafeInteger(source[key]) && source[key] >= minimum && source[key] <= limit) result[key] = source[key]
      }
      if (typeof source.temperature === 'number' && source.temperature >= 0 && source.temperature <= 2) result.temperature = source.temperature
      if (GEMINI_LEVELS.includes(source.reasoningEffort)) result.reasoningEffort = source.reasoningEffort
      if (Array.isArray(source.stop) && source.stop.length && source.stop.length <= 5
          && source.stop.every(value => typeof value === 'string' && value.trim() && value.length <= 256)) result.stop = [...source.stop]
      if (typeof source.supportsImage === 'boolean') result.supportsImage = source.supportsImage
      return result
    }
    /** 稳定序列化：键序不影响脏值判断。 */
    function canonicalOverrides(value) {
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      const result = {}
      for (const key of Object.keys(source).sort()) {
        const row = canonicalOverride(key, source[key])
        if (Object.keys(row).length > 0) result[key] = row
      }
      return result
    }
    function sameOverrides(a, b) {
      return JSON.stringify(canonicalOverrides(a)) === JSON.stringify(canonicalOverrides(b))
    }
    /** 已退役家族的键名；非对象输入返回空数组。 */
    function retiredOverrideKeys(overrides) {
      if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return []
      return Object.keys(overrides).filter(isRetiredModel)
    }
    /** 服务端 modelOverrides 的原始对象形态；非对象输入视为空表。 */
    function rawOverrides(value) {
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }
    /**
     * 合成 modelOverrides：以与当前修订号同源的服务端原始值为底；cleanup 为真时删掉已退役
     * 家族的键，为假（用户已撤销清理）时原样保留。只有**用户触及过**的键以草稿为准
     * （草稿里没有即用户清空，删除该键），且不会把已退役键写回。未触及的键（含另一链路、
     * 含仅默认值的记录、含外部新增的键）逐字保留服务端值。
     */
    function mergeOverrides(latest, draft, touched, cleanup) {
      const value = { ...rawOverrides(latest) }
      const edited = rawOverrides(draft)
      for (const id of retiredOverrideKeys(value)) {
        if (cleanup) delete value[id]
      }
      for (const id of touched ?? []) {
        if (isRetiredModel(id)) continue
        if (id in edited) value[id] = edited[id]
        else delete value[id]
      }
      return value
    }
    /**
     * modelOverrides 是否有未保存改动：基线里有而草稿里没有的键算改动（显式清空与
     * 退役清理），用户触及过且值仍不同的键也算；不看键序与写法差异。
     * 传入的基线决定退役清理是否算改动：编辑路径传原始基线（清理待办要保留），
     * 重读路径传已去掉退役键的基线（清理的脏值由调用方单独标记）。
     */
    function overridesChanged(draft, baselineClean, touched) {
      const edited = rawOverrides(draft)
      const base = rawOverrides(baselineClean)
      for (const id of Object.keys(base)) if (!(id in edited)) return true
      for (const id of touched ?? []) {
        if (!sameOverrides({ [id]: edited[id] }, { [id]: base[id] })) return true
      }
      return false
    }
    /** 待保存的清理涉及的家族名：基线里有、草稿里没有的已退役键。 */
    function retiredCleanupNames(latest, draft) {
      const names = new Set()
      for (const id of retiredOverrideKeys(latest)) {
        if (!(id in rawOverrides(draft))) names.add(retirementForModel(id).name)
      }
      return [...names]
    }
    function overrideFor(overrides, id) {
      const row = overrides && typeof overrides === 'object' ? overrides[id] : undefined
      return row && typeof row === 'object' ? row : {}
    }

    /**
     * AI Studio 模型行：独立路由（aistudio- 前缀），不进本卡片的模型编辑器，
     * 无退役家族补行。目录行来自实时发现；已配置但不在目录的 aistudio- 键补行。
     */
    function aistudioModelRows(models, overrides) {
      const rows = models.filter(({ id }) => id.startsWith('aistudio-') && !isNonChatModel(id)).map(({ id, name, inputModalities, contextWindow, maxOutputTokens, contextWindowSource, compat }) =>
        ({ id, name, inputModalities, contextWindow, maxOutputTokens, contextWindowSource, compat, inCatalog: true }))
      const known = new Set(rows.map((row) => row.id))
      for (const id of Object.keys(rawOverrides(overrides))) {
        if (!id.startsWith('aistudio-') || known.has(id) || isNonChatModel(id)) continue
        rows.push({ id, name: id, inCatalog: false })
      }
      return rows
    }

    function vertexModelLines(value) {
      return [...new Set(String(value ?? '').split(/\r?\n/).map(id => id.trim()).filter(Boolean))]
    }

    function vertexModelRows(value) {
      return vertexModelLines(value).filter(id => VERTEX_MODEL_PATTERN.test(id) && !isNonChatModel(id))
        .map(name => ({ id: VERTEX_MODEL_PREFIX + name, name, inputModalities: ['text'], inCatalog: true }))
    }

    function geminiRowCapabilities(row, override) {
      const vertex = row.id.startsWith(VERTEX_MODEL_PREFIX)
      const original = row.id.slice(vertex ? VERTEX_MODEL_PREFIX.length : 'aistudio-'.length)
      const wire = (override.target || original).replace(/^models\//, '')
      if (vertex && !VERTEX_MODEL_PATTERN.test(override.target || original)) return { efforts: [], temperature: false }
      const spec = geminiControlSpec(wire, vertex ? 'vertex-v1' : 'developer')
      // A draft remap must not borrow the previous wire's observations.
      const saved = !vertex && row.compat?.wireModel === wire ? row.compat : undefined
      return { context: saved?.upstreamContextWindow ?? spec.contextWindow,
        output: saved?.protocolMaxOutputTokens ?? spec.maxOutputTokens,
        efforts: spec.efforts, defaultEffort: spec.defaultEffort, temperature: spec.temperature }
    }

    function vertexScope(settings) {
      return JSON.stringify({ project: (settings.vertexProject ?? '').trim(), location: (settings.vertexLocation ?? '').trim() })
    }

    function unwrap(result) {
      if (result && typeof result === 'object' && 'ok' in result) {
        if (result.ok) return result.value
        throw new Error(result.error?.message || msg('未知错误'))
      }
      return result
    }

    function StatusDot({ color }) {
      return h('span', { 'aria-hidden': true, style: { width: '7px', height: '7px', flex: '0 0 auto', borderRadius: '50%', background: color } })
    }
    function StatusNotice({ status }) {
      if (!status) return null
      const error = status.kind === 'error'
      const tone = error ? '#ef4444' : status.kind === 'busy' ? '#eab308' : '#22c55e'
       return h('p', { role: error ? 'alert' : 'status', style: { margin: 0, padding: '8px 12px', borderRadius: '10px', border: '1px solid ' + tone + '47', fontSize: '12px', lineHeight: 1.5, overflowWrap: 'anywhere', color: error ? 'var(--agy-error-text)' : 'inherit', background: tone + '1a' } },
         t(status.text, status.params && { ...status.params, label: t(status.params.label) }))
    }
    function SectionHeading({ eyebrow, title, description, action }) {
      return h('div', { className: 'agy-section-heading', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: '8px', minHeight: '24px' } },
        h('div', { style: { flex: 1, minWidth: 0 } },
          eyebrow ? h('div', { style: { fontSize: '10px', fontWeight: 600, letterSpacing: '.06em', opacity: .55, marginBottom: '2px' } }, eyebrow) : null,
          h('h3', null, title),
          description ? h('p', null, description) : null),
        action ?? null)
    }
    function TextField({ field, value, disabled, invalid, onChange }) {
      const inputId = 'agy-setting-' + (React.useId?.() ?? field.key) + '-' + field.key
      return h('div', { style: { display: 'grid', gap: '4px', minWidth: 0 } },
        h('label', { htmlFor: inputId, style: { fontSize: '12.5px', fontWeight: 550 } }, t(field.label)),
        h(field.lines ? 'textarea' : 'input', {
          id: inputId, name: field.key, type: field.numeric ? 'number' : 'text',
          ...(field.numeric ? { min: field.min, max: field.max, step: 1 } : {}),
          ...(field.lines ? { rows: 2 } : {}),
          disabled, value: value ?? '', placeholder: t(field.placeholder),
          'aria-invalid': invalid || undefined, 'aria-describedby': field.hint ? inputId + '-hint' : undefined,
          style: { ...ACTION, cursor: disabled ? 'not-allowed' : 'text', width: '100%', minHeight: '32px', boxSizing: 'border-box', background: 'transparent', opacity: disabled ? .55 : 1 },
          onChange: (event) => onChange(field.numeric && event.target.value !== '' ? Number(event.target.value) : event.target.value),
        }),
        field.hint ? h('small', { id: inputId + '-hint', className: 'agy-field-hint' }, t(field.hint)) : null)
    }
    function SwitchField({ field, checked, disabled, onChange }) {
      return h('label', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', cursor: disabled ? 'default' : 'pointer', padding: '4px 0', opacity: disabled ? .55 : 1 } },
        h('span', { style: { display: 'grid', gap: '2px', minWidth: 0, flex: 1 } },
          h('span', { style: { fontSize: '13px', fontWeight: 550 } }, t(field.label)),
          field.hint ? h('small', { className: 'agy-field-hint' }, t(field.hint)) : null),
        h('input', { className: 'agy-switch', name: field.key, type: 'checkbox', checked: checked === true, disabled, style: { accentColor: '#3b82f6' }, onChange: (event) => onChange(event.target.checked) }))
    }
    function SelectField({ field, value, disabled, onChange }) {
      const inputId = 'agy-setting-' + (React.useId?.() ?? field.key) + '-' + field.key
      return h('div', { style: { display: 'grid', gap: '4px', minWidth: 0 } },
        h('label', { htmlFor: inputId, style: { fontSize: '12.5px', fontWeight: 550 } }, t(field.label)),
        h('select', {
          id: inputId, name: field.key, disabled, value: value ?? '',
          'aria-describedby': field.hint ? inputId + '-hint' : undefined,
          style: { ...ACTION, cursor: disabled ? 'not-allowed' : 'pointer', width: '100%', minHeight: '32px', boxSizing: 'border-box', background: 'transparent', colorScheme: 'inherit', opacity: disabled ? .55 : 1 },
          onChange: (event) => onChange(event.target.value),
        }, ...(field.options ?? []).map((option) => h('option', { key: option.value, value: option.value, style: { color: 'CanvasText', backgroundColor: 'Canvas' } }, t(option.label)))),
        field.hint ? h('small', { id: inputId + '-hint', className: 'agy-field-hint' }, t(field.hint)) : null)
    }
    function SettingsFields({ fields, draft, dirtyKeys, conflicts, disabled, editField }) {
      const numericGrid = fields.length > 1 && fields.every((field) => field.numeric)
      return h('div', { style: { display: 'grid', gap: '10px', gridTemplateColumns: numericGrid ? 'repeat(auto-fit, minmax(180px, 1fr))' : undefined } }, ...fields.map((field) => {
        const onChange = (value) => {
          const confirm = field.confirmOnEnable === true || typeof field.confirmOnEnable === 'string' ? field.confirmOnEnable : undefined
          if (value === true && typeof confirm === 'string' && draft[field.key] !== true) {
            const ask = globalThis.confirm
            if (typeof ask === 'function' && !ask(confirm)) return
          }
          editField(field.key, value)
        }
        return field.checkbox
          ? h(SwitchField, { key: field.key, field, checked: draft[field.key], disabled, onChange })
          : field.options ? h(SelectField, { key: field.key, field, value: draft[field.key], disabled, onChange })
            : h(TextField, { key: field.key, field, value: draft[field.key], disabled, invalid: dirtyKeys.includes(field.key) && field.numeric && !Number.isSafeInteger(draft[field.key]), onChange })
      }))
    }
    function RetirementBadge({ retiring }) {
      const monthDay = retiring.retireAt.slice(5)
      const retired = isRetired(retiring)
      const title = retiring.migration
        ? t('官方将于 {date} 下线，建议改用 {migration}', { date: retiring.retireAt, migration: retiring.migration })
        : t('官方将于 {date} 下线', { date: retiring.retireAt })
      return h('span', {
        title,
        'aria-label': title,
        className: 'agy-model-retirement',
      }, retired ? t('已下线 {date}', { date: monthDay }) : t('即将下线 {date}', { date: monthDay }))
    }
    function GeminiNumberField({ name, value, min, max, step, disabled, placeholder, inputStyle, onEdit }) {
      const [text, setText] = React.useState(value === undefined ? '' : String(value))
      const editing = React.useRef(false)
      React.useEffect(() => {
        if (!editing.current) setText(value === undefined ? '' : String(value))
      }, [value])
      return h('input', { name, type: 'number', min, max, step, disabled, value: text, placeholder, style: inputStyle,
        onFocus: () => { editing.current = true },
        onChange: (event) => {
          const next = event.target.value
          setText(next)
          if (event.target.validity?.badInput) return
          const number = next === '' ? undefined : Number(next)
          if (number === undefined || (Number.isFinite(number) && (step === 'any' || Number.isInteger(number)) && number >= min && number <= max)) onEdit(number)
        },
        onBlur: () => { editing.current = false; setText(value === undefined ? '' : String(value)) },
      })
    }

    function GeminiModelParams({ row, override, disabled, onEdit, inputId, inputStyle, labelStyle }) {
      const caps = geminiRowCapabilities(row, override)
      const patch = (next) => onEdit(row.id, next)
      const textLabel = (key, label, child) => h('label', { key, style: { display: 'grid', gap: '4px', minWidth: 0 } },
        h('span', { style: labelStyle }, t(label)), child)
      const numberField = (key, label, min, max, step, placeholder) => textLabel(key, label,
        h(GeminiNumberField, { name: `model-${key}-${row.id}`, min, max, step, disabled, value: override[key],
          placeholder: placeholder ?? t('跟随官方'), inputStyle, onEdit: (number) => patch({ [key]: number }) }))
      const context = override.contextWindow === undefined ? caps.context : Math.min(override.contextWindow, caps.context ?? override.contextWindow)
      const outputLimit = Math.min(caps.output ?? 1000000, context === undefined ? 1000000 : Math.max(1, context - 1))
      const effortLabels = { minimal: msg('极低'), low: msg('低'), medium: msg('中'), high: msg('高'), xhigh: msg('超高') }
      return h('section', { 'aria-labelledby': inputId + '-compat', style: { display: 'grid', gap: '8px' } },
        h('div', { id: inputId + '-compat', style: labelStyle }, t('兼容性'), ' · Google GenerateContent · ', t('仅文本输入'), ' · ', t('支持工具调用')),
        h('div', { style: { ...labelStyle, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' } },
          Number.isSafeInteger(caps.context) ? h('span', null, t('上游上下文 {tokens} tokens', { tokens: caps.context })) : null,
          Number.isSafeInteger(caps.output) ? h('span', null, t('上游输出上限 {tokens} tokens', { tokens: caps.output })) : null,
          caps.defaultEffort ? h('span', null, t('上游思考默认：{level}', { level: t(effortLabels[caps.defaultEffort]) })) : null),
        h('div', { style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(132px, 1fr))' } },
          numberField('contextWindow', msg('本地上下文预算'), 2, caps.context ?? 10000000, 1, caps.context),
          numberField('maxTokens', msg('默认输出上限'), 1, outputLimit, 1, caps.output ? outputLimit : undefined),
          caps.temperature ? numberField('temperature', msg('默认温度'), 0, 2, 'any') : null,
          caps.efforts.length ? textLabel('reasoningEffort', msg('默认思考深度'), h('select', { name: `model-reasoningEffort-${row.id}`, style: inputStyle,
            disabled, value: caps.efforts.includes(override.reasoningEffort) ? override.reasoningEffort : '',
            onChange: (event) => patch({ reasoningEffort: event.target.value || undefined }) },
          h('option', { value: '' }, t('跟随官方')),
          ...caps.efforts.map(level => h('option', { key: level, value: level }, t(effortLabels[level]))))) : null,
          textLabel('stop', msg('默认停止序列（每行一条，最多 5 条）'), h('textarea', { key: JSON.stringify(override.stop ?? []), name: `model-stop-${row.id}`, disabled, style: inputStyle,
            rows: 2, defaultValue: override.stop?.join('\n') ?? '',
            onBlur: (event) => {
              const stop = event.target.value.split(/\r?\n/).filter(value => value.trim())
              if (stop.length > 5 || stop.some(value => value.length > 256)) {
                event.target.value = override.stop?.join('\n') ?? ''
                return
              }
              patch({ stop })
            } }))),
        h('button', { type: 'button', disabled, onClick: () => patch({ contextWindow: undefined, maxTokens: undefined,
          temperature: undefined, reasoningEffort: undefined, stop: undefined }), style: { ...ACTION, justifySelf: 'start' } }, t('恢复参数默认')))
    }

    function ModelOverrideRow({ row, override, disabled, onEdit, rememberFocus, showEffort = true }) {
      const retiring = row.retiring
      const enabled = override.enabled !== undefined ? override.enabled : defaultEnabledFor(row.id)
      const inputId = 'agy-model-' + row.id.replace(/[^\w.-]/g, '_')
      const labelStyle = { fontSize: 'var(--agy-text-caption)', color: 'var(--agy-text-secondary)' }
      const inputStyle = { ...ACTION, width: '100%', minWidth: 0, minHeight: '32px', boxSizing: 'border-box', background: 'transparent', cursor: disabled ? 'not-allowed' : 'text' }
      const displayName = override.name?.trim() || row.name
      const publicId = row.id.replace(/^(?:aistudio-|vertex-ai-)/u, '')
      const toggleId = inputId + '-enabled'
      return h('div', { role: 'listitem', className: 'agy-model-row', 'data-enabled': enabled },
        h('div', { style: { display: 'grid', gridTemplateColumns: showEffort ? 'minmax(0, 1fr) auto auto' : 'minmax(0, 1fr) auto', alignItems: 'center', gap: '10px' } },
          h('label', { htmlFor: toggleId, title: displayName, style: { minWidth: 0, cursor: disabled ? 'default' : 'pointer' } },
            h('div', { className: 'agy-model-title', title: displayName },
              h('span', { className: 'agy-model-name' }, displayName),
               retiring ? h(RetirementBadge, { retiring }) : row.legacy ? h('span', { className: 'agy-model-legacy' }, t('旧版')) : null),
            h('div', { className: 'agy-model-id', title: publicId }, publicId)),
          showEffort ? h('label', { htmlFor: inputId + '-effort', style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11.5px' } },
            h('span', { style: { opacity: .62 } }, t('思考')),
            h('select', { id: inputId + '-effort', name: 'model-effort-' + row.id, disabled, value: EFFORT_IDS.has(override.effort) ? override.effort : '',
              'aria-label': t('{name} 默认思考档位', { name: displayName }),
              onChange: (event) => onEdit(row.id, { effort: event.target.value }),
              style: { ...inputStyle, width: 'auto', minHeight: '26px', padding: '2px 7px', fontSize: '12px', colorScheme: 'inherit', cursor: disabled ? 'not-allowed' : 'pointer' } },
              ...EFFORT_OPTIONS.map((option) => h('option', { key: option.value, value: option.value, style: { color: 'CanvasText', backgroundColor: 'Canvas' } }, t(option.label))))) : null,
          h('input', { id: toggleId, className: 'agy-switch', name: 'model-enabled-' + row.id, type: 'checkbox', checked: enabled, disabled,
            'aria-label': displayName, style: { accentColor: '#3b82f6' },
            onChange: (event) => { rememberFocus(event.currentTarget); onEdit(row.id, { enabled: event.target.checked }) } })),
        h('details', { style: { marginTop: '6px' } },
          h('summary', { style: { ...SUMMARY, ...labelStyle, justifyContent: 'flex-start' } }, t(showEffort ? '模型设置' : '参数')),
          h('div', { style: { display: 'grid', gap: '10px', marginTop: '8px', paddingLeft: '12px', borderLeft: '2px solid color-mix(in srgb, #3b82f6 55%, transparent)' } },
            h('div', { style: { display: 'grid', gap: '3px' } },
              h('span', { style: labelStyle }, t('模型 ID')),
               h('code', { style: { ...labelStyle, overflowWrap: 'anywhere' } }, publicId),
              row.inCatalog ? h('span', { style: labelStyle }, Number.isSafeInteger(row.contextWindow)
                ? (row.contextWindowSource === 'audited'
                  ? t('上下文窗口 {tokens} tokens（审计参考，实测后更新）', { tokens: row.contextWindow.toLocaleString() })
                  : t('上下文窗口 {tokens} tokens（上游容量）', { tokens: row.contextWindow.toLocaleString() }))
                : t('上下文窗口：尚未观测')) : null,
              Number.isSafeInteger(row.maxOutputTokens) ? h('span', { style: labelStyle }, t('输出上限 {tokens} tokens', { tokens: row.maxOutputTokens.toLocaleString() })) : null),
            h('div', { style: { display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' } },
              h('div', { style: { display: 'grid', gap: '4px', minWidth: 0 } },
                h('label', { htmlFor: inputId + '-name', style: labelStyle }, t('显示名')),
                h('input', { id: inputId + '-name', name: 'model-name-' + row.id, type: 'text', disabled, value: override.name ?? '',
                  placeholder: row.name, onChange: (event) => onEdit(row.id, { name: event.target.value }), style: inputStyle })),
              h('div', { style: { display: 'grid', gap: '4px', minWidth: 0 } },
                h('label', { htmlFor: inputId + '-target', style: labelStyle }, t('官方模型 ID')),
                h('input', { id: inputId + '-target', name: 'model-target-' + row.id, type: 'text', disabled, value: override.target ?? '',
                  placeholder: t('留空自动路由'), onChange: (event) => onEdit(row.id, { target: event.target.value }), style: inputStyle }))),
             !showEffort ? h(GeminiModelParams, { row, override, disabled, onEdit, inputId, inputStyle, labelStyle }) : null,
             h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: '11px', opacity: .62 } },
              h('span', null, t(row.inCatalog ? '当前目录' : '不在当前目录')),
              Array.isArray(row.inputModalities) && row.inputModalities.length
                ? h('span', null, row.inputModalities.map((modality) => t(MODALITY_LABELS[modality] ?? modality)).join(' · ')) : null))))
    }

    function ModelOverrideList({ rows, overrides, disabled, onEdit, showEffort = true, emptyHint, hiddenWarning }) {
      const [query, setQuery] = React.useState('')
      const [filter, setFilter] = React.useState('all')
      const movedFocus = React.useRef(null)
       const filterControl = React.useRef(null)
       const list = React.useRef(null)
       const switches = () => [...(list.current?.querySelectorAll('input.agy-switch') ?? [])]
      React.useLayoutEffect(() => {
         const pending = movedFocus.current
        movedFocus.current = null
         if (!pending || pending.element.ownerDocument.activeElement !== pending.element.ownerDocument.body) return
         const remaining = switches()
         const target = pending.element.isConnected ? pending.element : remaining[Math.min(pending.index, remaining.length - 1)] ?? filterControl.current
         target?.focus({ preventScroll: true })
      })
      const rememberFocus = (element) => {
         if (element && element.ownerDocument?.activeElement === element) movedFocus.current = { element, index: Math.max(0, switches().indexOf(element)) }
      }
      if (rows.length === 0) {
        return h('p', { role: 'status', style: { margin: 0, fontSize: '12px', lineHeight: 1.5, opacity: .6 } }, t(emptyHint || '暂无模型。请先连接当前账户，再刷新目录。'))
      }
      const ordered = rows.map((row) => ({ ...row, originalName: row.name,
        name: /^(?:aistudio-|vertex-ai-)/u.test(row.id) ? compactGoogleModelName(row.id, row.name) : catalogDisplayName(row.id, row.name), legacy: isLegacyModel(row.id), enabled: effectiveEnabled(overrides, row.id) }))
        .sort((a, b) => Number(b.enabled) - Number(a.enabled))
      const hidden = ordered.filter((row) => !row.enabled).length
      const keyword = query.trim().toLowerCase()
       const narrowed = Boolean(keyword) || filter !== 'all'
      const visible = ordered.filter((row) => {
        if (filter === 'enabled' && !row.enabled) return false
        if (filter === 'hidden' && row.enabled) return false
        const override = overrideFor(overrides, row.id)
        return !keyword || [row.name, row.originalName, row.id, override.name].some(value => String(value ?? '').toLowerCase().includes(keyword))
      })
      const setVisible = (enabled) => { for (const row of visible) onEdit(row.id, { enabled }) }
      return h('div', { style: { display: 'grid', gap: '8px' } },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px' } },
          h('input', { type: 'search', value: query, onChange: (event) => setQuery(event.target.value), placeholder: t('搜索模型'), 'aria-label': t('搜索模型'),
            style: { ...ACTION, width: '100%', minWidth: 0, boxSizing: 'border-box', cursor: 'text' } }),
           h('select', { ref: filterControl, value: filter, onChange: (event) => setFilter(event.target.value), 'aria-label': t('筛选模型'), style: ACTION },
            h('option', { value: 'all' }, t('全部 {count}', { count: rows.length })),
            h('option', { value: 'enabled' }, t('已启用 {count}', { count: rows.length - hidden })),
            h('option', { value: 'hidden' }, t('已隐藏 {count}', { count: hidden })))),
        h('div', { className: 'agy-model-toolbar' },
          h('span', { style: { marginRight: 'auto' } }, t('显示 {shown} / {total}', { shown: visible.length, total: rows.length })),
           h('button', { type: 'button', disabled: disabled || visible.length === 0, onClick: () => setVisible(true), style: { ...ACTION, minHeight: '26px', padding: '2px 7px' } }, t(narrowed ? '启用筛选结果' : '全部启用')),
           h('button', { type: 'button', disabled: disabled || visible.length === 0, onClick: () => setVisible(false), style: { ...ACTION, minHeight: '26px', padding: '2px 7px' } }, t(narrowed ? '隐藏筛选结果' : '全部隐藏'))),
        hidden === rows.length
          ? h('p', { role: 'status', className: 'agy-model-warning' }, t(hiddenWarning))
          : null,
        visible.length
           ? h('div', { ref: list, role: 'list', className: 'agy-list' }, ...visible.map((row) => h(ModelOverrideRow, {
            key: row.id, row, override: overrideFor(overrides, row.id), disabled, onEdit, rememberFocus, showEffort,
          })))
          : h('p', { role: 'status', style: { margin: 0, fontSize: '12px', opacity: .6 } }, t('没有符合条件的模型。')))
    }

    /**
     * AI Studio 手动 API key 输入：密码框 + 保存按钮。key 经 remote.agyAistudio.setKey
     * 写入宿主凭据存储（只写不回显），保存后清空输入框，仅展示 describe 的掩码预览。
     * key 不进设置草稿 / 明文 / 日志；引用名由上方 aistudioCredentialRef 字段决定。
     */
    function AistudioKeyInput({ status, disabled, refDirty, onSave, onRefresh }) {
      const [value, setValue] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const locked = disabled || refDirty || status?.status !== 'ok' || !status.writable
      const submit = async () => {
        if (!value.trim() || busy || locked) return
        setBusy(true); setMessage('')
        try {
          await onSave(value)
          setValue('')
          setMessage(msg('API key 已保存到凭据存储。'))
        } catch (error) {
          setMessage(error instanceof Error ? error.message : String(error))
        } finally { setBusy(false) }
      }
      const keyStatus = refDirty ? t('请先保存凭据引用名，再写入或检查 API key。')
        : !status ? t('正在读取凭据状态…')
        : status.status !== 'ok' ? t(status.message || msg('无法读取凭据状态。'))
        : status.configured ? t('已配置{masked}', { masked: status.masked ? ` (${status.masked})` : '' }) : t('尚未配置 API key。')
      const source = new Map([
        ['file', msg(' 来源：宿主凭据文件。')], ['env', msg(' 来源：宿主环境变量。')],
        ['project-env', msg(' 来源：项目环境文件。')], ['user-env', msg(' 来源：用户环境文件。')],
      ]).get(status?.source)
      return h('div', { style: { display: 'grid', gap: '8px' } },
        h('p', { role: 'status', style: { margin: 0 } }, keyStatus,
          !refDirty && status?.status === 'ok' && status.configured && source ? t(source) : null,
          !refDirty && status?.status === 'ok' && !status.writable ? t(' 当前凭据来源只读，请在宿主中管理。') : null),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h('input', { type: 'password', value, placeholder: t('输入 Gemini API key'), disabled: locked || busy, autoComplete: 'off',
            'aria-label': t('AI Studio API key'), style: { ...ACTION, flex: '1 1 180px', minWidth: 0, minHeight: '32px', boxSizing: 'border-box', background: 'transparent', cursor: locked ? 'not-allowed' : 'text' },
            onChange: (event) => setValue(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter') void submit() } }),
          h('button', { type: 'button', style: PRIMARY, disabled: locked || busy || !value.trim(), onClick: () => void submit() }, t(busy ? '保存中…' : '保存 key')),
          status?.status === 'error' && onRefresh ? h('button', { type: 'button', style: ACTION, disabled: refDirty || busy, onClick: onRefresh }, t('重查凭据')) : null),
        message ? h('p', { role: 'status', style: { margin: 0, fontSize: '11.5px', lineHeight: 1.5, overflowWrap: 'anywhere' } }, t(message)) : null)
    }

    function withReadDeadline(read, timeoutMs) {
      let timer
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('读取超时，请重试。')), timeoutMs)
      })
      return Promise.race([Promise.resolve().then(read), deadline]).finally(() => clearTimeout(timer))
    }

    function AistudioUsagePanel({ control, credentialChanging }) {
      const [snapshot, setSnapshot] = React.useState(undefined)
      const [busy, setBusy] = React.useState(false)
      const active = React.useRef(false)
      const pending = React.useRef(false)
      const refresh = React.useCallback(async () => {
        if (!control || pending.current || credentialChanging) return
        pending.current = true
        setBusy(true)
        try {
          const next = parseAistudioUsageResult(unwrap(await withReadDeadline(() => control('usage'), 15_000)))
          if (active.current) setSnapshot(previous => next.status === 'error' && previous?.status === 'ok' ? { ...previous, refreshFailed: true } : next)
        } catch {
          if (active.current) setSnapshot(previous => previous?.status === 'ok' ? { ...previous, refreshFailed: true } : { status: 'error' })
        } finally {
          pending.current = false
          if (active.current) setBusy(false)
        }
      }, [control, credentialChanging])
      React.useEffect(() => {
        active.current = true
        if (!control || credentialChanging) return () => { active.current = false }
        void refresh()
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void refresh()
        }, 10_000)
        return () => { active.current = false; clearInterval(timer) }
      }, [control, credentialChanging, refresh])
      const status = credentialChanging ? 'changing' : !control ? 'error' : snapshot?.status
      const hint = { changing: '正在更换 API key…', error: '读取本地用量失败，可刷新重试。', unconfigured: '配置 API key 后即可查看本地用量。' }[status] ?? '正在读取本地用量…'
       return h('section', { className: 'agy-usage-type', 'aria-label': t('本地用量与限流') },
        h(SectionHeading, { title: t('本地用量与限流'), action:
           h('button', { type: 'button', style: { ...ACTION, fontSize: 'inherit' }, 'aria-label': t('刷新 AI Studio 本地用量'), 'aria-busy': busy || undefined,
            disabled: busy || !control || credentialChanging, onClick: refresh }, t(busy ? '刷新中…' : '刷新')) }),
        h('div', { style: { ...PANEL, display: 'grid', gap: '8px' } },
          h('p', { style: { margin: 0 } }, t('统计当前 API key 由此 DSH Host 发出的生成尝试；Host 重启后归零。')),
          snapshot?.refreshFailed && status === 'ok' ? h('p', { role: 'status', style: { margin: 0 } }, t('刷新失败，仍显示上次成功的数据。')) : null,
          status === 'ok' ? h(AistudioUsageDetails, { snapshot }) : h('p', { role: 'status', style: { margin: 0 } }, t(hint)),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px' } },
            h('a', { href: 'https://aistudio.google.com/rate-limit', target: '_blank', rel: 'noopener noreferrer' }, t('官方项目限流')),
            h('a', { href: 'https://aistudio.google.com/usage', target: '_blank', rel: 'noopener noreferrer' }, t('官方项目用量')))))
    }

    function AistudioUsageDetails({ snapshot }) {
      const countText = ({ requests, inputTokens, reportedRequests }) => [
        t('{requests} 次尝试', { requests: String(requests) }),
        inputTokens === null ? t('上游输入 token 未报告') : t('{tokens} 输入 token', { tokens: String(inputTokens) }),
        reportedRequests > 0 && reportedRequests < requests ? t('{reported}/{requests} 次尝试报告了 token', { reported: String(reportedRequests), requests: String(requests) }) : null,
      ].filter(Boolean).join(' · ')
      const modelText = (model) => model ?? t('其他模型')
      const rows = [{ model: null, minute: snapshot.minute, today: snapshot.today, total: true }, ...snapshot.models]
      const last = snapshot.last429
      const headings = [t('模型'), t('最近 1 分钟'), t('Pacific 今日（{day}）', { day: snapshot.pacificDay })]
      const tableRows = rows.map(row => h('tr', { key: row.total ? 'total' : `model:${row.model ?? ''}` },
        h('th', { scope: 'row', style: { textAlign: 'start', overflowWrap: 'anywhere' } }, row.total ? t('全部模型') : modelText(row.model)),
        h('td', null, countText(row.minute)), h('td', null, countText(row.today))))
      return h(React.Fragment ?? 'div', null,
        h('div', { style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', textAlign: 'start' }, 'aria-label': t('AI Studio 本地用量') },
          h('thead', null, h('tr', null, ...headings.map(title => h('th', { key: title, scope: 'col', style: { textAlign: 'start' } }, title)))),
          h('tbody', null, ...tableRows))),
        snapshot.minuteTruncated ? h('p', { role: 'status', style: { margin: 0 } }, t('流量较高，最近 1 分钟仅显示保留的尝试记录。')) : null,
        h('p', { style: { margin: 0, overflowWrap: 'anywhere' } }, last === undefined ? t('尚未观察到上游 429。') : [
          t('最近一次 429：{at}（{source} · {model}）', { at: last.at.replace('T', ' ').replace('Z', ' UTC'), source: last.source.toUpperCase(), model: modelText(last.model) }),
          last.retryAfterMs === undefined ? null : t('上游建议等待 {seconds} 秒', { seconds: String(last.retryAfterMs / 1000) }),
          last.quotaFailure ? t('上游报告配额限制') : null,
          last.quotaId === undefined ? null : t('限额 {quotaId}', { quotaId: last.quotaId }),
          last.quotaValue === undefined ? null : t('限额值 {quotaValue}', { quotaValue: last.quotaValue }),
          last.quotaMetric === undefined ? null : t('指标 {quotaMetric}', { quotaMetric: last.quotaMetric }),
        ].filter(Boolean).join(' · ')))
    }

    function UsageDisclosure({ active, scopeDirty, label, children }) {
      const [expanded, setExpanded] = React.useState(false)
      const id = React.useId()
      return h('section', null,
        h('button', { type: 'button', className: 'agy-disclosure', 'aria-label': label, 'aria-expanded': expanded, 'aria-controls': id,
          onClick: () => setExpanded(previous => !previous) }, label, h('span', { 'aria-hidden': true }, expanded ? '−' : '+')),
        h('div', { id, hidden: !expanded }, active && expanded
          ? (scopeDirty ? h('p', { role: 'status' }, t('保存连接设置后可读取用量。')) : children) : null))
    }

    function VertexCatalogAction({ readModels, disabled, scopeDirty, scope, mergeModels }) {
      const [state, setState] = React.useState({ busy: false })
      const active = React.useRef(false)
      const pending = React.useRef(false)
      React.useEffect(() => {
        active.current = true
        return () => { active.current = false }
      }, [])
      const pull = async () => {
        if (!readModels || disabled || scopeDirty || pending.current) return
        pending.current = true
        setState({ busy: true, text: msg('正在拉取 Vertex AI 模型…') })
        try {
          const value = parseVertexModelsResult(unwrap(await withReadDeadline(() => readModels(JSON.parse(scope)), 65_000)))
          if (!active.current) return
          if (value.status === 'error') {
            setState({ busy: false, text: value.message })
            return
          }
          const ids = [...new Set(value.ids.map(id => id.trim()).filter(id => VERTEX_MODEL_PATTERN.test(id) && !isNonChatModel(id)))]
          const added = ids.length ? mergeModels(scope, ids) : undefined
          setState({ busy: false, text: ids.length === 0 ? msg('发布商目录未返回 Gemini 模型。')
            : added === undefined ? undefined
            : added ? msg('已读取目录，新增 {count} 个候选。勾选所需模型后保存设置。') : msg('已读取目录，当前模型列表已包含这些候选。'), params: { count: added } })
        } catch {
          if (active.current) setState({ busy: false, text: msg('Vertex AI 目录读取失败，请重试。') })
        } finally { pending.current = false }
      }
      return h(React.Fragment ?? 'div', null,
        h(SectionHeading, { title: t('Vertex AI 模型'), description: t('读取 Google 发布商目录不发送生成请求。模型实际可用性随项目和区域变化。'),
          action: h('button', { type: 'button', style: ACTION, 'aria-busy': state.busy || undefined,
            disabled: !readModels || disabled || scopeDirty || state.busy, onClick: pull }, t('拉取模型')) }),
        scopeDirty || state.text ? h('p', { role: 'status', style: { margin: '0 0 8px', overflowWrap: 'anywhere' } },
          scopeDirty ? t('请先保存连接设置，再拉取模型。') : t(state.text, state.params)) : null)
    }

    function VertexAuthStatus({ readAuth, scopeDirty }) {
      const [report, setReport] = React.useState(null)
      const [busy, setBusy] = React.useState(null)
      const sequence = React.useRef(0)
      const inspect = React.useCallback(async verify => {
        if (!readAuth || scopeDirty) return
        const request = ++sequence.current
        setBusy(verify ? 'verify' : 'select')
        try {
          const result = parseVertexAuthResult(unwrap(await withReadDeadline(() => readAuth({ verify }), verify ? 60_000 : 15_000)))
          if (sequence.current === request) setReport(result)
        } catch {
          if (sequence.current === request) setReport({ state: 'error', message: msg('无法读取 Vertex AI 凭据状态。请确认宿主组件版本后重试。') })
        } finally { if (sequence.current === request) setBusy(null) }
      }, [readAuth, scopeDirty])
      React.useEffect(() => {
        void inspect(false)
        return () => { ++sequence.current }
      }, [inspect])
      const status = scopeDirty ? t('请先保存连接设置，再检查凭据。') : !readAuth ? t('宿主未提供 Vertex AI 凭据检查。')
        : busy === 'verify' ? t('正在检查凭据…') : busy === 'select' ? t('正在读取凭据状态…') : report?.state === 'verified' ? t('凭据检查通过，已取得访问令牌。')
        : report?.state === 'selected' ? t('已选定凭据来源，可检查它能否取得访问令牌。')
        : report?.state === 'error' ? t(report.message || msg('凭据检查失败。')) : t('正在读取凭据状态…')
      return h('div', { style: { display: 'grid', gap: 8, marginTop: 10 } },
        !scopeDirty && report?.source ? h('p', { className: 'agy-field-hint' },
          t('生效项目：{project} · 区域：{location} · 凭据来源：{source}', {
            project: report.project || t('未设置'), location: report.location || t('未设置'), source: t(VERTEX_AUTH_SOURCES[report.source]),
          })) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
          h('button', { type: 'button', style: ACTION, disabled: scopeDirty || !readAuth || Boolean(busy), onClick: () => inspect(true) }, t('检查凭据')),
          h('span', { role: 'status', className: 'agy-field-hint' }, status)))
    }

    function formatVertexNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—'
    }
    function formatVertexMoney(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (value > 0 && value < 0.01) return '$' + value.toFixed(4)
      return '$' + value.toFixed(2)
    }
    function formatVertexQuotaDimensions(dimensions) {
      const { base_model, base_model_id_and_resolution, ...others } = dimensions ?? {}
      return [base_model ?? base_model_id_and_resolution, ...Object.entries(others).map(([key, value]) => `${key}=${String(value)}`)].filter(Boolean).join(' · ')
    }

    function VertexUsagePanel({ active, readUsage, readQuotas, readPricing, scopeJson, models }) {
      const scope = React.useMemo(() => {
        try { return JSON.parse(scopeJson) } catch { return undefined }
      }, [scopeJson])

      const [usage, setUsage] = React.useState(undefined)
      const [quota, setQuota] = React.useState(undefined)
      const [pricing, setPricing] = React.useState(undefined)
      const [usageBusy, setUsageBusy] = React.useState(false)
      const [quotaBusy, setQuotaBusy] = React.useState(false)
      const [pricingBusy, setPricingBusy] = React.useState(false)
      const activeRef = React.useRef(false)
      const usagePending = React.useRef(false)
      const quotaPending = React.useRef(false)
      const pricingPending = React.useRef(false)

      const refreshUsage = React.useCallback(async () => {
        if (!readUsage || usagePending.current) return
        usagePending.current = true
        setUsageBusy(true)
        try {
          const next = await withReadDeadline(readUsage, 15_000)
          if (activeRef.current) setUsage(previous => next?.status === 'error' && previous?.status === 'ok' ? { ...previous, refreshFailed: true } : next)
        } catch {
          if (activeRef.current) setUsage(previous => previous?.status === 'ok' ? { ...previous, refreshFailed: true } : { status: 'error' })
        } finally {
          usagePending.current = false
          if (activeRef.current) setUsageBusy(false)
        }
      }, [readUsage])

      const refreshQuotas = React.useCallback(async () => {
        if (!readQuotas || quotaPending.current || scope === undefined) return
        quotaPending.current = true
        setQuotaBusy(true)
        try {
          const next = await withReadDeadline(() => readQuotas(scope, models), 65_000)
          if (activeRef.current) setQuota(previous => next?.status === 'error' && previous?.status === 'ok' ? { ...previous, refreshError: next.message } : next)
        } catch {
          if (activeRef.current) setQuota(previous => previous?.status === 'ok' ? { ...previous, refreshError: '读取配额失败或超时。' } : { status: 'error', message: '读取配额失败或超时。' })
        } finally {
          quotaPending.current = false
          if (activeRef.current) setQuotaBusy(false)
        }
      }, [readQuotas, scope, models])

      const refreshPricing = React.useCallback(async (force) => {
        if (!readPricing || pricingPending.current) return
        pricingPending.current = true
        setPricingBusy(true)
        try {
          const next = await withReadDeadline(() => readPricing(force), force ? 175_000 : 15_000)
          if (activeRef.current) setPricing(next)
        } catch {
          if (activeRef.current) setPricing({ status: 'error' })
        } finally {
          pricingPending.current = false
          if (activeRef.current) {
            setPricingBusy(false)
            void refreshUsage()
          }
        }
      }, [readPricing, refreshUsage])

      React.useEffect(() => {
        activeRef.current = active
        if (!active) return
        void refreshUsage()
        void refreshQuotas()
        void refreshPricing(false)
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
            void refreshUsage()
            void refreshQuotas()
          }
        }, 30_000)
        return () => { activeRef.current = false; clearInterval(timer) }
      }, [active, refreshUsage, refreshQuotas, refreshPricing])

      const usageOk = usage?.status === 'ok'
      const cost = usageOk ? usage.cost : undefined
      const costByModel = new Map((cost?.models ?? []).map(item => [item.model, item.cost]))
      const pricingLoaded = pricing?.status === 'ok'
      const last = usageOk ? usage.last429 : undefined
      const quotaOk = quota?.status === 'ok'

      return h('section', { 'aria-label': t('Vertex AI 用量与费用'), style: { display: active ? 'grid' : 'none', gap: '10px' } },
        h(SectionHeading, { title: t('用量、配额与费用估算'), description: t('本地统计此 Host 进程发出的请求；Host 重启后归零。') ,
          action: h('button', { type: 'button', style: ACTION, 'aria-label': t('刷新 Vertex AI 用量与配额'), 'aria-busy': usageBusy || quotaBusy || undefined,
            disabled: usageBusy || quotaBusy || (!readUsage && !readQuotas), onClick: () => { void refreshUsage(); void refreshQuotas() } }, t(usageBusy || quotaBusy ? '刷新中…' : '刷新')) }),
        h('div', { style: { ...PANEL, display: 'grid', gap: '10px' } },
          !usageOk
            ? h('p', { role: 'status', style: { margin: 0 } }, usage?.status === 'error' ? t('读取本地用量失败，可刷新重试。') : t(readUsage ? '正在读取本地用量…' : '本地用量服务不可用。'))
            : h('div', { style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', textAlign: 'start' }, 'aria-label': t('Vertex AI 本地用量') },
              h('thead', null, h('tr', null, ...[t('模型'), t('今日请求'), t('输入 token'), t('输出 token'), t('费用估算')].map(title =>
                h('th', { key: title, scope: 'col', style: { textAlign: 'start' } }, title)))),
              h('tbody', null,
                ...usage.models.map(row => h('tr', { key: row.model },
                  h('th', { scope: 'row', style: { textAlign: 'start', overflowWrap: 'anywhere' } }, row.model),
                  h('td', null, formatVertexNumber(row.today.requests)),
                  h('td', null, row.today.requests > 0 && row.today.reportedRequests === 0 ? '—' : formatVertexNumber(row.today.inputTokens)),
                  h('td', null, row.today.requests > 0 && row.today.reportedRequests === 0 ? '—' : formatVertexNumber(row.today.outputTokens + row.today.reasoningTokens)),
                  h('td', null, cost === undefined ? '—' : formatVertexMoney(costByModel.get(row.model))))),
                h('tr', { key: '__total' },
                  h('th', { scope: 'row', style: { textAlign: 'start' } }, t('全部模型')),
                  h('td', null, formatVertexNumber(usage.today.requests)),
                  h('td', null, usage.today.requests > 0 && usage.today.reportedRequests === 0 ? '—' : formatVertexNumber(usage.today.inputTokens)),
                  h('td', null, usage.today.requests > 0 && usage.today.reportedRequests === 0 ? '—' : formatVertexNumber(usage.today.outputTokens + usage.today.reasoningTokens)),
                  h('td', null, cost === undefined ? '—' : cost.models.length === 0 && cost.missing.length > 0 ? '—' : formatVertexMoney(cost.total)))))),
          usage?.refreshFailed ? h('p', { role: 'status', style: { margin: 0 } }, t('刷新失败，仍显示上次成功的数据。')) : null,
          usageOk && usage.today.reportedRequests < usage.today.requests ? h('p', { style: { margin: 0 } }, t('部分请求未收到上游 token 统计，显示值不代表完整用量。')) : null,
          cost !== undefined ? h('p', { style: { margin: 0, overflowWrap: 'anywhere' } },
            cost.models.length === 0 && cost.missing.length > 0 ? t('缺少完整用量或价格，无法估算今日费用。')
              : t(cost.missing.length > 0 ? '今日部分费用估算：{amount} {currency}；不是账单金额。' : '今日费用估算：{amount} {currency}；按 Google Cloud 目录单价估算，不是账单金额。', { amount: formatVertexMoney(cost.total), currency: cost.currency }),
            cost.missing.length > 0 ? ' ' + t('未计入费用的模型：{models}', { models: cost.missing.join('、') }) : null) : null,
          !pricingLoaded
            ? h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                h('button', { type: 'button', style: ACTION, disabled: pricingBusy || !readPricing, onClick: () => { void refreshPricing(true) } },
                  t(pricingBusy ? '正在获取价格目录…首次约需 1-3 分钟' : '获取价格目录以估算费用')),
                pricing?.status === 'error' ? h('span', { style: { opacity: .7, fontSize: '11.5px' } }, t(pricing.message || '价格目录未加载。')) : null)
            : h('p', { style: { margin: 0 } }, t('价格目录更新于 {time}', { time: pricing.fetchedAt.replace('T', ' ').replace('Z', ' UTC') })),
          last !== undefined ? h('p', { style: { margin: 0, overflowWrap: 'anywhere' } }, [
            t('最近一次 429：{at}（{model}）', { at: last.at.replace('T', ' ').replace('Z', ' UTC'), model: last.model ?? t('未知模型') }),
            last.retryAfterMs === undefined ? null : t('建议等待 {seconds} 秒', { seconds: String(Math.round(last.retryAfterMs / 1000)) }),
            last.quotaId === undefined ? null : t('限额 {quotaId}', { quotaId: last.quotaId }),
            last.quotaValue === undefined ? null : t('限额值 {quotaValue}', { quotaValue: last.quotaValue }),
          ].filter(Boolean).join(' · ')) : null,
          h('div', { style: { display: 'grid', gap: '6px' } },
            h('strong', null, t('配额限额（Service Usage）')),
            quotaOk ? h('p', { style: { margin: 0, opacity: .7 } }, t('配额上次成功读取：{time}', { time: quota.fetchedAt.replace('T', ' ').replace('Z', ' UTC') })) : null,
            quota?.refreshError ? h('p', { role: 'status', style: { margin: 0 } }, t('刷新失败，仍显示上次成功的数据。') + ' ' + t(quota.refreshError)) : null,
            !quotaOk
              ? h('p', { role: 'status', style: { margin: 0 } }, quota?.status === 'error' ? t('读取配额失败：{message}', { message: t(quota.message ?? '') }) : t(readQuotas ? '正在读取配额限额…' : '配额读取服务不可用。'))
              : quota.metrics.length === 0
                ? h('p', { style: { margin: 0 } }, t('未读取到适用的配额指标。'))
                : quota.metrics.map(metric => h('div', { key: metric.metric, style: { display: 'grid', gap: '2px' } },
                    h('span', null, metric.displayName || metric.metric, ' ', h('span', { style: { opacity: .65 } }, metric.unit)),
                    metric.limits.filter(limit => !limit.dimensions).map((limit, index) => h('span', { key: index, style: { opacity: .8 } }, t('限额：{value}', { value: formatVertexNumber(limit.value) }))),
                    metric.limits.filter(limit => limit.dimensions).slice(0, 8).map((limit, index) => h('span', { key: `m${index}`, style: { opacity: .8 } },
                      `${formatVertexQuotaDimensions(limit.dimensions)}: ${formatVertexNumber(limit.value)}`)))),
            quotaOk && quota.usage.length > 0 ? h('div', { style: { display: 'grid', gap: '2px' } },
              h('strong', null, t('Cloud Monitoring：项目最近 1 小时内各序列的最新采样')),
              h('p', { style: { margin: 0, opacity: .7 } }, t('按采样标注区域，不是过去一小时的总量，也不是剩余额度。')),
              ...quota.usage.slice(0, 8).map((point, index) => h('span', { key: index, style: { opacity: .8 } },
                `${[point.metric.split('/').pop() ?? point.metric, point.location ?? t('区域未知'), formatVertexQuotaDimensions(point.dimensions)].filter(Boolean).join(' · ')}: ${formatVertexNumber(point.value)} · ${point.endTime.replace('T', ' ').replace('Z', ' UTC')}`)),
              quota.usage.length > 8 ? h('p', { style: { margin: 0 } }, t('仅显示前 8 条采样。')) : null)
              : quotaOk && !quota.monitoringMessage ? h('p', { style: { margin: 0, opacity: .7 } }, t('Cloud Monitoring 未返回配额用量数据（Google 仅对部分项目导出）；请以控制台「配额与系统限制」为准。')) : null,
            quotaOk && quota.monitoringMessage ? h('p', { role: 'status', style: { margin: 0, opacity: .7 } }, quota.monitoringMessage) : null)))
    }

    const ACP_FIELDS = [
      { key: 'enabled', checkbox: true, label: msg('启用 Antigravity 子代理') },
      { key: 'singleUser', checkbox: true, label: msg('我确认只有我能使用此 DSH、系统账户和 CLI 登录环境。') },
      { key: 'standaloneTool', checkbox: true, label: msg('提供独立委派工具 subagent_antigravity'), hint: msg('关闭后仍可使用已配置的 OAR。') },
      { key: 'executable', label: msg('官方 agy 可执行文件'), placeholder: msg('自动查找'), hint: msg('留空将在首次需要时查找或安装官方 CLI，也可填写宿主上的绝对路径。') },
    ]
    function mergeAcpSnapshot(form, snapshot, conflict = false) {
      if (snapshot?.state === 'readonly') return { snapshot, edits: {}, conflict: false }
      if (snapshot?.state !== 'available' && form.snapshot?.state === 'available') {
        return { ...form, issue: snapshot ?? { state: 'unavailable' } }
      }
      if (form.snapshot?.state !== 'available') {
        return { snapshot, edits: {}, conflict: false }
      }
      if (form.issue?.state === 'missing') conflict = true
      const edits = { ...form.edits }
      for (const [key, value] of Object.entries(edits)) {
        if (value === snapshot[key]) delete edits[key]
        else if (snapshot[key] !== form.snapshot[key]) conflict = true
      }
      return { snapshot, edits, conflict: (form.conflict || conflict) && Object.keys(edits).length > 0 }
    }
    function AntigravitySettingsPanel({ active, manager }) {
      const initial = () => ({ snapshot: undefined, edits: {}, conflict: false })
      const [form, setForm] = React.useState(initial)
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const life = React.useMemo(() => ({ mounted: false, read: 0, saving: false }), [manager])
      React.useEffect(() => {
        life.mounted = true
        setForm(initial()); setNotice(''); setBusy('')
        return () => { life.mounted = false; ++life.read }
      }, [life])
      const read = React.useCallback(async () => {
        if (life.saving) return
        const request = ++life.read
        setBusy('read'); setNotice('')
        let snapshot
        try { snapshot = manager ? await manager.read() : { state: 'unavailable' } }
        catch { snapshot = { state: 'unavailable' } }
        if (life.mounted && life.read === request) {
          setForm(previous => mergeAcpSnapshot(previous, snapshot))
          setBusy('')
        }
      }, [manager, life])
      React.useEffect(() => {
        if (active) void read()
        return () => { ++life.read }
      }, [active, read, life])
      const snapshot = form.snapshot
      const available = snapshot?.state === 'available'
      const draft = { ...snapshot, ...form.edits }
      const dirty = Object.keys(form.edits)
      const locked = !available || Boolean(form.issue) || !snapshot.writable || Boolean(busy)
      const needsConsent = draft.enabled && !draft.singleUser
      const path = (draft.executable ?? '').trim()
      const invalidPath = dirty.includes('executable') && path && (path.length > 4096
        || !/^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(path) || /[\u0000-\u001f\u007f]/u.test(path))
      const edit = (key, value) => {
        if (locked || life.saving) return
        setNotice('')
        setForm(previous => {
          const edits = { ...previous.edits, [key]: value }
          if (previous.snapshot[key] === value) delete edits[key]
          return { ...previous, edits, conflict: previous.conflict && Object.keys(edits).length > 0 }
        })
      }
      const save = async () => {
        if (locked || life.saving || !dirty.length || needsConsent || invalidPath || form.conflict) return
        life.saving = true; ++life.read
        setBusy('save'); setNotice('')
        const values = Object.fromEntries(ACP_FIELDS.map(({ key }) => [key, key === 'executable' ? path : draft[key]]))
        try {
          const next = await manager.save(snapshot, values, () => life.mounted)
          if (life.mounted) {
            setForm({ snapshot: next, edits: {}, conflict: false })
            setNotice(msg('ACP 组件设置已保存。'))
          }
        } catch (error) {
          if (!life.mounted) return
          let current
          try { current = error?.snapshot ?? await manager.read() } catch { current = { state: 'unavailable' } }
          if (life.mounted) setForm(previous => mergeAcpSnapshot(previous, current, error?.code === 'conflict'))
          const outcomeShown = ACP_OUTCOMES[error?.code] && (current?.outcome === error.code || current?.state === error.code)
          if (life.mounted && error?.code !== 'conflict' && !outcomeShown) {
            setNotice(ACP_OUTCOMES[error?.code] ?? msg('保存失败。请核对宿主中的组件配置，再刷新重试。'))
          }
        } finally {
          life.saving = false
          if (life.mounted) setBusy('')
        }
      }
      const visible = form.issue ?? snapshot
      const state = busy === 'read' ? msg('正在读取 ACP 组件配置…')
        : !visible ? '' : visible.state !== 'available' ? (visible.state === 'readonly' ? msg('此 Profile 的组件配置为只读。') : visible.state === 'missing'
          ? msg('当前 Profile 中没有 Antigravity ACP 组件。请在插件页检查已安装的 Google One 包。')
          : msg('宿主未提供可用的组件管理接口。请在插件页打开 Antigravity ACP。'))
          : !snapshot.enabled ? msg('组件已关闭') : !snapshot.singleUser ? msg('组件已启用，尚未确认个人独占。') : msg('组件已启用，已确认个人独占。')
      return h(React.Fragment, null,
        h('section', { 'aria-label': 'Antigravity ACP' },
          h(SectionHeading, { title: t('子代理委派'), description: t('父 Agent 将完整任务交给本机官方 agy acp，结果返回发起委派的对话。') }),
          h('div', { style: { ...PANEL, display: 'grid', gap: '12px' }, 'aria-busy': Boolean(busy) },
            h('p', { role: 'status', style: { margin: 0 } }, t(state)),
            available && form.issue?.state !== 'readonly' ? h(React.Fragment, null,
              snapshot.outcome !== 'readonly' && ACP_OUTCOMES[snapshot.outcome] ? h('small', { className: 'agy-field-hint' }, t(ACP_OUTCOMES[snapshot.outcome])) : null,
              snapshot.writable ? null : h('small', { className: 'agy-field-hint' }, t('此 Profile 的组件配置为只读。')),
              h(SettingsFields, { fields: ACP_FIELDS, draft, dirtyKeys: dirty, conflicts: [], disabled: locked, editField: edit }),
              snapshot.enabled && dirty.length ? h('small', { className: 'agy-field-hint' }, t('保存更改或停用组件会中断正在执行的 Antigravity 子任务。')) : null,
              needsConsent ? h('small', { className: 'agy-field-hint' }, t('启用委派前需确认由一人独占。多人或公共部署请关闭组件。')) : null,
              invalidPath ? h('p', { role: 'alert' }, t('请填写官方 agy 的绝对路径，或留空使用自动查找。')) : null) : null,
            form.conflict && !form.issue ? h('div', { role: 'alert' }, h('p', null, t('组件配置已在其他位置更改。请核对后选择保留草稿或采用宿主配置。')),
              h('ul', null, ...ACP_FIELDS.filter(field => dirty.includes(field.key)).map(field =>
                h('li', { key: field.key, style: { overflowWrap: 'anywhere' } }, t('宿主当前值：{field} · {value}', {
                  field: t(field.label), value: field.checkbox ? t(snapshot[field.key] ? '已开启' : '已关闭') : snapshot[field.key] || t('自动查找'),
                })))),
              h('button', { type: 'button', style: ACTION, disabled: locked, onClick: () => setForm(previous => ({ ...previous, conflict: false })) }, t('保留 ACP 草稿'))) : null,
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
              available && snapshot.writable ? h('button', { type: 'button', style: PRIMARY, disabled: Boolean(locked || !dirty.length || needsConsent || invalidPath || form.conflict), onClick: save }, t(busy === 'save' ? '保存中…' : '保存 ACP 设置')) : null,
              dirty.length ? h('button', { type: 'button', style: ACTION, disabled: locked, onClick: () => { setForm(previous => ({ ...previous, edits: {}, conflict: false })); setNotice('') } }, t('采用宿主配置')) : null,
              h('button', { type: 'button', style: ACTION, disabled: Boolean(busy), onClick: read }, t('刷新组件状态')),
              dirty.length ? h('small', { role: 'status' }, t('{count} 项未保存', { count: dirty.length })) : null),
            notice ? h('p', { role: 'status', style: { margin: 0 } }, t(notice)) : null)),
        h('section', { 'aria-label': t('使用子代理') }, h(SectionHeading, { title: t('使用子代理') }),
          h('ul', { className: 'agy-field-hint', style: { margin: 0, paddingInlineStart: '20px' } },
            h('li', null, t('启用独立工具后，可在父对话调用 subagent_antigravity。使用 OAR 时，先将工具运行时别名 antigravity 映射到 google-one-antigravity。')),
            h('li', null, t('若 CLI 提示未认证，请用运行 DSH 的系统用户在终端打开 agy 登录，再重新委派。')),
            h('li', null, t('需要订阅额度时，在对话中请求 antigravity_usage。每次查询均需你批准。')))))
    }

    function GoogleOneSettingsCard(props) {
      React.useSyncExternalStore(subscribeLocale, resolveLocale, resolveLocale)
      const remote = props.remote
      const alive = React.useRef(true)
      React.useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])
      const [view, setView] = React.useState(undefined)
      const [registered, setRegistered] = React.useState(undefined)
      const [draft, setDraft] = React.useState({})
      const [status, setStatus] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [writable, setWritable] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [dirtyKeys, setDirtyKeys] = React.useState([])
      const [conflicts, setConflicts] = React.useState([])
      // 设置分页。非活动页只隐藏、不卸载：草稿、保存与控件覆盖测试都依赖字段始终挂载。
      const [settingsPage, setSettingsPage] = React.useState('aistudio')
      const settingsVersion = React.useRef(0)
      const savingRef = React.useRef(false)
      const refreshAfterSave = React.useRef(false)
      const baseline = React.useRef({})
      const dirty = React.useRef(new Set())
      const draftRef = React.useRef(draft)
      draftRef.current = draft
      // ---- AI Studio Tab：独立目录 / 手动 key 写入 / 掩码状态 ----
      const [aistudioCatalog, setAistudioCatalog] = React.useState(undefined)
      const [aistudioModelBusy, setAistudioModelBusy] = React.useState(false)
      const [aistudioModelMessage, setAistudioModelMessage] = React.useState('')
      const [aistudioKey, setAistudioKeyStatus] = React.useState(undefined)
      const [keyRevision, setKeyRevision] = React.useState(0)
      const [writingKey, setWritingKey] = React.useState(false)
      const savedAistudioRef = baseline.current.aistudioCredentialRef?.trim() || 'AISTUDIO_API_KEY'
      const refDirty = dirtyKeys.includes('aistudioCredentialRef')
      const networkDirty = dirtyKeys.includes('proxyUrl') || dirtyKeys.includes('proxyBypass')
      const studioScopeDirty = refDirty || networkDirty
      const vertexScopeDirty = VERTEX_CONNECTION_FIELDS.some(key => dirtyKeys.includes(key))
      const settingsReady = Boolean(view) && !saving
      const studioIdentity = JSON.stringify([savedAistudioRef, baseline.current.proxyUrl, baseline.current.proxyBypass, studioScopeDirty])
      const aistudioScope = React.useRef()
      if (aistudioScope.current?.identity !== studioIdentity || aistudioScope.current.control !== props.aistudioControl) {
        aistudioScope.current = { identity: studioIdentity, control: props.aistudioControl, models: 0, key: 0 }
      }
      const scope = aistudioScope.current
      const aistudioModels = aistudioCatalog?.scope === scope ? aistudioCatalog.models : []
      const aistudioKeyStatus = aistudioKey?.scope === scope ? aistudioKey.value : undefined
      const pullAistudioModels = React.useCallback(async (force = false) => {
        if (aistudioScope.current !== scope) return
        if (!scope.control) { setAistudioModelMessage(msg('AI Studio 控制服务不可用：请确认 Host 与 Client 版本一致。')); return }
        const request = ++scope.models
        const current = () => alive.current && aistudioScope.current === scope && scope.models === request
        setAistudioModelBusy(true)
        if (force) setAistudioModelMessage(msg('正在拉取 AI Studio 模型目录…'))
        try {
          const value = unwrap(await withReadDeadline(() => scope.control('models', force ? { force: true } : undefined), 65_000))
          if (!current()) return
          if (value.status === 'ok') setAistudioCatalog({ scope, models: value.models ?? [] })
          setAistudioModelMessage(value.status === 'error' ? value.message ?? msg('AI Studio 目录读取失败。') : '')
        } catch (error) {
          if (current()) setAistudioModelMessage(error instanceof Error ? error.message : String(error))
        } finally { if (current()) setAistudioModelBusy(false) }
      }, [scope])
      const pullAistudioKeyStatus = React.useCallback(async () => {
        if (aistudioScope.current !== scope || !scope.control) return
        const request = ++scope.key
        try {
          const value = unwrap(await withReadDeadline(() => scope.control('keyStatus'), 15_000))
          if (alive.current && aistudioScope.current === scope && scope.key === request) {
            setAistudioKeyStatus({ scope, value })
            return value
          }
        } catch {
          if (alive.current && aistudioScope.current === scope && scope.key === request) {
            setAistudioKeyStatus({ scope, value: { status: 'error', message: msg('无法读取凭据状态。') } })
          }
        }
      }, [scope])
      // 手动 key 只写不回显：经 Host credentials.set 写入凭据存储，成功后刷新掩码状态与目录。
      const saveAistudioKey = React.useCallback(async (value) => {
        if (!props.aistudioControl) throw new Error(msg('AI Studio 控制服务不可用：请确认 Host 与 Client 版本一致。'))
        if (aistudioScope.current !== scope || dirty.current.has('aistudioCredentialRef')) return
        setWritingKey(true)
        try {
          let result
          try { result = unwrap(await props.aistudioControl('setKey', { value })) }
          catch { throw new Error(msg('API key 保存失败。')) }
          if (result.status === 'error') {
            const known = [msg('凭据服务未就绪，无法保存 API key。'), msg('凭据引用名无效，无法保存 API key。'), msg('AI Studio 凭据设置已变更')]
            throw new Error(known.includes(result.message) ? result.message : msg('API key 保存失败。'))
          }
          if (!alive.current || aistudioScope.current !== scope) return
          ++scope.models
          ++scope.key
          setKeyRevision(revision => revision + 1)
          setAistudioCatalog(undefined)
          setAistudioKeyStatus(undefined)
          if (!studioScopeDirty) void pullAistudioModels(true)
          await pullAistudioKeyStatus()
        } finally { if (alive.current) setWritingKey(false) }
      }, [props.aistudioControl, scope, studioScopeDirty, pullAistudioKeyStatus, pullAistudioModels])
      React.useEffect(() => {
        setAistudioModelMessage('')
        setAistudioModelBusy(false)
      }, [scope])
      React.useEffect(() => {
        if (!settingsReady || settingsPage !== 'aistudio' || refDirty) return
        let active = true
        void pullAistudioKeyStatus().then(key => {
          if (active && !studioScopeDirty && key?.status === 'ok' && key.configured) void pullAistudioModels(false)
        })
        return () => { active = false }
      }, [settingsReady, settingsPage, refDirty, studioScopeDirty, pullAistudioModels, pullAistudioKeyStatus])
      React.useEffect(() => {
        let current = true
        setRegistered(undefined)
        Promise.resolve().then(() => remote?.llm?.listProviders?.()).then(unwrap).then((providers) => {
          if (current && alive.current) setRegistered(Array.isArray(providers) ? providers.map(row => row?.id) : null)
        }).catch(() => { if (current && alive.current) setRegistered(null) })
        return () => { current = false }
      }, [remote, view?.revision, settingsPage])

      const editField = React.useCallback((key, value) => {
        if (savingRef.current) return
        const next = { ...draftRef.current, [key]: value }
        draftRef.current = next
        if (value === baseline.current[key]) dirty.current.delete(key)
        else dirty.current.add(key)
        setDirtyKeys([...dirty.current])
        setConflicts((previous) => previous.filter((field) => field !== key))
        setDraft(next)
      }, [])

      const mergeVertexModels = (scope, ids) => {
        if (!alive.current || savingRef.current || vertexScope(baseline.current) !== scope
          || VERTEX_CONNECTION_FIELDS.some(key => dirty.current.has(key))) return undefined
        const existing = vertexModelLines(draftRef.current.vertexModels)
        const merged = [...new Set([...existing, ...ids])]
        const added = merged.length - existing.length
        if (added) editField('vertexModels', merged.join('\n'))
        return added
      }

      /**
       * 单条模型设置：合并成整份 modelOverrides 再交给通用编辑路径，
       * 这样草稿、冲突与只提交改动项的行为和其它字段完全一致。
       */
      const editOverride = React.useCallback((id, patch) => {
        if (savingRef.current) return
        const current = overrideFor(draftRef.current[OVERRIDES_KEY], id)
        const merged = canonicalOverride(id, { ...current, ...patch })
        if (current.enabled === true && patch.enabled !== false) merged.enabled = true
        // 其它记录保持原样（含仅默认值的记录），只规范化被编辑的这一条。
        const overrides = { ...rawOverrides(draftRef.current[OVERRIDES_KEY]) }
        const base = rawOverrides(baseline.current[OVERRIDES_KEY])
        const touched = (dirty.current.touchedIds ??= new Set())
        if (sameOverrides({ [id]: merged }, { [id]: base[id] })) {
          // 改回基线值：不算触及，草稿恢复该行的原始值（含仅默认值的记录）。
          if (id in base) overrides[id] = base[id]
          else delete overrides[id]
          touched.delete(id)
        } else if (Object.keys(merged).length === 0) {
          // 显式清空 = 删除该键：基线里有才构成删除意图。
          delete overrides[id]
          if (id in base) touched.add(id)
          else touched.delete(id)
        } else {
          overrides[id] = merged
          touched.add(id)
        }
        // 保存值由 mergeOverrides 从基线合成；这里同步草稿以驱动列表与脏值。
        const cleanup = dirty.current.retiredDiscarded !== true
        const value = mergeOverrides(base, overrides, touched, cleanup)
        dirty.current.retiredAuto = touched.size === 0
        const next = { ...draftRef.current, [OVERRIDES_KEY]: value }
        draftRef.current = next
        // 脏值 = 有净改动的键，或有「基线里有、草稿里没有」的键（显式清空与退役清理）；
        // 对照未清理的原始基线，清理掉的退役键才算待删。
        if (overridesChanged(value, base, touched)) dirty.current.add(OVERRIDES_KEY)
        else dirty.current.delete(OVERRIDES_KEY)
        setDirtyKeys([...dirty.current])
        setConflicts((previous) => previous.filter((field) => field !== OVERRIDES_KEY))
        setDraft(next)
      }, [])

      const reload = React.useCallback(async (preserveStatus = false) => {
        const version = ++settingsVersion.current
        // 同步段整体兜底：remote.<ns> 是代理属性，缺 inject 时连「读属性」都会抛；
        // 这里降级为卡片内可读错误，绝不让异常穿出组件击穿 settings.section。
        try {
          if (!remote?.settings?.describe) {
            setStatus({ kind: 'error', text: msg('宿主未提供 settings.describe，无法在此编辑配置') })
            setLoading(false)
            return
          }
          setLoading(true)
           const settings = unwrap(await withTimeout(remote.settings.describe(), 12_000, msg('读取设置超时，请点击刷新重试。')))
          if (!alive.current || version !== settingsVersion.current) return
          const namespaces = Array.isArray(settings?.namespaces) ? settings.namespaces : []
          // 只按精确 namespace 匹配：按字段回退会命中别人的配置，而保存用的
          // revision 也必须来自同一份文档（同 profile 的 dsh-proxy 即如此）。
          const found = namespaces.find((item) => item?.ns === ENTRY_ID)
          const current = found?.value && typeof found.value === 'object' ? found.value : {}
          const server = Object.fromEntries(FIELDS.map((field) => [field.key, field.checkbox
            ? (field.defaultChecked ? current[field.key] !== false : current[field.key] === true)
            : field.lines ? (Array.isArray(current[field.key]) ? current[field.key].join('\n') : current[field.key] ?? '')
              : current[field.key] ?? field.defaultValue ?? '']))
          if (!current.vertexAuthMode) server.vertexAuthMode = current.vertexServiceAccountKey?.trim() ? 'service-account' : 'auto'
          // The bypass list is not editable here, but external changes affect the connection.
          server.proxyBypass = current.proxyBypass ?? ''
          // 整份 map 作为一个字段参与脏值比较；规范化后再比，避免键序或
          // 「显式写回默认值」被误判为未保存修改。基线保留服务端原始值（含已退役
          // 家族的键），保存时以它为底，只删已退役键、保留其余键。
          const latest = rawOverrides(current[OVERRIDES_KEY])
          // 清理是否生效：设置可写、服务端确有已退役键，且用户没有撤销过。撤销后已退役键
          // 只是不出现在列表里，草稿与保存都原样保留，直到服务端不再含这些键。
          const cleanup = settings?.writable === true && retiredOverrideKeys(latest).length > 0 && dirty.current.retiredDiscarded !== true
          const withoutRetired = cleanup ? { ...latest } : latest
          if (cleanup) for (const id of retiredOverrideKeys(withoutRetired)) delete withoutRetired[id]
          const changed = []
          const next = { ...server, [OVERRIDES_KEY]: withoutRetired }
          for (const key of dirty.current) {
            // 外部更新后未触及的键跟随服务端最新值，用户触及过的键保留草稿。
            const draftValue = key === OVERRIDES_KEY
              ? mergeOverrides(latest, draftRef.current[key], dirty.current.touchedIds, cleanup)
              : draftRef.current[key]
            const same = key === OVERRIDES_KEY
              ? !overridesChanged(draftValue, withoutRetired, dirty.current.touchedIds)
              : draftValue === server[key]
            if (same) dirty.current.delete(key)
            else {
              next[key] = draftValue
              // 冲突判定看服务端相对旧基线是否变过。
              const beforeSame = key === OVERRIDES_KEY
                ? sameOverrides(baseline.current[key], withoutRetired)
                : baseline.current[key] === server[key]
              if (!beforeSame) changed.push(key)
            }
          }
          baseline.current = { ...server, [OVERRIDES_KEY]: latest }
          // 触及过的键在草稿与服务端「存在性一致且值一致」时不再算触及：远端键已删除
          // （两边都没有）即删除意图完成；草稿里没有而服务端有的是待删除，保留。
          for (const id of dirty.current.touchedIds ?? []) {
            const inDraft = Object.hasOwn(next[OVERRIDES_KEY], id)
            const inBase = Object.hasOwn(withoutRetired, id)
            if (inDraft === inBase && (!inDraft || sameOverrides({ [id]: next[OVERRIDES_KEY][id] }, { [id]: withoutRetired[id] }))) dirty.current.touchedIds.delete(id)
          }
          // 清理把 modelOverrides 标为未保存项：用户点保存才真正删除。清理是自动排入的，
          // 用户没有编辑时，设置转只读或用户撤销后要把它从脏值里撤掉。
          if (cleanup) {
            dirty.current.add(OVERRIDES_KEY)
            dirty.current.retiredAuto = dirty.current.touchedIds === undefined || dirty.current.touchedIds.size === 0
          } else {
            if (dirty.current.retiredAuto === true) dirty.current.delete(OVERRIDES_KEY)
            dirty.current.retiredAuto = false
            if (retiredOverrideKeys(latest).length === 0) dirty.current.retiredDiscarded = false
          }
          draftRef.current = next
          setView(found ?? null)
          setDraft(next)
          setDirtyKeys([...dirty.current])
          setConflicts((previous) => [...new Set([...previous.filter((key) => dirty.current.has(key)), ...changed])])
          setWritable(settings?.writable === true)
          if (!found) setStatus({ kind: 'error', text: msg('宿主尚未提供 Google One 的可编辑设置。请确认 Host 与 Client 插件版本一致，并重新加载插件后刷新配置。') })
          else if (!preserveStatus) setStatus(null)
        } catch (cause) {
          if (alive.current && version === settingsVersion.current) setStatus({ kind: 'error', text: cause instanceof Error ? cause.message : String(cause) })
        } finally {
          if (alive.current && version === settingsVersion.current) setLoading(false)
        }
      }, [remote])

      const save = React.useCallback(async () => {
        if (!view || !writable || loading || savingRef.current || dirty.current.size === 0) return
        const invalid = FIELDS.find((field) => field.numeric && dirty.current.has(field.key)
          && (!Number.isSafeInteger(draftRef.current[field.key]) || draftRef.current[field.key] < (field.min ?? 0) || (field.max !== undefined && draftRef.current[field.key] > field.max)))
        if (invalid) {
          setStatus({ kind: 'error', text: invalid.max === undefined
            ? msg('{label}必须是不小于 {min} 的整数。')
            : msg('{label}必须是 {min}–{max} 的整数。'), params: { label: invalid.label, min: invalid.min ?? 0, max: invalid.max } })
          return
        }
        savingRef.current = true
        setSaving(true)
        setStatus({ kind: 'busy', text: msg('保存中…') })
        // 只提交用户改动过的字段，空串也是有效改动；未编辑字段遵循最新服务端值。
        // modelOverrides 是整份对象字段，按同样方式提交。
        const ops = [...FIELDS.map((field) => field.key), OVERRIDES_KEY]
          .filter((key) => dirty.current.has(key))
          .map((key) => {
            const field = FIELDS.find((entry) => entry.key === key)
            const value = key === OVERRIDES_KEY ? mergeOverrides(baseline.current[key], draftRef.current[key], dirty.current.touchedIds, dirty.current.retiredDiscarded !== true)
              : field?.lines ? String(draftRef.current[key] ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : draftRef.current[key]
            return { op: 'set', path: [key], value }
          })
        try {
          unwrap(await remote.settings.mutate(ENTRY_ID, ops, view.revision))
          if (!alive.current) return
          for (const operation of ops) {
            const key = operation.path[0]
            const field = FIELDS.find((entry) => entry.key === key)
            const currentValue = key === OVERRIDES_KEY
              // modelOverrides 的写回值含基线保留的键，以同一函数重算后再比。
              ? mergeOverrides(baseline.current[key], draftRef.current[key], dirty.current.touchedIds, dirty.current.retiredDiscarded !== true)
              : field?.lines ? String(draftRef.current[key] ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : draftRef.current[key]
            if (JSON.stringify(currentValue) === JSON.stringify(operation.value)) dirty.current.delete(key)
          }
          // 已提交的键不再视为用户触及，之后的保存只认新的编辑。
          dirty.current.touchedIds = new Set()
          setDirtyKeys([...dirty.current])
          setConflicts([])
          setStatus({ kind: 'ok', text: msg('已保存；进行中的会话不会被中断。') })
          await reload(true)
        } catch (cause) {
          if (!alive.current) return
          setStatus({ kind: 'error', text: cause instanceof Error ? cause.message : String(cause) })
          // 修订号冲突时同步新基线，仍保留本地草稿，供用户检查后再次保存。
          await reload(true)
        } finally {
          savingRef.current = false
          if (alive.current) {
            setSaving(false)
            if (refreshAfterSave.current) { refreshAfterSave.current = false; void reload(true) }
          }
        }
      }, [loading, writable, remote, reload, view])

      React.useEffect(() => {
        reload()
        const off = remote?.$on?.('settings/document-updated', (ns) => {
          if (!ns || ns === ENTRY_ID) {
            if (savingRef.current) refreshAfterSave.current = true
            else void reload()
          }
        })
        return () => {
          ++settingsVersion.current
          if (typeof off === 'function') off()
        }
      }, [reload, remote])

      const aistudioRows = aistudioModelRows(aistudioModels, draft[OVERRIDES_KEY])
      const editingDisabled = loading || saving || !view || !writable
      const savedVertexScope = vertexScope(baseline.current)
      const savedVertexModelLines = baseline.current.vertexModels
      const savedVertexModels = React.useMemo(() => {
        const ids = vertexModelLines(savedVertexModelLines)
        return ids.length > 0 ? ids : undefined
      }, [savedVertexModelLines])
      const vertexConnectionKey = JSON.stringify(VERTEX_CONNECTION_FIELDS.map(key => baseline.current[key]))
      const vertexUsageKey = JSON.stringify([vertexConnectionKey, savedVertexModels, baseline.current.vertexEnabled])
      const discardDraft = () => {
        if (savingRef.current) return
        dirty.current.clear()
        dirty.current.touchedIds = new Set()
        // 撤销同时放弃已退役键的清理：草稿回到基线原始值（已退役键仍在，只是不列入
        // 列表），之后的编辑与保存都不删除它们，直到服务端不再含这些键。
        dirty.current.retiredDiscarded = retiredOverrideKeys(baseline.current[OVERRIDES_KEY]).length > 0
        draftRef.current = { ...baseline.current }
        setDraft(draftRef.current)
        setDirtyKeys([])
        setConflicts([])
        setStatus({ kind: 'ok', text: msg('已撤销未保存修改。') })
      }

      const fieldsFor = (group) => FIELDS.filter((field) => field.group === group && !field.hidden)
      const fieldProps = { draft, dirtyKeys, conflicts, disabled: editingDisabled, editField }
       const tabsId = React.useId()
       const pages = [['aistudio', t('AI Studio')], ['vertex', 'Vertex AI'], ['antigravity', 'Antigravity ACP']]
       const tabId = (id) => `agy-settings-tab-${tabsId}-${id}`
       const panelId = (id) => `agy-settings-page-${tabsId}-${id}`
       const pageProps = (id) => ({ id: panelId(id), role: 'tabpanel', 'aria-labelledby': tabId(id),
         hidden: settingsPage !== id, style: { display: settingsPage === id ? 'flex' : 'none', flexDirection: 'column', gap: '14px', minWidth: 0 } })
       const pageButton = ([id, label], index) => h('button', {
         key: id, id: tabId(id), type: 'button', role: 'tab', 'aria-selected': settingsPage === id, 'aria-controls': panelId(id),
         className: 'agy-tab', tabIndex: settingsPage === id ? 0 : -1,
         onClick: () => setSettingsPage(id),
         onKeyDown: (event) => {
           const next = event.key === 'Home' ? 0 : event.key === 'End' ? pages.length - 1
             : event.key === 'ArrowRight' ? (index + 1) % pages.length
               : event.key === 'ArrowLeft' ? (index + pages.length - 1) % pages.length : undefined
           if (next === undefined || event.altKey || event.metaKey || event.ctrlKey) return
           event.preventDefault()
           setSettingsPage(pages[next][0])
           event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')[next]?.focus()
         },
       }, label)
      const readonly = !loading && view && !writable
      const saveVisible = dirtyKeys.length > 0 || loading || readonly || conflicts.length > 0 || Boolean(status)
      const routeId = settingsPage === 'vertex' ? 'vertex-ai' : 'aistudio'
      const enabledField = settingsPage === 'vertex' ? 'vertexEnabled' : 'aistudioEnabled'
      const routeRegistered = registered?.includes(routeId) === true
      const routeStatus = dirtyKeys.includes(enabledField) ? (draft[enabledField] ? msg('待保存启用') : msg('待保存关闭'))
        : !settingsReady ? msg('路由状态未知') : !draft[enabledField] ? msg('已关闭')
        : registered == null ? msg('路由状态未知') : routeRegistered ? msg('已注册') : msg('路由未注册')
      const modeColor = routeStatus === '已注册' ? '#22c55e' : routeStatus === '路由未注册' ? '#ef4444' : '#8993a0'

      return h('div', { className: 'antigravity-settings-card', style: { padding: '6px 2px 24px', display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '760px', margin: '0 auto', boxSizing: 'border-box', lineHeight: 1.5 } },
        h('header', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 700, lineHeight: 1.2, letterSpacing: '-.02em' } }, 'Google One'),
            settingsPage === 'antigravity' ? null : h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '12px', opacity: .68 } },
              h(StatusDot, { color: modeColor }),
              h('span', { role: 'status' }, pages.find(([id]) => id === settingsPage)[1] + ' · ' + t(routeStatus))))),
        h('div', { role: 'region', 'aria-label': t('设置保存操作'), style: { position: 'sticky', top: 0, zIndex: 20, flexShrink: 0, margin: '-6px -6px 0', padding: '6px 0', display: saveVisible && settingsPage !== 'antigravity' ? 'grid' : 'none', gap: '6px', background: 'var(--dsh-surface, Canvas)' } },
          h('div', { style: { display: 'grid', gap: '6px', padding: '10px 14px', borderRadius: '12px', backdropFilter: 'blur(12px)', border: dirtyKeys.length ? '1px solid rgba(59,130,246,.35)' : '1px solid var(--agy-line)', background: dirtyKeys.length ? 'rgba(59,130,246,.12)' : 'color-mix(in srgb, currentColor 6%, transparent)' } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
            h('button', { type: 'button', onClick: save, disabled: editingDisabled || dirtyKeys.length === 0, style: { ...PRIMARY, minHeight: '30px', padding: '4px 12px' } }, t(saving ? '保存中…' : '保存')),
            dirtyKeys.length ? h('button', { type: 'button', disabled: loading || saving, onClick: discardDraft, style: { ...ACTION, minHeight: '30px', padding: '4px 10px' } }, t('撤销')) : null,
            h('span', { role: 'status', 'aria-live': 'polite', style: { fontSize: '12px', opacity: .72 } }, dirtyKeys.length ? t('{count} 项未保存', { count: dirtyKeys.length }) : loading ? t('正在读取…') : readonly ? t('只读设置') : ''),
            h('button', { type: 'button', title: t('重新读取配置并保留草稿'), disabled: loading || saving, onClick: () => reload(), style: { ...ACTION, minHeight: '30px', padding: '4px 9px', borderColor: 'transparent', background: 'transparent', opacity: .72, marginLeft: 'auto' } }, t(loading ? '刷新中…' : '刷新'))),
          conflicts.length ? h('p', { role: 'alert', style: { margin: 0, fontSize: '12px', lineHeight: 1.5, color: 'var(--agy-warn-text, #ca8a04)' } }, t('以下内容已在其他位置更新，已保留你的输入：') + conflicts.map((key) => t(key === OVERRIDES_KEY ? OVERRIDES_LABEL : FIELDS.find((field) => field.key === key)?.label ?? key)).join(t('、'))) : null,
          h(StatusNotice, { status }))),

         h('div', { role: 'tablist', 'aria-label': t('设置分页'), className: 'agy-tabs' }, ...pages.map(pageButton)),

         h('div', pageProps('aistudio'),
          h('section', { 'aria-label': t('AI Studio') },
            h(SectionHeading, { title: t('AI Studio') }),
            h('div', { style: PANEL },
              h(SettingsFields, { ...fieldProps, fields: fieldsFor('aistudio') }),
              h('p', { className: 'agy-field-hint' }, t('AI Studio key 走你自己的 GCP 计费，与 agy 订阅额度无关。')))),
          h('section', { 'aria-label': t('API key') },
            h(SectionHeading, { title: t('API key'), description: t('保存 key 会立即写入宿主凭据存储。已有凭据可直接读取模型目录。'),
              action: h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener noreferrer', style: ACTION }, t('管理 API key')) }),
            h('div', { style: PANEL }, h(AistudioKeyInput, { key: savedAistudioRef,
              status: props.aistudioControl ? aistudioKeyStatus : { status: 'error', message: msg('AI Studio 控制服务不可用：请确认 Host 与 Client 版本一致。') },
              refDirty, disabled: editingDisabled || !props.aistudioControl, onSave: saveAistudioKey, onRefresh: props.aistudioControl && pullAistudioKeyStatus }))),
          h('section', { 'aria-label': t('AI Studio 模型') },
            h(SectionHeading, { title: t('AI Studio 模型'), description: t('读取目录后，勾选要在模型选择器中显示的模型，再保存设置。'),
              action: h('button', { type: 'button', 'aria-label': t('刷新 AI Studio 模型目录'), 'aria-busy': aistudioModelBusy || undefined, style: ACTION, disabled: !settingsReady || aistudioModelBusy || writingKey || studioScopeDirty || !props.aistudioControl || (aistudioKeyStatus?.status === 'ok' && !aistudioKeyStatus.configured), onClick: () => pullAistudioModels(true) }, t(aistudioModelBusy ? '正在刷新…' : '读取目录')) }),
            studioScopeDirty ? h('p', { role: 'status' }, t('请先保存连接设置，再拉取模型。'))
              : aistudioModelMessage ? h('p', { role: 'status', className: 'agy-field-hint' }, t(aistudioModelMessage),
                aistudioCatalog?.scope === scope ? ' ' + t('仍显示上次读取的目录。') : null)
              : aistudioCatalog?.scope === scope ? h('p', { role: 'status', className: 'agy-field-hint' }, t('已从当前凭据读取 {count} 个模型。', { count: aistudioModels.length })) : null,
            h(ModelOverrideList, { rows: aistudioRows, overrides: draft[OVERRIDES_KEY], disabled: editingDisabled, onEdit: editOverride, showEffort: false,
              emptyHint: aistudioCatalog?.scope === scope ? msg('当前目录没有可显示的聊天模型。') : msg('配置凭据后可读取模型目录。'), hiddenWarning: '全部隐藏后，AI Studio 将从模型选择器消失。' })),
          h(UsageDisclosure, { active: settingsPage === 'aistudio', scopeDirty: studioScopeDirty, label: t('查看 AI Studio 用量') },
            h(AistudioUsagePanel, { key: studioIdentity + keyRevision, control: props.aistudioControl, credentialChanging: writingKey }))),

         h('div', pageProps('vertex'),
          h('section', { 'aria-label': 'Vertex AI' },
            h(SectionHeading, { title: 'Vertex AI', action: settingsPage === 'vertex' ? h('a', { href: 'https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth', target: '_blank', rel: 'noopener noreferrer', style: ACTION }, t('配置 ADC')) : null }),
              h('div', { style: PANEL }, h(SettingsFields, { ...fieldProps, fields: fieldsFor('vertex').filter(field => field.key !== 'vertexServiceAccountKey' || draft.vertexAuthMode === 'service-account') }),
                h('p', { className: 'agy-field-hint', style: { margin: '8px 0 0' } }, t('项目和区域留空时，优先读取 GOOGLE_CLOUD_*，其次读取 VERTEXAI_*；区域未设置时使用 global。')),
                settingsReady && settingsPage === 'vertex' ? h(VertexAuthStatus, { key: vertexConnectionKey + vertexScopeDirty,
                  readAuth: props.readVertexAuth, scopeDirty: vertexScopeDirty }) : null)),
          h('section', { 'aria-label': t('Vertex AI 模型') },
             h(VertexCatalogAction, { key: `${vertexUsageKey}:${vertexScopeDirty}`, readModels: props.readVertexModels,
               scope: savedVertexScope, scopeDirty: vertexScopeDirty, disabled: editingDisabled, mergeModels: mergeVertexModels }),
            h(ModelOverrideList, { rows: vertexModelRows(draft.vertexModels), overrides: draft[OVERRIDES_KEY], disabled: editingDisabled, onEdit: editOverride, showEffort: false,
              emptyHint: '点击「拉取模型」从 Vertex AI 目录添加模型。', hiddenWarning: '全部隐藏后，Vertex AI 将从模型选择器消失。' })),
          h(UsageDisclosure, { active: settingsPage === 'vertex', scopeDirty: vertexScopeDirty, label: t('查看 Vertex AI 用量与配额') }, h(VertexUsagePanel, {
            key: vertexUsageKey,
            active: settingsPage === 'vertex',
            readUsage: props.readVertexUsage,
            readQuotas: props.readVertexQuotas,
            readPricing: props.readVertexPricing,
            scopeJson: savedVertexScope,
            models: savedVertexModels,
          }))),
        h('div', pageProps('antigravity'), h(AntigravitySettingsPanel, { active: settingsPage === 'antigravity', manager: props.acpSettings })),
        settingsPage === 'antigravity' ? null : h('details', { style: PANEL },
          h('summary', { style: SUMMARY }, t('共享网络设置')),
          h('p', { className: 'agy-field-hint' }, t('AI Studio 与 Vertex AI 共用此代理。保存后，目录与请求使用新设置。')),
          h(SettingsFields, { ...fieldProps, fields: fieldsFor('network') })),
      )}

    const PANEL = { padding: '12px 14px', borderRadius: '12px', border: '1px solid color-mix(in srgb, currentColor 12%, transparent)', background: 'color-mix(in srgb, currentColor 4%, transparent)' }
    const SUMMARY = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', cursor: 'pointer', listStyle: 'none' }
    const ACTION = { padding: '4px 12px', minHeight: '30px', borderRadius: '8px', border: '1px solid color-mix(in srgb, currentColor 20%, transparent)', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: '12.5px', fontWeight: 500, cursor: 'pointer' }
    const PRIMARY = { ...ACTION, background: '#3b82f6', border: '1px solid #3b82f6', color: '#fff', fontWeight: 500 }
    /** 给 promise 加超时：Host 侧异常时界面也要落到可读错误，而不是永远 pending。 */
    function withTimeout(promise, ms, message) {
      let timer
      return Promise.race([
        Promise.resolve(promise),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(message)), ms)
        }),
      ]).finally(() => clearTimeout(timer))
    }

    /** AI Studio 控制读取器：remote.agyAistudio 由 Host 的 AI Studio 行注册（目录 / 手动 key / 掩码状态）。 */
    function makeAistudioControlReader(scope) {
      return async (method, request) => {
        if (!['models', 'setKey', 'keyStatus', 'usage'].includes(method)) throw new Error(msg('不支持的 AI Studio 操作'))
        const deadline = Date.now() + 20_000
        for (;;) {
          const service = scope.get('remote.agyAistudio')
          if (typeof service?.[method] === 'function') {
            // 目录发现可能含冷启动；超时由 Host 管理，客户端不另设更短总期限（与 models 同口径）。
            return method === 'models' ? await service[method](request) : await withTimeout(service[method](request), 60_000, msg('AI Studio 操作超时，请重试'))
          }
          if (Date.now() >= deadline) throw new Error(msg('AI Studio 服务未就绪：请确认已启用本插件的 AI Studio 路由组件（google-one-aistudio）'))
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
      }
    }

    /**
     * 客户端侧的贡献型 remote 声明（AI Studio 与 Vertex AI）。
     *
     * **贡献型 remote 必须在客户端显式挂载一次**（`ctx.remote.$mount(...)`），
     * 之后 `ctx.get('remote.<ns>')` 才查得到服务——同宿主上正常工作的
     * `dsh-subusage` 就是这么写的（`ctx.remote.$mount(subUsageRemote)` 之后再
     * `ctx.get("remote.subUsage")`）。只做 Host 侧注册而不挂载，客户端永远查不到服务。
     *
     * 声明必须与 Host 侧对应 remote 逐字段一致：id / service / namespace /
     * method / 参数与结果的 codec（客户端要按同一 codec 编解码）。
     */
    /** 本客户端包的 Typert remote 包名：所有 descriptor 的 id 前缀。 */
    const CLIENT_PACKAGE = 'dsh-google-one'
    /** AI Studio 贡献型 remote 的服务名（与 Host src/aistudio/remote.ts 一致）。 */
    const AGY_AISTUDIO_SERVICE = 'agyAistudio'

    /** 严格 codec：远端回包按同一 typeSymbol 解析，字段不合法直接抛错。 */
    function strictCodec(typeSymbol, parse) {
      const schema = { parse }
      return { mode: 'strict', typeSymbol, create: () => schema }
    }

    // ---- AI Studio remote 解析器（与 Host src/aistudio/remote.ts 逐字段对齐）----
    function parseAistudioModelsRequest(value) {
      if (value === undefined || value === null) return undefined
      if (typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('AI Studio 目录请求格式无效'))
      if (value.force !== undefined && typeof value.force !== 'boolean') throw new Error(msg('AI Studio 目录请求 force 无效'))
      return value.force === undefined ? {} : { force: value.force }
    }
    function parseAistudioSetKeyRequest(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('AI Studio key 请求格式无效'))
      if (typeof value.value !== 'string' || !value.value.trim()) throw new Error(msg('AI Studio key 不能为空'))
      return { value: value.value.trim() }
    }
    function parseAistudioKeyStatusRequest(value) {
      if (value === undefined || value === null) return undefined
      if (typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('AI Studio key 状态请求格式无效'))
      return undefined
    }
    function parseAistudioModelsResult(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('AI Studio 目录返回格式无效'))
      if (!['ok', 'error'].includes(value.status) || !Array.isArray(value.models)) throw new Error(msg('AI Studio 目录返回格式无效'))
      return value
    }
    function parseAistudioKeyResult(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('AI Studio key 返回格式无效'))
      if (!['ok', 'error'].includes(value.status)) throw new Error(msg('AI Studio key 返回格式无效'))
      if (value.message !== undefined && typeof value.message !== 'string') throw new Error(msg('AI Studio key 返回格式无效'))
      return value
    }
    function parseAistudioKeyStatusResult(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(msg('AI Studio key 状态返回格式无效'))
      if (!['ok', 'error'].includes(value.status) || typeof value.configured !== 'boolean' || typeof value.writable !== 'boolean') throw new Error(msg('AI Studio key 状态返回格式无效'))
      for (const field of ['source', 'masked', 'message']) {
        if (value[field] !== undefined && typeof value[field] !== 'string') throw new Error(msg('AI Studio key 状态返回格式无效'))
      }
      return value
    }

    function parseAistudioUsageResult(value) {
      const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
      const count = x => Number.isSafeInteger(x) && x >= 0
      const counts = x => record(x) && count(x.requests) && count(x.reportedRequests)
        && x.reportedRequests <= x.requests && (x.reportedRequests === 0 ? x.inputTokens === null : count(x.inputTokens))
      const model = x => x === null || (typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/.test(x))
      const invalid = () => new Error(t('AI Studio 用量返回格式无效'))
      if (!record(value)) throw invalid()
      if (value.status === 'unconfigured' || value.status === 'error') return { status: value.status }
      if (value.status !== 'ok' || typeof value.pacificDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.pacificDay)
        || !counts(value.minute) || !counts(value.today) || typeof value.minuteTruncated !== 'boolean'
        || !Array.isArray(value.models) || value.models.length > 130 || !value.models.every(x => record(x) && model(x.model) && counts(x.minute) && counts(x.today))) throw invalid()
      const last = value.last429
      if (last !== undefined && (!record(last) || !model(last.model) || typeof last.at !== 'string' || !Number.isFinite(Date.parse(last.at))
        || (last.source !== 'http' && last.source !== 'sse') || (last.retryAfterMs !== undefined && !count(last.retryAfterMs))
        || (last.quotaFailure !== undefined && last.quotaFailure !== true))) throw invalid()
      return value
    }

    /** AI Studio 设置页控制 remote 声明（service 名 agyAistudio，与 agyQuota 并列合并进同一 $mount）。 */
    const AGY_AISTUDIO_REMOTE = {
      package: CLIENT_PACKAGE,
      descriptors: [
        {
          id: `${CLIENT_PACKAGE}#${AGY_AISTUDIO_SERVICE}/models`,
          service: AGY_AISTUDIO_SERVICE, namespace: AGY_AISTUDIO_SERVICE, method: 'models',
          invocation: { kind: 'direct' },
          parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioModelsRequest`, parseAistudioModelsRequest) }],
          result: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioModelsResult`, parseAistudioModelsResult),
        },
        {
          id: `${CLIENT_PACKAGE}#${AGY_AISTUDIO_SERVICE}/setKey`,
          service: AGY_AISTUDIO_SERVICE, namespace: AGY_AISTUDIO_SERVICE, method: 'setKey',
          invocation: { kind: 'direct' },
          parameters: [{ name: 'request', wire: 'request', source: 'json', codec: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioSetKeyRequest`, parseAistudioSetKeyRequest) }],
          result: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioKeyResult`, parseAistudioKeyResult),
        },
        {
          id: `${CLIENT_PACKAGE}#${AGY_AISTUDIO_SERVICE}/keyStatus`,
          service: AGY_AISTUDIO_SERVICE, namespace: AGY_AISTUDIO_SERVICE, method: 'keyStatus',
          invocation: { kind: 'direct' },
          parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioKeyStatusRequest`, parseAistudioKeyStatusRequest) }],
          result: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioKeyStatusResult`, parseAistudioKeyStatusResult),
        },
        {
          id: `${CLIENT_PACKAGE}#${AGY_AISTUDIO_SERVICE}/usage`,
          service: AGY_AISTUDIO_SERVICE, namespace: AGY_AISTUDIO_SERVICE, method: 'usage',
          invocation: { kind: 'direct' },
          parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioUsageRequest`, parseAistudioKeyStatusRequest) }],
          result: strictCodec(`${CLIENT_PACKAGE}#AgYAistudioUsageResult`, parseAistudioUsageResult),
        },
      ],
    }

    function parseVertexModelsResult(value) {
      if (value?.status === 'ok' && Array.isArray(value.ids) && value.ids.length <= 512 && value.ids.every(id => typeof id === 'string')) return { status: 'ok', ids: value.ids }
      if (value?.status === 'error' && typeof value.message === 'string') return { status: 'error', message: value.message }
      throw new Error(msg('Vertex AI 目录读取失败，请重试。'))
    }

    function parseVertexModelsRequest(value) {
      if (typeof value?.project !== 'string' || typeof value?.location !== 'string' || value.project.length > 128 || value.location.length > 128) {
        throw new TypeError('Invalid AgYVertexModelsRequest')
      }
      return { project: value.project.trim(), location: value.location.trim() }
    }

    const AGY_VERTEX_MODELS = {
      id: `${CLIENT_PACKAGE}#agyVertex/models`,
      service: 'agyVertex', namespace: 'agyVertex', method: 'models',
      invocation: { kind: 'direct' }, parameters: [{ name: 'scope', wire: 'scope', source: 'json', codec: strictCodec(`${CLIENT_PACKAGE}#AgYVertexModelsRequest`, parseVertexModelsRequest) }],
      result: strictCodec(`${CLIENT_PACKAGE}#AgYVertexModelsResult`, parseVertexModelsResult),
    }
    function parseVertexAuthRequest(value) {
      if (!value || typeof value.verify !== 'boolean' || Object.keys(value).length !== 1) throw new TypeError('Invalid AgYVertexAuthRequest')
      return { verify: value.verify }
    }
    function parseVertexAuthResult(value) {
      if (!value || !VERTEX_AUTH_MODES.some(option => option.value === value.mode) || !Object.hasOwn(VERTEX_AUTH_SOURCES, value.source)
        || !['selected', 'verified', 'error'].includes(value.state) || typeof value.project !== 'string' || value.project.length > 128
        || typeof value.location !== 'string' || value.location.length > 128
        || (value.message !== undefined && (typeof value.message !== 'string' || value.message.length > 300))
        || Object.keys(value).some(key => !['mode', 'source', 'project', 'location', 'state', 'message'].includes(key))) throw new TypeError('Invalid AgYVertexAuthResult')
      return { mode: value.mode, source: value.source, project: value.project, location: value.location, state: value.state,
        ...(value.message === undefined ? {} : { message: value.message }) }
    }
    const AGY_VERTEX_AUTH = {
      id: `${CLIENT_PACKAGE}#agyVertex/authStatus`, service: 'agyVertex', namespace: 'agyVertex', method: 'authStatus',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', codec: strictCodec(`${CLIENT_PACKAGE}#AgYVertexAuthRequest`, parseVertexAuthRequest) }],
      result: strictCodec(`${CLIENT_PACKAGE}#AgYVertexAuthResult`, parseVertexAuthResult),
    }

    const ACP_OUTCOMES = {
      readonly: msg('此 Profile 的组件配置为只读。'),
      'restart-required': msg('宿主要求重启。请重启 DSH，再刷新组件状态以确认生效。'),
      overridden: msg('此组件受宿主配置覆盖。请在插件页检查当前生效的配置。'),
      invalid: msg('宿主拒绝了组件设置。请核对单用户确认与官方 CLI 路径。'),
    }
    function parseAcpConfig(value) {
      if (!value || typeof value.executable !== 'string' || typeof value.singleUser !== 'boolean'
        || typeof value.standaloneTool !== 'boolean' || Object.keys(value).length !== 3) throw new TypeError('Invalid Antigravity component config')
      return { executable: value.executable, singleUser: value.singleUser, standaloneTool: value.standaloneTool }
    }
    function parseAcpRequest(value, key) {
      if (!value || typeof value.revision !== 'string' || !/^[0-9a-f]{64}$/.test(value.revision) || Object.keys(value).length !== 2) throw new TypeError('Invalid Antigravity component revision')
      if (key === 'config') return { revision: value.revision, config: parseAcpConfig(value.config) }
      if (typeof value.enabled !== 'boolean') throw new TypeError('Invalid Antigravity component switch')
      return { revision: value.revision, enabled: value.enabled }
    }
    function parseAcpResult(value) {
      if (!value || !['ok','missing','unavailable','readonly','conflict','invalid','error','restart-required','overridden'].includes(value.status)
        || typeof value.writable !== 'boolean' || (value.enabled !== undefined && typeof value.enabled !== 'boolean')
        || (value.revision !== undefined && (typeof value.revision !== 'string' || !/^[0-9a-f]{64}$/.test(value.revision)))) throw new TypeError('Invalid Antigravity component result')
      return { status: value.status, writable: value.writable, ...(value.revision === undefined ? {} : { revision: value.revision }),
        ...(value.enabled === undefined ? {} : { enabled: value.enabled }), ...(value.config === undefined ? {} : { config: parseAcpConfig(value.config) }) }
    }
    const ACP_DESCRIPTORS = [
      ['read'], ['save', 'AntigravitySaveRequest', 'config'], ['setEnabled', 'AntigravityEnableRequest', 'enabled'],
    ].map(([method, symbol, key]) => ({
      id: `${CLIENT_PACKAGE}#agyAntigravity/${method}`, service: 'agyAntigravity', namespace: 'agyAntigravity', method,
      invocation: { kind: 'direct' },
      parameters: symbol ? [{ name: 'request', wire: 'request', source: 'json', codec: strictCodec(`${CLIENT_PACKAGE}#${symbol}`, value => parseAcpRequest(value, key)) }] : [],
      result: strictCodec(`${CLIENT_PACKAGE}#AntigravityComponentResult`, parseAcpResult),
    }))
    function acpSnapshot(result) {
      if (!result.config || typeof result.enabled !== 'boolean' || !result.revision) {
        return { state: ['missing','readonly'].includes(result.status) ? result.status : 'unavailable' }
      }
      return { state: 'available', revision: result.revision, writable: result.writable, enabled: result.enabled, ...result.config, outcome: result.status }
    }
    function makeAcpSettings(ctx) {
      const call = async (method, request) => {
        const service = ctx.get('remote.agyAntigravity')
        if (typeof service?.[method] !== 'function') return { status: 'unavailable', writable: false }
        const reply = method === 'read' ? await withReadDeadline(() => service.read(), 15_000) : await service[method](request)
        return parseAcpResult(unwrap(reply))
      }
      return {
        read: async () => acpSnapshot(await call('read')),
        async save(baseline, draft, active = () => true) {
          let current = baseline
          const write = async (method, values) => {
            if (!active()) throw new Error('Antigravity settings view was disposed')
            const result = await call(method, { revision: current.revision, ...values })
            const next = acpSnapshot(result)
            if (result.status !== 'ok' || next.state !== 'available') {
              const error = new Error('Antigravity component write did not complete')
              error.code = result.status
              if (next.state === 'available' || ['readonly','missing'].includes(next.state)) error.snapshot = next
              throw error
            }
            current = next
          }
          // Disable before editing a live component. Enable only after consent and settings were saved.
          if (current.enabled && !draft.enabled) await write('setEnabled', { enabled: false })
          const config = {}
          for (const key of ['executable', 'singleUser', 'standaloneTool']) {
            if (draft[key] !== baseline[key] && current[key] !== baseline[key] && current[key] !== draft[key]) {
              throw Object.assign(new Error('Antigravity component settings changed'), { code: 'conflict', snapshot: current })
            }
            config[key] = draft[key] === baseline[key] ? current[key] : draft[key]
          }
          if (Object.keys(config).some(key => config[key] !== current[key])) await write('save', { config })
          if (!current.enabled && draft.enabled) await write('setEnabled', { enabled: true })
          return current
        },
      }
    }

    function parseVertexEmptyRequest(value) {
      if (value === undefined || value === null) return {}
      if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid request')
      return {}
    }

    function parseVertexQuotaRequest(value) {
      if (value === undefined || value === null) return undefined
      if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid AgYVertexQuotaRequest')
      const scope = parseVertexModelsRequest(value.scope)
      let models
      if (value.models !== undefined) {
        if (!Array.isArray(value.models) || value.models.length > 256 || !value.models.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128)) throw new TypeError('Invalid AgYVertexQuotaRequest.models')
        models = value.models
      }
      return { scope, ...(models === undefined ? {} : { models }) }
    }

    function parseVertexPricingRequest(value) {
      if (value === undefined || value === null) return {}
      if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid AgYVertexPricingRequest')
      if (value.refresh !== undefined && typeof value.refresh !== 'boolean') throw new TypeError('Invalid AgYVertexPricingRequest.refresh')
      return { ...(value.refresh === undefined ? {} : { refresh: value.refresh }) }
    }

    function parseVertexUsageResult(value) {
      if (value?.status === 'error') return { status: 'error' }
      if (value?.status !== 'ok' || !Array.isArray(value.models)) throw new Error(msg('Vertex AI 用量返回格式无效'))
      return value
    }

    function parseVertexQuotaResult(value) {
      if (value?.status === 'error') return { status: 'error', message: value.message }
      if (value?.status !== 'ok' || !Array.isArray(value.metrics) || !Array.isArray(value.usage)) throw new Error(msg('Vertex AI 配额返回格式无效'))
      return value
    }

    function parseVertexPricingResult(value) {
      if (value?.status === 'error') return { status: 'error', message: value.message }
      if (value?.status !== 'ok' || typeof value.models !== 'object' || value.models === null || Array.isArray(value.models)) throw new Error(msg('Vertex AI 价格返回格式无效'))
      return value
    }

    const AGY_VERTEX_USAGE = {
      id: `${CLIENT_PACKAGE}#agyVertex/usage`,
      service: 'agyVertex', namespace: 'agyVertex', method: 'usage',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: strictCodec(`${CLIENT_PACKAGE}#AgYVertexUsageRequest`, parseVertexEmptyRequest) }],
      result: strictCodec(`${CLIENT_PACKAGE}#AgYVertexUsageResult`, parseVertexUsageResult),
    }
    const AGY_VERTEX_QUOTAS = {
      id: `${CLIENT_PACKAGE}#agyVertex/quotas`,
      service: 'agyVertex', namespace: 'agyVertex', method: 'quotas',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: strictCodec(`${CLIENT_PACKAGE}#AgYVertexQuotaRequest`, parseVertexQuotaRequest) }],
      result: strictCodec(`${CLIENT_PACKAGE}#AgYVertexQuotaResult`, parseVertexQuotaResult),
    }
    const AGY_VERTEX_PRICING = {
      id: `${CLIENT_PACKAGE}#agyVertex/pricing`,
      service: 'agyVertex', namespace: 'agyVertex', method: 'pricing',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: strictCodec(`${CLIENT_PACKAGE}#AgYVertexPricingRequest`, parseVertexPricingRequest) }],
      result: strictCodec(`${CLIENT_PACKAGE}#AgYVertexPricingResult`, parseVertexPricingResult),
    }

    function makeVertexModelsReader(ctx) {
      return async (scope) => {
        const service = ctx.get('remote.agyVertex')
        if (typeof service?.models !== 'function') return { status: 'error', message: t('Vertex AI 目录服务未就绪。') }
        return await withTimeout(service.models(scope), 60_000, msg('Vertex AI 目录读取失败，请重试。'))
      }
    }
    function makeVertexUsageReader(ctx) {
      return async () => {
        const service = ctx.get('remote.agyVertex')
        if (typeof service?.usage !== 'function') return { status: 'error', message: t('Vertex AI 用量服务未就绪。') }
        return await withTimeout(service.usage(), 15_000, msg('读取 Vertex AI 用量超时，请重试。'))
      }
    }
    function makeVertexQuotaReader(ctx) {
      return async (scope, models) => {
        const service = ctx.get('remote.agyVertex')
        if (typeof service?.quotas !== 'function') return { status: 'error', message: t('Vertex AI 配额服务未就绪。') }
        return await withTimeout(service.quotas({ scope, models }), 75_000, msg('读取 Vertex AI 配额超时，请重试。'))
      }
    }
    function makeVertexPricingReader(ctx) {
      return async (refresh) => {
        const service = ctx.get('remote.agyVertex')
        if (typeof service?.pricing !== 'function') return { status: 'error', message: t('Vertex AI 价格服务未就绪。') }
        return await withTimeout(service.pricing({ refresh: refresh === true }), refresh ? 600_000 : 15_000, msg('读取 Vertex AI 价格超时，请重试。'))
      }
    }

    return {
      name: 'dsh-google-one',
      // remote.settings / remote.llm 必须逐个声明：remote 各命名空间是独立服务，
      // 漏声明会在读取属性时抛「without inject」并击穿 settings.section 卡片。
      inject: ['locale', 'slots', 'remote', 'remote.settings', 'remote.llm'],
      apply(ctx) {
        ctx.effect(() => {
          const locale = ctx.locale
          dshLocale = locale
          return () => { if (dshLocale === locale) dshLocale = undefined }
        }, 'antigravity: locale source')
        ctx.effect(() => {
          if (typeof document === 'undefined' || !document.head || !document.createElement) return () => {}
          const style = document.createElement('style')
          style.textContent = [
             ':where(.antigravity-settings-card){--agy-accent:#3b82f6;--agy-warn-text:#ca8a04;--agy-error-text:#a32020;--agy-line:color-mix(in srgb,currentColor 12%,transparent);--agy-line-strong:color-mix(in srgb,currentColor 20%,transparent);--agy-surface:color-mix(in srgb,currentColor 4%,transparent);--agy-surface-2:color-mix(in srgb,currentColor 7%,transparent);color-scheme:light}',
             ':where(body[data-ds-dark-theme]:not([data-ds-dark-theme=false]),.dark,[data-theme=dark],[data-color-scheme=dark]) :is(.antigravity-settings-card),.antigravity-settings-card:where(.dark,[data-theme=dark],[data-color-scheme=dark]){--agy-warn-text:#eab308;--agy-error-text:#fca5a5;color-scheme:dark}',
             '@media (prefers-color-scheme:dark){:where(:root:not(.light,[data-theme=light],[data-color-scheme=light],[data-ds-theme-source=light],[data-ds-dark-theme=false])) :is(.antigravity-settings-card){--agy-warn-text:#eab308;--agy-error-text:#fca5a5;color-scheme:dark}}',
             ':where(html,body):is(.light,[data-theme=light],[data-color-scheme=light],[data-ds-theme-source=light],[data-ds-dark-theme=false]) :is(.antigravity-settings-card){--agy-warn-text:#ca8a04;--agy-error-text:#a32020;color-scheme:light}',
            '.antigravity-settings-card select option{color:CanvasText;background:Canvas}',
             '.antigravity-settings-card{--agy-text-body:14px;--agy-text-caption:12px;--agy-text-secondary:color-mix(in srgb,currentColor 78%,transparent);font-size:var(--agy-text-body)}',
             '.antigravity-settings-card .agy-section-heading h3{margin:0;font-size:15px;font-weight:650;line-height:1.4}',
             '.antigravity-settings-card .agy-section-heading p,.antigravity-settings-card .agy-field-hint{color:var(--agy-text-secondary);font-size:13px;line-height:1.5;overflow-wrap:anywhere}',
             '.antigravity-settings-card .agy-section-heading p{margin:4px 0 0}',
             '.antigravity-settings-card .agy-model-row{padding:10px 14px;border-top:1px solid var(--agy-line)}',
             '.antigravity-settings-card .agy-model-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
             '.antigravity-settings-card .agy-model-name{font-size:14px;font-weight:620;overflow-wrap:anywhere}',
             '.antigravity-settings-card .agy-model-id{font-size:var(--agy-text-caption);color:var(--agy-text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
             '.antigravity-settings-card .agy-model-row[data-enabled=false] .agy-model-name{color:var(--agy-text-secondary)}',
             '.antigravity-settings-card .agy-model-legacy,.antigravity-settings-card .agy-model-retirement{font-size:var(--agy-text-caption);font-weight:600;padding:0 8px;border:1px solid var(--agy-line-strong);border-radius:99px;white-space:nowrap}',
             '.antigravity-settings-card .agy-model-legacy{color:var(--agy-text-secondary);background:var(--agy-surface)}',
             '.antigravity-settings-card .agy-model-retirement,.antigravity-settings-card .agy-model-warning{color:color-mix(in srgb,var(--agy-warn-text) 55%,currentColor)}',
             '.antigravity-settings-card .agy-model-warning{margin:0;font-size:var(--agy-text-caption)}',
             '.antigravity-settings-card .agy-model-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:var(--agy-text-caption);color:var(--agy-text-secondary)}',
              '.antigravity-settings-card .agy-tabs{display:flex;flex-wrap:wrap;gap:2px 4px;border-bottom:1px solid var(--agy-line)}',
            '.antigravity-settings-card .agy-tab{flex:none;min-height:34px;padding:6px 12px;margin-bottom:-1px;border:0;border-bottom:2px solid transparent;border-radius:8px 8px 0 0;background:transparent;color:inherit;opacity:.68;font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap}',
            '.antigravity-settings-card .agy-tab:hover{opacity:.95;background:var(--agy-surface)}',
            '.antigravity-settings-card .agy-tab[aria-selected=true]{opacity:1;font-weight:600;border-bottom-color:var(--agy-accent)}',
             '.agy-usage-type{--agy-usage-copy-size:13px;--agy-usage-heading-size:15px;--agy-usage-value-size:16px;font-family:inherit;font-size:var(--agy-usage-copy-size);line-height:1.5}',
             '.agy-usage-type :is(button,table){font-family:inherit;font-size:inherit;line-height:inherit}',
             '.agy-usage-type .agy-usage-heading,.antigravity-settings-card .agy-usage-type .agy-section-heading h3{font-size:var(--agy-usage-heading-size);font-weight:650;line-height:1.4}',
             '.agy-usage-type .agy-usage-number{font-size:var(--agy-usage-value-size);font-weight:650;font-variant-numeric:tabular-nums}',
             '.agy-usage-type .agy-usage-secondary{color:color-mix(in srgb,currentColor 78%,transparent)}',
            '.antigravity-settings-card .agy-list{display:flex;flex-direction:column;border:1px solid var(--agy-line);border-radius:12px;background:var(--agy-surface);overflow:hidden}',
            '.antigravity-settings-card .agy-list>[role=listitem]:first-child{border-top:0!important}',
            '.antigravity-settings-card .agy-switch{appearance:none;-webkit-appearance:none;position:relative;flex:none;width:36px;height:20px;margin:0;border:0;border-radius:999px;background:var(--agy-line-strong);cursor:pointer;transition:background .15s ease}',
            '.antigravity-settings-card .agy-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s ease}',
            '.antigravity-settings-card .agy-switch:checked{background:var(--agy-accent)}',
            '.antigravity-settings-card .agy-switch:checked::after{transform:translateX(16px)}',
            '.antigravity-settings-card .agy-switch:disabled{opacity:.85;cursor:not-allowed}',
            '.antigravity-settings-card .agy-fold summary::-webkit-details-marker{display:none}',
            '.antigravity-settings-card .agy-fold summary::before{content:"▸";font-size:11px;margin-right:6px;display:inline-block;transition:transform .15s ease}',
            '.antigravity-settings-card .agy-fold[open] summary::before{transform:rotate(90deg)}',
             '.antigravity-settings-card :is(button,input,select,textarea,summary,a):focus-visible{outline:2px solid var(--agy-accent);outline-offset:2px}',
             '.antigravity-settings-card .agy-disclosure{display:flex;width:100%;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border:1px solid var(--agy-line);border-radius:8px;background:var(--agy-surface);color:inherit;font:inherit;cursor:pointer;text-align:start}',
             '.antigravity-settings-card .agy-tab:focus-visible,.antigravity-settings-card .agy-disclosure:focus-visible{outline:2px solid var(--agy-accent);outline-offset:-2px}',
             '@media (prefers-reduced-motion:reduce){.antigravity-settings-card .agy-switch,.antigravity-settings-card .agy-switch::after,.antigravity-settings-card .agy-fold summary::before{transition:none}}',
            '.antigravity-settings-card button:disabled{cursor:not-allowed;opacity:.45}',
          ].join('')
          document.head.appendChild(style)
          return () => style.remove()
        }, 'antigravity: scoped control styles')
        const aistudioControl = makeAistudioControlReader(ctx)
        const acpSettings = makeAcpSettings(ctx)
        const readVertexModels = makeVertexModelsReader(ctx)
        const readVertexAuth = request => {
          const service = ctx.get('remote.agyVertex')
          if (typeof service?.authStatus !== 'function') throw new Error(msg('宿主未提供 Vertex AI 凭据检查。'))
          return service.authStatus(request)
        }
        const readVertexUsage = makeVertexUsageReader(ctx)
        const readVertexQuotas = makeVertexQuotaReader(ctx)
        const readVertexPricing = makeVertexPricingReader(ctx)
        // 挂载本包贡献的 remote（幂等，随 fiber 一起 dispose）。挂载失败不影响其它卡片：
        // 设置页的目录 / key 操作会自行超时并给出可读原因。
        try {
          const mounted = ctx.remote.$mount({
            package: CLIENT_PACKAGE,
            descriptors: [...AGY_AISTUDIO_REMOTE.descriptors, AGY_VERTEX_MODELS, AGY_VERTEX_AUTH, AGY_VERTEX_USAGE, AGY_VERTEX_QUOTAS, AGY_VERTEX_PRICING, ...ACP_DESCRIPTORS],
          })
          ctx.effect(() => mounted, 'google-one: mount remote')
        } catch (error) {
          console.error('[dsh-google-one] remote 客户端挂载失败:', error)
        }
        ctx.effect(
          () =>
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: 'google-one',
                  order: 42,
                  label: () => 'Google One',
                  inject: () => ({ remote: ctx.remote, acpSettings, aistudioControl, readVertexModels, readVertexAuth, readVertexUsage, readVertexQuotas, readVertexPricing }),
                },
                GoogleOneSettingsCard,
              ),
            ),
          'google-one: settings section',
        )
      },
    }
  },
})
