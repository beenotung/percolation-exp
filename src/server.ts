#!/usr/bin/env node
;(function () {
'use strict'

let http = require('node:http') as typeof import('node:http')
let fs = require('node:fs') as typeof import('node:fs')
let path = require('node:path') as typeof import('node:path')
let workerThreads = require('node:worker_threads') as typeof import('node:worker_threads')

let percolation = require(__filename.endsWith('.ts') ? './percolation.ts' : './percolation') as PercolationApi

let DEFAULT_PORT = 3000
let REQUIRED_SQUARE_SIZES = 3
let NU = 4 / 3
let FSS_EXPONENT = -1 / NU
let SQUARE_PC = 0.59274605079
let MIN_SIDE = 2
let MAX_SIDE = 256
let MAX_SWEEP_POINTS = 200
let CDF_P_MIN = 0.25
let CDF_P_MAX = 0.8
let CDF_P_STEP = 0.02
let WINDOW_BUFFER_CAPACITY = 4096
let POOL_COLORS = [
  '#4263eb',
  '#0ca678',
  '#ae3ec9',
  '#e8590c',
  '#1098ad',
  '#5c940d',
  '#c2255c',
  '#3b5bdb',
  '#7048e8',
  '#f08c00',
  '#0c8599',
  '#2b8a3e',
]
let STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

let rootDir = path.join(__dirname, '..')
let distDir = path.join(rootDir, 'dist')
let workerFile = path.join(__dirname, __filename.endsWith('.ts') ? 'sampler-worker.ts' : 'sampler-worker.js')

type SweepCell = {
  p: number
  bin: number
}

type OrderPool = {
  kind: 'order'
  key: string
  color: string
  mode: 'order'
  width: number
  height: number
  connectivity: 4 | 8
  samplerIds: string[]
  n: number
  trials: number
  trialsDone: number
  mean: number
  m2: number
  minBin: number
  maxBin: number
  histogram: Int32Array
  recent: Float64Array
  recentCount: number
  recentWrite: number
  cdfTargets: SweepCell[]
  curve: ProbabilitySample[]
  stats: PoolStats
  pc: number | null
  pcError: number | null
}

type SweepPool = {
  kind: 'sweep'
  key: string
  color: string
  mode: 'sweep'
  width: number
  height: number
  connectivity: 4 | 8
  pMin: number
  pMax: number
  pStep: number
  samplerIds: string[]
  points: number[]
  rounds: number
  spans: Int32Array
  trialsDone: number
  curve: ProbabilitySample[]
  pc: number | null
  pcError: number | null
}

type Pool = OrderPool | SweepPool

type FrozenStats = {
  pc: number | null
  pcError: number | null
}

type SamplerInstance = {
  id: string
  params: SamplerParams
  status: SamplerStatus
  error: string | null
  createdAt: number
  startedAt: number
  runningSince: number | null
  elapsedMs: number
  trialsDone: number
  resumeCount: number
  worker: import('node:worker_threads').Worker | null
  poolKey: string | null
  seriesId: string | null
  frame: FixedFrame | null
  frozen: FrozenStats | null
}

type SeriesStep = {
  index: number
  width: number
  height: number
  samplerId: string
  state: SeriesStepState
  trialsDone: number
  std: number | null
  windowStd: number | null
  relativeDiff: number | null
  checks: number
  trend: SeriesTrendPoint[]
}

type SeriesInstance = {
  id: string
  status: SeriesStatus
  config: SeriesConfig
  steps: SeriesStep[]
  currentStep: number
  createdAt: number
}

let samplers = new Map<string, SamplerInstance>()
let pools = new Map<string, Pool>()
let seriesMap = new Map<string, SeriesInstance>()
let sseClients = new Set<import('node:http').ServerResponse>()
let nextIdNumber = 1
let nextSeriesNumber = 1
let nextSeedCounter = 1
let sseHeartbeat: NodeJS.Timeout | null = null

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null
}

function roundKeyNumber(value: number): string {
  return String(Math.round(value * 1e9) / 1e9)
}

function poolKeyFor(params: SamplerParams): string | null {
  if (params.mode === 'fixed') return null
  let base = params.mode + ':' + params.width + 'x' + params.height + ':c' + params.connectivity
  if (params.mode === 'sweep') {
    base +=
      ':p' +
      roundKeyNumber(params.pMin) +
      '-' +
      roundKeyNumber(params.pMax) +
      '/' +
      roundKeyNumber(params.pStep)
  }
  return base
}

function buildCdfTargets(n: number): SweepCell[] {
  let count = Math.floor((CDF_P_MAX - CDF_P_MIN) / CDF_P_STEP + 1e-9) + 1
  let targets: SweepCell[] = []
  for (let index = 0; index < count; index++) {
    let p = Math.round((CDF_P_MIN + index * CDF_P_STEP) * 1e9) / 1e9
    let bin = Math.floor(p * n + 1e-9)
    if (bin < 0) bin = 0
    if (bin > n) bin = n
    targets.push({ p: p, bin: bin })
  }
  return targets
}

function createPool(params: SamplerParams): Pool {
  let key = poolKeyFor(params) as string
  let color = POOL_COLORS[pools.size % POOL_COLORS.length]
  if (params.mode === 'order') {
    let n = params.width * params.height
    let cdfTargets = buildCdfTargets(n)
    return {
      kind: 'order',
      key: key,
      color: color,
      mode: 'order',
      width: params.width,
      height: params.height,
      connectivity: params.connectivity,
      samplerIds: [],
      n: n,
      trials: 0,
      trialsDone: 0,
      mean: 0,
      m2: 0,
      minBin: -1,
      maxBin: -1,
      histogram: new Int32Array(n + 1),
      recent: new Float64Array(WINDOW_BUFFER_CAPACITY),
      recentCount: 0,
      recentWrite: 0,
      cdfTargets: cdfTargets,
      curve: cdfTargets.map(function (target) {
        return { p: target.p, probability: 0 }
      }),
      stats: emptyOrderStats(),
      pc: null,
      pcError: null,
    }
  }
  let pointCount = Math.floor((params.pMax - params.pMin) / params.pStep + 1e-9) + 1
  let points: number[] = []
  for (let index = 0; index < pointCount; index++) {
    let p = Math.min(1, Math.max(0, params.pMin + index * params.pStep))
    points.push(Math.round(p * 1e9) / 1e9)
  }
  return {
    kind: 'sweep',
    key: key,
    color: color,
    mode: 'sweep',
    width: params.width,
    height: params.height,
    connectivity: params.connectivity,
    pMin: params.pMin,
    pMax: params.pMax,
    pStep: params.pStep,
    samplerIds: [],
    points: points,
    rounds: 0,
    spans: new Int32Array(points.length),
    trialsDone: 0,
    curve: points.map(function (p) {
      return { p: p, probability: 0 }
    }),
    pc: null,
    pcError: null,
  }
}

function getOrCreatePool(params: SamplerParams): Pool | null {
  let key = poolKeyFor(params)
  if (key === null) return null
  let existing = pools.get(key)
  if (existing) return existing
  let pool = createPool(params)
  pools.set(key, pool)
  return pool
}

function computeOrderCurve(pool: OrderPool): ProbabilitySample[] {
  let curve: ProbabilitySample[] = []
  let cumulative = 0
  let cursor = 0
  for (let index = 0; index < pool.cdfTargets.length; index++) {
    let target = pool.cdfTargets[index]
    while (cursor <= target.bin) {
      cumulative += pool.histogram[cursor]
      cursor++
    }
    curve.push({ p: target.p, probability: pool.trials > 0 ? cumulative / pool.trials : 0 })
  }
  return curve
}

function emptyOrderStats(): PoolStats {
  return {
    count: 0,
    mean: null,
    median: null,
    std: null,
    stderr: null,
    min: null,
    max: null,
    p10: null,
    q1: null,
    q3: null,
    p90: null,
  }
}

type QuantileKey = 'p10' | 'q1' | 'median' | 'q3' | 'p90'
type QuantileSet = Record<QuantileKey, number | null>

function computeQuantiles(n: number, histogram: Int32Array, count: number): QuantileSet {
  let result: QuantileSet = { p10: null, q1: null, median: null, q3: null, p90: null }
  if (count <= 0) return result
  let specs: Array<{ key: QuantileKey; q: number }> = [
    { key: 'p10', q: 0.1 },
    { key: 'q1', q: 0.25 },
    { key: 'median', q: 0.5 },
    { key: 'q3', q: 0.75 },
    { key: 'p90', q: 0.9 },
  ]
  let parts: Array<{ key: QuantileKey; lower: number; upper: number; weight: number }> = []
  let rankSet = new Set<number>()
  for (let index = 0; index < specs.length; index++) {
    let rank = specs[index].q * (count - 1)
    let lower = Math.floor(rank)
    let upper = Math.ceil(rank)
    parts.push({ key: specs[index].key, lower: lower, upper: upper, weight: rank - lower })
    rankSet.add(lower)
    rankSet.add(upper)
  }
  let ranks = Array.from(rankSet).sort(function (left, right) {
    return left - right
  })
  let rankValues = new Map<number, number>()
  let targetIndex = 0
  let cumulative = 0
  for (let bin = 0; bin <= n && targetIndex < ranks.length; bin++) {
    cumulative += histogram[bin]
    while (targetIndex < ranks.length && cumulative > ranks[targetIndex]) {
      rankValues.set(ranks[targetIndex], bin)
      targetIndex++
    }
  }
  for (let index = 0; index < parts.length; index++) {
    let part = parts[index]
    let lowerBin = rankValues.get(part.lower)
    let upperBin = rankValues.get(part.upper)
    if (lowerBin === undefined || upperBin === undefined) continue
    result[part.key] = (lowerBin + (upperBin - lowerBin) * part.weight) / n
  }
  return result
}

function computeOrderStats(pool: OrderPool): PoolStats {
  if (pool.trials === 0) return emptyOrderStats()
  let quantiles = computeQuantiles(pool.n, pool.histogram, pool.trials)
  let variance = pool.trials > 1 ? pool.m2 / (pool.trials - 1) : NaN
  return {
    count: pool.trials,
    mean: finiteOrNull(pool.mean),
    median: quantiles.median,
    std: pool.trials > 1 ? finiteOrNull(Math.sqrt(variance)) : null,
    stderr: pool.trials > 1 ? finiteOrNull(Math.sqrt(variance / pool.trials)) : null,
    min: pool.minBin >= 0 ? pool.minBin / pool.n : null,
    max: pool.maxBin >= 0 ? pool.maxBin / pool.n : null,
    p10: quantiles.p10,
    q1: quantiles.q1,
    q3: quantiles.q3,
    p90: quantiles.p90,
  }
}

function addOrderSamples(pool: OrderPool, samples: Float64Array): void {
  for (let index = 0; index < samples.length; index++) {
    let value = samples[index]
    pool.trials++
    let delta = value - pool.mean
    pool.mean += delta / pool.trials
    pool.m2 += delta * (value - pool.mean)
    let bin = Math.round(value * pool.n)
    if (bin < 0) bin = 0
    else if (bin > pool.n) bin = pool.n
    pool.histogram[bin]++
    if (pool.minBin < 0 || bin < pool.minBin) pool.minBin = bin
    if (bin > pool.maxBin) pool.maxBin = bin
    pool.recent[pool.recentWrite] = value
    pool.recentWrite = (pool.recentWrite + 1) % pool.recent.length
    if (pool.recentCount < pool.recent.length) pool.recentCount++
  }
  pool.trialsDone = pool.trials
  pool.stats = computeOrderStats(pool)
  pool.pc = pool.stats.mean
  pool.pcError = pool.stats.stderr
  pool.curve = computeOrderCurve(pool)
}

function addSweepCounts(pool: SweepPool, rounds: number, spans: Int32Array): void {
  pool.rounds += rounds
  for (let index = 0; index < pool.spans.length; index++) {
    pool.spans[index] += spans[index]
  }
  pool.trialsDone = pool.rounds * pool.points.length
  pool.curve = pool.points.map(function (p, index) {
    return { p: p, probability: pool.spans[index] / pool.rounds }
  })
  pool.pc = finiteOrNull(percolation.crossingP(pool.curve))
  pool.pcError = finiteOrNull(
    percolation.crossingUncertainty({ curve: pool.curve, trialsPerPoint: pool.rounds }),
  )
}

function summarizePool(pool: Pool): PoolSummary {
  let active = 0
  for (let index = 0; index < pool.samplerIds.length; index++) {
    let sampler = samplers.get(pool.samplerIds[index])
    if (sampler && sampler.status === 'running') active++
  }
  if (pool.kind === 'order') {
    return {
      key: pool.key,
      color: pool.color,
      mode: 'order',
      width: pool.width,
      height: pool.height,
      connectivity: pool.connectivity,
      pMin: null,
      pMax: null,
      pStep: null,
      sampler_ids: pool.samplerIds.slice(),
      active_samplers: active,
      trials_done: pool.trials,
      pc: pool.pc,
      pc_error: pool.pcError,
      stats: pool.stats,
      curve: pool.curve,
    }
  }
  return {
    key: pool.key,
    color: pool.color,
    mode: 'sweep',
    width: pool.width,
    height: pool.height,
    connectivity: pool.connectivity,
    pMin: pool.pMin,
    pMax: pool.pMax,
    pStep: pool.pStep,
    sampler_ids: pool.samplerIds.slice(),
    active_samplers: active,
    trials_done: pool.trialsDone,
    pc: pool.pc,
    pc_error: pool.pcError,
    stats: null,
    curve: pool.curve,
  }
}

function samplerElapsedMs(sampler: SamplerInstance): number {
  if (sampler.runningSince !== null) {
    return sampler.elapsedMs + (Date.now() - sampler.runningSince)
  }
  return sampler.elapsedMs
}

function summarizeSampler(sampler: SamplerInstance): SamplerSummary {
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  let elapsed = samplerElapsedMs(sampler)
  let pc = pool ? pool.pc : null
  let pcError = pool ? pool.pcError : null
  if ((sampler.status === 'stopped' || sampler.status === 'error') && sampler.frozen) {
    pc = sampler.frozen.pc
    pcError = sampler.frozen.pcError
  }
  return {
    id: sampler.id,
    params: sampler.params,
    status: sampler.status,
    error: sampler.error,
    elapsed_ms: Math.round(elapsed),
    trials_done: sampler.trialsDone,
    trials_per_second:
      elapsed > 0 ? Math.round((sampler.trialsDone / (elapsed / 1000)) * 10) / 10 : 0,
    pool_key: sampler.poolKey,
    pc: pc,
    pc_error: pcError,
    curve: pool ? pool.curve : [],
    frame: sampler.frame,
  }
}

function hasCrossingBracket(curve: ProbabilitySample[]): boolean {
  if (!curve || curve.length < 2) return false
  if (!(curve[0].probability < 0.5)) return false
  for (let index = 1; index < curve.length; index++) {
    if (curve[index].probability >= 0.5) return true
  }
  return false
}

type ScalingEntry = {
  pool: Pool
  included: boolean
  reason: string | null
  L: number
}

type ScalingGroupBuilder = {
  aspect: string
  aspectValue: number
  orientation: 'square' | 'wide' | 'tall'
  entries: ScalingEntry[]
}

function aspectFor(
  width: number,
  height: number,
): { aspect: string; aspectValue: number; orientation: 'square' | 'wide' | 'tall' } {
  let left = width
  let right = height
  while (right !== 0) {
    let remainder = left % right
    left = right
    right = remainder
  }
  let divisor = left
  return {
    aspect: width / divisor + ':' + height / divisor,
    aspectValue: width / height,
    orientation: width === height ? 'square' : width > height ? 'wide' : 'tall',
  }
}

function computeScaling(): ScalingResult {
  let groupMap = new Map<string, ScalingGroupBuilder>()
  for (let pool of pools.values()) {
    let info = aspectFor(pool.width, pool.height)
    let included = false
    let reason: string | null = null
    if (pool.trialsDone < 2) {
      reason = 'not enough trials'
    } else if (pool.pc === null || pool.pcError === null) {
      reason = 'no estimate yet'
    } else if (!(pool.pcError > 0)) {
      reason = 'no meaningful error'
    } else if (!hasCrossingBracket(pool.curve)) {
      reason = 'did not bracket 0.5'
    } else {
      included = true
    }
    let group = groupMap.get(info.aspect)
    if (!group) {
      group = {
        aspect: info.aspect,
        aspectValue: info.aspectValue,
        orientation: info.orientation,
        entries: [],
      }
      groupMap.set(info.aspect, group)
    }
    group.entries.push({
      pool: pool,
      included: included,
      reason: reason,
      L: Math.sqrt(pool.width * pool.height),
    })
  }

  let builders = Array.from(groupMap.values()).sort(function (left, right) {
    return right.aspectValue - left.aspectValue
  })
  let groups: ScalingGroup[] = []
  for (let builderIndex = 0; builderIndex < builders.length; builderIndex++) {
    let builder = builders[builderIndex]
    let points: ScalingPoint[] = []
    let includedEntries: ScalingEntry[] = []
    for (let index = 0; index < builder.entries.length; index++) {
      let entry = builder.entries[index]
      let pool = entry.pool
      points.push({
        pool_key: pool.key,
        color: pool.color,
        mode: pool.mode,
        width: pool.width,
        height: pool.height,
        aspect: builder.aspect,
        L: entry.L,
        trials_done: pool.trialsDone,
        pc: pool.pc,
        pc_error: pool.pcError,
        included: entry.included,
        reason: entry.reason,
      })
      if (entry.included && pool.pc !== null && pool.pcError !== null) {
        includedEntries.push(entry)
      }
    }
    let sizeSet = new Set<number>()
    for (let index = 0; index < includedEntries.length; index++) {
      sizeSet.add(Math.round(includedEntries[index].L * 1e6) / 1e6)
    }
    let distinctSizes = sizeSet.size
    let reference = builder.aspect === '1:1' ? SQUARE_PC : null
    if (distinctSizes < REQUIRED_SQUARE_SIZES) {
      groups.push({
        aspect: builder.aspect,
        aspect_value: builder.aspectValue,
        orientation: builder.orientation,
        reference: reference,
        status: 'need 3 sizes',
        message: 'need 3 sizes (have ' + distinctSizes + ')',
        distinct_sizes: distinctSizes,
        required_sizes: REQUIRED_SQUARE_SIZES,
        nu: NU,
        exponent: FSS_EXPONENT,
        L_definition: 'sqrt(width*height)',
        pools: points,
        fit: null,
      })
      continue
    }

    let count = includedEntries.length
    let xs: number[] = []
    let ys: number[] = []
    let sumX = 0
    let sumY = 0
    let sumXX = 0
    let sumXY = 0
    for (let index = 0; index < count; index++) {
      let entry = includedEntries[index]
      let x = Math.pow(entry.L, FSS_EXPONENT)
      let y = entry.pool.pc as number
      xs.push(x)
      ys.push(y)
      sumX += x
      sumY += y
      sumXX += x * x
      sumXY += x * y
    }
    let denominator = count * sumXX - sumX * sumX
    let slope = denominator !== 0 ? (count * sumXY - sumX * sumY) / denominator : NaN
    let intercept = (sumY - slope * sumX) / count
    let residuals: ScalingResidual[] = []
    let sumSquares = 0
    for (let index = 0; index < count; index++) {
      let entry = includedEntries[index]
      let fitted = intercept + slope * xs[index]
      let residual = ys[index] - fitted
      sumSquares += residual * residual
      residuals.push({
        pool_key: entry.pool.key,
        size: entry.L,
        width: entry.pool.width,
        height: entry.pool.height,
        residual: residual,
      })
    }
    let residualRms = Math.sqrt(sumSquares / count)
    let sigmaSquared = count > 2 ? sumSquares / (count - 2) : 0
    let interceptError = denominator !== 0 ? Math.sqrt((sigmaSquared * sumXX) / denominator) : NaN
    groups.push({
      aspect: builder.aspect,
      aspect_value: builder.aspectValue,
      orientation: builder.orientation,
      reference: reference,
      status: 'ok',
      message: 'ok',
      distinct_sizes: distinctSizes,
      required_sizes: REQUIRED_SQUARE_SIZES,
      nu: NU,
      exponent: FSS_EXPONENT,
      L_definition: 'sqrt(width*height)',
      pools: points,
      fit: {
        pc_infinity: intercept,
        pc_infinity_error: finiteOrNull(interceptError) === null ? 0 : interceptError,
        slope: slope,
        residual_rms: residualRms,
        points_used: count,
        residuals: residuals,
      },
    })
  }
  return {
    nu: NU,
    exponent: FSS_EXPONENT,
    required_sizes: REQUIRED_SQUARE_SIZES,
    L_definition: 'sqrt(width*height)',
    groups: groups,
  }
}

function broadcast(eventName: string, data: unknown): void {
  if (sseClients.size === 0) return
  let payload = 'event: ' + eventName + '\ndata: ' + JSON.stringify(data) + '\n\n'
  for (let client of sseClients) {
    try {
      client.write(payload)
    } catch (error) {
      sseClients.delete(client)
    }
  }
}

function snapshotPayload(): unknown {
  return {
    samplers: Array.from(samplers.values()).map(summarizeSampler),
    pools: Array.from(pools.values()).map(summarizePool),
    scaling: computeScaling(),
    series: summarizeAllSeries(),
  }
}

function broadcastUpdate(sampler: SamplerInstance): void {
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  broadcast('update', {
    sampler: summarizeSampler(sampler),
    pool: pool ? summarizePool(pool) : null,
    scaling: computeScaling(),
    series: summarizeAllSeries(),
  })
}

function finishRunningSegment(sampler: SamplerInstance): void {
  if (sampler.runningSince === null) return
  sampler.elapsedMs += Date.now() - sampler.runningSince
  sampler.runningSince = null
}

function startWorker(sampler: SamplerInstance): void {
  sampler.status = 'running'
  sampler.error = null
  sampler.frozen = null
  sampler.runningSince = Date.now()
  let effectiveSeed =
    ((sampler.params.seed >>> 0) + Math.imul(sampler.resumeCount, 0x9e3779b1)) >>> 0
  let workerData = Object.assign({}, sampler.params, {
    seed: effectiveSeed,
    trialsBase: sampler.trialsDone,
  })
  let worker = new workerThreads.Worker(workerFile, { workerData: workerData })
  sampler.worker = worker
  worker.on('message', function (message: any) {
    handleWorkerMessage(sampler, worker, message)
  })
  worker.on('error', function (error: Error) {
    handleWorkerFailure(sampler, worker, error)
  })
  worker.on('exit', function (code: number) {
    handleWorkerExit(sampler, worker, code)
  })
}

function stopWorker(sampler: SamplerInstance): void {
  let worker = sampler.worker
  sampler.worker = null
  if (!worker) return
  try {
    worker.postMessage({ type: 'stop' })
  } catch (error) {
    // worker is already gone
  }
  worker.terminate().catch(function () {
    // exit handler ignores detached workers
  })
}

function markDone(sampler: SamplerInstance, pool: Pool | null): void {
  finishRunningSegment(sampler)
  sampler.status = 'done'
  stopWorker(sampler)
  broadcastUpdate(sampler)
}

function freezeAndStop(sampler: SamplerInstance, status: SamplerStatus): void {
  if (sampler.status !== 'running') return
  finishRunningSegment(sampler)
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  sampler.frozen = {
    pc: pool ? pool.pc : null,
    pcError: pool ? pool.pcError : null,
  }
  sampler.status = status
  stopWorker(sampler)
}

function handleWorkerMessage(
  sampler: SamplerInstance,
  worker: import('node:worker_threads').Worker,
  message: any,
): void {
  if (sampler.worker !== worker || !message) return
  if (message.type === 'error') {
    handleWorkerFailure(sampler, worker, new Error(String(message.message || 'Sampler worker error')))
    return
  }
  if (sampler.status !== 'running') return
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined

  if (message.type === 'order-batch' && pool && pool.kind === 'order') {
    let samples = message.samples as Float64Array
    let cap = sampler.params.trialsCap
    if (cap > 0) {
      let remaining = cap - sampler.trialsDone
      if (remaining <= 0) {
        markDone(sampler, pool)
        return
      }
      if (samples.length > remaining) samples = samples.slice(0, remaining)
    }
    addOrderSamples(pool, samples)
    sampler.trialsDone += samples.length
    if (cap > 0 && sampler.trialsDone >= cap) {
      markDone(sampler, pool)
      return
    }
    let ladderOutcome = processSeriesChecks(pool)
    broadcastUpdate(sampler)
    for (let index = 0; index < ladderOutcome.settledSamplers.length; index++) {
      let settled = ladderOutcome.settledSamplers[index]
      if (settled !== sampler) broadcastUpdate(settled)
    }
    for (let index = 0; index < ladderOutcome.createdSamplers.length; index++) {
      let created = ladderOutcome.createdSamplers[index]
      broadcast('added', {
        sampler: summarizeSampler(created),
        pool: created.poolKey ? summarizePool(pools.get(created.poolKey) as Pool) : null,
        scaling: computeScaling(),
        series: summarizeAllSeries(),
      })
    }
    return
  }

  if (message.type === 'sweep-batch' && pool && pool.kind === 'sweep') {
    let rounds = Number(message.rounds) || 0
    if (rounds <= 0) return
    addSweepCounts(pool, rounds, message.spans as Int32Array)
    sampler.trialsDone += rounds * pool.points.length
    let cap = sampler.params.trialsCap
    if (cap > 0 && sampler.trialsDone >= cap) {
      markDone(sampler, pool)
      return
    }
    broadcastUpdate(sampler)
    return
  }

  if (message.type === 'frame') {
    let frame = message.frame as FixedFrame
    sampler.frame = frame
    sampler.trialsDone = frame.trials_done
    let cap = sampler.params.trialsCap
    if (cap > 0 && frame.trials_done >= cap) {
      markDone(sampler, null)
      return
    }
    broadcast('frame', { id: sampler.id, frame: frame, status: sampler.status })
  }
}

function handleWorkerFailure(
  sampler: SamplerInstance,
  worker: import('node:worker_threads').Worker,
  error: Error,
): void {
  if (sampler.worker !== worker) return
  sampler.worker = null
  finishRunningSegment(sampler)
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  sampler.frozen = {
    pc: pool ? pool.pc : null,
    pcError: pool ? pool.pcError : null,
  }
  sampler.status = 'error'
  sampler.error = error && error.message ? error.message : String(error)
  worker.terminate().catch(function () {
    // already failing
  })
  broadcastUpdate(sampler)
}

function handleWorkerExit(
  sampler: SamplerInstance,
  worker: import('node:worker_threads').Worker,
  code: number,
): void {
  if (sampler.worker !== worker) return
  sampler.worker = null
  finishRunningSegment(sampler)
  if (sampler.status === 'running') {
    let cap = sampler.params.trialsCap
    if (cap > 0 && sampler.trialsDone >= cap) {
      sampler.status = 'done'
    } else {
      let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
      sampler.frozen = {
        pc: pool ? pool.pc : null,
        pcError: pool ? pool.pcError : null,
      }
      sampler.status = 'error'
      sampler.error = 'Sampler worker exited unexpectedly with code ' + code
    }
  }
  broadcastUpdate(sampler)
}

function parseSamplerParams(body: any): SamplerParams {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Request body must be a JSON object')
  }
  let mode = body.mode === undefined ? 'order' : body.mode
  if (mode !== 'order' && mode !== 'sweep' && mode !== 'fixed') {
    throw new Error('mode must be order, sweep, or fixed')
  }
  let widthInput = body.width === undefined ? null : Number(body.width)
  let heightInput = body.height === undefined ? null : Number(body.height)
  if (widthInput === null && heightInput === null) {
    widthInput = 48
    heightInput = 48
  } else if (widthInput === null) {
    widthInput = heightInput
  } else if (heightInput === null) {
    heightInput = widthInput
  }
  let width = widthInput as number
  let height = heightInput as number
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < MIN_SIDE ||
    height < MIN_SIDE ||
    width > MAX_SIDE ||
    height > MAX_SIDE
  ) {
    throw new Error('width and height must be integers between ' + MIN_SIDE + ' and ' + MAX_SIDE)
  }
  let connectivityInput = body.connectivity === undefined ? 4 : Number(body.connectivity)
  if (connectivityInput !== 4 && connectivityInput !== 8) {
    throw new Error('connectivity must be 4 or 8')
  }
  let connectivity = connectivityInput as 4 | 8

  let trialsInput = body.trialsCap !== undefined ? body.trialsCap : body.trials
  let trialsCap = trialsInput === undefined || trialsInput === null || trialsInput === '' ? 0 : Number(trialsInput)
  if (!Number.isInteger(trialsCap) || trialsCap < 0) {
    throw new Error('trials (optional cap) must be a non-negative integer; 0 or absent runs until stopped')
  }

  let seedInput = body.seed
  let seed: number
  if (seedInput === undefined || seedInput === null || seedInput === '') {
    seed = ((Math.floor(Math.random() * 0x7fffffff) + Math.imul(nextSeedCounter++, 2654435761)) >>> 0) % 2147483647
  } else {
    seed = Number(seedInput)
    if (!Number.isFinite(seed) || !Number.isInteger(seed)) {
      throw new Error('seed must be an integer')
    }
    seed = seed >>> 0
  }

  let pMin = body.pMin === undefined ? 0.45 : Number(body.pMin)
  let pMax = body.pMax === undefined ? 0.72 : Number(body.pMax)
  let pStep = body.pStep === undefined ? 0.02 : Number(body.pStep)
  if (mode === 'sweep') {
    if (!Number.isFinite(pMin) || !Number.isFinite(pMax) || !Number.isFinite(pStep)) {
      throw new Error('pMin, pMax and pStep must be numbers')
    }
    if (pMin < 0 || pMax > 1 || !(pMin < pMax)) {
      throw new Error('sweep requires 0 <= pMin < pMax <= 1')
    }
    if (!(pStep > 0)) {
      throw new Error('pStep must be positive')
    }
    let pointCount = Math.floor((pMax - pMin) / pStep + 1e-9) + 1
    if (pointCount > MAX_SWEEP_POINTS) {
      throw new Error('sweep supports at most ' + MAX_SWEEP_POINTS + ' p points')
    }
  } else {
    pMin = 0.45
    pMax = 0.72
    pStep = 0.02
  }

  return {
    mode: mode,
    width: width,
    height: height,
    connectivity: connectivity,
    seed: seed,
    trialsCap: trialsCap,
    pMin: pMin,
    pMax: pMax,
    pStep: pStep,
  }
}

