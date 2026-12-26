# percolation-exp

A Monte Carlo experiment measuring the **site-percolation threshold** of the 2D square lattice.

## The phenomenon

Percolation is the study of connected clusters in random media, introduced by Broadbent and Hammersley in 1957. Each lattice site is independently occupied with probability `p`; as `p` grows, clusters merge and at a critical probability `p_c` an infinite (or top-to-bottom spanning) cluster first appears. This onset is a phase transition, and `p_c` is its critical point.

For site percolation on the 2D square lattice the threshold is `p_c = 0.59274621...`. It is a Monte Carlo constant with no known closed form. Related exact and numerical values put it in context: **bond** percolation on the square lattice is exactly `0.5` by self-duality, 8-neighbour (Moore) site percolation is about `0.4073`, triangular site percolation is `0.5`, honeycomb site percolation is about `0.697`, and 3D cubic site percolation is about `0.3116`.

Near the threshold the correlation length diverges with exponent `nu = 4/3`, and the critical cluster is fractal with dimension `D = 91/48 ~= 1.896`. Finite-size scaling means a grid of side `L` has a rounded transition of width proportional to `L^(-1/nu)`; larger grids pin `p_c` down more sharply.

## What this repo measures and how

The core module `src/percolation.ts` fills an `L x L` grid site by site with a deterministic PRNG (`mulberry32`), then finds a top-to-bottom spanning cluster by breadth-first flood fill from the top row (4-neighbour by default, optionally 8-neighbour). `estimatePc` sweeps a `p` grid and takes the `p` value where the spanning probability crosses `0.5` by linear interpolation between the bracketing samples.

The CLI runs a coarse `p` grid over `[0.25, 0.75]` (step `0.05`), brackets the `0.5` crossing, and refines that bracket twice with 8 subdivisions each. It uses 200 trials per `p` sample for `L <= 64` and 100 trials for `L >= 128`, with a per-`p` deterministic seed stream.

```sh
npm test                 # tsc --noEmit
npm run build            # compiles src/ into dist/
node src/sweep.ts        # runs directly on Node >= 24 via type stripping
node dist/sweep.js       # same CLI from the compiled output
```

Flags: `--max-size <L>` (default 256), `--trials <N>` (override per-size trial count), `--connectivity <4|8>` (default 4), `--seed <N>`, `--help`.

To view the interactive page, run `npm run build` and open `index.html` in a browser (no server or network access needed; it loads `dist/percolation.js` and `dist/web.js`).

## Results

Measured with `node src/sweep.ts` (4-neighbour, seed 20261226, wall time about 7.4 s):

| L | trials | p_c(L) |
|---:|---:|---:|
| 16 | 200 | 0.584301 |
| 32 | 200 | 0.590451 |
| 64 | 200 | 0.589844 |
| 128 | 100 | 0.591406 |
| 256 | 100 | 0.591233 |

Reference `p_c = 0.59274621`; gap `p_c(256) - p_c = -0.001514`.

The same sweep with `--connectivity 8` (8-neighbour, reference `0.4073`) gives:

| L | trials | p_c(L) |
|---:|---:|---:|
| 16 | 200 | 0.399635 |
| 32 | 200 | 0.408053 |
| 64 | 200 | 0.406944 |
| 128 | 100 | 0.407552 |
| 256 | 100 | 0.407161 |

Gap `p_c(256) - 0.4073 = -0.000139`.
