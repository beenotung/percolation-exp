# percolation-exp

A Monte Carlo experiment measuring the **site-percolation threshold** of the 2D square lattice, delivered as a standalone CLI and as a long-lived multi-sampler web server with a dashboard.

## The phenomenon

Percolation is the study of connected clusters in random media, introduced by Broadbent and Hammersley in 1957. Each lattice site is independently occupied with probability `p`; as `p` grows, clusters merge and at a critical probability `p_c` an infinite (or top-to-bottom spanning) cluster first appears. This onset is a phase transition, and `p_c` is its critical point.

For site percolation on the 2D square lattice the threshold is `p_c = 0.59274605079...`. It is a Monte Carlo constant with no known closed form. Related exact and numerical values put it in context: **bond** percolation on the square lattice is exactly `0.5` by self-duality, 8-neighbour (Moore) site percolation is about `0.40725394921`, triangular site percolation is `0.5`, honeycomb site percolation is about `0.697`, and 3D cubic site percolation is about `0.3116`.

Near the threshold the correlation length diverges with exponent `nu = 4/3`, and the critical cluster is fractal with dimension `D = 91/48 ~= 1.896`. Finite-size scaling means a grid of side `L` has a rounded transition whose width scales as `L^(-1/nu)`; larger grids pin `p_c` down more sharply.

- for square shape (1:1), the threshold is:
  - 0.59274605079  (4-neighbour)
  - 0.40725394921  (8-neighbour)
- for wide shape (2:1, measured on `256 x 128`), the threshold is:
  - 0.58223 +/- 0.00011  (4-neighbour, 10,135 trials)
  - 0.39710 +/- 0.00024  (8-neighbour, 2000 trials)
- for tall shape (1:2, measured on `128 x 256`), the threshold is:
  - 0.60298 +/- 0.00011  (4-neighbour, 10,111 trials)
  - 0.41773 +/- 0.00024  (8-neighbour, 2000 trials)

The shape ladder behind the wide and tall numbers (4-neighbour): wide `8x4 = 0.4816`, `16x8 = 0.5177`, `32x16 = 0.5459`, `64x32 = 0.5634`, `128x64 = 0.5752`, `256x128 = 0.5822`; tall `4x8 = 0.6930`, `8x16 = 0.6589`, `16x32 = 0.6357`, `32x64 = 0.6199`, `64x128 = 0.6096`, `128x256 = 0.6030`.

The threshold is the same for every aspect ratio in the large-size limit (`0.59274605079` for 4-neighbour, `0.40725394921` for 8-neighbour); the aspect ratio changes the size of the finite-size correction (wide grids sit below the limit, tall grids above it, both moving toward it as the sides grow), which is why the finite-size scaling fit is done per aspect-ratio group.

The 4-neighbour and 8-neighbour thresholds are dual on any rectangle: an 8-connected open top-to-bottom path exists in `w x h` exactly when no 4-connected closed left-to-right path does, so `p_c(8, w x h) = 1 - p_c(4, h x w)` (rotate so the axes match, then use the `1 - p` complement). The rectangles confirm it: `1 - 0.60298 = 0.39702` against the measured `0.39710 +/- 0.00024` for `256 x 128` 8-neighbour, and `1 - 0.58223 = 0.41777` against `0.41773 +/- 0.00024` for `128 x 256`.

## The order (random sequential fill) ensemble

In the default `order` method a trial works on `n = width * height` cells: draw a uniformly random permutation of the cells, fill them one at a time (`i = 0, 1, 2, ...` at fill fraction `f = i / n`), and stop at the first count `i*` where the top row connects to the bottom row (4- or 8-neighbour). That single trial yields one tipping point `f* = i* / n`.

The mean of `f*` over trials is the threshold estimate `p_c` at that size, with standard error `stderr = sd / sqrt(trials)`. A single trial already gives a threshold value, so the order estimate converges much faster than estimating a spanning probability from independent Bernoulli fills. In the large-`n` limit this fixed-count ensemble has the same threshold as independent Bernoulli site percolation with `p = i / n`; the Bernoulli method is kept as `--method bernoulli` and as the optional `sweep` sampler mode.

The distribution of `f*` is stored per pool: `count`, `mean`, `median`, `std` (sample standard deviation), `stderr`, `min`, `max`, and the deciles/quartiles `p10`, `q1`, `q3`, `p90`, together with a histogram whose cumulative distribution is the fill-fraction curve `P(f* <= f)`. The `std` is the width of the transition at that grid size and shrinks as `L^(-1/nu)` (for 4-neighbour square grids roughly by `0.6` per doubling of `L`).