function summarizeSeries(series: SeriesInstance): SeriesSummary {
  return {
    id: series.id,
    status: series.status,
    config: series.config,
    current_step: series.currentStep,
    steps: series.steps.map(function (step) {
      return {
        index: step.index,
        width: step.width,
        height: step.height,
        sampler_id: step.samplerId,
        state: step.state,
        trials_done: step.trialsDone,
        std: step.std,
        window_std: step.windowStd,
        relative_diff: step.relativeDiff,
        checks: step.checks,
        required_checks: series.config.consecutive,
        window: series.config.window,
        tolerance: series.config.tolerance,
        min_trials: series.config.minTrials,
        trend: step.trend.slice(),
      }
    }),
  }
}

function summarizeAllSeries(): SeriesSummary[] {
  return Array.from(seriesMap.values()).map(summarizeSeries)
}

function startSampler(
  params: SamplerParams,
  seriesId: string | null,
): { instance: SamplerInstance; pool: Pool | null; result: { sampler: SamplerSummary; pool: PoolSummary | null; scaling: ScalingResult } } {
  let id = 's' + nextIdNumber++
  let pool = getOrCreatePool(params)
  if (pool) pool.samplerIds.push(id)
  let now = Date.now()
  let sampler: SamplerInstance = {
    id: id,
    params: params,
    status: 'running',
    error: null,
    createdAt: now,
    startedAt: now,
    runningSince: null,
    elapsedMs: 0,
    trialsDone: 0,
    resumeCount: 0,
    worker: null,
    poolKey: pool ? pool.key : null,
    seriesId: seriesId,
    frame: null,
    frozen: null,
  }
  samplers.set(id, sampler)
  startWorker(sampler)
  let result = {
    sampler: summarizeSampler(sampler),
    pool: pool ? summarizePool(pool) : null,
    scaling: computeScaling(),
  }
  return { instance: sampler, pool: pool, result: result }
}

