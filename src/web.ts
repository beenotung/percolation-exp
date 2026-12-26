;(function () {
  'use strict'

  let REFERENCE_PC = 0.59274621
  let EMPTY_COLOR = '#e9ecef'
  let FILLED_COLOR = '#4c6ef5'
  let SPANNING_COLOR = '#f76707'
  let GRID_CANVAS_SIZE = 560

  let CURVE_CANVAS_WIDTH = 900
  let CURVE_CANVAS_HEIGHT = 460
  let CURVE_X_MIN = 0.4
  let CURVE_X_MAX = 0.8
  let CURVE_P_MIN = 0.42
  let CURVE_P_MAX = 0.78
  let CURVE_P_STEP = 0.02
  let CURVE_SEED = 20261226
  let CHUNK_BUDGET_MS = 12

  type CurveConfig = {
    size: number
    trials: number
    color: string
  }

  type CurveResult = {
    size: number
    trials: number
    color: string
    pc: number
    samples: ProbabilitySample[]
  }

  type SweepJob = {
    configIndex: number
    p: number
    trials: number
    seed: number
  }

  type SweepRunner = {
    running: boolean
    jobs: SweepJob[]
    nextJob: number
    samples: ProbabilitySample[][]
    startedAt: number
  }

  type GridUiState = {
    size: number
    p: number
    connectivity: 4 | 8
    speed: number
    target: Uint8Array
    order: Int32Array
    orderLength: number
    revealed: number
    current: Uint8Array
    spans: boolean
    cluster: Uint8Array
    playing: boolean
    accumulator: number
    lastTimestamp: number
    seedCounter: number
  }

  let CURVE_CONFIGS: CurveConfig[] = [
    { size: 16, trials: 100, color: '#4263eb' },
    { size: 32, trials: 80, color: '#0ca678' },
    { size: 64, trials: 60, color: '#ae3ec9' },
    { size: 96, trials: 40, color: '#e8590c' },
  ]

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

  // Grid view

  let gridCanvas = byId<HTMLCanvasElement>('grid-canvas')
  let gridContext = setupHiDpiCanvas(gridCanvas, GRID_CANVAS_SIZE, GRID_CANVAS_SIZE)
  let playButton = byId<HTMLButtonElement>('play-button')
  let resetButton = byId<HTMLButtonElement>('reset-button')
  let pSlider = byId<HTMLInputElement>('p-slider')
  let pValue = byId<HTMLOutputElement>('p-value')
  let sizeSlider = byId<HTMLInputElement>('size-slider')
  let sizeValue = byId<HTMLOutputElement>('size-value')
  let speedSlider = byId<HTMLInputElement>('speed-slider')
  let speedValue = byId<HTMLOutputElement>('speed-value')
  let connectivityToggle = byId<HTMLInputElement>('connectivity-toggle')
  let fillReadout = byId<HTMLElement>('fill-readout')
  let spanReadout = byId<HTMLElement>('span-readout')
  let targetReadout = byId<HTMLElement>('target-readout')

  let gridState: GridUiState = {
    size: Number(sizeSlider.value),
    p: Number(pSlider.value),
    connectivity: connectivityToggle.checked ? 8 : 4,
    speed: Number(speedSlider.value),
    target: new Uint8Array(0),
    order: new Int32Array(0),
    orderLength: 0,
    revealed: 0,
    current: new Uint8Array(0),
    spans: false,
    cluster: new Uint8Array(0),
    playing: false,
    accumulator: 0,
    lastTimestamp: 0,
    seedCounter: 0,
  }

  function speedToCellsPerSecond(speed: number): number {
    return 4 * Math.pow(500, (speed - 1) / 99)
  }

  function setupNewGrid(): void {
    let size = gridState.size
    let total = size * size
    let seed = (
      Math.imul(gridState.seedCounter, 0x9e3779b1) ^
      Math.imul(size, 0x85ebca6b) ^
      Math.round(gridState.p * 1e6)
    ) >>> 0
    gridState.seedCounter++
    let rng = Percolation.mulberry32(seed)
    let target = Percolation.makeGrid({
      width: size,
      height: size,
      p: gridState.p,
      rng: rng,
    })
    let filledCount = 0
    for (let index = 0; index < total; index++) {
      if (target[index]) filledCount++
    }
    let order = new Int32Array(filledCount)
    let cursor = 0
    for (let index = 0; index < total; index++) {
      if (target[index]) order[cursor++] = index
    }
    for (let index = filledCount - 1; index > 0; index--) {
      let swapIndex = Math.floor(rng() * (index + 1))
      let temporary = order[index]
      order[index] = order[swapIndex]
      order[swapIndex] = temporary
    }
    gridState.target = target
    gridState.order = order
    gridState.orderLength = filledCount
    gridState.revealed = 0
    gridState.current = new Uint8Array(total)
    gridState.cluster = new Uint8Array(total)
    gridState.spans = false
    gridState.accumulator = 0
    gridState.lastTimestamp = 0
    gridState.playing = filledCount > 0
    drawGrid()
    updateGridReadout()
  }

  function drawGrid(): void {
    let size = gridState.size
    let total = size * size
    let cellSize = GRID_CANVAS_SIZE / size
    let gap = cellSize >= 7 ? 1 : 0
    gridContext.fillStyle = EMPTY_COLOR
    gridContext.fillRect(0, 0, GRID_CANVAS_SIZE, GRID_CANVAS_SIZE)
    gridContext.fillStyle = FILLED_COLOR
    for (let index = 0; index < total; index++) {
      if (!gridState.current[index] || gridState.cluster[index]) continue
      let column = index % size
      let row = (index / size) | 0
      gridContext.fillRect(
        column * cellSize + gap * 0.5,
        row * cellSize + gap * 0.5,
        cellSize - gap,
        cellSize - gap,
      )
    }
    gridContext.fillStyle = SPANNING_COLOR
    for (let index = 0; index < total; index++) {
      if (!gridState.current[index] || !gridState.cluster[index]) continue
      let column = index % size
      let row = (index / size) | 0
      gridContext.fillRect(
        column * cellSize + gap * 0.5,
        row * cellSize + gap * 0.5,
        cellSize - gap,
        cellSize - gap,
      )
    }
  }

  function updateGridReadout(): void {
    let total = gridState.size * gridState.size
    let fraction = total > 0 ? gridState.revealed / total : 0
    fillReadout.textContent =
      gridState.revealed.toLocaleString() +
      ' / ' +
      total.toLocaleString() +
      ' (' +
      (fraction * 100).toFixed(1) +
      '%)'
    spanReadout.textContent = gridState.spans ? 'yes' : 'no'
    spanReadout.classList.toggle('is-spanning', gridState.spans)
    targetReadout.textContent = gridState.orderLength.toLocaleString() + ' / ' + total.toLocaleString()
    speedValue.textContent =
      Math.round(speedToCellsPerSecond(gridState.speed)).toLocaleString() + ' cells/s'
    if (gridState.playing) {
      playButton.textContent = 'Pause'
    } else if (gridState.orderLength > 0 && (gridState.spans || gridState.revealed >= gridState.orderLength)) {
      playButton.textContent = 'Replay'
    } else {
      playButton.textContent = 'Play'
    }
  }

  function evaluateGrid(): void {
    let result = Percolation.findSpanning({
      grid: gridState.current,
      width: gridState.size,
      height: gridState.size,
      connectivity: gridState.connectivity,
    })
    gridState.spans = result.spans
    gridState.cluster = result.cluster
    if (gridState.spans || gridState.revealed >= gridState.orderLength) {
      gridState.playing = false
    }
    drawGrid()
    updateGridReadout()
  }

  function handlePlayClick(): void {
    if (gridState.orderLength === 0) return
    if (gridState.spans || gridState.revealed >= gridState.orderLength) {
      setupNewGrid()
      return
    }
    gridState.playing = !gridState.playing
    gridState.lastTimestamp = 0
    gridState.accumulator = 0
    updateGridReadout()
  }

  function frame(timestamp: number): void {
    if (gridState.lastTimestamp === 0) gridState.lastTimestamp = timestamp
    let elapsed = (timestamp - gridState.lastTimestamp) / 1000
    gridState.lastTimestamp = timestamp
    if (elapsed < 0) elapsed = 0
    if (elapsed > 0.1) elapsed = 0.1
    if (gridState.playing) {
      gridState.accumulator += elapsed * speedToCellsPerSecond(gridState.speed)
      let steps = Math.floor(gridState.accumulator)
      if (steps >= 1) {
        gridState.accumulator -= steps
        let changed = false
        while (steps > 0 && gridState.revealed < gridState.orderLength) {
          gridState.current[gridState.order[gridState.revealed]] = 1
          gridState.revealed++
          steps--
          changed = true
        }
        if (changed) {
          evaluateGrid()
        }
      }
    }
    window.requestAnimationFrame(frame)
  }

  playButton.addEventListener('click', handlePlayClick)
  resetButton.addEventListener('click', function () {
    setupNewGrid()
  })
  pSlider.addEventListener('input', function () {
    gridState.p = Number(pSlider.value)
    pValue.textContent = gridState.p.toFixed(3)
    setupNewGrid()
  })
  sizeSlider.addEventListener('input', function () {
    gridState.size = Number(sizeSlider.value)
    sizeValue.textContent = String(gridState.size)
    setupNewGrid()
  })
  speedSlider.addEventListener('input', function () {
    gridState.speed = Number(speedSlider.value)
    updateGridReadout()
  })
  connectivityToggle.addEventListener('change', function () {
    gridState.connectivity = connectivityToggle.checked ? 8 : 4
    evaluateGrid()
  })

  // Curve view

  let runSweepButton = byId<HTMLButtonElement>('run-sweep-button')
  let progressBar = byId<HTMLProgressElement>('sweep-progress')
  let progressText = byId<HTMLSpanElement>('sweep-progress-text')
  let curveCanvas = byId<HTMLCanvasElement>('curve-canvas')
  let curveContext = setupHiDpiCanvas(curveCanvas, CURVE_CANVAS_WIDTH, CURVE_CANVAS_HEIGHT)
  let curveResultsList = byId<HTMLUListElement>('curve-results')

  let sweepRunner: SweepRunner = {
    running: false,
    jobs: [],
    nextJob: 0,
    samples: [],
    startedAt: 0,
  }
  let curveResults: CurveResult[] = []

  function buildSweepJobs(): SweepJob[] {
    let jobs: SweepJob[] = []
    let pointCount = Math.floor((CURVE_P_MAX - CURVE_P_MIN) / CURVE_P_STEP + 1e-9) + 1
    for (let configIndex = 0; configIndex < CURVE_CONFIGS.length; configIndex++) {
      let config = CURVE_CONFIGS[configIndex]
      for (let pointIndex = 0; pointIndex < pointCount; pointIndex++) {
        let p = Math.round((CURVE_P_MIN + pointIndex * CURVE_P_STEP) * 1e6) / 1e6
        jobs.push({
          configIndex: configIndex,
          p: p,
          trials: config.trials,
          seed: CURVE_SEED + config.size,
        })
      }
    }
    return jobs
  }

  function runSweep(): void {
    if (sweepRunner.running) return
    let jobs = buildSweepJobs()
    sweepRunner.running = true
    sweepRunner.jobs = jobs
    sweepRunner.nextJob = 0
    sweepRunner.samples = CURVE_CONFIGS.map(function () {
      return []
    })
    sweepRunner.startedAt = performance.now()
    curveResults = []
    renderCurveResults()
    runSweepButton.disabled = true
    progressBar.max = jobs.length
    progressBar.value = 0
    progressText.textContent = 'samples ' + (0).toLocaleString() + ' / ' + jobs.length.toLocaleString() + ' · 0.0 s'
    drawCurve()
    window.setTimeout(processSweepChunk, 0)
  }

  function processSweepChunk(): void {
    let chunkStart = performance.now()
    while (
      sweepRunner.nextJob < sweepRunner.jobs.length &&
      performance.now() - chunkStart < CHUNK_BUDGET_MS
    ) {
      let job = sweepRunner.jobs[sweepRunner.nextJob]
      sweepRunner.nextJob++
      let config = CURVE_CONFIGS[job.configIndex]
      let probability = Percolation.spanProbability({
        size: config.size,
        p: job.p,
        trials: job.trials,
        connectivity: 4,
        seed: job.seed,
      })
      sweepRunner.samples[job.configIndex].push({ p: job.p, probability: probability })
    }
    let done = sweepRunner.nextJob
    let total = sweepRunner.jobs.length
    let elapsed = (performance.now() - sweepRunner.startedAt) / 1000
    progressBar.value = done
    progressText.textContent =
      'samples ' + done.toLocaleString() + ' / ' + total.toLocaleString() + ' · ' + elapsed.toFixed(1) + ' s'
    if (sweepRunner.nextJob < total) {
      window.setTimeout(processSweepChunk, 0)
      return
    }
    finishSweep(elapsed)
  }

  function finishSweep(elapsed: number): void {
    let results: CurveResult[] = []
    for (let configIndex = 0; configIndex < CURVE_CONFIGS.length; configIndex++) {
      let config = CURVE_CONFIGS[configIndex]
      let samples = sweepRunner.samples[configIndex].slice().sort(function (left, right) {
        return left.p - right.p
      })
      results.push({
        size: config.size,
        trials: config.trials,
        color: config.color,
        pc: Percolation.crossingP(samples),
        samples: samples,
      })
    }
    curveResults = results
    sweepRunner.running = false
    runSweepButton.disabled = false
    progressBar.value = sweepRunner.jobs.length
    progressText.textContent =
      'done · samples ' +
      sweepRunner.jobs.length.toLocaleString() +
      ' / ' +
      sweepRunner.jobs.length.toLocaleString() +
      ' · ' +
      elapsed.toFixed(1) +
      ' s'
    renderCurveResults()
    drawCurve()
  }

  function renderCurveResults(): void {
    while (curveResultsList.firstChild) {
      curveResultsList.removeChild(curveResultsList.firstChild)
    }
    for (let index = 0; index < curveResults.length; index++) {
      let result = curveResults[index]
      let item = document.createElement('li')
      let swatch = document.createElement('span')
      swatch.className = 'legend-swatch'
      swatch.style.backgroundColor = result.color
      let name = document.createElement('span')
      name.textContent = 'L = ' + result.size + ' (' + result.trials + ' trials)'
      let value = document.createElement('strong')
      value.textContent = 'measured crossing ' + result.pc.toFixed(5)
      item.appendChild(swatch)
      item.appendChild(name)
      item.appendChild(value)
      curveResultsList.appendChild(item)
    }
  }

  function drawCurve(): void {
    let context = curveContext
    let logicalWidth = CURVE_CANVAS_WIDTH
    let logicalHeight = CURVE_CANVAS_HEIGHT
    context.clearRect(0, 0, logicalWidth, logicalHeight)
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, logicalWidth, logicalHeight)

    let marginLeft = 68
    let marginRight = 24
    let marginTop = 30
    let marginBottom = 52
    let plotWidth = logicalWidth - marginLeft - marginRight
    let plotHeight = logicalHeight - marginTop - marginBottom
    let left = marginLeft
    let top = marginTop

    function xFor(p: number): number {
      return left + ((p - CURVE_X_MIN) / (CURVE_X_MAX - CURVE_X_MIN)) * plotWidth
    }
    function yFor(probability: number): number {
      return top + (1 - probability) * plotHeight
    }

    context.fillStyle = '#f8f9fa'
    context.fillRect(left, top, plotWidth, plotHeight)
    context.font = '12px system-ui, sans-serif'

    let yTicks = [0, 0.25, 0.5, 0.75, 1]
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    for (let index = 0; index < yTicks.length; index++) {
      let tick = yTicks[index]
      let y = yFor(tick)
      context.strokeStyle = tick === 0.5 ? '#adb5bd' : '#e9ecef'
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + plotWidth, y)
      context.stroke()
      context.fillStyle = '#495057'
      context.fillText(tick.toFixed(tick === 0 || tick === 1 ? 0 : 2), left - 10, y)
    }

    context.textAlign = 'center'
    context.textBaseline = 'top'
    let xTickCount = Math.round((CURVE_X_MAX - CURVE_X_MIN) / 0.05)
    for (let index = 0; index <= xTickCount; index++) {
      let p = CURVE_X_MIN + index * 0.05
      let x = xFor(p)
      context.strokeStyle = '#e9ecef'
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(x, top)
      context.lineTo(x, top + plotHeight)
      context.stroke()
      context.fillStyle = '#495057'
      context.fillText(p.toFixed(2), x, top + plotHeight + 8)
    }

    context.fillStyle = '#343a40'
    context.font = '13px system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    context.fillText('fill probability p', left + plotWidth / 2, top + plotHeight + 32)
    context.save()
    context.translate(18, top + plotHeight / 2)
    context.rotate(-Math.PI / 2)
    context.textBaseline = 'middle'
    context.fillText('spanning probability', 0, 0)
    context.restore()

    let referenceX = xFor(REFERENCE_PC)
    context.save()
    context.strokeStyle = '#212529'
    context.lineWidth = 1.5
    context.setLineDash([5, 4])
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

    if (curveResults.length === 0) {
      context.fillStyle = '#5c6b7a'
      context.font = '14px system-ui, sans-serif'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(
        'Press "Run sweep" to measure spanning probability vs p.',
        left + plotWidth / 2,
        top + plotHeight / 2,
      )
      return
    }

    for (let resultIndex = 0; resultIndex < curveResults.length; resultIndex++) {
      let result = curveResults[resultIndex]
      context.strokeStyle = result.color
      context.lineWidth = 2
      context.beginPath()
      for (let sampleIndex = 0; sampleIndex < result.samples.length; sampleIndex++) {
        let sample = result.samples[sampleIndex]
        let x = xFor(sample.p)
        let y = yFor(sample.probability)
        if (sampleIndex === 0) context.moveTo(x, y)
        else context.lineTo(x, y)
      }
      context.stroke()
      context.fillStyle = result.color
      for (let sampleIndex = 0; sampleIndex < result.samples.length; sampleIndex++) {
        let sample = result.samples[sampleIndex]
        context.beginPath()
        context.arc(xFor(sample.p), yFor(sample.probability), 2.5, 0, Math.PI * 2)
        context.fill()
      }
    }

    let crossingY = yFor(0.5)
    for (let resultIndex = 0; resultIndex < curveResults.length; resultIndex++) {
      let result = curveResults[resultIndex]
      if (!Number.isFinite(result.pc) || result.pc < CURVE_X_MIN || result.pc > CURVE_X_MAX) continue
      let crossingX = xFor(result.pc)
      context.beginPath()
      context.arc(crossingX, crossingY, 5, 0, Math.PI * 2)
      context.fillStyle = '#ffffff'
      context.fill()
      context.strokeStyle = result.color
      context.lineWidth = 2.5
      context.stroke()
    }

    context.font = '600 12px system-ui, sans-serif'
    context.textBaseline = 'middle'
    for (let resultIndex = 0; resultIndex < curveResults.length; resultIndex++) {
      let result = curveResults[resultIndex]
      if (!Number.isFinite(result.pc) || result.pc < CURVE_X_MIN || result.pc > CURVE_X_MAX) continue
      let crossingX = xFor(result.pc)
      let labelY = crossingY - 16 - resultIndex * 18
      let placeRight = resultIndex % 2 === 0
      let labelX = crossingX + (placeRight ? 12 : -12)
      let label = 'L=' + result.size + '  ' + result.pc.toFixed(4)
      context.textAlign = placeRight ? 'left' : 'right'
      let textWidth = context.measureText(label).width
      let boxX = placeRight ? labelX - 4 : labelX - textWidth - 4
      context.strokeStyle = result.color
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(crossingX, crossingY - 6)
      context.lineTo(labelX, labelY + 9)
      context.stroke()
      context.fillStyle = 'rgba(255, 255, 255, 0.88)'
      context.fillRect(boxX, labelY - 9, textWidth + 8, 18)
      context.fillStyle = result.color
      context.fillText(label, labelX, labelY)
    }
  }

  runSweepButton.addEventListener('click', runSweep)

  pValue.textContent = gridState.p.toFixed(3)
  sizeValue.textContent = String(gridState.size)
  setupNewGrid()
  drawCurve()
  window.requestAnimationFrame(frame)
})()
