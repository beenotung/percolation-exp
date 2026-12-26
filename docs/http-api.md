# HTTP API

The sampler server exposes a small JSON + SSE API next to the dashboard, so a run can also be scripted (for example `curl -X POST http://localhost:3000/api/samplers -H "content-type: application/json" -d '{"width":64,"height":64}'`). The request and response fields are in `src/server.ts`; `curl http://localhost:3000/api/pools` shows the live shape.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/samplers` | List sampler instances with params, status, own trials, rate and pool `pc` / `pc_error`. |
| `POST` | `/api/samplers` | Add a sampler immediately (no restart): `mode`, `width`, `height`, `connectivity`, `seed`, optional trial cap, and `pMin`/`pMax`/`pStep` for sweep mode. |
| `POST` | `/api/samplers/:id/stop` | Stop a running sampler; the row stays with frozen stats. |
| `POST` | `/api/samplers/:id/resume` | Resume a stopped sampler into the same pool. |
| `DELETE` | `/api/samplers/:id` | Remove the sampler row; its samples stay in the pool. |
| `GET` | `/api/pools` | List pools with keys, geometry, contributing samplers, `trials_done`, `pc` / `pc_error`, `stats` and `curve`. |
| `GET` | `/api/scaling` | Aspect-grouped convergence: groups, fit (`pc_infinity`, error, slope, residuals). |
| `GET` | `/api/series` | List size ladders with config, current step and per-step `std` checks. |
| `POST` | `/api/series` | Start a size ladder: `start`, `pattern`, `tolerance`, `window`, `consecutive`, `minTrials`, `connectivity`, `seed`. |
| `DELETE` | `/api/series/:id` | Stop the ladder and its active sampler; pooled samples remain. |
| `GET` | `/api/events` | Server-Sent Events stream: `snapshot`, `added`, `update`, `removed`, `series`, `frame`. |