function createSampler(body: any): { sampler: SamplerSummary; pool: PoolSummary | null; scaling: ScalingResult } {
  let params = parseSamplerParams(body)
  let started = startSampler(params, null)
  let result = {
    sampler: started.result.sampler,
    pool: started.result.pool,
    scaling: started.result.scaling,
  }
  broadcast('added', {
    sampler: result.sampler,
    pool: result.pool,
    scaling: result.scaling,
    series: summarizeAllSeries(),
  })
  return result
}

function parseSeriesConfig(body: any): SeriesConfig {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Request body must be a JSON object')
  }
  let start = body.start === undefined ? 2 : Number(body.start)
  if (!Number.isInteger(start) || start < 2 || start > MAX_SIDE) {
    throw new Error('start must be an integer between 2 and ' + MAX_SIDE)
  }
  let pattern = body.pattern === undefined ? 'double' : body.pattern
  if (pattern !== 'double') {
    throw new Error("pattern must be 'double'")
  }
  let tolerance = body.tolerance === undefined ? 0.01 : Number(body.tolerance)
  if (!Number.isFinite(tolerance) || !(tolerance > 0) || tolerance > 1) {
    throw new Error('tolerance must be a number in (0, 1]')
  }
  let window = body.window === undefined ? 2000 : Number(body.window)
  if (!Number.isInteger(window) || window < 2 || window > WINDOW_BUFFER_CAPACITY) {
    throw new Error('window must be an integer between 2 and ' + WINDOW_BUFFER_CAPACITY)
  }
  let consecutive = body.consecutive === undefined ? 3 : Number(body.consecutive)
  if (!Number.isInteger(consecutive) || consecutive < 1 || consecutive > 100) {
    throw new Error('consecutive must be an integer between 1 and 100')
  }
  let minTrials = body.minTrials === undefined ? 10000 : Number(body.minTrials)
  if (!Number.isInteger(minTrials) || minTrials < 1) {
    throw new Error('minTrials must be a positive integer')
  }
  let connectivityInput = body.connectivity === undefined ? 4 : Number(body.connectivity)
  if (connectivityInput !== 4 && connectivityInput !== 8) {
    throw new Error('connectivity must be 4 or 8')
  }
  let seedInput = body.seed
  let seed: number
  if (seedInput === undefined || seedInput === null || seedInput === '') {
    seed =
      ((Math.floor(Math.random() * 0x7fffffff) + Math.imul(nextSeedCounter++, 2654435761)) >>> 0) %
      2147483647
  } else {
    seed = Number(seedInput)
    if (!Number.isFinite(seed) || !Number.isInteger(seed)) {
      throw new Error('seed must be an integer')
    }
    seed = seed >>> 0
  }
  return {
    start: start,
    pattern: 'double',
    tolerance: tolerance,
    window: window,
    consecutive: consecutive,
    minTrials: minTrials,
    connectivity: connectivityInput as 4 | 8,
    seed: seed,
  }
}

