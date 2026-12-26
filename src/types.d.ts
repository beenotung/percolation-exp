type PercolationRng = () => number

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

type SpanProbabilityOptions = {
  size: number
  p: number
  trials: number
  connectivity?: 4 | 8
  seed?: number
}

type EstimatePcOptions = {
  size: number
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

type PercolationApi = {
  mulberry32: (seed: number) => PercolationRng
  makeGrid: (options: MakeGridOptions) => Uint8Array
  findSpanning: (options: FindSpanningOptions) => SpanningResult
  spanProbability: (options: SpanProbabilityOptions) => number
  crossingP: (curve: ProbabilitySample[]) => number
  estimatePc: (options: EstimatePcOptions) => EstimatePcResult
}

declare const Percolation: PercolationApi
