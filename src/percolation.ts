;(function (root: any) {
  'use strict'

  let OFFSETS_4: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]
  let OFFSETS_8: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]

  function mulberry32(seed: number): PercolationRng {
    let state = seed >>> 0
    return function () {
      state = (state + 0x6d2b79f5) >>> 0
      let t = state
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  function seedForPoint(seed: number, p: number): number {
    let key = Math.round(p * 1e6) >>> 0
    return ((seed >>> 0) ^ Math.imul(key, 0x9e3779b1)) >>> 0
  }

  function resolveShape(options: GridShapeOptions): { width: number; height: number } {
    let width = options.width
    let height = options.height
    let size = options.size
    if (width === undefined) width = height !== undefined ? height : size
    if (height === undefined) height = width
    if (width === undefined || height === undefined) {
      throw new Error('Provide width/height or size')
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new Error('width and height must be positive integers')
    }
    return { width: width, height: height }
  }

  function makeGrid(options: MakeGridOptions): Uint8Array {
    let width = options.width
    let height = options.height
    let p = options.p
    let rng = options.rng
    let grid = new Uint8Array(width * height)
    for (let index = 0; index < grid.length; index++) {
      grid[index] = rng() < p ? 1 : 0
    }
    return grid
  }

  function findSpanning(options: FindSpanningOptions): SpanningResult {
    let grid = options.grid
    let width = options.width
    let height = options.height
    let offsets = options.connectivity === 8 ? OFFSETS_8 : OFFSETS_4
    let total = width * height
    let visitedTop = new Uint8Array(total)
    let queue = new Int32Array(total)
    let head = 0
    let tail = 0

    for (let x = 0; x < width; x++) {
      if (grid[x]) {
        visitedTop[x] = 1
        queue[tail++] = x
      }
    }

    let touchesBottom = false
    while (head < tail) {
      let index = queue[head++]
      let y = (index / width) | 0
      let cx = index - y * width
      if (y === height - 1) {
        touchesBottom = true
      }
      for (let n = 0; n < offsets.length; n++) {
        let nx = cx + offsets[n][0]
        let ny = y + offsets[n][1]
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
        let next = ny * width + nx
        if (grid[next] && !visitedTop[next]) {
          visitedTop[next] = 1
          queue[tail++] = next
        }
      }
    }

    if (!touchesBottom) {
      visitedTop.fill(0)
      return { spans: false, cluster: visitedTop }
    }

    // Cells connected to both the top and bottom rows form the spanning cluster.
    let cluster = new Uint8Array(total)
    head = 0
    tail = 0
    let bottomStart = (height - 1) * width
    for (let bx = 0; bx < width; bx++) {
      let bottomIndex = bottomStart + bx
      if (visitedTop[bottomIndex] && !cluster[bottomIndex]) {
        cluster[bottomIndex] = 1
        queue[tail++] = bottomIndex
      }
    }
    while (head < tail) {
      let current = queue[head++]
      let cy = (current / width) | 0
      let ccx = current - cy * width
      for (let m = 0; m < offsets.length; m++) {
        let mx = ccx + offsets[m][0]
        let my = cy + offsets[m][1]
        if (mx < 0 || mx >= width || my < 0 || my >= height) continue
        let nextIndex = my * width + mx
        if (visitedTop[nextIndex] && !cluster[nextIndex]) {
          cluster[nextIndex] = 1
          queue[tail++] = nextIndex
        }
      }
    }

    return { spans: true, cluster: cluster }
  }

  function spanProbability(options: SpanProbabilityOptions): number {
    let shape = resolveShape(options)
    let width = shape.width
    let height = shape.height
    let p = options.p
    let trials = options.trials
    let connectivity: 4 | 8 = options.connectivity === 8 ? 8 : 4
    let seed = options.seed === undefined ? 1 : options.seed
    let rng = mulberry32(seedForPoint(seed, p))
    let spanning = 0
    for (let trial = 0; trial < trials; trial++) {
      let grid = makeGrid({ width: width, height: height, p: p, rng: rng })
      let result = findSpanning({
        grid: grid,
        width: width,
        height: height,
        connectivity: connectivity,
      })
      if (result.spans) spanning++
    }
    return spanning / trials
  }

  function crossingP(curve: ProbabilitySample[]): number {
    if (!curve || curve.length === 0) return NaN
    for (let index = 0; index < curve.length; index++) {
      if (curve[index].probability >= 0.5) {
        if (index === 0) return curve[0].p
        let previous = curve[index - 1]
        let current = curve[index]
        let low = previous.probability
        let high = current.probability
        if (high === low) return current.p
        let fraction = (0.5 - low) / (high - low)
        return previous.p + fraction * (current.p - previous.p)
      }
    }
    return curve[curve.length - 1].p
  }

  function estimatePc(options: EstimatePcOptions): EstimatePcResult {
    let shape = resolveShape(options)
    let width = shape.width
    let height = shape.height
    let trials = options.trials
    let pMin = options.pMin === undefined ? 0.4 : options.pMin
    let pMax = options.pMax === undefined ? 0.75 : options.pMax
    let pStep = options.pStep === undefined ? 0.01 : options.pStep
    let connectivity: 4 | 8 = options.connectivity === 8 ? 8 : 4
    let seed = options.seed === undefined ? 1 : options.seed
    if (!(pStep > 0)) throw new Error('pStep must be positive')
    if (pMax < pMin) throw new Error('pMax must be at least pMin')
    let count = Math.floor((pMax - pMin) / pStep + 1e-9) + 1
    let curve: ProbabilitySample[] = []
    for (let index = 0; index < count; index++) {
      let p = Math.min(1, Math.max(0, pMin + index * pStep))
      let probability = spanProbability({
        width: width,
        height: height,
        p: p,
        trials: trials,
        connectivity: connectivity,
        seed: seed,
      })
      curve.push({ p: p, probability: probability })
    }
    return { pc: crossingP(curve), curve: curve }
  }

  // Estimate the standard error of the interpolated 0.5 crossing from binomial error on the bracketing points.
  function crossingUncertainty(options: CrossingUncertaintyOptions): number {
    let curve = options.curve
    let trialsPerPoint = options.trialsPerPoint
    if (!curve || curve.length < 2 || !(trialsPerPoint > 1)) return NaN
    for (let index = 1; index < curve.length; index++) {
      let previous = curve[index - 1]
      let current = curve[index]
      if (current.probability < 0.5) continue
      let low = previous.probability
      let high = current.probability
      if (!(high > low)) return NaN
      let fraction = (0.5 - low) / (high - low)
      if (fraction < 0) fraction = 0
      if (fraction > 1) fraction = 1
      // Laplace smoothing keeps a non-zero variance when an endpoint sits at 0 or 1.
      let smoothedLow = (low * trialsPerPoint + 0.5) / (trialsPerPoint + 1)
      let smoothedHigh = (high * trialsPerPoint + 0.5) / (trialsPerPoint + 1)
      let varianceLow = (smoothedLow * (1 - smoothedLow)) / trialsPerPoint
      let varianceHigh = (smoothedHigh * (1 - smoothedHigh)) / trialsPerPoint
      let seProbability = Math.sqrt(
        varianceLow * (1 - fraction) * (1 - fraction) + varianceHigh * fraction * fraction,
      )
      return (Math.abs(current.p - previous.p) * seProbability) / (high - low)
    }
    return NaN
  }

  // Union-find sampler for the fixed-count (random sequential filling) ensemble.
  // One trial returns f* = i* / n, where i* is the first fill count that connects top to bottom.
  function createOrderSampler(options: OrderSamplerOptions): OrderTrial {
    let shape = resolveShape(options)
    let width = shape.width
    let height = shape.height
    let connectivity: 4 | 8 = options.connectivity === 8 ? 8 : 4
    let offsets = connectivity === 8 ? OFFSETS_8 : OFFSETS_4
    let total = width * height
    let top = total
    let bottom = total + 1

    let neighborStart = new Int32Array(total + 1)
    let degree = 0
    for (let cell = 0; cell < total; cell++) {
      let row = (cell / width) | 0
      let column = cell - row * width
      neighborStart[cell] = degree
      for (let d = 0; d < offsets.length; d++) {
        let nx = column + offsets[d][0]
        let ny = row + offsets[d][1]
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
        degree++
      }
    }
    neighborStart[total] = degree
    let neighborList = new Int32Array(degree)
    for (let cell = 0; cell < total; cell++) {
      let row = (cell / width) | 0
      let column = cell - row * width
      let cursor = neighborStart[cell]
      for (let d = 0; d < offsets.length; d++) {
        let nx = column + offsets[d][0]
        let ny = row + offsets[d][1]
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
        neighborList[cursor++] = ny * width + nx
      }
    }

    let permutation = new Int32Array(total)
    let filled = new Uint8Array(total)
    let parent = new Int32Array(total + 2)

    function find(node: number): number {
      let root = node
      while (parent[root] >= 0) root = parent[root]
      while (node !== root) {
        let next = parent[node]
        parent[node] = root
        node = next
      }
      return root
    }

    function union(left: number, right: number): void {
      let leftRoot = find(left)
      let rightRoot = find(right)
      if (leftRoot === rightRoot) return
      if (parent[leftRoot] > parent[rightRoot]) {
        let temporary = leftRoot
        leftRoot = rightRoot
        rightRoot = temporary
      }
      parent[leftRoot] += parent[rightRoot]
      parent[rightRoot] = leftRoot
    }

    return function (rng: PercolationRng): number {
      for (let cell = 0; cell < total; cell++) permutation[cell] = cell
      for (let index = total - 1; index > 0; index--) {
        let swapIndex = Math.floor(rng() * (index + 1))
        let temporary = permutation[index]
        permutation[index] = permutation[swapIndex]
        permutation[swapIndex] = temporary
      }
      filled.fill(0)
      parent.fill(-1)
      for (let step = 0; step < total; step++) {
        let cell = permutation[step]
        filled[cell] = 1
        let row = (cell / width) | 0
        if (row === 0) union(cell, top)
        if (row === height - 1) union(cell, bottom)
        for (let edge = neighborStart[cell]; edge < neighborStart[cell + 1]; edge++) {
          let neighbor = neighborList[edge]
          if (filled[neighbor]) union(cell, neighbor)
        }
        if (find(top) === find(bottom)) return (step + 1) / total
      }
      return 1
    }
  }

  function sampleThresholdOrder(options: SampleThresholdOrderOptions): ThresholdSamples {
    let shape = resolveShape(options)
    let trials = options.trials
    if (!Number.isInteger(trials) || trials < 1) {
      throw new Error('trials must be a positive integer')
    }
    let connectivity: 4 | 8 = options.connectivity === 8 ? 8 : 4
    let runTrial = createOrderSampler({
      width: shape.width,
      height: shape.height,
      connectivity: connectivity,
    })
    let samples = new Float64Array(trials)
    let mean = 0
    let m2 = 0
    for (let trial = 0; trial < trials; trial++) {
      let value = runTrial(options.rng)
      samples[trial] = value
      let delta = value - mean
      mean += delta / (trial + 1)
      m2 += delta * (value - mean)
    }
    let stderr = trials > 1 ? Math.sqrt(m2 / (trials - 1) / trials) : NaN
    return {
      trials: trials,
      mean: mean,
      stderr: stderr,
      samples: samples,
    }
  }

  let api: PercolationApi = {
    mulberry32: mulberry32,
    seedForPoint: seedForPoint,
    makeGrid: makeGrid,
    findSpanning: findSpanning,
    spanProbability: spanProbability,
    crossingP: crossingP,
    crossingUncertainty: crossingUncertainty,
    estimatePc: estimatePc,
    createOrderSampler: createOrderSampler,
    sampleThresholdOrder: sampleThresholdOrder,
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = api
  }
  if (root) {
    root.Percolation = api
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