// Ladder order for start = 2: 2x2, 2x4, 4x2, 4x4, 4x8, 8x4, 8x8, ...
function ladderDimensions(start: number, stepIndex: number): { width: number; height: number } {
  let cycle = Math.floor(stepIndex / 3)
  let base = start * Math.pow(2, cycle)
  let within = stepIndex % 3
  if (within === 0) return { width: base, height: base }
  if (within === 1) return { width: base, height: base * 2 }
  return { width: base * 2, height: base }
}

function createLadderStep(
  series: SeriesInstance,
  stepIndex: number,
): { step: SeriesStep; instance: SamplerInstance; pool: Pool | null; result: { sampler: SamplerSummary; pool: PoolSummary | null; scaling: ScalingResult } } | null {
  let dimensions = ladderDimensions(series.config.start, stepIndex)
  if (dimensions.width > MAX_SIDE || dimensions.height > MAX_SIDE) return null
  let seed =
    ((series.config.seed >>> 0) + Math.imul(stepIndex + 1, 0x9e3779b1)) >>> 0
  let params: SamplerParams = {
    mode: 'order',
    width: dimensions.width,
    height: dimensions.height,
    connectivity: series.config.connectivity,
    seed: seed,
    trialsCap: 0,
    pMin: 0.45,
    pMax: 0.72,
    pStep: 0.02,
  }
  let step: SeriesStep = {
    index: stepIndex,
    width: dimensions.width,
    height: dimensions.height,
    samplerId: '',
    state: 'running',
    trialsDone: 0,
    std: null,
    windowStd: null,
    relativeDiff: null,
    checks: 0,
    trend: [],
  }
  series.steps.push(step)
  series.currentStep = stepIndex
  let started = startSampler(params, series.id)
  step.samplerId = started.instance.id
  return {
    step: step,
    instance: started.instance,
    pool: started.pool,
    result: {
      sampler: summarizeSampler(started.instance),
      pool: started.pool ? summarizePool(started.pool) : null,
      scaling: computeScaling(),
    },
  }
}