The core module `src/percolation.ts` provides `mulberry32`, `makeGrid`, `findSpanning` (BFS flood fill returning `{ spans, cluster }`), `estimatePc` (Bernoulli sweep with 0.5-crossing interpolation and binomial crossing uncertainty), `sampleThresholdOrder` (returns `{ trials, mean, stderr, samples }`), and `createOrderSampler` (union-find trial over `n` cells plus two virtual top/bottom nodes). `estimatePc`, `sampleThresholdOrder` and the server accept `width` and `height` separately; giving only one makes a square, and the legacy `size` option still works.

## CLI

```sh
npm test                 # tsc --noEmit
npm run build            # compiles src/ into dist/
node dist/sweep.js       # default: order method, 4-neighbour, L = 16, 32, 64, 128, 256
node src/sweep.ts        # same CLI directly on Node >= 24 via type stripping
```

Flags: `--method <order|bernoulli>` (default `order`), `--max-size <L>` (default 256 for the square series), `--width <W>` and `--height <H>` (run one rectangle instead of the series; one side defaults to the other), `--trials <N>` (default 2000 per size for order; 200 for `L <= 64` and 100 for `L >= 128` per `p` sample for bernoulli), `--connectivity <4|8>`, `--seed <N>`, `--help`.

The Bernoulli method runs a coarse `p` grid over `[0.25, 0.75]` (step `0.05`), brackets the 0.5 crossing, and refines that bracket twice with 8 subdivisions each. The order method reports the mean `f*` with its standard error; its `p_c(L)` column is that mean. `--width` / `--height` accept rectangles; the default series stays square because finite-size scaling assumes square aspect ratio.

## Results

Measured with `node dist/sweep.js` (order method, 4-neighbour, seed 20261226, 2000 trials per size, wall time about 6.2 s):

| L | trials | p_c(L) = mean f* | stderr |
|---:|---:|---:|---:|
| 16 | 2000 | 0.592152 | 0.001231 |
| 32 | 2000 | 0.592450 | 0.000777 |
| 64 | 2000 | 0.593224 | 0.000498 |
| 128 | 2000 | 0.592887 | 0.000306 |
| 256 | 2000 | 0.592819 | 0.000177 |

Reference `p_c = 0.59274605079`; gap `p_c(256) - p_c = +0.000073`.

`node dist/sweep.js --connectivity 8` (order method, 8-neighbour, reference `0.40725394921`, wall time about 6.1 s):

| L | trials | p_c(L) = mean f* | stderr |
|---:|---:|---:|---:|
| 16 | 2000 | 0.414242 | 0.001272 |
| 32 | 2000 | 0.408588 | 0.000804 |
| 64 | 2000 | 0.408136 | 0.000497 |
| 128 | 2000 | 0.407421 | 0.000307 |
| 256 | 2000 | 0.407271 | 0.000188 |

Gap `p_c(256) - 0.40725394921 = +0.000017`.

For comparison, `node dist/sweep.js --method bernoulli` (4-neighbour, 7.1 s) gives `p_c(256) = 0.591233` with stderr `0.000351`, gap `-0.001513`.

## Sampler server and dashboard

```sh
npm run build
node dist/server.js --port 3000
# or: npm run serve -- --port 3000
# development alternative on Node >= 24: node src/server.ts --port 3000
```

Open `http://localhost:3000`. The compiled server uses `dist/sampler-worker.js`; when run from `src/server.ts` with Node type stripping it uses `src/sampler-worker.ts`.

The server is a long-lived `node:http` process with no extra dependencies that runs many sampler instances concurrently, one `worker_threads` worker per sampler. `POST /api/samplers` returns immediately and starts a new worker, so samplers can be added and removed at any time without restarting the server. A sampler that throws or exits unexpectedly is marked `status: "error"` with its message on that sampler only; the server and all other samplers keep running. A sampler has one of four states: `running` (accumulating trials), `stopped` (paused via `/stop`, row and frozen stats stay visible), `done` (optional trial cap reached), or `error`.

