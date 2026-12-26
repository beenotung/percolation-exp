'use strict'

;(function () {
let workerThreads = require('node:worker_threads') as typeof import('node:worker_threads')
let parentPort = workerThreads.parentPort
if (!parentPort) throw new Error('sampler-worker must run inside a worker thread')
let params = workerThreads.workerData as SamplerParams

let modulePath = __filename.endsWith('.ts') ? './percolation.ts' : './percolation'
let percolation = require(modulePath) as PercolationApi

let BATCH_MS = 60
let stopped = false

parentPort.on('message', function (message: unknown) {
  if (message && (message as { type?: string }).type === 'stop') {
    stopped = true
  }
})

function post(message: unknown): void {
  if (parentPort) parentPort.postMessage(message)
}

function fail(error: unknown): void {
  let message = error instanceof Error ? error.message : String(error)
  post({ type: 'error', message: message })
}

function runOrder(): void {
  let runTrial = percolation.createOrderSampler({
    width: params.width,
    height: params.height,
    connectivity: params.connectivity,
  })
  let rng = percolation.mulberry32(params.seed)

  function batch(): void {
    if (stopped) return
    try {
      let startedAt = Date.now()
      let samples: number[] = []
      do {
        samples.push(runTrial(rng))
        if (samples.length >= 10000) break
      } while (!stopped && Date.now() - startedAt < BATCH_MS)
      if (samples.length > 0) {
        post({ type: 'order-batch', samples: Float64Array.from(samples) })
      }
      if (stopped) return
      setTimeout(batch, 0)
    } catch (error) {
      fail(error)
    }
  }

  batch()
}

function buildSweepPoints(): number[] {
  let pointCount = Math.floor((params.pMax - params.pMin) / params.pStep + 1e-9) + 1
  let points: number[] = []
  for (let index = 0; index < pointCount; index++) {
    let p = Math.min(1, Math.max(0, params.pMin + index * params.pStep))
    points.push(Math.round(p * 1e9) / 1e9)
  }
  return points
}

function runSweep(): void {
  let points = buildSweepPoints()
  let rngs = points.map(function (p) {
    return percolation.mulberry32(percolation.seedForPoint(params.seed, p))
  })

  function batch(): void {
    if (stopped) return
    try {
      let startedAt = Date.now()
      let rounds = 0
      let spans = new Int32Array(points.length)
      do {
        for (let index = 0; index < points.length; index++) {
          let grid = percolation.makeGrid({
            width: params.width,
            height: params.height,
            p: points[index],
            rng: rngs[index],
          })
          let result = percolation.findSpanning({
            grid: grid,
            width: params.width,
            height: params.height,
            connectivity: params.connectivity,
          })
          if (result.spans) spans[index]++
        }
        rounds++
      } while (!stopped && Date.now() - startedAt < BATCH_MS && rounds < 50)
      if (rounds > 0) {
        post({ type: 'sweep-batch', rounds: rounds, spans: spans })
      }
      if (stopped) return
      setTimeout(batch, 0)
    } catch (error) {
      fail(error)
    }
  }

  batch()
}

function runFixed(): void {
  let width = params.width
  let height = params.height
  let total = width * height
  let rng = percolation.mulberry32(params.seed)
  let tickMs = 40
  let startedAt = Date.now()
  let trial = 0
  let trialsDone = 0
  let permutation = new Int32Array(total)
  let filled = new Uint8Array(total)
  let cluster: Uint8Array | null = null
  let i = 0
  let tippingFraction: number | null = null
  let spans = false
  let pauseUntil = 0

  function startTrial(): void {
    trial++
    for (let cell = 0; cell < total; cell++) permutation[cell] = cell
    for (let index = total - 1; index > 0; index--) {
      let swapIndex = Math.floor(rng() * (index + 1))
      let temporary = permutation[index]
      permutation[index] = permutation[swapIndex]
      permutation[swapIndex] = temporary
    }
    filled.fill(0)
    cluster = null
    i = 0
    tippingFraction = null
    spans = false
  }

  function sendFrame(): void {
    let frame: FixedFrame = {
      trial: trial,
      i: i,
      n: total,
      width: width,
      height: height,
      spans: spans,
      tippingFraction: tippingFraction,
      filled: Buffer.from(filled).toString('base64'),
      cluster: cluster ? Buffer.from(cluster).toString('base64') : null,
      trials_done: trialsDone,
      elapsed_ms: Date.now() - startedAt,
    }
    post({ type: 'frame', frame: frame })
  }

  function step(): void {
    if (stopped) return
    try {
      let now = Date.now()
      if (pauseUntil > 0) {
        if (now < pauseUntil) {
          setTimeout(step, 30)
          return
        }
        pauseUntil = 0
        startTrial()
        sendFrame()
        setTimeout(step, tickMs)
        return
      }
      if (trial === 0) {
        startTrial()
        sendFrame()
      }
      let cellsPerSecond = Math.max(12, total / 3.2)
      let cellsThisTick = Math.max(1, Math.round((cellsPerSecond * tickMs) / 1000))
      while (cellsThisTick > 0 && i < total && !spans) {
        filled[permutation[i]] = 1
        i++
        cellsThisTick--
      }
      let result = percolation.findSpanning({
        grid: filled,
        width: width,
        height: height,
        connectivity: params.connectivity,
      })
      if (result.spans) {
        spans = true
        cluster = result.cluster
        tippingFraction = i / total
        trialsDone++
        sendFrame()
        pauseUntil = Date.now() + 1500
        setTimeout(step, 30)
        return
      }
      sendFrame()
      if (i >= total) {
        trialsDone++
        pauseUntil = Date.now() + 800
      }
      setTimeout(step, tickMs)
    } catch (error) {
      fail(error)
    }
  }

  step()
}

try {
  if (params.mode === 'order') {
    runOrder()
  } else if (params.mode === 'sweep') {
    runSweep()
  } else if (params.mode === 'fixed') {
    runFixed()
  } else {
    throw new Error('Unknown sampler mode: ' + String(params.mode))
  }
} catch (error) {
  fail(error)
}
})()