function createSeries(body: any): {
  series: SeriesSummary
  sampler: SamplerSummary
  pool: PoolSummary | null
  scaling: ScalingResult
} {
  let config = parseSeriesConfig(body)
  let series: SeriesInstance = {
    id: 'g' + nextSeriesNumber++,
    status: 'running',
    config: config,
    steps: [],
    currentStep: 0,
    createdAt: Date.now(),
  }
  let first = createLadderStep(series, 0)
  if (!first) throw new Error('Could not create ladder step for start ' + config.start)
  seriesMap.set(series.id, series)
  let payload = {
    sampler: summarizeSampler(first.instance),
    pool: first.pool ? summarizePool(first.pool) : null,
    scaling: computeScaling(),
    series: summarizeAllSeries(),
  }
  broadcast('added', payload)
  return {
    series: summarizeSeries(series),
    sampler: payload.sampler,
    pool: payload.pool,
    scaling: payload.scaling,
  }
}

function deleteSeries(id: string): {
  id: string
  series: SeriesSummary
  sampler: SamplerSummary | null
  pool: PoolSummary | null
  scaling: ScalingResult
} | null {
  let series = seriesMap.get(id)
  if (!series) return null
  let activeStep = series.steps[series.currentStep]
  let activeSampler = activeStep ? samplers.get(activeStep.samplerId) : undefined
  if (series.status === 'running') {
    series.status = 'stopped'
    if (activeStep && activeStep.state === 'running') activeStep.state = 'stopped'
    if (activeSampler && activeSampler.status === 'running') {
      freezeAndStop(activeSampler, 'stopped')
      if (activeStep) {
        activeStep.trialsDone = activeSampler.trialsDone
      }
    }
  }
  let pool = activeSampler && activeSampler.poolKey ? pools.get(activeSampler.poolKey) : undefined
  let result = {
    id: id,
    series: summarizeSeries(series),
    sampler: activeSampler ? summarizeSampler(activeSampler) : null,
    pool: pool ? summarizePool(pool) : null,
    scaling: computeScaling(),
  }
  broadcast('series', {
    series: summarizeAllSeries(),
    sampler: result.sampler,
    pool: result.pool,
    scaling: result.scaling,
  })
  return result
}