A sampler has its own `width x height`, connectivity 4 or 8, seed, and mode. The default `order` mode fills a fresh random permutation `i = 0 -> i*` per trial and repeats continuously in small batches that yield to the event loop between batches; it runs until stopped. `sweep` is the optional Bernoulli spanning-probability mode (`pMin`, `pMax`, `pStep`); `fixed` is an optional API-only mode that streams one grid fill per trial for external consumers and is not shown in the dashboard. An optional `trials` / `trialsCap` parameter caps a sampler (0 or absent means run forever).

Samplers with the same geometry and method share one pool keyed by `(width, height, connectivity, method)` (sweep pools also include their `p` grid). Any two `order` samplers on the same `w x h` and connectivity feed one shared accumulator, so the pool result is distributed exactly like a single sampler with `trials = sum`; the sampler's own row still shows its own `trials_done`, elapsed time and rate, while its `p_c` comes from the pool. Removing or stopping a sampler never discards the samples it contributed: they stay in the pool (the pool remains even with zero active samplers), and a new sampler of the same key joins the existing pool. `Stop` keeps the sampler row with frozen own stats and the pool's `p_c +/- stderr` at the time it stopped while the pool keeps counting from other samplers; `Resume` continues the same instance into the same pool from a new permutation loop; `Remove` (`DELETE`) removes the row but leaves the pool's samples intact.

The dashboard is a plain DOM + Canvas 2D page served at `/` with no framework and no external URLs, updated live through Server-Sent Events without reloading. It has a top bar with `+ Add sampler` (width, height, mode, connectivity, seed, optional trial cap; `pMin`/`pMax`/`pStep` appear only for the optional sweep mode) and `+ size series` (spawns one running order sampler for each of `16, 32, 64, 128, 256`), plus live sampler and pool counts. There is no fill-probability slider, no speed slider, no grid canvas and no single-trial visualiser: the page is the sampler dashboard.

The **Pools** table is the primary table: one row per pool with its key, `w x h`, method, connectivity, contributing samplers, count, `mean f* +/- stderr`, median, std, min, max, and combined rate (hover the mean cell for `p10`, `q1`, `q3`, `p90`). The **Samplers** table lists each instance with id, pool, `w x h`, method, connectivity, status, its own `trials_done`, elapsed time, pool `p_c +/- stderr`, and Stop / Resume / Remove buttons. The **Fill-fraction curve** plots the empirical CDF of `f*` per pool against `f = i / n` on a 0..1 axis with a vertical marker at `0.59274605079`.

The **Size ladder** card walks sizes by doubling: for `L = start, 2*start, 4*start, ...` it runs `L x L`, then `L x 2L`, then `2L x L`, then moves to the `2L` square and repeats (`2x2, 2x4, 4x2, 4x4, 4x8, 8x4, 8x8, 8x16, 16x8, ...`). The configurable fields are `start` (default 2), `tolerance` (default 0.01, i.e. 1%), `window` M (default 2000, at most 4096), `consecutive` K (default 3), `minTrials` (default 10000), connectivity, and seed. For the current step the server keeps the cumulative `std` of the pool's `f*` samples and the `std` over the most recent M pooled trials (a ring buffer). Once the pool has at least `minTrials` trials, each batch computes `|std_window - std_cumulative| / std_cumulative`; when that stays below `tolerance` for K consecutive checks the size is declared `stable`, its sampler is stopped (status `stopped`, samples stay in the pool) and the next size starts, continuing until the ladder is stopped or the next side would exceed the 256-side guard (then the series state becomes `completed`). Each ladder step carries its aspect ratio (`1:1 square`, `2:1 wide`, `1:2 tall`, ...) and a `std`-versus-trials trend readout; steps are `running`, `stable`, `stopped`, or `error`, and series are `running`, `stopped`, or `completed`. Set `window` smaller than `minTrials` for a meaningful recent window: while the pool has fewer trials than `window`, the window equals the whole sample and the relative difference is zero. `Stop ladder` stops the series and its active sampler while keeping all pooled samples.

The **Convergence** card is grouped by aspect ratio `w:h`: each aspect group gets its own panel, plotting `p_c +/- stderr` against `L = sqrt(w * h)` (the geometric mean of the two sides) on a log axis, with its own dashed finite-size-scaling line and uncertainty band once it has at least 3 distinct sizes. The title labels each group, for example `aspect 1:1 (square) -> p_c(infinity) ~= 0.59275 +/- ...` or `aspect 2:1 (wide) -> ...`; the `0.59274605079` reference line appears only on the `1:1` group. The infinite-size limit is the same for every aspect ratio; the aspect ratio only changes the size of the finite-size correction (wide grids sit below the limit and tall grids above it), so each aspect-ratio group gets its own fit.

