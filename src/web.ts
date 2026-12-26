;(function () {
  'use strict'

  let REFERENCE_PC = 0.59274605079
  let SERIES_SIZES = [16, 32, 64, 128, 256]
  let RENDER_INTERVAL_MS = 100
  let CURVE_WIDTH = 900
  let CURVE_HEIGHT = 440
  let CONVERGENCE_PANEL_WIDTH = 440
  let CONVERGENCE_PANEL_HEIGHT = 300
  let DOT_TIMES = '\u00d7'
  let PLUS_MINUS = '\u00b1'
  let MIDDLE_DOT = '\u00b7'
  let INFINITY = '\u221e'
  let NU = '\u03bd'

  function byId<T extends HTMLElement>(id: string): T {
    let element = document.getElementById(id)
    if (!element) throw new Error('Missing element: #' + id)
    return element as T
  }

  function setupHiDpiCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
    let ratio = window.devicePixelRatio || 1
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    let context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D context unavailable')
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    return context
  }

  function formatShape(width: number, height: number): string {
    return width + DOT_TIMES + height
  }

  function formatAspect(width: number, height: number): string {
    let left = width
    let right = height
    while (right !== 0) {
      let remainder = left % right
      left = right
      right = remainder
    }
    let divisor = left
    let label = width / divisor + ':' + height / divisor
    if (width === height) return label + ' (square)'
    if (width > height) return label + ' (wide)'
    return label + ' (tall)'
  }

  function formatPc(pc: number | null, error: number | null): string {
    if (pc === null) return '\u2014'
    if (error === null || !Number.isFinite(error)) return pc.toFixed(5) + ' ' + PLUS_MINUS + ' \u2014'
    return pc.toFixed(5) + ' ' + PLUS_MINUS + ' ' + error.toFixed(5)
  }

  function formatRate(rate: number): string {
    return Math.round(rate).toLocaleString() + ' trials/s'
  }

  function formatStat(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return '\u2014'
    return value.toFixed(5)
  }

  function formatMeanStderr(stats: PoolStats | null): string {
    if (!stats || stats.mean === null) return '\u2014'
    return stats.mean.toFixed(5) + ' ' + PLUS_MINUS + ' ' + formatStat(stats.stderr)
  }

  // Dashboard state, fed by SSE

  let samplers = new Map<string, SamplerSummary>()
  let pools = new Map<string, PoolSummary>()
  let scaling: ScalingResult | null = null
  let seriesList: SeriesSummary[] = []
  let dirty = true
  let pendingActions = new Set<string>()

  let countSummary = byId<HTMLSpanElement>('count-summary')
  let streamStatus = byId<HTMLSpanElement>('stream-status')
  let dashboardMessage = byId<HTMLDivElement>('dashboard-message')
  let addSamplerButton = byId<HTMLButtonElement>('add-sampler-button')
  let addSeriesButton = byId<HTMLButtonElement>('add-series-button')
  let addPanel = byId<HTMLElement>('add-panel')
  let addForm = byId<HTMLFormElement>('add-form')
  let widthInput = byId<HTMLInputElement>('input-width')
  let heightInput = byId<HTMLInputElement>('input-height')
  let modeSelect = byId<HTMLSelectElement>('input-mode')
  let connectivitySelect = byId<HTMLSelectElement>('input-connectivity')
  let seedInput = byId<HTMLInputElement>('input-seed')
  let pMinInput = byId<HTMLInputElement>('input-pmin')
  let pMaxInput = byId<HTMLInputElement>('input-pmax')
  let pStepInput = byId<HTMLInputElement>('input-pstep')
  let capInput = byId<HTMLInputElement>('input-cap')
  let formAddButton = byId<HTMLButtonElement>('form-add-button')
  let formCancelButton = byId<HTMLButtonElement>('form-cancel-button')
  let formMessage = byId<HTMLSpanElement>('form-message')
  let sweepFields = Array.from(document.querySelectorAll<HTMLElement>('.sweep-field'))

  let poolsEmpty = byId<HTMLDivElement>('pools-empty')
  let poolsTableWrap = byId<HTMLDivElement>('pools-table-wrap')
  let poolsBody = byId<HTMLTableSectionElement>('pools-body')
  let samplersEmpty = byId<HTMLDivElement>('samplers-empty')
  let samplersTableWrap = byId<HTMLDivElement>('samplers-table-wrap')
  let samplersBody = byId<HTMLTableSectionElement>('samplers-body')

  let ladderForm = byId<HTMLFormElement>('ladder-form')
  let ladderStartInput = byId<HTMLInputElement>('ladder-start')
  let ladderToleranceInput = byId<HTMLInputElement>('ladder-tolerance')
  let ladderWindowInput = byId<HTMLInputElement>('ladder-window')
  let ladderConsecutiveInput = byId<HTMLInputElement>('ladder-consecutive')
  let ladderMinTrialsInput = byId<HTMLInputElement>('ladder-min-trials')
  let ladderConnectivitySelect = byId<HTMLSelectElement>('ladder-connectivity')
  let ladderSeedInput = byId<HTMLInputElement>('ladder-seed')
  let startLadderButton = byId<HTMLButtonElement>('start-ladder-button')
  let ladderMessage = byId<HTMLSpanElement>('ladder-message')
  let seriesEmpty = byId<HTMLDivElement>('series-empty')
  let seriesListElement = byId<HTMLDivElement>('series-list')

  let curveCanvas = byId<HTMLCanvasElement>('curve-canvas')
  let curveContext = setupHiDpiCanvas(curveCanvas, CURVE_WIDTH, CURVE_HEIGHT)
  let curveLegend = byId<HTMLUListElement>('curve-legend')
  let convergenceEmpty = byId<HTMLDivElement>('convergence-empty')
  let convergenceGroups = byId<HTMLDivElement>('convergence-groups')

  function setDashboardMessage(text: string): void {
    dashboardMessage.textContent = text
  }

  function countLabel(count: number, singular: string, plural: string): string {
    return count.toLocaleString() + ' ' + (count === 1 ? singular : plural)
  }

  function poolColor(poolKey: string | null): string {
    if (!poolKey) return '#adb5bd'
    let pool = pools.get(poolKey)
    return pool ? pool.color : '#adb5bd'
  }

  function poolRate(poolKey: string): number {
    let total = 0
    for (let sampler of samplers.values()) {
      if (sampler.pool_key === poolKey && sampler.status === 'running') {
        total += sampler.trials_per_second
      }
    }
    return total
  }

  function createCell(text: string, className?: string): HTMLTableCellElement {
    let cell = document.createElement('td')
    cell.textContent = text
    if (className) cell.className = className
    return cell
  }

  function setText(element: HTMLElement, text: string): void {
    if (element.textContent !== text) element.textContent = text
  }

  function setTitle(element: HTMLElement, title: string): void {
    if (element.title !== title) element.title = title
  }

  function setDisabled(button: HTMLButtonElement, disabled: boolean): void {
    if (button.disabled !== disabled) button.disabled = disabled
  }

  function setHidden(element: HTMLElement, hidden: boolean): void {
    if (element.hidden !== hidden) element.hidden = hidden
  }

  function setBadge(badge: HTMLSpanElement, className: string, text: string): void {
    if (badge.className !== className) badge.className = className
    if (badge.textContent !== text) badge.textContent = text
  }

  function renderCounts(): void {
    setText(
      countSummary,
      countLabel(samplers.size, 'sampler', 'samplers') + ', ' + countLabel(pools.size, 'pool', 'pools'),
    )
  }

  type PoolRow = {
    row: HTMLTableRowElement
    color: string
    dot: HTMLSpanElement
    key: HTMLSpanElement
    shape: HTMLTableCellElement
    method: HTMLTableCellElement
    connectivity: HTMLTableCellElement
    samplers: HTMLTableCellElement
    count: HTMLTableCellElement
    mean: HTMLTableCellElement
    median: HTMLTableCellElement
    std: HTMLTableCellElement
    min: HTMLTableCellElement
    max: HTMLTableCellElement
    rate: HTMLTableCellElement
  }

  let poolRows = new Map<string, PoolRow>()

  function createPoolRow(): PoolRow {
    let row = document.createElement('tr')
    let poolCell = document.createElement('td')
    let poolWrap = document.createElement('span')
    poolWrap.className = 'pool-cell'
    let dot = document.createElement('span')
    dot.className = 'color-dot'
    let key = document.createElement('span')
    key.className = 'pool-key'
    poolWrap.appendChild(dot)
    poolWrap.appendChild(key)
    poolCell.appendChild(poolWrap)
    row.appendChild(poolCell)
    let shape = createCell('')
    let method = createCell('')
    let connectivity = createCell('')
    let samplers = createCell('')
    let count = createCell('', 'num')
    let mean = createCell('', 'num')
    let median = createCell('', 'num')
    let std = createCell('', 'num')
    let min = createCell('', 'num')
    let max = createCell('', 'num')
    let rate = createCell('', 'num')
    row.appendChild(shape)
    row.appendChild(method)
    row.appendChild(connectivity)
    row.appendChild(samplers)
    row.appendChild(count)
    row.appendChild(mean)
    row.appendChild(median)
    row.appendChild(std)
    row.appendChild(min)
    row.appendChild(max)
    row.appendChild(rate)
    return {
      row: row,
      color: '',
      dot: dot,
      key: key,
      shape: shape,
      method: method,
      connectivity: connectivity,
      samplers: samplers,
      count: count,
      mean: mean,
      median: median,
      std: std,
      min: min,
      max: max,
      rate: rate,
    }
  }

  function updatePoolRow(ref: PoolRow, pool: PoolSummary): void {
    if (ref.color !== pool.color) {
      ref.color = pool.color
      ref.dot.style.backgroundColor = pool.color
    }
    setText(ref.key, pool.key)
    setText(ref.shape, formatShape(pool.width, pool.height))
    setText(ref.method, pool.mode)
    setText(ref.connectivity, pool.connectivity + '-neigh')
    let samplerText =
      pool.sampler_ids.length === 0
        ? '0 ' + MIDDLE_DOT + ' samples kept'
        : pool.sampler_ids.join(', ') + ' (' + pool.active_samplers + ' running)'
    setText(ref.samplers, samplerText)
    setText(ref.count, pool.trials_done.toLocaleString())
    if (pool.stats) {
      setText(ref.mean, formatMeanStderr(pool.stats))
      setTitle(
        ref.mean,
        'p10 ' +
          formatStat(pool.stats.p10) +
          ' ' +
          MIDDLE_DOT +
          ' q1 ' +
          formatStat(pool.stats.q1) +
          ' ' +
          MIDDLE_DOT +
          ' q3 ' +
          formatStat(pool.stats.q3) +
          ' ' +
          MIDDLE_DOT +
          ' p90 ' +
          formatStat(pool.stats.p90),
      )
    } else {
      setText(ref.mean, 'p_c ' + formatPc(pool.pc, pool.pc_error))
      setTitle(ref.mean, 'Bernoulli sweep pool: p_c from the 0.5 crossing; f* distribution stats do not apply')
    }
    setText(ref.median, pool.stats ? formatStat(pool.stats.median) : '\u2014')
    setText(ref.std, pool.stats ? formatStat(pool.stats.std) : '\u2014')
    setText(ref.min, pool.stats ? formatStat(pool.stats.min) : '\u2014')
    setText(ref.max, pool.stats ? formatStat(pool.stats.max) : '\u2014')
    setText(ref.rate, formatRate(poolRate(pool.key)))
  }

  function renderPools(): void {
    for (let entry of Array.from(poolRows.entries())) {
      if (!pools.has(entry[0])) {
        entry[1].row.remove()
        poolRows.delete(entry[0])
      }
    }
    let hasPools = pools.size > 0
    setHidden(poolsEmpty, hasPools)
    setHidden(poolsTableWrap, !hasPools)
    if (!hasPools) {
      setText(
        poolsEmpty,
        samplers.size === 0
          ? 'No samplers yet. Use "+ Add sampler" or "+ size series" to start.'
          : 'No pools yet. Samplers in fixed mode do not contribute to a pool.',
      )
      return
    }
    let rowIndex = 0
    for (let pool of pools.values()) {
      let ref = poolRows.get(pool.key)
      if (!ref) {
        ref = createPoolRow()
        poolRows.set(pool.key, ref)
      }
      updatePoolRow(ref, pool)
      let target = poolsBody.children[rowIndex] || null
      if (target !== ref.row) poolsBody.insertBefore(ref.row, target)
      rowIndex++
    }
  }

  type SamplerRow = {
    row: HTMLTableRowElement
    color: string
    dot: HTMLSpanElement
    idText: HTMLSpanElement
    poolText: HTMLSpanElement
    shape: HTMLTableCellElement
    method: HTMLTableCellElement
    connectivity: HTMLTableCellElement
    statusBadge: HTMLSpanElement
    errorText: HTMLSpanElement
    trials: HTMLTableCellElement
    elapsed: HTMLTableCellElement
    pc: HTMLTableCellElement
    stopButton: HTMLButtonElement
    resumeButton: HTMLButtonElement
    removeButton: HTMLButtonElement
  }

  let samplerRows = new Map<string, SamplerRow>()

  function createActionButton(id: string, action: string, label: string): HTMLButtonElement {
    let button = document.createElement('button')
    button.type = 'button'
    button.className = 'small'
    button.dataset.action = action
    button.dataset.id = id
    button.textContent = label
    return button
  }

  function createSamplerRow(sampler: SamplerSummary): SamplerRow {
    let row = document.createElement('tr')
    let idCell = document.createElement('td')
    let idWrap = document.createElement('span')
    idWrap.className = 'pool-cell'
    let dot = document.createElement('span')
    dot.className = 'color-dot'
    let idText = document.createElement('span')
    idText.textContent = sampler.id
    idWrap.appendChild(dot)
    idWrap.appendChild(idText)
    idCell.appendChild(idWrap)
    row.appendChild(idCell)

    let poolCell = document.createElement('td')
    let poolText = document.createElement('span')
    poolText.className = 'pool-key'
    poolCell.appendChild(poolText)
    row.appendChild(poolCell)

    let shape = createCell('')
    let method = createCell('')
    let connectivity = createCell('')
    row.appendChild(shape)
    row.appendChild(method)
    row.appendChild(connectivity)

    let statusCell = document.createElement('td')
    let statusBadge = document.createElement('span')
    statusCell.appendChild(statusBadge)
    let errorText = document.createElement('span')
    errorText.className = 'error-text'
    errorText.hidden = true
    statusCell.appendChild(errorText)
    row.appendChild(statusCell)

    let trials = createCell('', 'num')
    let elapsed = createCell('', 'num')
    let pc = createCell('', 'num')
    row.appendChild(trials)
    row.appendChild(elapsed)
    row.appendChild(pc)

    let actionsCell = document.createElement('td')
    let group = document.createElement('div')
    group.className = 'action-group'
    let stopButton = createActionButton(sampler.id, 'stop', 'Stop')
    let resumeButton = createActionButton(sampler.id, 'resume', 'Resume')
    let removeButton = createActionButton(sampler.id, 'remove', 'Remove')
    group.appendChild(stopButton)
    group.appendChild(resumeButton)
    group.appendChild(removeButton)
    actionsCell.appendChild(group)
    row.appendChild(actionsCell)

    return {
      row: row,
      color: '',
      dot: dot,
      idText: idText,
      poolText: poolText,
      shape: shape,
      method: method,
      connectivity: connectivity,
      statusBadge: statusBadge,
      errorText: errorText,
      trials: trials,
      elapsed: elapsed,
      pc: pc,
      stopButton: stopButton,
      resumeButton: resumeButton,
      removeButton: removeButton,
    }
  }

  function updateSamplerRow(ref: SamplerRow, sampler: SamplerSummary): void {
    let color = poolColor(sampler.pool_key)
    if (ref.color !== color) {
      ref.color = color
      ref.dot.style.backgroundColor = color
    }
    setText(ref.idText, sampler.id)
    setText(ref.poolText, sampler.pool_key || '\u2014')
    setText(ref.shape, formatShape(sampler.params.width, sampler.params.height))
    setText(ref.method, sampler.params.mode)
    setText(ref.connectivity, sampler.params.connectivity + '-neigh')
    setBadge(ref.statusBadge, 'status-badge status-' + sampler.status, sampler.status)
    setText(ref.errorText, sampler.error || '')
    setHidden(ref.errorText, !sampler.error)
    setText(ref.trials, sampler.trials_done.toLocaleString())
    setText(ref.elapsed, (sampler.elapsed_ms / 1000).toFixed(1) + ' s')
    setText(ref.pc, formatPc(sampler.pc, sampler.pc_error))
    setTitle(
      ref.row,
      'seed ' +
        sampler.params.seed +
        ' ' +
        MIDDLE_DOT +
        ' cap ' +
        (sampler.params.trialsCap > 0 ? sampler.params.trialsCap.toLocaleString() : 'endless') +
        (sampler.params.mode === 'sweep'
          ? ' ' +
            MIDDLE_DOT +
            ' p ' +
            sampler.params.pMin +
            '..' +
            sampler.params.pMax +
            ' step ' +
            sampler.params.pStep
          : ''),
    )
    setHidden(ref.stopButton, sampler.status !== 'running')
    setDisabled(ref.stopButton, pendingActions.has(sampler.id + ':stop'))
    setHidden(ref.resumeButton, sampler.status !== 'stopped')
    setDisabled(ref.resumeButton, pendingActions.has(sampler.id + ':resume'))
    setDisabled(ref.removeButton, pendingActions.has(sampler.id + ':remove'))
  }

  function renderSamplers(): void {
    for (let entry of Array.from(samplerRows.entries())) {
      if (!samplers.has(entry[0])) {
        entry[1].row.remove()
        samplerRows.delete(entry[0])
      }
    }
    let hasSamplers = samplers.size > 0
    setHidden(samplersEmpty, hasSamplers)
    setHidden(samplersTableWrap, !hasSamplers)
    if (!hasSamplers) return
    let rowIndex = 0
    for (let sampler of samplers.values()) {
      let ref = samplerRows.get(sampler.id)
      if (!ref) {
        ref = createSamplerRow(sampler)
        samplerRows.set(sampler.id, ref)
      }
      updateSamplerRow(ref, sampler)
      let target = samplersBody.children[rowIndex] || null
      if (target !== ref.row) samplersBody.insertBefore(ref.row, target)
      rowIndex++
    }
  }

  function stateClass(state: string): string {
    if (state === 'stable') return 'status-done'
    if (state === 'running') return 'status-running'
    if (state === 'stopped') return 'status-stopped'
    if (state === 'completed') return 'status-done'
    return 'status-error'
  }

  function formatPercent(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return '\u2014'
    return (value * 100).toFixed(2) + '%'
  }

  function formatTrend(step: SeriesStepSummary, stepState: string): string {
    let trend = step.trend
    if (trend.length >= 2) {
      let previous = trend[trend.length - 2]
      let latest = trend[trend.length - 1]
      return (
        latest.std.toFixed(5) +
        ' @ ' +
        latest.trials.toLocaleString() +
        ' (' +
        previous.std.toFixed(5) +
        ' @ ' +
        previous.trials.toLocaleString() +
        ')'
      )
    }
    if (trend.length === 1) {
      return trend[0].std.toFixed(5) + ' @ ' + trend[0].trials.toLocaleString()
    }
    if (stepState === 'running') return 'collecting (min ' + step.min_trials.toLocaleString() + ' trials)'
    return '\u2014'
  }

  type SeriesStepRow = {
    row: HTMLTableRowElement
    step: HTMLTableCellElement
    shape: HTMLTableCellElement
    aspect: HTMLTableCellElement
    stateBadge: HTMLSpanElement
    trials: HTMLTableCellElement
    std: HTMLTableCellElement
    windowStd: HTMLTableCellElement
    diff: HTMLTableCellElement
    checks: HTMLTableCellElement
    trend: HTMLTableCellElement
    trendKey: string
  }

  type SeriesBlock = {
    root: HTMLDivElement
    titleText: HTMLSpanElement
    badge: HTMLSpanElement
    meta: HTMLDivElement
    stopButton: HTMLButtonElement
    tbody: HTMLTableSectionElement
    stepRows: Map<number, SeriesStepRow>
  }

  let seriesBlocks = new Map<string, SeriesBlock>()

  function seriesMetaText(config: SeriesConfig): string {
    return (
      'start ' +
      config.start +
      ' ' +
      MIDDLE_DOT +
      ' pattern ' +
      config.pattern +
      ' ' +
      MIDDLE_DOT +
      ' tolerance ' +
      (config.tolerance * 100).toFixed(2) +
      '% ' +
      MIDDLE_DOT +
      ' window ' +
      config.window.toLocaleString() +
      ' ' +
      MIDDLE_DOT +
      ' K = ' +
      config.consecutive +
      ' ' +
      MIDDLE_DOT +
      ' min ' +
      config.minTrials.toLocaleString() +
      ' trials ' +
      MIDDLE_DOT +
      ' ' +
      config.connectivity +
      '-neigh ' +
      MIDDLE_DOT +
      ' seed ' +
      config.seed
    )
  }

  function createSeriesBlock(series: SeriesSummary): SeriesBlock {
    let root = document.createElement('div')
    root.className = 'series-block'
    let head = document.createElement('div')
    head.className = 'series-head'
    let headLeft = document.createElement('div')
    let title = document.createElement('strong')
    let titleText = document.createElement('span')
    let badge = document.createElement('span')
    title.appendChild(titleText)
    title.appendChild(badge)
    headLeft.appendChild(title)
    let meta = document.createElement('div')
    meta.className = 'series-meta'
    headLeft.appendChild(meta)
    head.appendChild(headLeft)
    let stopButton = document.createElement('button')
    stopButton.type = 'button'
    stopButton.className = 'small'
    stopButton.dataset.seriesAction = 'stop'
    stopButton.dataset.seriesId = series.id
    stopButton.textContent = 'Stop ladder'
    head.appendChild(stopButton)
    root.appendChild(head)

    let wrap = document.createElement('div')
    wrap.className = 'series-steps-wrap'
    let table = document.createElement('table')
    table.className = 'data-table'
    let thead = document.createElement('thead')
    let headRow = document.createElement('tr')
    let headers = [
      '#',
      'w\u00d7h',
      'Aspect',
      'State',
      'Trials',
      'std (cum)',
      'Window std',
      'Rel. diff / tol',
      'Checks',
      'std vs trials',
    ]
    for (let headerIndex = 0; headerIndex < headers.length; headerIndex++) {
      let th = document.createElement('th')
      th.textContent = headers[headerIndex]
      if (headerIndex >= 4 && headerIndex <= 8) th.className = 'num'
      headRow.appendChild(th)
    }
    thead.appendChild(headRow)
    table.appendChild(thead)
    let tbody = document.createElement('tbody')
    table.appendChild(tbody)
    wrap.appendChild(table)
    root.appendChild(wrap)
    return {
      root: root,
      titleText: titleText,
      badge: badge,
      meta: meta,
      stopButton: stopButton,
      tbody: tbody,
      stepRows: new Map<number, SeriesStepRow>(),
    }
  }

  function createSeriesStepRow(step: SeriesStepSummary): SeriesStepRow {
    let row = document.createElement('tr')
    let stepCell = createCell('', 'num')
    let shape = createCell('')
    let aspect = createCell('')
    let stateCell = document.createElement('td')
    let stateBadge = document.createElement('span')
    stateCell.appendChild(stateBadge)
    let trials = createCell('', 'num')
    let std = createCell('', 'num')
    let windowStd = createCell('', 'num')
    let diff = createCell('', 'num')
    let checks = createCell('', 'num')
    let trend = createCell('')
    row.appendChild(stepCell)
    row.appendChild(shape)
    row.appendChild(aspect)
    row.appendChild(stateCell)
    row.appendChild(trials)
    row.appendChild(std)
    row.appendChild(windowStd)
    row.appendChild(diff)
    row.appendChild(checks)
    row.appendChild(trend)
    return {
      row: row,
      step: stepCell,
      shape: shape,
      aspect: aspect,
      stateBadge: stateBadge,
      trials: trials,
      std: std,
      windowStd: windowStd,
      diff: diff,
      checks: checks,
      trend: trend,
      trendKey: '',
    }
  }

  function updateSeriesStepRow(ref: SeriesStepRow, step: SeriesStepSummary): void {
    setText(ref.step, String(step.index + 1))
    setText(ref.shape, formatShape(step.width, step.height))
    setText(ref.aspect, formatAspect(step.width, step.height))
    setBadge(ref.stateBadge, 'status-badge ' + stateClass(step.state), step.state)
    setText(ref.trials, step.trials_done.toLocaleString())
    setText(ref.std, formatStat(step.std))
    setText(ref.windowStd, formatStat(step.window_std))
    let diffText: string
    if (step.relative_diff !== null) {
      diffText = formatPercent(step.relative_diff) + ' / ' + formatPercent(step.tolerance)
    } else if (step.state === 'running' && step.trials_done < step.min_trials) {
      diffText = 'waiting (' + step.min_trials.toLocaleString() + ' min trials)'
    } else {
      diffText = '\u2014'
    }
    setText(ref.diff, diffText)
    let checksText =
      step.state === 'running'
        ? step.checks + '/' + step.required_checks
        : step.state === 'stable'
          ? step.required_checks + '/' + step.required_checks
          : '\u2014'
    setText(ref.checks, checksText)
    setText(ref.trend, formatTrend(step, step.state))
    let last = step.trend.length > 0 ? step.trend[step.trend.length - 1] : null
    let trendKey = step.trend.length + '|' + (last ? last.trials + '|' + last.std : '') + '|' + step.state
    if (ref.trendKey !== trendKey) {
      ref.trendKey = trendKey
      ref.trend.title =
        step.trend.length > 0
          ? 'std vs trials: ' +
            step.trend
              .map(function (point) {
                return point.std.toFixed(5) + ' @ ' + point.trials.toLocaleString()
              })
              .join(', ')
          : 'no checks yet'
    }
  }

  function updateSeriesBlock(ref: SeriesBlock, series: SeriesSummary): void {
    setText(ref.titleText, 'Ladder ' + series.id + ' ')
    setBadge(ref.badge, 'status-badge ' + stateClass(series.status), series.status)
    setText(ref.meta, seriesMetaText(series.config))
    setHidden(ref.stopButton, series.status !== 'running')
    setDisabled(ref.stopButton, pendingActions.has('series:' + series.id + ':stop'))
    for (let index of Array.from(ref.stepRows.keys())) {
      if (index >= series.steps.length) {
        let stale = ref.stepRows.get(index)
        if (stale) stale.row.remove()
        ref.stepRows.delete(index)
      }
    }
    for (let index = 0; index < series.steps.length; index++) {
      let step = series.steps[index]
      let rowRef = ref.stepRows.get(step.index)
      if (!rowRef) {
        rowRef = createSeriesStepRow(step)
        ref.stepRows.set(step.index, rowRef)
      }
      updateSeriesStepRow(rowRef, step)
      let target = ref.tbody.children[index] || null
      if (target !== rowRef.row) ref.tbody.insertBefore(rowRef.row, target)
    }
  }

  function renderSeries(): void {
    let wanted = new Set<string>()
    for (let index = 0; index < seriesList.length; index++) wanted.add(seriesList[index].id)
    for (let entry of Array.from(seriesBlocks.entries())) {
      if (!wanted.has(entry[0])) {
        entry[1].root.remove()
        seriesBlocks.delete(entry[0])
      }
    }
    let hasSeries = seriesList.length > 0
    setHidden(seriesEmpty, hasSeries)
    if (!hasSeries) return
    for (let index = 0; index < seriesList.length; index++) {
      let series = seriesList[index]
      let blockRef = seriesBlocks.get(series.id)
      if (!blockRef) {
        blockRef = createSeriesBlock(series)
        seriesBlocks.set(series.id, blockRef)
      }
      updateSeriesBlock(blockRef, series)
      let target = seriesListElement.children[index] || null
      if (target !== blockRef.root) seriesListElement.insertBefore(blockRef.root, target)
    }
  }

  type LegendItem = {
    item: HTMLLIElement
    color: string
    dot: HTMLSpanElement
    text: HTMLSpanElement
  }

  let legendItems = new Map<string, LegendItem>()

  function renderCurveLegend(): void {
    for (let entry of Array.from(legendItems.entries())) {
      if (!pools.has(entry[0])) {
        entry[1].item.remove()
        legendItems.delete(entry[0])
      }
    }
    let itemIndex = 0
    for (let pool of pools.values()) {
      let ref = legendItems.get(pool.key)
      if (!ref) {
        let item = document.createElement('li')
        let dot = document.createElement('span')
        dot.className = 'color-dot'
        let text = document.createElement('span')
        item.appendChild(dot)
        item.appendChild(text)
        ref = { item: item, color: '', dot: dot, text: text }
        legendItems.set(pool.key, ref)
      }
      if (ref.color !== pool.color) {
        ref.color = pool.color
        ref.dot.style.backgroundColor = pool.color
      }
      let label =
        pool.mode +
        ' ' +
        formatShape(pool.width, pool.height) +
        ' (' +
        pool.connectivity +
        '-neigh) ' +
        MIDDLE_DOT +
        ' ' +
        pool.trials_done.toLocaleString() +
        ' trials ' +
        MIDDLE_DOT +
        ' p_c ' +
        formatPc(pool.pc, pool.pc_error)
      if (pool.active_samplers === 0) label += ' ' + MIDDLE_DOT + ' inactive, samples kept'
      setText(ref.text, label)
      let target = curveLegend.children[itemIndex] || null
      if (target !== ref.item) curveLegend.insertBefore(ref.item, target)
      itemIndex++
    }
  }

  function drawCurve(): void {
    let context = curveContext
    let width = CURVE_WIDTH
    let height = CURVE_HEIGHT
    context.clearRect(0, 0, width, height)
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)

    let marginLeft = 68
    let marginRight = 26
    let marginTop = 30
    let marginBottom = 52
    let plotWidth = width - marginLeft - marginRight
    let plotHeight = height - marginTop - marginBottom
    let left = marginLeft
    let top = marginTop

    function xFor(fraction: number): number {
      return left + fraction * plotWidth
    }
    function yFor(probability: number): number {
      return top + (1 - probability) * plotHeight
    }

    context.fillStyle = '#f8f9fa'
    context.fillRect(left, top, plotWidth, plotHeight)

    context.font = '12px system-ui, sans-serif'
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    for (let index = 0; index <= 5; index++) {
      let value = index / 5
      let y = yFor(value)
      context.strokeStyle = value === 0.5 ? '#adb5bd' : '#e9ecef'
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + plotWidth, y)
      context.stroke()
      context.fillStyle = '#495057'
      context.fillText(value.toFixed(1), left - 10, y)
    }

    context.textAlign = 'center'
    context.textBaseline = 'top'
    for (let index = 0; index <= 5; index++) {
      let value = index / 5
      let x = xFor(value)
      context.strokeStyle = '#e9ecef'
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(x, top)
      context.lineTo(x, top + plotHeight)
      context.stroke()
      context.fillStyle = '#495057'
      context.fillText(value.toFixed(1), x, top + plotHeight + 8)
    }

    context.fillStyle = '#343a40'
    context.font = '13px system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    context.fillText('fill fraction f = i / n  (p for sweep pools)', left + plotWidth / 2, top + plotHeight + 32)
    context.save()
    context.translate(20, top + plotHeight / 2)
    context.rotate(-Math.PI / 2)
    context.textBaseline = 'middle'
    context.fillText('probability', 0, 0)
    context.restore()

    let referenceX = xFor(REFERENCE_PC)
    context.save()
    context.strokeStyle = '#212529'
    context.lineWidth = 1.5
    context.setLineDash([6, 4])
    context.beginPath()
    context.moveTo(referenceX, top)
    context.lineTo(referenceX, top + plotHeight)
    context.stroke()
    context.restore()
    context.fillStyle = '#212529'
    context.font = '600 12px system-ui, sans-serif'
    context.textAlign = 'left'
    context.textBaseline = 'top'
    context.fillText('p_c = ' + REFERENCE_PC.toFixed(11), referenceX + 6, top + 6)

    if (pools.size === 0) {
      context.fillStyle = '#5c6b7a'
      context.font = '14px system-ui, sans-serif'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(
        'No pools yet. Use "+ Add sampler" or "+ size series" to start.',
        left + plotWidth / 2,
        top + plotHeight / 2,
      )
      return
    }

    for (let pool of pools.values()) {
      context.strokeStyle = pool.color
      context.lineWidth = 2
      context.beginPath()
      for (let index = 0; index < pool.curve.length; index++) {
        let sample = pool.curve[index]
        let x = xFor(sample.p)
        let y = yFor(sample.probability)
        if (index === 0) context.moveTo(x, y)
        else context.lineTo(x, y)
      }
      context.stroke()
      if (pool.curve.length <= 80) {
        context.fillStyle = pool.color
        for (let index = 0; index < pool.curve.length; index++) {
          let sample = pool.curve[index]
          context.beginPath()
          context.arc(xFor(sample.p), yFor(sample.probability), 2.2, 0, Math.PI * 2)
          context.fill()
        }
      }
    }

    let halfY = yFor(0.5)
    for (let pool of pools.values()) {
      if (pool.pc === null || pool.pc < 0 || pool.pc > 1) continue
      context.beginPath()
      context.arc(xFor(pool.pc), halfY, 4.5, 0, Math.PI * 2)
      context.fillStyle = '#ffffff'
      context.fill()
      context.strokeStyle = pool.color
      context.lineWidth = 2.5
      context.stroke()
    }
  }

  type ConvergencePanel = {
    root: HTMLDivElement
    title: HTMLDivElement
    canvas: HTMLCanvasElement
    context: CanvasRenderingContext2D
    summary: HTMLDivElement
  }

  let convergencePanels = new Map<string, ConvergencePanel>()

  function drawConvergenceGroup(context: CanvasRenderingContext2D, group: ScalingGroup): void {
    let width = CONVERGENCE_PANEL_WIDTH
    let height = CONVERGENCE_PANEL_HEIGHT
    context.clearRect(0, 0, width, height)
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)

    let marginLeft = 58
    let marginRight = 16
    let marginTop = 24
    let marginBottom = 44
    let plotWidth = width - marginLeft - marginRight
    let plotHeight = height - marginTop - marginBottom
    let left = marginLeft
    let top = marginTop

    let points = group.pools
    let included: ScalingPoint[] = []
    for (let index = 0; index < points.length; index++) {
      let point = points[index]
      if (point.included && point.pc !== null) included.push(point)
    }
    let fit = group.fit

    let minSize = Infinity
    let maxSize = 0
    let sizePoints = included.length > 0 ? included : points
    for (let index = 0; index < sizePoints.length; index++) {
      let size = sizePoints[index].L
      if (size < minSize) minSize = size
      if (size > maxSize) maxSize = size
    }
    let xMin = 2
    let xMax = 512
    if (maxSize > 0) {
      if (minSize === maxSize) {
        xMin = minSize / 2
        xMax = minSize * 2
      } else {
        xMin = minSize / 1.6
        xMax = maxSize * 1.6
      }
    }
    let logMin = Math.log10(xMin)
    let logMax = Math.log10(xMax)
    function xFor(size: number): number {
      return left + ((Math.log10(size) - logMin) / (logMax - logMin)) * plotWidth
    }

    let minValue = group.reference !== null ? (group.reference as number) : Infinity
    let maxValue = group.reference !== null ? (group.reference as number) : -Infinity
    function includeValue(value: number): void {
      if (value < minValue) minValue = value
      if (value > maxValue) maxValue = value
    }
    for (let index = 0; index < included.length; index++) {
      let point = included[index]
      if (point.pc === null) continue
      includeValue(point.pc)
      if (point.pc_error !== null && Number.isFinite(point.pc_error)) {
        let clampedError = Math.min(point.pc_error, 0.05)
        includeValue(point.pc - clampedError)
        includeValue(point.pc + clampedError)
      }
    }
    if (fit) {
      includeValue(fit.pc_infinity)
      let clampedFitError = Math.min(fit.pc_infinity_error, 0.05)
      includeValue(fit.pc_infinity - clampedFitError)
      includeValue(fit.pc_infinity + clampedFitError)
    }
    if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
      minValue = 0.5
      maxValue = 0.7
    }
    let pad = 0.006
    let yMin = Math.max(0, minValue - pad)
    let yMax = Math.min(1, maxValue + pad)
    if (yMax - yMin < 0.014) {
      let middle = (yMin + yMax) / 2
      yMin = Math.max(0, middle - 0.007)
      yMax = Math.min(1, middle + 0.007)
    }
    function yFor(value: number): number {
      return top + (1 - (value - yMin) / (yMax - yMin)) * plotHeight
    }

    context.fillStyle = '#f8f9fa'
    context.fillRect(left, top, plotWidth, plotHeight)

    context.font = '11px system-ui, sans-serif'
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    for (let index = 0; index <= 4; index++) {
      let value = yMin + (index / 4) * (yMax - yMin)
      let y = yFor(value)
      context.strokeStyle = '#e9ecef'
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + plotWidth, y)
      context.stroke()
      context.fillStyle = '#495057'
      context.fillText(value.toFixed(3), left - 8, y)
    }

    let tickCandidates = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024]
    let tickCount = 0
    for (let index = 0; index < tickCandidates.length; index++) {
      let tick = tickCandidates[index]
      if (tick < xMin || tick > xMax) continue
      let x = xFor(tick)
      context.strokeStyle = '#e9ecef'
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(x, top)
      context.lineTo(x, top + plotHeight)
      context.stroke()
      context.fillStyle = '#495057'
      context.textAlign = 'center'
      context.textBaseline = 'top'
      context.fillText(String(tick), x, top + plotHeight + 6)
      tickCount++
    }
    if (tickCount === 0 && maxSize > 0) {
      context.fillStyle = '#495057'
      context.textAlign = 'center'
      context.textBaseline = 'top'
      context.fillText(minSize.toFixed(1), xFor(minSize), top + plotHeight + 6)
      context.fillText(maxSize.toFixed(1), xFor(maxSize), top + plotHeight + 6)
    }

    context.fillStyle = '#343a40'
    context.font = '12px system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    context.fillText('L = sqrt(w\u00d7h), log scale', left + plotWidth / 2, top + plotHeight + 28)
    context.save()
    context.translate(16, top + plotHeight / 2)
    context.rotate(-Math.PI / 2)
    context.textBaseline = 'middle'
    context.fillText('p_c', 0, 0)
    context.restore()

    if (group.reference !== null) {
      let referenceY = yFor(group.reference)
      context.save()
      context.strokeStyle = '#212529'
      context.lineWidth = 1.3
      context.setLineDash([5, 4])
      context.beginPath()
      context.moveTo(left, referenceY)
      context.lineTo(left + plotWidth, referenceY)
      context.stroke()
      context.restore()
      context.fillStyle = '#212529'
      context.font = '600 11px system-ui, sans-serif'
      context.textAlign = 'left'
      context.textBaseline = 'bottom'
      context.fillText('p_c = ' + (group.reference as number).toFixed(11), left + 6, referenceY - 3)
    }

    if (fit) {
      let fitLineY = yFor(fit.pc_infinity)
      let rawUpper = yFor(fit.pc_infinity + fit.pc_infinity_error)
      let rawLower = yFor(fit.pc_infinity - fit.pc_infinity_error)
      let bandTop = Math.max(top, Math.min(top + plotHeight, Math.min(rawUpper, rawLower)))
      let bandBottom = Math.max(top, Math.min(top + plotHeight, Math.max(rawUpper, rawLower)))
      context.fillStyle = 'rgba(95, 61, 196, 0.12)'
      context.fillRect(left, bandTop, plotWidth, bandBottom - bandTop)
      context.save()
      context.strokeStyle = '#5f3dc4'
      context.lineWidth = 1.8
      context.setLineDash([4, 4])
      context.beginPath()
      context.moveTo(left, fitLineY)
      context.lineTo(left + plotWidth, fitLineY)
      context.stroke()
      context.restore()
      context.fillStyle = '#5f3dc4'
      context.font = '600 11px system-ui, sans-serif'
      context.textAlign = 'right'
      context.textBaseline = 'bottom'
      let fitLabelY = fitLineY - 3
      if (fitLabelY < top + 12) fitLabelY = fitLineY + 14
      context.fillText(
        'p_c(' + INFINITY + ') = ' + fit.pc_infinity.toFixed(5) + ' ' + PLUS_MINUS + ' ' + fit.pc_infinity_error.toFixed(5),
        left + plotWidth - 6,
        fitLabelY,
      )
    }

    for (let index = 0; index < included.length; index++) {
      let point = included[index]
      if (point.pc === null) continue
      let x = xFor(point.L)
      let y = Math.max(top, Math.min(top + plotHeight, yFor(point.pc)))
      if (point.pc_error !== null && Number.isFinite(point.pc_error) && point.pc_error > 0) {
        let lowValue = Math.max(0, point.pc - point.pc_error)
        let highValue = Math.min(1, point.pc + point.pc_error)
        let yLow = Math.max(top, Math.min(top + plotHeight, yFor(lowValue)))
        let yHigh = Math.max(top, Math.min(top + plotHeight, yFor(highValue)))
        context.strokeStyle = point.color
        context.lineWidth = 1.4
        context.beginPath()
        context.moveTo(x, yHigh)
        context.lineTo(x, yLow)
        context.moveTo(x - 4, yHigh)
        context.lineTo(x + 4, yHigh)
        context.moveTo(x - 4, yLow)
        context.lineTo(x + 4, yLow)
        context.stroke()
      }
      context.beginPath()
      context.arc(x, y, 4.2, 0, Math.PI * 2)
      context.fillStyle = point.color
      context.fill()
      context.strokeStyle = '#ffffff'
      context.lineWidth = 1.3
      context.stroke()
    }

    if (!fit) {
      context.fillStyle = '#8a5a00'
      context.font = '600 12px system-ui, sans-serif'
      context.textAlign = 'center'
      context.textBaseline = 'top'
      context.fillText(group.message, left + plotWidth / 2, top + 8)
    }
  }

  function renderConvergenceGroups(): void {
    let groups = scaling ? scaling.groups : []
    convergenceEmpty.hidden = groups.length > 0
    let wanted = new Set<string>()
    for (let index = 0; index < groups.length; index++) wanted.add(groups[index].aspect)
    for (let entry of Array.from(convergencePanels.entries())) {
      if (!wanted.has(entry[0])) {
        if (entry[1].root.parentNode) entry[1].root.parentNode.removeChild(entry[1].root)
        convergencePanels.delete(entry[0])
      }
    }
    for (let index = 0; index < groups.length; index++) {
      let group = groups[index]
      let panel = convergencePanels.get(group.aspect)
      if (!panel) {
        let root = document.createElement('div')
        root.className = 'convergence-panel'
        let title = document.createElement('div')
        title.className = 'convergence-panel-title'
        let canvas = document.createElement('canvas')
        canvas.className = 'chart-canvas'
        let context = setupHiDpiCanvas(canvas, CONVERGENCE_PANEL_WIDTH, CONVERGENCE_PANEL_HEIGHT)
        let summary = document.createElement('div')
        summary.className = 'convergence-panel-summary'
        root.appendChild(title)
        root.appendChild(canvas)
        root.appendChild(summary)
        panel = { root: root, title: title, canvas: canvas, context: context, summary: summary }
        convergencePanels.set(group.aspect, panel)
      }
      if (convergenceGroups.children[index] !== panel.root) {
        convergenceGroups.insertBefore(panel.root, convergenceGroups.children[index] || null)
      }
      let limitText = group.fit
        ? '\u2192 p_c(' + INFINITY + ') \u2248 ' + group.fit.pc_infinity.toFixed(5) + ' ' + PLUS_MINUS + ' ' + group.fit.pc_infinity_error.toFixed(5)
        : '\u2192 ' + group.message
      setText(panel.title, 'aspect ' + group.aspect + ' (' + group.orientation + ') ' + limitText)
      if (group.fit) {
        let summaryParts = [
          'slope a = ' + group.fit.slope.toFixed(5),
          'RMS residual ' + group.fit.residual_rms.toFixed(5),
          group.fit.points_used + ' pools',
          'L = sqrt(w\u00d7h)',
          NU + ' = 4/3',
        ]
        if (group.reference !== null) summaryParts.push('reference ' + (group.reference as number).toFixed(11))
        setText(panel.summary, summaryParts.join(' ' + MIDDLE_DOT + ' '))
      } else {
        setText(
          panel.summary,
          'need 3 distinct sizes of this aspect ratio (have ' + group.distinct_sizes + ')',
        )
      }
      drawConvergenceGroup(panel.context, group)
    }
  }

  function renderAll(): void {
    renderCounts()
    renderPools()
    renderSamplers()
    renderSeries()
    renderCurveLegend()
    drawCurve()
    renderConvergenceGroups()
  }

  function markDirty(): void {
    dirty = true
  }

  function applyPayload(data: any): void {
    if (!data) return
    if (data.sampler) samplers.set(data.sampler.id, data.sampler)
    if (data.pool) pools.set(data.pool.key, data.pool)
    if (data.scaling) scaling = data.scaling as ScalingResult
    if (Array.isArray(data.series)) seriesList = data.series as SeriesSummary[]
    if (data.id && data.ok) samplers.delete(data.id)
    markDirty()
  }

  function connectEvents(): void {
    streamStatus.textContent = 'connecting'
    streamStatus.classList.remove('is-live')
    let source = new EventSource('/api/events')
    source.onopen = function () {
      streamStatus.textContent = 'live'
      streamStatus.classList.add('is-live')
    }
    source.onerror = function () {
      streamStatus.textContent = 'reconnecting'
      streamStatus.classList.remove('is-live')
    }
    source.addEventListener('snapshot', function (event: Event) {
      let data = JSON.parse((event as MessageEvent).data)
      samplers = new Map<string, SamplerSummary>()
      pools = new Map<string, PoolSummary>()
      for (let index = 0; index < data.samplers.length; index++) {
        let sampler = data.samplers[index] as SamplerSummary
        samplers.set(sampler.id, sampler)
      }
      for (let index = 0; index < data.pools.length; index++) {
        let pool = data.pools[index] as PoolSummary
        pools.set(pool.key, pool)
      }
      scaling = data.scaling as ScalingResult
      seriesList = Array.isArray(data.series) ? (data.series as SeriesSummary[]) : []
      markDirty()
    })
    source.addEventListener('added', function (event: Event) {
      applyPayload(JSON.parse((event as MessageEvent).data))
    })
    source.addEventListener('update', function (event: Event) {
      applyPayload(JSON.parse((event as MessageEvent).data))
    })
    source.addEventListener('removed', function (event: Event) {
      let data = JSON.parse((event as MessageEvent).data)
      samplers.delete(data.id)
      if (data.pool) pools.set(data.pool.key, data.pool)
      if (data.scaling) scaling = data.scaling as ScalingResult
      markDirty()
    })
    source.addEventListener('frame', function (event: Event) {
      let data = JSON.parse((event as MessageEvent).data)
      let sampler = samplers.get(data.id)
      if (!sampler) return
      sampler.trials_done = data.frame.trials_done
      sampler.elapsed_ms = data.frame.elapsed_ms
      if (data.status) sampler.status = data.status
      markDirty()
    })
    source.addEventListener('series', function (event: Event) {
      let data = JSON.parse((event as MessageEvent).data)
      if (data.sampler) samplers.set(data.sampler.id, data.sampler)
      if (data.pool) pools.set(data.pool.key, data.pool)
      if (data.scaling) scaling = data.scaling as ScalingResult
      if (Array.isArray(data.series)) seriesList = data.series as SeriesSummary[]
      markDirty()
    })
  }

  async function handleSamplerAction(id: string, action: string): Promise<void> {
    let key = id + ':' + action
    if (pendingActions.has(key)) return
    pendingActions.add(key)
    setDashboardMessage('')
    markDirty()
    try {
      let url =
        action === 'remove'
          ? '/api/samplers/' + encodeURIComponent(id)
          : '/api/samplers/' + encodeURIComponent(id) + '/' + action
      let method = action === 'remove' ? 'DELETE' : 'POST'
      let response = await fetch(url, { method: method })
      let data = await response.json().catch(function () {
        return null
      })
      if (!response.ok) {
        setDashboardMessage((data && data.error) || 'Request failed (' + response.status + ')')
      } else {
        applyPayload(data)
      }
    } catch (error) {
      setDashboardMessage('Request failed: ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      pendingActions.delete(key)
      markDirty()
    }
  }

  samplersBody.addEventListener('click', function (event: Event) {
    let target = event.target as HTMLElement | null
    let button = target ? (target.closest('button[data-action]') as HTMLButtonElement | null) : null
    if (!button) return
    let id = button.dataset.id
    let action = button.dataset.action
    if (id && action) handleSamplerAction(id, action)
  })

  function showSweepFields(): void {
    let show = modeSelect.value === 'sweep'
    for (let index = 0; index < sweepFields.length; index++) {
      sweepFields[index].hidden = !show
    }
  }

  addSamplerButton.addEventListener('click', function () {
    addPanel.hidden = !addPanel.hidden
    if (!addPanel.hidden) widthInput.focus()
  })

  formCancelButton.addEventListener('click', function () {
    addPanel.hidden = true
    formMessage.textContent = ''
  })

  modeSelect.addEventListener('change', showSweepFields)

  addForm.addEventListener('submit', async function (event: SubmitEvent) {
    event.preventDefault()
    if (formAddButton.disabled) return
    formMessage.textContent = ''
    let mode = modeSelect.value
    let payload: Record<string, unknown> = {
      mode: mode,
      width: Number(widthInput.value),
      height: Number(heightInput.value),
      connectivity: Number(connectivitySelect.value),
    }
    let seedText = seedInput.value.trim()
    if (seedText !== '') payload.seed = Number(seedText)
    let capValue = Number(capInput.value || '0')
    if (capValue > 0) payload.trials = capValue
    if (mode === 'sweep') {
      payload.pMin = Number(pMinInput.value)
      payload.pMax = Number(pMaxInput.value)
      payload.pStep = Number(pStepInput.value)
    }
    formAddButton.disabled = true
    try {
      let response = await fetch('/api/samplers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      let data = await response.json().catch(function () {
        return null
      })
      if (!response.ok) {
        formMessage.textContent = (data && data.error) || 'Failed to add sampler (' + response.status + ')'
        return
      }
      applyPayload(data)
      seedInput.value = ''
    } catch (error) {
      formMessage.textContent = 'Request failed: ' + (error instanceof Error ? error.message : String(error))
    } finally {
      formAddButton.disabled = false
    }
  })

  addSeriesButton.addEventListener('click', async function () {
    if (addSeriesButton.disabled) return
    addSeriesButton.disabled = true
    setDashboardMessage('')
    try {
      for (let index = 0; index < SERIES_SIZES.length; index++) {
        let size = SERIES_SIZES[index]
        let response = await fetch('/api/samplers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'order', width: size, height: size, connectivity: 4 }),
        })
        let data = await response.json().catch(function () {
          return null
        })
        if (!response.ok) {
          setDashboardMessage((data && data.error) || 'Failed to add size series (' + response.status + ')')
          break
        }
        applyPayload(data)
      }
    } catch (error) {
      setDashboardMessage('Request failed: ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      addSeriesButton.disabled = false
      markDirty()
    }
  })

  async function handleSeriesStop(id: string): Promise<void> {
    let key = 'series:' + id + ':stop'
    if (pendingActions.has(key)) return
    pendingActions.add(key)
    setDashboardMessage('')
    markDirty()
    try {
      let response = await fetch('/api/series/' + encodeURIComponent(id), { method: 'DELETE' })
      let data = await response.json().catch(function () {
        return null
      })
      if (!response.ok) {
        setDashboardMessage((data && data.error) || 'Failed to stop ladder (' + response.status + ')')
      } else {
        applyPayload(data)
      }
    } catch (error) {
      setDashboardMessage('Request failed: ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      pendingActions.delete(key)
      markDirty()
    }
  }

  seriesListElement.addEventListener('click', function (event: Event) {
    let target = event.target as HTMLElement | null
    let button = target ? (target.closest('button[data-series-action]') as HTMLButtonElement | null) : null
    if (!button) return
    let id = button.dataset.seriesId
    let action = button.dataset.seriesAction
    if (id && action === 'stop') handleSeriesStop(id)
  })

  ladderForm.addEventListener('submit', async function (event: SubmitEvent) {
    event.preventDefault()
    if (startLadderButton.disabled) return
    ladderMessage.textContent = ''
    let payload: Record<string, unknown> = {
      start: Number(ladderStartInput.value),
      pattern: 'double',
      tolerance: Number(ladderToleranceInput.value),
      window: Number(ladderWindowInput.value),
      consecutive: Number(ladderConsecutiveInput.value),
      minTrials: Number(ladderMinTrialsInput.value),
      connectivity: Number(ladderConnectivitySelect.value),
    }
    let seedText = ladderSeedInput.value.trim()
    if (seedText !== '') payload.seed = Number(seedText)
    startLadderButton.disabled = true
    try {
      let response = await fetch('/api/series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      let data = await response.json().catch(function () {
        return null
      })
      if (!response.ok) {
        ladderMessage.textContent = (data && data.error) || 'Failed to start ladder (' + response.status + ')'
        return
      }
      if (data.sampler) samplers.set(data.sampler.id, data.sampler)
      if (data.pool) pools.set(data.pool.key, data.pool)
      if (data.scaling) scaling = data.scaling as ScalingResult
      if (data.series && !Array.isArray(data.series)) {
        let single = data.series as SeriesSummary
        let exists = false
        for (let index = 0; index < seriesList.length; index++) {
          if (seriesList[index].id === single.id) exists = true
        }
        if (!exists) seriesList = seriesList.concat([single])
      }
      ladderSeedInput.value = ''
      markDirty()
    } catch (error) {
      ladderMessage.textContent = 'Request failed: ' + (error instanceof Error ? error.message : String(error))
    } finally {
      startLadderButton.disabled = false
      markDirty()
    }
  })

  window.setInterval(function () {
    if (!dirty) return
    dirty = false
    renderAll()
  }, RENDER_INTERVAL_MS)

  showSweepFields()
  renderAll()
  connectEvents()
})()