function computeWindowStd(pool: OrderPool, windowSize: number): number | null {
  let take = Math.min(windowSize, pool.recentCount)
  if (take < 2) return null
  let capacity = pool.recent.length
  let mean = 0
  let m2 = 0
  for (let offset = 0; offset < take; offset++) {
    let index = pool.recentWrite - 1 - offset
    if (index < 0) index += capacity
    let value = pool.recent[index]
    let delta = value - mean
    mean += delta / (offset + 1)
    m2 += delta * (value - mean)
  }
  return Math.sqrt(Math.max(0, m2 / (take - 1)))
}

function markSeriesStoppedForSampler(sampler: SamplerInstance): void {
  if (!sampler.seriesId) return
  let series = seriesMap.get(sampler.seriesId)
  if (!series || series.status !== 'running') return
  series.status = 'stopped'
  let step = series.steps[series.currentStep]
  if (step && step.samplerId === sampler.id && step.state === 'running') {
    step.state = 'stopped'
    step.trialsDone = sampler.trialsDone
  }
}

function processSeriesChecks(pool: OrderPool): {
  createdSamplers: SamplerInstance[]
  settledSamplers: SamplerInstance[]
} {
  let createdSamplers: SamplerInstance[] = []
  let settledSamplers: SamplerInstance[] = []
  for (let series of seriesMap.values()) {
    if (series.status !== 'running') continue
    let step = series.steps[series.currentStep]
    if (!step) continue
    let sampler = samplers.get(step.samplerId)
    if (!sampler || sampler.status !== 'running') {
      series.status = 'stopped'
      step.state = 'stopped'
      continue
    }
    if (sampler.poolKey !== pool.key) continue
    let config = series.config
    let trials = pool.trials
    let cumulativeStd = pool.stats.std
    step.trialsDone = trials
    step.std = cumulativeStd
    if (trials < config.minTrials) {
      step.checks = 0
      step.windowStd = null
      step.relativeDiff = null
      continue
    }
    let windowStd = computeWindowStd(pool, config.window)
    if (windowStd === null || cumulativeStd === null) continue
    let relativeDiff: number
    if (cumulativeStd > 0) {
      relativeDiff = Math.abs(windowStd - cumulativeStd) / cumulativeStd
    } else {
      relativeDiff = windowStd === 0 ? 0 : Infinity
    }
    step.windowStd = finiteOrNull(windowStd)
    step.relativeDiff = finiteOrNull(relativeDiff)
    step.trend.push({ trials: trials, std: cumulativeStd })
    if (step.trend.length > 60) step.trend.shift()
    if (relativeDiff < config.tolerance) {
      step.checks++
    } else {
      step.checks = 0
    }
    if (step.checks >= config.consecutive) {
      step.state = 'stable'
      step.trialsDone = trials
      step.std = cumulativeStd
      step.windowStd = finiteOrNull(windowStd)
      step.relativeDiff = finiteOrNull(relativeDiff)
      freezeAndStop(sampler, 'stopped')
      settledSamplers.push(sampler)
      let next = createLadderStep(series, series.currentStep + 1)
      if (next) {
        createdSamplers.push(next.instance)
      } else {
        series.status = 'completed'
      }
    }
  }
  return { createdSamplers: createdSamplers, settledSamplers: settledSamplers }
}

