;(function () {
  'use strict'

  let REFERENCE_PC = 0.59274621
  let SERIES_SIZES = [16, 32, 64, 128, 256]
  let RENDER_INTERVAL_MS = 100
  let CURVE_WIDTH = 900
  let CURVE_HEIGHT = 440
  let CONVERGENCE_WIDTH = 900
  let CONVERGENCE_HEIGHT = 380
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

  let curveCanvas = byId<HTMLCanvasElement>('curve-canvas')
  let curveContext = setupHiDpiCanvas(curveCanvas, CURVE_WIDTH, CURVE_HEIGHT)
  let curveLegend = byId<HTMLUListElement>('curve-legend')
  let convergenceCanvas = byId<HTMLCanvasElement>('convergence-canvas')
  let convergenceContext = setupHiDpiCanvas(convergenceCanvas, CONVERGENCE_WIDTH, CONVERGENCE_HEIGHT)
  let convergenceSummary = byId<HTMLParagraphElement>('convergence-summary')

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

  function renderCounts(): void {
    countSummary.textContent =
      countLabel(samplers.size, 'sampler', 'samplers') + ', ' + countLabel(pools.size, 'pool', 'pools')
  }

  function renderPools(): void {
    while (poolsBody.firstChild) poolsBody.removeChild(poolsBody.firstChild)
    let hasPools = pools.size > 0
    poolsEmpty.hidden = hasPools
    poolsTableWrap.hidden = !hasPools
    if (!hasPools) {
      poolsEmpty.textContent =
        samplers.size === 0
          ? 'No samplers yet. Use "+ Add sampler" or "+ size series" to start.'
          : 'No pools yet. Samplers in fixed mode do not contribute to a pool.'
      return
    }
    for (let pool of pools.values()) {
      let row = document.createElement('tr')
      let poolCell = document.createElement('td')
      let poolWrap = document.createElement('span')
      poolWrap.className = 'pool-cell'
      let dot = document.createElement('span')
      dot.className = 'color-dot'
      dot.style.backgroundColor = pool.color
      let key = document.createElement('span')
      key.className = 'pool-key'
      key.textContent = pool.key
      poolWrap.appendChild(dot)
      poolWrap.appendChild(key)
      poolCell.appendChild(poolWrap)
      row.appendChild(poolCell)
      row.appendChild(createCell(formatShape(pool.width, pool.height)))
      row.appendChild(createCell(pool.mode))
      row.appendChild(createCell(pool.connectivity + '-neigh'))
      let samplerText =
        pool.sampler_ids.length === 0
          ? '0 ' + MIDDLE_DOT + ' samples kept'
          : pool.sampler_ids.join(', ') + ' (' + pool.active_samplers + ' running)'
      row.appendChild(createCell(samplerText))
      row.appendChild(createCell(pool.trials_done.toLocaleString(), 'num'))
      let meanCell = document.createElement('td')
      meanCell.className = 'num'
      if (pool.stats) {
        meanCell.textContent = formatMeanStderr(pool.stats)
        meanCell.title =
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
          formatStat(pool.stats.p90)
      } else {
        meanCell.textContent = 'p_c ' + formatPc(pool.pc, pool.pc_error)
        meanCell.title = 'Bernoulli sweep pool: p_c from the 0.5 crossing; f* distribution stats do not apply'
      }
      row.appendChild(meanCell)
      row.appendChild(createCell(pool.stats ? formatStat(pool.stats.median) : '\u2014', 'num'))
      row.appendChild(createCell(pool.stats ? formatStat(pool.stats.std) : '\u2014', 'num'))
      row.appendChild(createCell(pool.stats ? formatStat(pool.stats.min) : '\u2014', 'num'))
      row.appendChild(createCell(pool.stats ? formatStat(pool.stats.max) : '\u2014', 'num'))
      row.appendChild(createCell(formatRate(poolRate(pool.key)), 'num'))
      poolsBody.appendChild(row)
    }
  }

  function addActionButton(group: HTMLElement, id: string, action: string, label: string): void {
    let button = document.createElement('button')
    button.type = 'button'
    button.className = 'small'
    button.dataset.action = action
    button.dataset.id = id
    button.textContent = label
    button.disabled = pendingActions.has(id + ':' + action)
    group.appendChild(button)
  }

  function renderSamplers(): void {
    while (samplersBody.firstChild) samplersBody.removeChild(samplersBody.firstChild)
    let hasSamplers = samplers.size > 0
    samplersEmpty.hidden = hasSamplers
    samplersTableWrap.hidden = !hasSamplers
    if (!hasSamplers) return
    for (let sampler of samplers.values()) {
      let row = document.createElement('tr')
      row.title =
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
          : '')

      let idCell = document.createElement('td')
      let idWrap = document.createElement('span')
      idWrap.className = 'pool-cell'
      let dot = document.createElement('span')
      dot.className = 'color-dot'
      dot.style.backgroundColor = poolColor(sampler.pool_key)
      let idText = document.createElement('span')
      idText.textContent = sampler.id
      idWrap.appendChild(dot)
      idWrap.appendChild(idText)
      idCell.appendChild(idWrap)
      row.appendChild(idCell)

      let poolCell = document.createElement('td')
      let poolText = document.createElement('span')
      poolText.className = 'pool-key'
      poolText.textContent = sampler.pool_key || '\u2014'
      poolCell.appendChild(poolText)
      row.appendChild(poolCell)

      row.appendChild(createCell(formatShape(sampler.params.width, sampler.params.height)))
      row.appendChild(createCell(sampler.params.mode))
      row.appendChild(createCell(sampler.params.connectivity + '-neigh'))

      let statusCell = document.createElement('td')
      let badge = document.createElement('span')
      badge.className = 'status-badge status-' + sampler.status
      badge.textContent = sampler.status
      statusCell.appendChild(badge)
      if (sampler.error) {
        let errorText = document.createElement('span')
        errorText.className = 'error-text'
        errorText.textContent = sampler.error
        statusCell.appendChild(errorText)
      }
      row.appendChild(statusCell)

      row.appendChild(createCell(sampler.trials_done.toLocaleString(), 'num'))
      row.appendChild(createCell((sampler.elapsed_ms / 1000).toFixed(1) + ' s', 'num'))
      row.appendChild(createCell(formatPc(sampler.pc, sampler.pc_error), 'num'))

      let actionsCell = document.createElement('td')
      let group = document.createElement('div')
      group.className = 'action-group'
      if (sampler.status === 'running') {
        addActionButton(group, sampler.id, 'stop', 'Stop')
      } else if (sampler.status === 'stopped') {
        addActionButton(group, sampler.id, 'resume', 'Resume')
      }
      addActionButton(group, sampler.id, 'remove', 'Remove')
      actionsCell.appendChild(group)
      row.appendChild(actionsCell)

      samplersBody.appendChild(row)
    }
  }

  function renderCurveLegend(): void {
    while (curveLegend.firstChild) curveLegend.removeChild(curveLegend.firstChild)
    for (let pool of pools.values()) {
      let item = document.createElement('li')
      let dot = document.createElement('span')
      dot.className = 'color-dot'
      dot.style.backgroundColor = pool.color
      let text = document.createElement('span')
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
      text.textContent = label
      item.appendChild(dot)
      item.appendChild(text)
      curveLegend.appendChild(item)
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
    context.fillText('p_c = ' + REFERENCE_PC.toFixed(8), referenceX + 6, top + 6)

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

  function drawConvergence(): void {
    let context = convergenceContext
    let width = CONVERGENCE_WIDTH
    let height = CONVERGENCE_HEIGHT
    context.clearRect(0, 0, width, height)
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)

    let marginLeft = 70
    let marginRight = 28
    let marginTop = 32
    let marginBottom = 54
    let plotWidth = width - marginLeft - marginRight
    let plotHeight = height - marginTop - marginBottom
    let left = marginLeft
    let top = marginTop

    let points = scaling ? scaling.pools : []
    let included: ScalingPoint[] = []
    for (let index = 0; index < points.length; index++) {
      let point = points[index]
      if (point.included && point.pc !== null) included.push(point)
    }
    let fit = scaling ? scaling.fit : null

    let minSize = Infinity
    let maxSize = 0
    for (let index = 0; index < included.length; index++) {
      let size = included[index].width
      if (size < minSize) minSize = size
      if (size > maxSize) maxSize = size
    }
    if (maxSize === 0) {
      for (let index = 0; index < points.length; index++) {
        let size = points[index].width
        if (size < minSize) minSize = size
        if (size > maxSize) maxSize = size
      }
    }
    let xMin = 8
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

    let minValue = REFERENCE_PC
    let maxValue = REFERENCE_PC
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

    context.font = '12px system-ui, sans-serif'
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
      context.fillText(value.toFixed(3), left - 10, y)
    }

    let tickCandidates = [4, 8, 16, 32, 64, 128, 256, 512, 1024]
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
      context.fillText(String(tick), x, top + plotHeight + 8)
      tickCount++
    }
    if (tickCount === 0) {
      context.fillStyle = '#495057'
      context.textAlign = 'center'
      context.textBaseline = 'top'
      context.fillText(String(Math.round(minSize)), xFor(minSize), top + plotHeight + 8)
    }

    context.fillStyle = '#343a40'
    context.font = '13px system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    context.fillText('grid size L (log scale)', left + plotWidth / 2, top + plotHeight + 34)
    context.save()
    context.translate(20, top + plotHeight / 2)
    context.rotate(-Math.PI / 2)
    context.textBaseline = 'middle'
    context.fillText('p_c estimate', 0, 0)
    context.restore()

    let referenceY = yFor(REFERENCE_PC)
    context.save()
    context.strokeStyle = '#212529'
    context.lineWidth = 1.5
    context.setLineDash([6, 4])
    context.beginPath()
    context.moveTo(left, referenceY)
    context.lineTo(left + plotWidth, referenceY)
    context.stroke()
    context.restore()
    context.fillStyle = '#212529'
    context.font = '600 12px system-ui, sans-serif'
    context.textAlign = 'left'
    context.textBaseline = 'bottom'
    context.fillText('p_c = ' + REFERENCE_PC.toFixed(8), left + 8, referenceY - 4)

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
      context.lineWidth = 2
      context.setLineDash([4, 4])
      context.beginPath()
      context.moveTo(left, fitLineY)
      context.lineTo(left + plotWidth, fitLineY)
      context.stroke()
      context.restore()
      context.fillStyle = '#5f3dc4'
      context.font = '600 12px system-ui, sans-serif'
      context.textAlign = 'right'
      context.textBaseline = 'bottom'
      let fitLabelY = fitLineY - 4
      if (fitLabelY < top + 16) fitLabelY = fitLineY + 16
      context.fillText(
        'p_c(' + INFINITY + ') = ' + fit.pc_infinity.toFixed(5) + ' ' + PLUS_MINUS + ' ' + fit.pc_infinity_error.toFixed(5),
        left + plotWidth - 8,
        fitLabelY,
      )
    }

    for (let index = 0; index < included.length; index++) {
      let point = included[index]
      if (point.pc === null) continue
      let x = xFor(point.width)
      let y = Math.max(top, Math.min(top + plotHeight, yFor(point.pc)))
      if (point.pc_error !== null && Number.isFinite(point.pc_error) && point.pc_error > 0) {
        let lowValue = Math.max(0, point.pc - point.pc_error)
        let highValue = Math.min(1, point.pc + point.pc_error)
        let yLow = Math.max(top, Math.min(top + plotHeight, yFor(lowValue)))
        let yHigh = Math.max(top, Math.min(top + plotHeight, yFor(highValue)))
        context.strokeStyle = point.color
        context.lineWidth = 1.5
        context.beginPath()
        context.moveTo(x, yHigh)
        context.lineTo(x, yLow)
        context.moveTo(x - 5, yHigh)
        context.lineTo(x + 5, yHigh)
        context.moveTo(x - 5, yLow)
        context.lineTo(x + 5, yLow)
        context.stroke()
      }
      context.beginPath()
      context.arc(x, y, 5, 0, Math.PI * 2)
      context.fillStyle = point.color
      context.fill()
      context.strokeStyle = '#ffffff'
      context.lineWidth = 1.5
      context.stroke()
    }

    if (!fit) {
      let message = scaling ? scaling.message : 'need 3 sizes'
      context.fillStyle = '#8a5a00'
      context.font = '600 14px system-ui, sans-serif'
      context.textAlign = 'center'
      context.textBaseline = 'top'
      context.fillText(message, left + plotWidth / 2, top + 10)
    }
  }

  function renderConvergenceSummary(): void {
    if (!scaling) {
      convergenceSummary.textContent = 'need 3 sizes'
      return
    }
    let parts: string[] = []
    if (scaling.fit) {
      let fit = scaling.fit
      parts.push('p_c(' + INFINITY + ') = ' + fit.pc_infinity.toFixed(5) + ' ' + PLUS_MINUS + ' ' + fit.pc_infinity_error.toFixed(5))
      parts.push('slope a = ' + fit.slope.toFixed(5))
      parts.push('RMS residual ' + fit.residual_rms.toFixed(5))
      parts.push(fit.points_used + ' pools')
      parts.push(NU + ' = 4/3')
    } else {
      parts.push(scaling.message)
    }
    let ignored = 0
    for (let index = 0; index < scaling.pools.length; index++) {
      let reason = scaling.pools[index].reason
      if (reason && reason.indexOf('non-square') === 0) ignored++
    }
    if (ignored > 0) parts.push('ignored ' + ignored + ' non-square')
    convergenceSummary.textContent = parts.join(' ' + MIDDLE_DOT + ' ')
  }

  function renderAll(): void {
    renderCounts()
    renderPools()
    renderSamplers()
    renderCurveLegend()
    drawCurve()
    drawConvergence()
    renderConvergenceSummary()
  }

  function markDirty(): void {
    dirty = true
  }

  function applyPayload(data: any): void {
    if (!data) return
    if (data.sampler) samplers.set(data.sampler.id, data.sampler)
    if (data.pool) pools.set(data.pool.key, data.pool)
    if (data.scaling) scaling = data.scaling as ScalingResult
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

  window.setInterval(function () {
    if (!dirty) return
    dirty = false
    renderAll()
  }, RENDER_INTERVAL_MS)

  showSweepFields()
  renderAll()
  connectEvents()
})()
