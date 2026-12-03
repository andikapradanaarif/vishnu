# Vishnu

Browser UI + thin proxy for driving `crush server` (`/v1` HTTP API incl.
SSE) — the engine is the fork `andikapradanaarif/crush`; upstream
`charmbracelet/crush` is unsupported (missing endpoints, config hard-fail).
Monorepo, bun workspaces. `docs/ARCHITECTURE.md` is the full system
reference — keep it in sync with structural changes.

## Layout

- `api/` — Go module `github.com/andikapradanaarif/vishnu`, Fiber v3 +
  Postgres/GORM. `cmd/{server,migrate}` → `internal/{config,domain,
  repository,usecase,dto,handler,service,migrator}` + `migration/`
  (embedded SQL). Owns the project registry (`/api/projects`, Postgres),
  the user/session tables behind email-OTP sign-in, and spawns one
  `crush server` per project; proxies `/p/{pid}/v1/*`
  to that project's upstream (SSE via SendStreamWriter, no upstream
  timeout). The api serves no SPA — `api/Dockerfile` (root context) +
  `api/deploy/docker-compose.yml` run the whole stack in docker —
  postgres + api (Go + baked-in `crush` binary) + web (nginx SPA
  front, proxies `/api` + `/p`).
- `web/` — Vite + React 19 + TS strict, TanStack Query, Tailwind v4,
  components from `@vishnu/ui-component` (`shared-ui/`), feature code in
  `src/features/<domain>/`. `web/Dockerfile` + `web/nginx.conf.template`
  build a standalone nginx image that serves the SPA and reverse-proxies
  `/api` and `/p` (SSE-safe) — the template is envsubst'd at start:
  `VISHNU_API_UPSTREAM` picks the api (default the compose service
  `http://vishnu:8080`, or any URL on another host/domain),
  `VISHNU_DNS_RESOLVER` overrides docker's `127.0.0.11`.
- `contract/` — `@vishnu/api-contract`: crush `/v1` wire types + per-domain
  SDK clients (`src/<domain>/{sdk,index.ts}`). `ApiClient` takes
  `defaultQuery` carrying `client_id`.
- `shared-ui/` — vendored React component library (`@vishnu/ui-component`).
- `docs/ARCHITECTURE.md` — current-state system reference;
  `docs/PLAN.md`, `docs/plan/{api,web,projects,data}.md` — original
  design docs (historical).

## Commands

- `bun install` — install all workspaces.
- `bun run build` (root) — builds shared-ui, then contract, then web.
- `contract/`: `bun run build` (tsc d.ts + bun build per entry), `bun run lint`.
- `web/`: `bun test` (pending-store + SSE dispatch unit tests), `bun run dev` (vite :5173, proxies `/api` + `/p` → `VITE_API_UPSTREAM`, default `127.0.0.1:8080` — set it in `web/.env`, see `.env.example`, to point at a remote server), `bun run lint`, `bun run build`.
- `api/`: `make dev`, `make build` (→ bin/vishnu-api), `make test`, `make lint`.
- `api/` database: `make db` (compose Postgres on 5432), `make migrate`, `make migratedown`, `make migratestatus`. The server applies pending migrations on boot and exits with the fix-it command when Postgres is unreachable.
- `api/` docker stack: `make up` (`docker compose -f deploy/docker-compose.yml up -d --build`) brings up postgres + the api image (api + a pinned `crush` binary) + the web image (nginx SPA on `VISHNU_HOST_PORT`, proxying `/api` + `/p` to the api on loopback `VISHNU_API_PORT`); `make logs`; `docker compose -f deploy/docker-compose.yml run --rm vishnu migrate status|down`. Settings live in `api/deploy/.env` (copy `api/deploy/.env.example`) — compose interpolates it for postgres and hands it to the app, so `DB_*` configure both.
- `api/` prod deploy (GHCR flow): `make push-api` / `make push-web` build linux/amd64 images and push `ghcr.io/andikapradanaarif/vishnu-{api,web}` (`*/scripts/deploy-ghcr.sh`); on the server, `make deploy` runs `deploy/deploy.sh` — pulls both images, runs migrations, force-recreates `deploy/docker-compose.prod.yml`, health-checks `/healthz` through the web front, and rolls back on failure.
- `api/` tests: repository tests need a real Postgres — set `VISHNU_TEST_DB_DSN="host=127.0.0.1 port=5432 user=vishnu password=vishnu dbname=vishnu sslmode=disable"`, otherwise they skip.