function stopSampler(id: string): { sampler: SamplerSummary; pool: PoolSummary | null; scaling: ScalingResult } | null {
  let sampler = samplers.get(id)
  if (!sampler) return null
  if (sampler.status !== 'running') {
    throw new Error('Sampler ' + id + ' is not running (status: ' + sampler.status + ')')
  }
  markSeriesStoppedForSampler(sampler)
  freezeAndStop(sampler, 'stopped')
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  let result = {
    sampler: summarizeSampler(sampler),
    pool: pool ? summarizePool(pool) : null,
    scaling: computeScaling(),
    series: summarizeAllSeries(),
  }
  broadcast('update', result)
  return result
}

function resumeSampler(id: string): { sampler: SamplerSummary; pool: PoolSummary | null; scaling: ScalingResult } | null {
  let sampler = samplers.get(id)
  if (!sampler) return null
  if (sampler.status !== 'stopped') {
    throw new Error('Sampler ' + id + ' is not stopped (status: ' + sampler.status + ')')
  }
  sampler.resumeCount++
  startWorker(sampler)
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  let result = {
    sampler: summarizeSampler(sampler),
    pool: pool ? summarizePool(pool) : null,
    scaling: computeScaling(),
    series: summarizeAllSeries(),
  }
  broadcast('update', result)
  return result
}

function removeSampler(id: string): { id: string; pool: PoolSummary | null; scaling: ScalingResult } | null {
  let sampler = samplers.get(id)
  if (!sampler) return null
  markSeriesStoppedForSampler(sampler)
  if (sampler.worker) {
    stopWorker(sampler)
  }
  if (sampler.status === 'running') {
    finishRunningSegment(sampler)
  }
  samplers.delete(id)
  let pool = sampler.poolKey ? pools.get(sampler.poolKey) : undefined
  if (pool) {
    pool.samplerIds = pool.samplerIds.filter(function (existing) {
      return existing !== id
    })
  }
  let result = {
    id: id,
    pool: pool ? summarizePool(pool) : null,
    scaling: computeScaling(),
  }
  broadcast('removed', {
    id: result.id,
    pool: result.pool,
    scaling: result.scaling,
    series: summarizeAllSeries(),
  })
  return result
}

