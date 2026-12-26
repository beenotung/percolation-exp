#!/usr/bin/env node
'use strict'

let modulePath = __filename.endsWith('.ts') ? './percolation.ts' : './percolation'
let percolation = require(modulePath) as PercolationApi

let REFERENCE_PC: Record<4 | 8, number> = {
  4: 0.59274621,
  8: 0.4073,
}

let DEFAULT_SIZES = [16, 32, 64, 128, 256]
let DEFAULT_SEED = 20261226
let COARSE_MIN = 0.25
let COARSE_MAX = 0.75
let COARSE_STEP = 0.05
let REFINE_ROUNDS = 2
let REFINE_DIVISIONS = 8

type SweepOptions = {
  maxSize: number
  trials: number | null
  connectivity: 4 | 8
  seed: number
}

type Bracket = {
  low: number
  high: number
}

function defaultTrials(size: number): number {
  return size <= 64 ? 200 : 100
}

function parseArgs(argv: string[]): SweepOptions {
  let options: SweepOptions = {
    maxSize: 256,
    trials: null,
    connectivity: 4,
    seed: DEFAULT_SEED,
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
    if (arg !== '--max-size' && arg !== '--trials' && arg !== '--connectivity' && arg !== '--seed') {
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
      '  --max-size <L>        largest grid side to run (default 256; sizes 16..max)',
      '  --trials <N>          trials per p sample (default 200 for L<=64, 100 for L>=128)',
      '  --connectivity <4|8>  neighbour connectivity (default 4)',
      '  --seed <N>            PRNG seed (default ' + DEFAULT_SEED + ')',
      '  --help                show this help',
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

function measureSize(options: {
  size: number
  trials: number
  connectivity: 4 | 8
  seed: number
}): EstimatePcResult {
  let size = options.size
  let trials = options.trials
  let connectivity = options.connectivity
  let seed = options.seed
  let sampleMap = new Map<number, ProbabilitySample>()

  let coarse = percolation.estimatePc({
    size: size,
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
    let width = bracket.high - bracket.low
    if (width < 1e-4) break
    let refined = percolation.estimatePc({
      size: size,
      trials: trials,
      pMin: bracket.low,
      pMax: bracket.high,
      pStep: width / REFINE_DIVISIONS,
      connectivity: connectivity,
      seed: seed,
    })
    curve = mergeCurve(sampleMap, refined.curve)
  }

  return {
    pc: percolation.crossingP(curve),
    curve: curve,
  }
}

function formatSigned(value: number): string {
  return (value >= 0 ? '+' : '-') + Math.abs(value).toFixed(6)
}

function main(): void {
  let options = parseArgs(process.argv.slice(2))
  let sizes = DEFAULT_SIZES.filter(function (size) {
    return size <= options.maxSize
  })
  if (sizes.length === 0) {
    sizes = [options.maxSize]
  }
  let reference = REFERENCE_PC[options.connectivity]
  let startedAt = Date.now()

  console.log(
    'Site percolation sweep (' + options.connectivity + '-neighbour, seed ' + options.seed + ')',
  )
  console.log('')
  console.log('  L      trials    p_c(L)')
  let lastPc = NaN
  let lastSize = sizes[sizes.length - 1]
  for (let index = 0; index < sizes.length; index++) {
    let size = sizes[index]
    let trials = options.trials === null ? defaultTrials(size) : options.trials
    let result = measureSize({
      size: size,
      trials: trials,
      connectivity: options.connectivity,
      seed: options.seed,
    })
    lastPc = result.pc
    console.log(
      String(size).padStart(3) +
        '  ' +
        String(trials).padStart(8) +
        '  ' +
        result.pc.toFixed(6),
    )
  }
  console.log('')
  console.log('Reference p_c = ' + reference)
  console.log('Gap p_c(' + lastSize + ') - p_c = ' + formatSigned(lastPc - reference))
  console.log('Elapsed: ' + ((Date.now() - startedAt) / 1000).toFixed(1) + ' s')
}

main()
