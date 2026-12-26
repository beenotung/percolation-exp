#!/usr/bin/env node
;(function () {
'use strict'

let modulePath = __filename.endsWith('.ts') ? './percolation.ts' : './percolation'
let percolation = require(modulePath) as PercolationApi

let REFERENCE_PC: Record<4 | 8, number> = {
  4: 0.59274605079,
  8: 0.40725394921,
}

let DEFAULT_SIZES = [16, 32, 64, 128, 256]
let DEFAULT_SEED = 20261226
let COARSE_MIN = 0.25
let COARSE_MAX = 0.75
let COARSE_STEP = 0.05
let REFINE_ROUNDS = 2
let REFINE_DIVISIONS = 8

type SweepMethod = 'order' | 'bernoulli'

type SweepOptions = {
  maxSize: number
  trials: number | null
  connectivity: 4 | 8
  seed: number
  method: SweepMethod
  width: number | null
  height: number | null
}

type Shape = {
  width: number
  height: number
}

type Bracket = {
  low: number
  high: number
}

function defaultTrials(method: SweepMethod, size: number): number {
  if (method === 'order') return 2000
  return size <= 64 ? 200 : 100
}

function parseArgs(argv: string[]): SweepOptions {
  let options: SweepOptions = {
    maxSize: 256,
    trials: null,
    connectivity: 4,
    seed: DEFAULT_SEED,
    method: 'order',
    width: null,
    height: null,
  }
  for (let index = 0; index < argv.length; index++) {
    let arg = argv[index]
    let value: string | null = null
    let equals = arg.indexOf('=')
    if (arg.startsWith('--') && equals !== -1) {
      value = arg.slice(equals + 1)
      arg = arg.slice(0, equals)
    }
    if (arg === '--help' || arg === '-h') {
      printHelp()
      process.exit(0)
    }
    if (
      arg !== '--max-size' &&
      arg !== '--trials' &&
      arg !== '--connectivity' &&
      arg !== '--seed' &&
      arg !== '--method' &&
      arg !== '--width' &&
      arg !== '--height'
    ) {
      throw new Error('Unknown flag: ' + arg)
    }
    if (value === null) {
      value = argv[++index]
      if (value === undefined) throw new Error('Missing value for ' + arg)
    }
    if (arg === '--max-size') {
      options.maxSize = parseInteger(arg, value, 2)
    } else if (arg === '--trials') {
      options.trials = parseInteger(arg, value, 1)
    } else if (arg === '--connectivity') {
      let connectivity = parseInteger(arg, value, 4)
      if (connectivity !== 4 && connectivity !== 8) {
        throw new Error('--connectivity must be 4 or 8')
      }
      options.connectivity = connectivity
    } else if (arg === '--seed') {
      options.seed = parseInteger(arg, value, -2147483648)
    } else if (arg === '--method') {
      if (value !== 'order' && value !== 'bernoulli') {
        throw new Error('--method must be order or bernoulli')
      }
      options.method = value
    } else if (arg === '--width') {
      options.width = parseInteger(arg, value, 1)
    } else if (arg === '--height') {
      options.height = parseInteger(arg, value, 1)
    }
  }
  return options
}

function parseInteger(name: string, value: string, minimum: number): number {
  let parsed = Number(value)
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(name + ' expects an integer >= ' + minimum + ', got: ' + value)
  }
  return parsed
}

function printHelp(): void {
  console.log(
    [
      'Usage: node src/sweep.ts [options]',
      '',
      'Options:',
      '  --method <order|bernoulli>  threshold estimator (default order: random sequential fill)',
      '  --max-size <L>              largest square side in the default series (default 256)',
      '  --width <W>                 run a single rectangle (default height = width)',
      '  --height <H>                run a single rectangle (default width = height)',
      '  --trials <N>                trials per size or per p sample',
      '                              (default 2000 for order; 200 for L<=64, 100 for L>=128 for bernoulli)',
      '  --connectivity <4|8>        neighbour connectivity (default 4)',
      '  --seed <N>                  PRNG seed (default ' + DEFAULT_SEED + ')',
      '  --help                      show this help',
    ].join('\n'),
  )
}

function findBracket(curve: ProbabilitySample[]): Bracket {
  for (let index = 0; index < curve.length; index++) {
    if (curve[index].probability >= 0.5) {
      if (index === 0) {
        return { low: curve[0].p, high: curve[0].p }
      }
      return { low: curve[index - 1].p, high: curve[index].p }
    }
  }
  let last = curve[curve.length - 1].p
  return { low: last, high: last }
}

function mergeCurve(sampleMap: Map<number, ProbabilitySample>, curve: ProbabilitySample[]): ProbabilitySample[] {
  for (let index = 0; index < curve.length; index++) {
    let point = curve[index]
    let key = Math.round(point.p * 1e6)
    if (!sampleMap.has(key)) {
      sampleMap.set(key, { p: point.p, probability: point.probability })
    }
  }
  return Array.from(sampleMap.values()).sort(function (left, right) {
    return left.p - right.p
  })
}

function measureBernoulliSize(options: {
  width: number
  height: number
  trials: number
  connectivity: 4 | 8
  seed: number
}): { pc: number; stderr: number } {
  let width = options.width
  let height = options.height
  let trials = options.trials
  let connectivity = options.connectivity
  let seed = options.seed
  let sampleMap = new Map<number, ProbabilitySample>()

  let coarse = percolation.estimatePc({
    width: width,
    height: height,
    trials: trials,
    pMin: COARSE_MIN,
    pMax: COARSE_MAX,
    pStep: COARSE_STEP,
    connectivity: connectivity,
    seed: seed,
  })
  let curve = mergeCurve(sampleMap, coarse.curve)

  for (let round = 0; round < REFINE_ROUNDS; round++) {
    let bracket = findBracket(curve)
    let bracketWidth = bracket.high - bracket.low
    if (bracketWidth < 1e-4) break
    let refined = percolation.estimatePc({
      width: width,
      height: height,
      trials: trials,
      pMin: bracket.low,
      pMax: bracket.high,
      pStep: bracketWidth / REFINE_DIVISIONS,
      connectivity: connectivity,
      seed: seed,
    })
    curve = mergeCurve(sampleMap, refined.curve)
  }

  return {
    pc: percolation.crossingP(curve),
    stderr: percolation.crossingUncertainty({ curve: curve, trialsPerPoint: trials }),
  }
}

function measureOrderSize(options: {
  width: number
  height: number
  trials: number
  connectivity: 4 | 8
  seed: number
}): { pc: number; stderr: number } {
  let width = options.width
  let height = options.height
  let seed = (
    (options.seed >>> 0) ^
    Math.imul(width, 0x9e3779b1) ^
    Math.imul(height, 0x85ebca6b)
  ) >>> 0
  let result = percolation.sampleThresholdOrder({
    width: width,
    height: height,
    trials: options.trials,
    connectivity: options.connectivity,
    rng: percolation.mulberry32(seed),
  })
  return { pc: result.mean, stderr: result.stderr }
}

function formatSigned(value: number): string {
  return (value >= 0 ? '+' : '-') + Math.abs(value).toFixed(6)
}

function shapeLabel(shape: Shape): string {
  return shape.width === shape.height ? String(shape.width) : shape.width + 'x' + shape.height
}

function main(): void {
  let options = parseArgs(process.argv.slice(2))
  let shapes: Shape[]
  if (options.width !== null || options.height !== null) {
    let width = options.width !== null ? options.width : (options.height as number)
    let height = options.height !== null ? options.height : (options.width as number)
    shapes = [{ width: width, height: height }]
  } else {
    shapes = DEFAULT_SIZES.filter(function (size) {
      return size <= options.maxSize
    }).map(function (size) {
      return { width: size, height: size }
    })
    if (shapes.length === 0) shapes = [{ width: options.maxSize, height: options.maxSize }]
  }
  let reference = REFERENCE_PC[options.connectivity]
  let startedAt = Date.now()

  console.log(
    'Site percolation sweep (' +
      (options.method === 'order' ? 'order fill' : 'bernoulli') +
      ', ' +
      options.connectivity +
      '-neighbour, seed ' +
      options.seed +
      ')',
  )
  console.log('')
  console.log('  shape     trials       p_c(L)        stderr')
  let lastPc = NaN
  let lastLabel = ''
  for (let index = 0; index < shapes.length; index++) {
    let shape = shapes[index]
    let size = Math.max(shape.width, shape.height)
    let trials = options.trials === null ? defaultTrials(options.method, size) : options.trials
    let result =
      options.method === 'order'
        ? measureOrderSize({
            width: shape.width,
            height: shape.height,
            trials: trials,
            connectivity: options.connectivity,
            seed: options.seed,
          })
        : measureBernoulliSize({
            width: shape.width,
            height: shape.height,
            trials: trials,
            connectivity: options.connectivity,
            seed: options.seed,
          })
    lastPc = result.pc
    lastLabel = shapeLabel(shape)
    let stderrText = Number.isFinite(result.stderr) ? result.stderr.toFixed(6) : '-'
    console.log(
      lastLabel.padStart(7) +
        String(trials).padStart(11) +
        result.pc.toFixed(6).padStart(13) +
        stderrText.padStart(14),
    )
  }
  console.log('')
  console.log('Reference p_c = ' + reference)
  console.log('Gap p_c(' + lastLabel + ') - p_c = ' + formatSigned(lastPc - reference))
  console.log('Elapsed: ' + ((Date.now() - startedAt) / 1000).toFixed(1) + ' s')
}

main()
})()