function sendJson(response: import('node:http').ServerResponse, statusCode: number, data: unknown): void {
  let body = JSON.stringify(data)
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

function readJsonBody(request: import('node:http').IncomingMessage): Promise<any> {
  return new Promise(function (resolve, reject) {
    let chunks: Buffer[] = []
    let size = 0
    request.on('data', function (chunk: Buffer) {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('Request body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', function () {
      let text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch (error) {
        reject(new Error('Invalid JSON body'))
      }
    })
    request.on('error', function (error) {
      reject(error)
    })
  })
}

function serveFile(response: import('node:http').ServerResponse, filePath: string): void {
  fs.readFile(filePath, function (error, content) {
    if (error) {
      sendJson(response, 404, { error: 'Not found' })
      return
    }
    let extension = path.extname(filePath)
    response.writeHead(200, {
      'Content-Type': STATIC_TYPES[extension] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
    })
    response.end(content)
  })
}

async function handleRequest(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse): Promise<void> {
  let method = request.method || 'GET'
  let url = new URL(request.url || '/', 'http://localhost')
  let pathname = decodeURIComponent(url.pathname)

  if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    serveFile(response, path.join(rootDir, 'index.html'))
    return
  }
  if (method === 'GET' && pathname === '/favicon.ico') {
    response.writeHead(204)
    response.end()
    return
  }
  if (method === 'GET' && pathname.startsWith('/dist/')) {
    let name = pathname.slice('/dist/'.length)
    if (!/^[A-Za-z0-9._-]+\.js$/.test(name)) {
      sendJson(response, 404, { error: 'Not found' })
      return
    }
    let filePath = path.join(distDir, name)
    if (!filePath.startsWith(distDir + path.sep)) {
      sendJson(response, 404, { error: 'Not found' })
      return
    }
    serveFile(response, filePath)
    return
  }

  if (method === 'GET' && pathname === '/api/samplers') {
    sendJson(response, 200, {
      samplers: Array.from(samplers.values()).map(summarizeSampler),
    })
    return
  }

  if (method === 'GET' && pathname === '/api/pools') {
    sendJson(response, 200, {
      pools: Array.from(pools.values()).map(summarizePool),
    })
    return
  }

  if (method === 'GET' && pathname === '/api/scaling') {
    sendJson(response, 200, computeScaling())
    return
  }

  if (method === 'GET' && pathname === '/api/events') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write('retry: 2000\n\n')
    response.write('event: snapshot\ndata: ' + JSON.stringify(snapshotPayload()) + '\n\n')
    sseClients.add(response)
    request.on('close', function () {
      sseClients.delete(response)
    })
    return
  }

  if (method === 'POST' && pathname === '/api/samplers') {
    try {
      let body = await readJsonBody(request)
      let result = createSampler(body)
      sendJson(response, 201, result)
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) })
    }
    return
  }

  if (method === 'GET' && pathname === '/api/series') {
    sendJson(response, 200, { series: summarizeAllSeries() })
    return
  }

  if (method === 'POST' && pathname === '/api/series') {
    try {
      let body = await readJsonBody(request)
      let result = createSeries(body)
      sendJson(response, 201, result)
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) })
    }
    return
  }

  let seriesRoute = pathname.match(/^\/api\/series\/([^/]+)$/)
  if (method === 'DELETE' && seriesRoute) {
    let result = deleteSeries(seriesRoute[1])
    if (!result) {
      sendJson(response, 404, { error: 'Series not found: ' + seriesRoute[1] })
      return
    }
    sendJson(response, 200, {
      ok: true,
      id: result.id,
      series: result.series,
      sampler: result.sampler,
      pool: result.pool,
      scaling: result.scaling,
    })
    return
  }

  let samplerRoute = pathname.match(/^\/api\/samplers\/([^/]+)(?:\/(stop|resume))?$/)
  if (samplerRoute) {
    let id = samplerRoute[1]
    let action = samplerRoute[2] || null
    if (method === 'DELETE' && action === null) {
      let result = removeSampler(id)
      if (!result) {
        sendJson(response, 404, { error: 'Sampler not found: ' + id })
        return
      }
      sendJson(response, 200, { ok: true, id: result.id, pool: result.pool, scaling: result.scaling })
      return
    }
    if (method === 'POST' && action === 'stop') {
      try {
        let result = stopSampler(id)
        if (!result) {
          sendJson(response, 404, { error: 'Sampler not found: ' + id })
          return
        }
        sendJson(response, 200, result)
      } catch (error) {
        sendJson(response, 409, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (method === 'POST' && action === 'resume') {
      try {
        let result = resumeSampler(id)
        if (!result) {
          sendJson(response, 404, { error: 'Sampler not found: ' + id })
          return
        }
        sendJson(response, 200, result)
      } catch (error) {
        sendJson(response, 409, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
  }

  sendJson(response, 404, { error: 'Not found' })
}

function parsePort(argv: string[]): number {
  let port = DEFAULT_PORT
  for (let index = 0; index < argv.length; index++) {
    let arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: node dist/server.js [--port <port>]')
      console.log('  --port <port>  port to listen on (default ' + DEFAULT_PORT + ')')
      process.exit(0)
    }
    let value: string | null = null
    let equals = arg.indexOf('=')
    if (arg.startsWith('--port') && equals !== -1) {
      value = arg.slice(equals + 1)
      arg = arg.slice(0, equals)
    }
    if (arg !== '--port') {
      throw new Error('Unknown argument: ' + arg)
    }
    if (value === null) {
      value = argv[++index]
      if (value === undefined) throw new Error('Missing value for --port')
    }
    let parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error('--port must be an integer between 1 and 65535')
    }
    port = parsed
  }
  return port
}

function shutdown(server: import('node:http').Server): void {
  for (let sampler of samplers.values()) {
    stopWorker(sampler)
  }
  for (let client of sseClients) {
    try {
      client.end()
    } catch (error) {
      // already closed
    }
  }
  sseClients.clear()
  server.close(function () {
    process.exit(0)
  })
  setTimeout(function () {
    process.exit(0)
  }, 500).unref()
}

function main(): void {
  let port: number
  try {
    port = parsePort(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  let server = http.createServer(function (request, response) {
    handleRequest(request, response).catch(function (error) {
      if (!response.headersSent) {
        sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
      } else {
        response.end()
      }
    })
  })
  sseHeartbeat = setInterval(function () {
    for (let client of sseClients) {
      try {
        client.write(': ping\n\n')
      } catch (error) {
        sseClients.delete(client)
      }
    }
  }, 15000)
  server.listen(port, function () {
    console.log('Percolation sampler server listening on http://localhost:' + port)
    console.log('Worker script: ' + workerFile)
  })
  process.on('SIGINT', function () {
    shutdown(server)
  })
  process.on('SIGTERM', function () {
    shutdown(server)
  })
}

main()
})()