### Finite-size scaling

At finite size the measured `p_c(L)` is not exactly `p_c(infinity)`: the leading correction scales as `L^(-1/nu)` with `nu = 4/3`, so `p_c(L) = p_c(infinity) + a * L^(-1/nu)`. The convergence panels show that different sizes settle onto the same value within error bars as trials accumulate, and the server fits this model by ordinary least squares per aspect-ratio group, using `p_c = mean f*` and `stderr` from each pool and `L = sqrt(width * height)`. Pools with fewer than 2 trials, no meaningful error, or a curve that did not bracket 0.5 are flagged and excluded; at least 3 distinct sizes within a group are required, otherwise that group reports `need 3 sizes`. The fit returns `p_c(infinity)` with its OLS standard error, slope `a`, residuals, and RMS residual, and the panel draws `p_c(infinity)` as a dashed line with an uncertainty band. Very small sizes (such as `2x2` and `4x4`) sit far outside the leading scaling regime, so their inclusion pulls the unweighted fit; the extrapolation tightens as larger sizes in the group accumulate data. When a sampler or ladder step is stopped its samples remain in its pool, so convergence points keep their accumulated statistics.

## HTTP API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/samplers` | List sampler instances with params, status, error, own `trials_done`, elapsed, rate, pool key, and pool `pc` / `pc_error`. |
| `POST` | `/api/samplers` | Add a sampler immediately without restarting. JSON body: `mode` (`order` default, `sweep`, `fixed`), `width`, `height` (2..256 each; default 48 square), `connectivity` (4 or 8), optional `seed`, optional `trials` / `trialsCap` (0 or absent = endless), and for `sweep`: `pMin`, `pMax`, `pStep`. Returns `201` with `{ sampler, pool, scaling }`. |
| `POST` | `/api/samplers/:id/stop` | Stop a running sampler; its row stays with status `stopped` and frozen stats. Returns `{ sampler, pool, scaling }`. |
| `POST` | `/api/samplers/:id/resume` | Resume a stopped sampler into the same pool with a new permutation loop. Returns `{ sampler, pool, scaling }`. |
| `DELETE` | `/api/samplers/:id` | Stop and remove the sampler row; its samples remain in the pool. Returns `{ ok, id, pool, scaling }`. |
| `GET` | `/api/pools` | List pools with key, color, geometry, `sampler_ids`, `active_samplers`, `trials_done`, `pc`, `pc_error`, `stats` (`count`, `mean`, `median`, `std`, `stderr`, `min`, `max`, `p10`, `q1`, `q3`, `p90`), and `curve`. |
| `GET` | `/api/scaling` | Aspect-grouped convergence: `nu`, `exponent`, `required_sizes`, `L_definition` (`sqrt(width*height)`), and `groups`; each group has `aspect`, `aspect_value`, `orientation`, `reference` (0.59274605079 only for 1:1), `status` (`ok` or `need 3 sizes`), `distinct_sizes`, `pools` (each with `pool_key`, `width`, `height`, `aspect`, `L`, `trials_done`, `pc`, `pc_error`, `included`, `reason`), and `fit` (`pc_infinity`, `pc_infinity_error`, `slope`, `residual_rms`, `points_used`, `residuals`). |
| `GET` | `/api/series` | List size ladders with status, config, current step, and per-step state, trials, cumulative `std`, window `std`, relative difference, check count, and `std`-versus-trials trend checkpoints. |
| `POST` | `/api/series` | Start a size ladder. JSON body: `start` (default 2), `pattern` (`"double"`), `tolerance` (default 0.01), `window` (default 2000, max 4096), `consecutive` (default 3), `minTrials` (default 10000), `connectivity` (4 or 8), optional `seed`. Returns `201` with `{ series, sampler, pool, scaling }`. |
| `DELETE` | `/api/series/:id` | Stop the ladder and its active sampler (the sampler row stays with status `stopped`); pooled samples remain. Returns `{ ok, id, series, sampler, pool, scaling }`. |
| `GET` | `/api/events` | Server-Sent Events stream: `snapshot` on connect, then `added`, `update`, `removed`, `series`, and `frame` (for optional fixed-mode samplers) events. |
