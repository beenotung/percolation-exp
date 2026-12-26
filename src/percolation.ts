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
    let size = options.size
    let p = options.p
    let trials = options.trials
    let connectivity: 4 | 8 = options.connectivity === 8 ? 8 : 4
    let seed = options.seed === undefined ? 1 : options.seed
    let rng = mulberry32(seedForPoint(seed, p))
    let spanning = 0
    for (let trial = 0; trial < trials; trial++) {
      let grid = makeGrid({ width: size, height: size, p: p, rng: rng })
      let result = findSpanning({
        grid: grid,
        width: size,
        height: size,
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
    let size = options.size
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
        size: size,
        p: p,
        trials: trials,
        connectivity: connectivity,
        seed: seed,
      })
      curve.push({ p: p, probability: probability })
    }
    return { pc: crossingP(curve), curve: curve }
  }

  let api: PercolationApi = {
    mulberry32: mulberry32,
    makeGrid: makeGrid,
    findSpanning: findSpanning,
    spanProbability: spanProbability,
    crossingP: crossingP,
    estimatePc: estimatePc,
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = api
  }
  if (root) {
    root.Percolation = api
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
