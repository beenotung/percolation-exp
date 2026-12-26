type PercolationRng = () => number

type GridShapeOptions = {
  width?: number
  height?: number
  size?: number
}

type MakeGridOptions = {
  width: number
  height: number
  p: number
  rng: PercolationRng
}

type FindSpanningOptions = {
  grid: Uint8Array
  width: number
  height: number
  connectivity?: 4 | 8
}

type SpanningResult = {
  spans: boolean
  cluster: Uint8Array
}

type SpanProbabilityOptions = GridShapeOptions & {
  p: number
  trials: number
  connectivity?: 4 | 8
  seed?: number
}

type EstimatePcOptions = GridShapeOptions & {
  trials: number
  pMin?: number
  pMax?: number
  pStep?: number
  connectivity?: 4 | 8
  seed?: number
}

type ProbabilitySample = {
  p: number
  probability: number
}

type EstimatePcResult = {
  pc: number
  curve: ProbabilitySample[]
}

type OrderSamplerOptions = GridShapeOptions & {
  connectivity?: 4 | 8
}

type OrderTrial = (rng: PercolationRng) => number

type SampleThresholdOrderOptions = GridShapeOptions & {
  trials: number
  connectivity?: 4 | 8
  rng: PercolationRng
}

type ThresholdSamples = {
  trials: number
  mean: number
  stderr: number
  samples: Float64Array
}

type CrossingUncertaintyOptions = {
  curve: ProbabilitySample[]
  trialsPerPoint: number
}

type PercolationApi = {
  mulberry32: (seed: number) => PercolationRng
  seedForPoint: (seed: number, p: number) => number
  makeGrid: (options: MakeGridOptions) => Uint8Array
  findSpanning: (options: FindSpanningOptions) => SpanningResult
  spanProbability: (options: SpanProbabilityOptions) => number
  crossingP: (curve: ProbabilitySample[]) => number
  crossingUncertainty: (options: CrossingUncertaintyOptions) => number
  estimatePc: (options: EstimatePcOptions) => EstimatePcResult
  createOrderSampler: (options: OrderSamplerOptions) => OrderTrial
  sampleThresholdOrder: (options: SampleThresholdOrderOptions) => ThresholdSamples
}

declare const Percolation: PercolationApi

type SamplerMode = 'order' | 'sweep' | 'fixed'

type SamplerParams = {
  mode: SamplerMode
  width: number
  height: number
  connectivity: 4 | 8
  seed: number
  trialsCap: number
  pMin: number
  pMax: number
  pStep: number
}

type SamplerStatus = 'running' | 'stopped' | 'done' | 'error'

type FixedFrame = {
  trial: number
  i: number
  n: number
  width: number
  height: number
  spans: boolean
  tippingFraction: number | null
  filled: string
  cluster: string | null
  trials_done: number
  elapsed_ms: number
}

type SamplerSummary = {
  id: string
  params: SamplerParams
  status: SamplerStatus
  error: string | null
  elapsed_ms: number
  trials_done: number
  trials_per_second: number
  pool_key: string | null
  pc: number | null
  pc_error: number | null
  curve: ProbabilitySample[]
  frame: FixedFrame | null
}

type PoolStats = {
  count: number
  mean: number | null
  median: number | null
  std: number | null
  stderr: number | null
  min: number | null
  max: number | null
  p10: number | null
  q1: number | null
  q3: number | null
  p90: number | null
}

type PoolSummary = {
  key: string
  color: string
  mode: SamplerMode
  width: number
  height: number
  connectivity: 4 | 8
  pMin: number | null
  pMax: number | null
  pStep: number | null
  sampler_ids: string[]
  active_samplers: number
  trials_done: number
  pc: number | null
  pc_error: number | null
  stats: PoolStats | null
  curve: ProbabilitySample[]
}

type ScalingPoint = {
  pool_key: string
  color: string
  mode: SamplerMode
  width: number
  height: number
  aspect: string
  L: number
  trials_done: number
  pc: number | null
  pc_error: number | null
  included: boolean
  reason: string | null
}

type ScalingResidual = {
  pool_key: string
  size: number
  width: number
  height: number
  residual: number
}

type ScalingFit = {
  pc_infinity: number
  pc_infinity_error: number
  slope: number
  residual_rms: number
  points_used: number
  residuals: ScalingResidual[]
}

type ScalingGroup = {
  aspect: string
  aspect_value: number
  orientation: 'square' | 'wide' | 'tall'
  reference: number | null
  status: 'ok' | 'need 3 sizes'
  message: string
  distinct_sizes: number
  required_sizes: number
  nu: number
  exponent: number
  L_definition: string
  pools: ScalingPoint[]
  fit: ScalingFit | null
}

type ScalingResult = {
  nu: number
  exponent: number
  required_sizes: number
  L_definition: string
  groups: ScalingGroup[]
}

type SeriesStepState = 'running' | 'stable' | 'stopped' | 'error'

type SeriesStatus = 'running' | 'stopped' | 'completed'

type SeriesConfig = {
  start: number
  pattern: 'double'
  tolerance: number
  window: number
  consecutive: number
  minTrials: number
  connectivity: 4 | 8
  seed: number
}

type SeriesTrendPoint = {
  trials: number
  std: number
}

type SeriesStepSummary = {
  index: number
  width: number
  height: number
  sampler_id: string
  state: SeriesStepState
  trials_done: number
  std: number | null
  window_std: number | null
  relative_diff: number | null
  checks: number
  required_checks: number
  window: number
  tolerance: number
  min_trials: number
  trend: SeriesTrendPoint[]
}

type SeriesSummary = {
  id: string
  status: SeriesStatus
  config: SeriesConfig
  current_step: number
  steps: SeriesStepSummary[]
}