## Runtime

```bash
cd api && make build && ./bin/vishnu-api   # API on http://127.0.0.1:8080
# vishnu spawns `crush server` per registered project (managed mode)
# UI: `cd web && bun run dev` (vite :5173 proxies /api + /p) or the docker stack
```

Env: `VISHNU_LISTEN_ADDR` (default `127.0.0.1:8080`, loopback only — a
shell-capable agent must not be LAN-exposed), `DB_{HOST,PORT,NAME,USER,PASS}`
(Postgres, plain values, defaults `127.0.0.1:5432` and db/user `vishnu`),
`VISHNU_BOOTSTRAP_EMAIL` (upserted as an admin user at startup),
`VISHNU_SESSION_TTL` (default `720h`), `VISHNU_PROJECTS_DIR` (clone
destination, default `$VISHNU_DATA_DIR/projects`), `VISHNU_CRUSH_BIN`,
`VISHNU_PORT_START` (default `9201`), `VISHNU_CRUSH_DETACH_GRACE`
(seconds passed to children as `CRUSH_SERVER_DETACH_GRACE`, default
`120`; set `10` for upstream's default), `VISHNU_CRUSH_HEADLESS`
(default false; true opts into crush v0.104's always-on explicit-server
lifecycle instead of idle/workspace reaping),
`BREVO_{API_KEY,API_URL,FROM_EMAIL,FROM_NAME}` (sign-in codes; when
unconfigured the code is logged in development so local sign-in still
works, while production refuses to boot). Crush children receive only an
allowlisted environment (`PATH`/`HOME`/locale/git/proxy/`CRUSH_*` etc.),
never the API's `DB_*`, `BREVO_*`, or `VISHNU_*` control-plane secrets.

Crush children need provider credentials or agent init 500s: compose
mounts `~/.config/crush` + `~/.local/share/crush` (VISHNU_CRUSH_*_DIR,
`~` = composing user's home — container crush runs as root), or pass
`CRUSH_<PROVIDER>_API_KEY` env (prefix mapped away; provider's default
models are auto-selected).

## Auth

Sign-in is an email address plus an 8-digit one-time code — no passwords to store
or reset. `POST /api/auth/request-otp` answers 200 for known and unknown
addresses alike, so it cannot be used to enumerate who is allowed in;
fixed-window IP/global throttles silently skip excess delivery attempts.
The code is emailed asynchronously via Brevo so response timing cannot
enumerate registered addresses; it expires in 10 minutes, tolerates 5 wrong attempts,
and is single-use. Reissuing a code invalidates all earlier pending
codes for the address, and verify is fixed-window throttled per email
and per IP. `POST /api/auth/verify` sets `vishnu_session`
(HttpOnly, `SameSite=Lax`, `Secure` over https), `POST /api/auth/logout`
revokes it, `GET /api/auth/me` returns the user. The middleware gates
`/api/*` except `/api/auth/*` and every `/p/*` path; the SPA shell stays
public because it renders the sign-in form. Sessions are stored hashed and
slide forward on use, so revoking means deleting the row; renewed sessions
re-issue the browser cookie on the same sliding expiry. Expired OTP/session
rows are swept hourly.

## Crush wire notes

- Per-project routing: `/p/{pid}/v1/*` → prefix stripped → project
  upstream (EventSource can't set headers → project id lives in path).
- Workspace create: `POST /v1/workspaces` with `client_id` **in JSON body**.
- Agent coordinator is NOT created with the workspace — `GET …/agent`
  reports `is_ready`; when false, `POST /v1/workspaces/{id}/agent/init?client_id=`
  before prompts (TUI does this on open; vishnu does it in EnsureWorkspace,
  and lazily again in the proxy when `GET …/sessions` arrives — 30s
  recheck window, retries on failure).
- Other mutating endpoints take `?client_id=<uuid>` query param.
- Events: `GET /v1/workspaces/{id}/events?client_id=<uuid>` (SSE).
- Content parts are `{type, data}` envelopes; SSE payloads are `{type, payload}`.
- The image bakes a pinned `andikapradanaarif/crush` fork commit
  (`CRUSH_REF`/`CRUSH_VERSION` args in `api/Dockerfile` — bump via
  `make bump-crush` / `api/scripts/bump-crush.sh [ref]`, which rewrites
  both args and the compose fallback); the fork is the supported
  engine — an upstream binary is not a drop-in (missing endpoints,
  `crushrc` keys hard-fail).
- Crush binds its port and answers `/v1/health` instantly, but the
  project backend initializes lazily — the first workspace-scoped call
  blocks ~40s on a large `.crush` db, and cancelling that call aborts
  init so the next one starts over. Ensure-path calls (`CrushClient`
  list/create/agent) use a 120s `initClient`, not the 10s default.
- Servers self-exit on idle (`Server idle, shutting down`) — the timer
  arms at listen now, `CRUSH_SERVER_IDLE_TIMEOUT` seconds (60 default),
  and `/v1/health` answers 503 once closing (vishnu reads non-2xx as
  down and respawns). Workspaces die with the process — the web
  re-resolves the workspace every loader pass (`fetchQuery`, never a
  cached wid). Since v0.104 this lifecycle applies only to a server
  marked as client-spawned: a direct `crush server` is now explicit,
  stays up when idle, and keeps workspaces/runs headless after clients
  detach. Vishnu therefore launches children with
  `CRUSH_SPAWNED_SERVER=1` by default to preserve its documented reaping
  and detach-grace semantics; `VISHNU_CRUSH_HEADLESS=1` omits the marker
  when always-on, headless project servers are the desired product
  behavior.
- Workspace permission level is a mode in v0.99.1, not a bool:
  `POST …/permissions/mode` (`normal`|`yolo`|`sysadmin`) replaced
  `/permissions/skip`; the current mode rides the workspace resource as
  `permission_mode` (no dedicated GET). vishnu maps its persisted
  `permission_skip` bool → sysadmin/normal — note yolo changed in v0.101:
  it now *refuses* dangerous commands; `sysadmin` keeps the old
  approve-everything behavior. Session-scope
  `/sessions/{sid}/permissions/skip` is unchanged; session-runtime
  `POST …/sessions/{sid}/auto-approve` grants all future prompts like
  `crush run` (not persisted — re-arm after restarts).
  Since v0.104-fork-275 crush reads `options.default_mode` from the
  project's config and a workspace created **without** an explicit
  `permission_mode` inherits it — a repo could silently escalate its
  own permissions. vishnu therefore pins `permission_mode: "normal"`
  in the workspace create body and replays the persisted bool in both
  directions on every managed EnsureWorkspace (previously a false
  default skipped the call, assuming fresh workspaces start at
  normal). External upstreams stay opt-in: only a true default is
  pushed, since the user owns that server's configured default mode.
- Pending prompts: server republishes pending permission/question
  requests on `POST …/current-session` (the web reports it on room
  mount and every SSE `onopen`); `GET …/sessions/{sid}/permissions/pending`
  is the truth source the web reconciles cards against on
  mount/focus/SSE reopen — a `permission_notification` with no grant,
  denial, or cancellation flag is a raise, not a resolution.
- Question batches: `POST …/questions/cancel` takes an optional
  `{batch_request_id}` body — without it the cancel is a no-op when
  several batches are pending, so the web always sends it.
- Skills: `GET …/skills` lists *visible* skills only; repo toggles ride
  `GET/POST …/skills/disabled` + `GET …/skills/enabled`, the global
  `options.disabled_skills` flag via `POST …/skills/config-disabled`.
  Live changes arrive on `skills_event`.
- New wire fields (v0.100/0.101, all additive): `sub_agent_report`
  content parts `{label, output, failed, model}`, `model_name` on
  messages, `provider_id` on agent error events (reauth surfacing —
  the web banners it per session), `started_at_ms`/`finished_at_ms`
  on tool_call/tool_result (per-tool elapsed in the transcript).
  v0.104 adds `main_agent` on agent info, `estimated_usage` on
  sessions, `is_first_message` on shell-command requests, richer todo
  fields, and session-scoped `tool_progress` SSE events carrying live
  shell/job output; it also removes the client-writable `channel` field
  from prompt requests (channel origin is server-side only) and stops
  returning workspace `env` values. v0.104-fork-275 adds `job` on
  `sub_agent_report` (the background shell id when a finished job sent
  the report), `prism_model_effort_id/name` on messages, `model` +
  `model_cfg` on `GET …/agent/sessions/{sid}` (the model the session's
  turns actually run on), and three endpoints:
  `GET …/agent/sessions/{sid}/jobs/running` (bare count of running
  background shells), `GET …/lsps/{lsp}/diagnostic-counts` (severity
  totals), and `POST …/agent/sessions/{sid}/model` — an *ephemeral*
  in-memory pin that outranks the persisted override for the life of
  the server process, unlike the persisted
  `POST …/sessions/{sid}/model` vishnu already uses.
- Cross-origin guard (v0.101+): TCP servers reject requests whose Host
  isn't localhost/an IP literal/the listen addr, and any request whose
  `Origin` host differs from the request Host — so the proxy strips
  `Origin`, `Referer`, `Sec-Fetch-*` and `X-Forwarded-*` (browser
  POSTs would otherwise 403). External projects must register their
  upstream by IP literal or a hostname matching the server's `--host`.
- Lagging event streams are closed by the server (a dropped event = a
  dropped permission). EventSource auto-reconnects; the web re-POSTs
  `current-session` on every `onopen` because pending *question*
  batches are only re-delivered that way (permissions have a pending
  GET; questions don't). A dropped `run_complete` is re-healed by the
  sessions `is_busy` reconcile.
- Unwatched runs are cancelled: when the last client viewing a session
  detaches past `CRUSH_SERVER_DETACH_GRACE` (upstream 10s), its run is
  cancelled — closing the tab mid-run now kills it. vishnu spawns
  children with `VISHNU_CRUSH_DETACH_GRACE` (default 120s) so a
  suspended tab doesn't abort work. In `VISHNU_CRUSH_HEADLESS=1` mode
  this cancellation does not apply: runs continue without a viewer.
- `.crush/` data dirs are locked per process — never share a project
  path between two crush processes. Registered local project paths are
  symlink-canonicalized before storage so spelling variants cannot bypass
  the uniqueness constraint. `CRUSH_DATA_DIR` can relocate the
  per-project data dir (unused today).
- Session effort: `reasoning_effort` rides inside the `SelectedModel`
  posted to `POST …/sessions/{sid}/model` — pins per-session effort on
  the model override (applies next run; `""` = model default). Offered
  levels come from `reasoning.effort_levels` on `GET …/providers` —
  a stable dual-shape DTO (crush #533) emits the catwalk v3 object
  (`thinking` + `[{value, display}]`, set only for toggleable models)
  alongside derived v2 flat fields (`can_reason`, `reasoning_levels`,
  `default_reasoning_effort`, `cost_per_1m_*`), frozen for compat; a
  raw-v2 crush sends only the flat fields.
  A crushrc-declared model needs `model add --reasoning-level`
  (fork #420) to advertise its own vocabulary, since effort only
  applies when it's a declared level.

## Conventions

- Go: gofumpt → goimports; slog messages capitalized; JSON snake_case.
- TS: lint = `tsc` + `oxlint` (type check plus lint; warnings stay advisory);
  format = `bun run format` / `bun run format:check` (root scripts; style lives in
  `.prettierrc`, exclusions in `.prettierignore`); import UI only via
  `@vishnu/ui-component` subpath exports.
