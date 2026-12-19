# Quintus — Project Context

> **Working agreement:** read this file at the start of every task in this repo, and update it whenever we change something (features, conventions, structure, workflow). Keep it current — it is the project's memory.

Last updated: 2026-06 — joint schedule terms + prod-404 diagnosis (branch `feature/multiple-owners-for-schedule-terms`). Read this first when starting work in this repo.

## 1. What this project is

**Quintus** is a web app for a local Croatian installation company ("obrt" — instalacije voda/plin/grijanje/klimatizacija, Našice). It is both a **public digital business card** (services, contact, certificates, project gallery) and an **internal work platform**: clients submit requests with photos, and staff manage requests, create offers/estimates, generate PDFs, email them, and manage a work schedule.

- Production site: `https://www.instalacije-quintus.hr`
- UI language: **Croatian** (all user-facing strings, validation messages, emails, commit-worthy labels are in Croatian; code identifiers are English).
- Repo root: `D:\Programiranje\Obrt\Quintus` (Git Bash: `/d/Programiranje/Obrt/Quintus`).

## 2. Tech stack

| Layer | Technology |
|---|---|
| Backend API | C# / **.NET 10.0** (`net10.0`, nullable + implicit usings enabled), ASP.NET Core Web API |
| ORM / DB | **Entity Framework Core 10** + **PostgreSQL 16** (Npgsql), migrations applied automatically on startup (`dbContext.Database.MigrateAsync()` in `Program.cs`) |
| DI | **Autofac** (`AutofacServiceProviderFactory`) — repositories/services registered explicitly in `Program.cs` |
| Auth | JWT bearer access tokens + **rotating refresh tokens** (DB-backed, per-device, with IP), `[Authorize(Roles = "...")]` |
| API docs | Swagger/Swashbuckle + **Scalar** UI at `/scalar` (dev only) |
| PDF | **QuestPDF** (`PdfOfferService`, `PdfEstimateService`) |
| Images/files | **S3-compatible storage** (OVH, `AWSSDK.S3`) for files; Cloudinary URLs still referenced for legacy images; **ImageSharp** optimization; background `StorageCleanupService`/`StorageWorkerService` with `StorageJob` queue table |
| Email | **Brevo** (Sendinblue) API via queued `EmailWorkerService` (`IEmailQueue` in-memory channel) |
| Push | Web Push (VAPID, `WebPush` lib) via `PushNotificationWorkerService` polling `PushNotificationJob` table every 10 s |
| Barcode | ZXing.Net (Hub3 payment slip barcode on offers) |
| Frontend | **Next.js 16 (App Router) + React 19**, plain **JavaScript (JSX, no TypeScript)**, **Turbopack**, `output: 'standalone'` |
| HTTP client | **axios** singleton with JWT attach + automatic refresh-token interceptor |
| Icons | `lucide-react` |
| Styling | Global `globals.css` with CSS variables + per-feature `*.module.css`; no Tailwind |
| Images (Next) | `next/image` with remotePatterns for own domain, Cloudinary, S3 host |
| Tests | Backend: xUnit (`Quintus.Gallery.Tests`, integration tests against a throwaway PG schema). Frontend: one node test `src/lib/serviceRotation.test.mjs` |
| Infra | `docker-compose.yml` (db, backend, frontend, nginx proxy on :80), multi-stage Dockerfiles, nginx routes `/` → frontend:3000 and `/api/` → backend:8080 (body limit 210 MB) |

## 3. Repository layout

```
Quintus/
├── docker-compose.yml          # db (postgres:16), backend, frontend, nginx
├── nginx/nginx.conf            # / -> frontend, /api/ -> backend:8080
├── Backend/
│   ├── Dockerfile              # multi-stage, sdk:10.0 -> aspnet:10.0, entrypoint waits for db
│   └── Quintus/
│       ├── Quintus.sln
│       ├── Quintus.Common/            # DTOs/requests/responses/filters/exceptions/options (no EF)
│       ├── Quintus.Model/             # EF entities + a few DTOs (UserDTO, Item, RequestDTO...)
│       ├── Quintus.Repository.Common/   # I*Repository interfaces
│       ├── Quintus.Repository/        # EF repositories + Context/AppDbContext + Migrations/
│       ├── Quintus.Service.Common/    # I*Service interfaces
│       ├── Quintus.Service/           # business logic, PDF, email templates, S3, ImageSharp
│       ├── Quintus.WebAPI/            # Program.cs, Controllers/, appsettings*.json, .env, entrypoint.sh
│       ├── Quintus.Worker/            # BackgroundService: email queue, push jobs, storage cleanup, Cloudinary migration
│       └── Quintus.Gallery.Tests/     # xUnit integration tests
└── Frontend/
    ├── portfolio/              # gitignored static portfolio demo (files.js, styles.css)
    └── quintus/                # the real Next.js app
        ├── AGENTS.md           # auto-generated Next.js 16 agent rules block — do not remove
        ├── next.config.mjs     # standalone output, image remotePatterns, Permissions-Policy header
        ├── package.json        # scripts: dev/build/start (turbopack), lint (eslint)
        └── src/
            ├── app/            # App Router pages (see §6)
            ├── components/     # NavBar, Home/*, Offers/*, LoginForm, Common/ToastProvider...
            ├── hooks/          # useCanManageSite, useLockBodyScroll
            ├── lib/            # api.js (axios), apiBaseUrl.js, authz.js, formValidation.js, slugify.js...
            └── services/       # one module per API area (authService, appointmentService, ...)
```

## 4. Backend architecture & conventions

**Layered pattern** (strict, follow it for new features):

`Controller` (thin, `[Route("api/[controller]")]`, `[ApiController]`, role auth) → `I*Service`/`*Service` (business rules, current user via `IAuthService.GetCurrentUserAsync()`, maps entities to response DTOs) → `I*Repository`/`*Repository` (EF Core only) → `AppDbContext`.

- **Controllers** live in `Quintus.WebAPI/Controllers/`. Return `IActionResult`; `Ok/NotFound/BadRequest/CreatedAtAction/NoContent/Conflict/StatusCode(403,...)`. Catch domain exceptions in the controller (e.g. `UnauthorizedAccessException` → 403, `ArgumentException` → 400, custom exceptions in `Quintus.Common/Exceptions/`). Error messages are **Croatian strings**.
- **Services** are async (`Task<...>Async` suffix on methods), depend only on `I*Repository`/`I*Service` interfaces injected via constructor. Validation lives in services and in request DTOs (`IValidatableObject`, DataAnnotations) — messages in Croatian.
- **Repositories** take `AppDbContext`, use `_context.X.Include(...).ToListAsync()` etc. Soft-delete and `UpdatedAt = DateTime.UtcNow` are set in repositories on update.
- **DTOs** in `Quintus.Common` (requests/responses/filters). Entities in `Quintus.Model/Entities`. Entities use `Guid Id`, `required` properties, `= DateTime.UtcNow` defaults for `CreatedAt`/`UpdatedAt`. **All datetimes are UTC** — services call `.ToUniversalTime()` on incoming values.
- **DI registration**: add `containerBuilder.RegisterType<XRepository>().As<IXRepository>();` lines in `Program.cs` — do not use assembly scanning.
- **C# style**: file-scoped namespaces are NOT used — the project uses block namespaces (`namespace Quintus.Service { ... }`), one blank line after opening brace and before closing brace inside classes (Allman-ish spacing seen throughout: braces on new lines, extra blank line after `{` of namespace/class). 4-space indent. Nullable reference types on; `ImplicitUsings` on. XML doc comments are not used.
- **Auth**: JWT bearer configured in `Program.cs` (issuer=audience=`Jwt:Issuer`, key from config). Rate limiter policy `LoginRegisterPolicy` (5 req/min per IP) on login/register. Roles seeded in `AppDbContext.OnModelCreating`: **Admin, Owner, Worker, User** (fixed GUIDs — never change them). `[Authorize(Roles = "Admin,Owner")]` style, comma-separated, capitalized role names. Permission matrix mirrored in frontend `src/lib/authz.js`.
- **Pagination**: `PagedResult<T>` + `*Filter` classes (`RequestFilter`, `UserFilter`, `OfferFilter`, `ProjectFilter`) with `Page`/`PageSize` (`[Range(1,100)]`, default 20) and UTC-normalized date ranges.
- **EF Core**: `AppDbContext` exposes `DbSet`s as expression properties (`public DbSet<User> Users => Set<User>();`). Fluent config in `OnModelCreating` (indexes, delete behaviors, seed data). Migrations in `Quintus.Repository/Migrations/` — add with `dotnet ef migrations add <Name> --project Quintus.Repository --startup-project Quintus.WebAPI` (use a PascalCase descriptive name, e.g. `Add owner role`). They run automatically at startup.
- **Background workers** in `Quintus.Worker` are `BackgroundService`s registered as hosted services in `Program.cs`; they use `IServiceScopeFactory` for scoped repos and poll DB job tables (`PushNotificationJob`, `StorageJob`) with `PeriodicTimer`.
- **Config**: `appsettings.json` for non-secret defaults; secrets in `Quintus.WebAPI/.env` loaded via dotenv.net (`__` = `:` nesting, e.g. `Jwt__Key`, `S3__BUCKETNAME`, `Brevo__ApiKey`, `Vapid__*`, `App__ContactEmail`, `CLOUDINARY_URL`, `ImageMigration__Enabled`). **Never commit `.env` or read secrets into docs.**

## 5. Domain model (entities)

`User` (FirstName, LastName, Email, PasswordHash, PhoneNumber, Role, **Color** `#91120c` default — used for schedule coloring, EmailVerified, soft delete `IsDeleted/DeletedAt`, RefreshTokens) · `Role` · `Request` (client inquiry + status + images) · `Image` / image references + `StorageJob` (S3 cleanup queue) · `Service` + `SiteSettings` (homepage content: hero/about/contact/footer/services, editable by Admin/Owner) · `Offer` + `Item` (buyer info, OfferNumber/OfferYear, PDF + email, Hub3 barcode) · `Estimate` (similar to Offer, Admin/Owner only) · `UnitOfMeasurement` (seeded M, KOM) · `Appointment` (Title, nullable StartAt/EndAt/RepeatUntil, Notes, CreatedByUserId = creator/audit — **pending appointments have StartAt == null**) + `AppointmentOwner` join table (composite PK AppointmentId+UserId, AssignedAt; cascade from Appointment, restrict from User; **the set of owners is the permission basis** — creator is auto-added on create, and whoever completes a pending term is added as co-owner) · `Certificate` (diplomas on homepage) · `GalleryProject` + `GalleryProjectImage` (cascade delete, image unique index) · `RefreshToken`, `EmailVerificationToken`, `PasswordResetToken` · `PushSubscription`, `PushNotificationJob`.

## 6. Frontend structure & conventions

- **App Router**, server components by default; client components start with `"use client";`. Pages: `app/page.js` (home, SSR `force-dynamic`), `auth`, `create-request`, `requests` (+`[id]`), `offers` (+`list`, `create`, `[id]`), `estimates` (same), `projects` (gallery, +`[id]`), `schedule`, `users`, `profile` (+`[id]`), `verify-email`, `forgot-password`, `reset-password`, `usluge/[slug]` (service detail, SEO), `politika-privatnosti`, `rotation-verification`. Each route folder typically has `page.js` + `page.module.css` + `layout.js`.
- **Path alias** `@/*` → `./src/*` (jsconfig.json).
- **API access**: never call fetch/axios directly in components — add functions to `src/services/<area>Service.js` that use the shared `api` instance from `src/lib/api.js` and **return `error.response` on failure** (callers check `response?.status`). `api.js` attaches `Authorization: Bearer <accessToken>` from `localStorage`, and on 401 (except auth endpoints) refreshes via `POST /Auth/refresh` with `{ token: refreshToken }`, queues concurrent requests, and redirects to `/auth` on failure.
- **API base URL**: `src/lib/apiBaseUrl.js` — dev: `http://<host>:5113/api`, prod: `https://www.instalacije-quintus.hr/api`, overridable via `NEXT_PUBLIC_API_BASE_URL`/`API_BASE_URL` (Docker sets `API_BASE_URL=http://backend:8080/api` for SSR).
- **Auth state**: `src/services/authService.js` — `getCurrentUser()` (cached per token, in-flight dedupe), `subscribeToAuthChanges` (`quintus:auth-changed` window event), tokens in `localStorage` keys `accessToken`/`refreshToken`. Role helpers in `src/lib/authz.js` (`isAdminOrOwner`, `canManageOffers`, `canManageProjects`, `canManageEstimates`, `canUseSchedule`, `getAuthorizedRedirect`) — **keep these in sync with backend `[Authorize(Roles=...)]`**.
- **JS style**: function components with hooks, double quotes, semicolons, 2-space indent, named imports sorted-ish by path, blank line between import groups (react/next, then `@/` modules, then relative). No TypeScript. ESLint `next/core-web-vitals` (`npm run lint`).
- **Styling**: CSS custom properties in `globals.css` (`--primary-blue: #007bff`, `--border-color: #333a3d`, fonts Poppins/Open Sans, `--container-width: 1140px`, `--border-radius: 8px`, dark theme, `--modal-top-offset`). Feature styles in `page.module.css` / `Component.module.css` via `styles.xxx`. Mobile breakpoint **992px** for nav; card grids at 900/600px.
- **Feedback**: toasts via `ToastProvider` (`useToast().showToast({ type, title, message })`) — not `alert()`.
- **Forms**: shared validators in `src/lib/formValidation.js` (email/phone/password warnings, Croatian messages).
- **SSR data fetching**: server pages fetch via the service modules with an explicit `baseUrl` (prod uses `INTERNAL_API_BASE_URL || http://backend:8080/api`), pages set `export const dynamic = "force-dynamic"`.
- **SEO**: `metadata`/`viewport` exports in `layout.js`, `sitemap.js`, `robots.js`, JSON-LD components in `components/Seo/`, `usluge/[slug]` pages with `generateStaticParams`-style slug pages, `slugify.js`.
- **PWA/push**: `public/push-service-worker.js`, `manifest.js`; subscription helpers in `services/pushNotificationService.js`; schedule page manages per-browser subscription + preferences.
- **AGENTS.md in `Frontend/quintus/`** contains a Next.js-16-specific rules block auto-managed by `next dev` — leave it alone. Before writing Next code, consult `node_modules/next/dist/docs/` for this version's APIs.

## 7. API conventions

- Base route `api/[controller]` → e.g. `api/Appointment`, `api/Auth/login`, `api/Offer/{id}/pdf`, `api/Project/{id}/images`.
- GUID route params constrained: `{appointmentId:guid}`.
- Role gates: `Admin` > `Owner` > `Worker` > `User` (e.g. offers: Admin/Owner/Worker; estimates: Admin/Owner; users admin: Admin/Owner with Owner restricted to assigning Worker/User; schedule: Admin/Owner/Worker; projects: Admin/Owner/Worker).
- List endpoints accept filter query params (page, pageSize, search, date range) and return `PagedResult<T>` (`items`, `totalCount`, `page`, `pageSize`, `totalPages`).
- File upload limits: images ≤ 20 MB each; nginx allows 210 MB bodies on `/api/`.
- Dev API runs on `http://localhost:5113` (`dotnet run` in `Quintus.WebAPI`; URLs forced to `http://+:8080` unless `ASPNETCORE_URLS` set; launchSettings may map 5113).

## 8. Running locally

```bash
# DB + full stack
docker compose up --build          # http://localhost  (nginx), db on :5432

# Or individually:
#   Postgres: docker compose up db
#   Backend:  cd Backend/Quintus/Quintus.WebAPI && dotnet run     # needs .env + ConnectionStrings_QuintusDb
#   Frontend: cd Frontend/quintus && npm install && npm run dev   # http://localhost:3000

# Backend tests: cd Backend/Quintus && dotnet test Quintus.Gallery.Tests   # uses local PG + .env
# Frontend lint: cd Frontend/quintus && npm run lint   # NOTE: currently broken env-wide by the
#   next/core-web-vitals FlatCompat circular-JSON crash (pre-existing); use `npm run build` instead.
#   Also: this shell has NODE_ENV=production set globally — npm ci then skips devDeps; use `npm ci --include=dev`.
```

### UI e2e / screenshot recipe (used for the joint-terms feature, 2026-06)

No screenshot tooling is exposed by the browser plugin (only `browser.open`), so drive the system Chrome directly:

1. Seed a scratch DB (`quintus_demo`) with a throwaway xUnit test in `Quintus.Gallery.Tests` (Npgsql + `MigrateAsync`, users with SHA256-Base64 password `Lozinka123!`, `EmailVerified=true`, role via `db.Entry(user).Property("RoleId")`, appointments with `Owners` lists). Delete the temp test file afterwards.
2. Run API: `dotnet run --project Quintus.WebAPI` with env `ConnectionStrings_QuintusDb` (single underscore — read via `Environment.GetEnvironmentVariable`, NOT via IConfiguration/ef tools), `ASPNETCORE_URLS=http://+:5113`, Development env. Frontend: `NODE_ENV=development npx next dev --turbopack -p 3000`.
3. Login: `POST http://localhost:5113/api/Auth/login` → inject `accessToken`/`refreshToken` into `localStorage` via puppeteer `evaluateOnNewDocument`, then open `http://localhost:3000/schedule`.
4. `puppeteer-core` (npm install in the session scratchpad, `executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe"`, `--no-sandbox`) with desktop viewport 1440x900 and mobile 390x844 (`isMobile/hasTouch/dsf=2`). CSS-module class names keep the local name (`button[class*="appointment"]`, `label[class*="ownerOption"]`); Chrome serializes gradient colors as `rgb(...)`, not hex. Screenshots + assertions saved under the scratchpad `e2e/shots/`.
5. Cleanup: stop processes; drop ONLY the scratch DB by connecting to the `postgres` maintenance DB with Npgsql (plain env var won't steer `dotnet ef database drop` — user secrets win; single-underscore `ConnectionStrings_QuintusDb` is invisible to IConfiguration, double-underscore `ConnectionStrings__QuintusDb` is the config-mapped form). Gotcha hit once: `dotnet ef database drop` with a single-underscore env var dropped the user-secrets `QuintusDb` instead — recreated afterwards with `dotnet ef database update`.

## 9. Git workflow & commit style

- Branches: `master` (main), `develop`, plus `release/vX.Y.Z_-_Quintus`, `hotfix/<name>`, `feature/<name>`; releases are **tagged** (`v1.14.8_-_Quintus`) and merged into `develop`. Current work: `feature/multiple-owners-for-schedule-terms`.
- Commit messages: short imperative English, often prefixed (`Fix: ...`, `Make offer items editable`, `Npm audit fix`, `Update gitignore`). Merge commits as usual.
- `.gitignore` excludes `Frontend/portfolio/` and `reels/` (local media).

## 10. Feature notes (from README + code)

- **Requests**: clients submit with photos (stored in S3, DB tracks `Image` rows + `StorageJob` for transactional cleanup); staff see them in `/requests` with status.
- **Offers/Estimates**: created from requests; items (name, unit, quantity, price, discount) with computed totals; QuestPDF PDF (offers include Hub3 payment barcode); "send-email" enqueues a Brevo email with the PDF via `EmailWorkerService`.
- **Schedule**: monthly/weekly view (`GET /Appointment?weekStart&weekEnd`, `/Appointment/pending`), **multi-owner ("joint") terms supported**: `Appointment.Owners` (join table `AppointmentOwners`, backfilled from creator in migration `AddAppointmentOwners`); any owner can edit/delete a non-pending term (Admin/Owner can do anything), pending = no date yet, and completing a pending term adds the completer as co-owner; Admin/Owner set the full owner list via `PUT /Appointment/{id}/owners` with `{ ownerUserIds: [...] }` (each must be Owner/Worker role, ≥1; old `PUT .../owner` single-transfer endpoint was replaced). Responses include `owners: [{ userId, name, color }]` alongside `createdBy*`. **Display convention**: single owner = card tinted with their `Color`, plain solid left border. Joint term (`.joint` class, styles from `appointmentJointStyle()` in `schedule/page.js`): the card background keeps the normal calm tint but uses the **average of the owner colors** (`averageHexColor()` → `--appointment-color`, so the existing 28%/22% color-mix tint just blends), while the vivid per-owner colors live in the **left-edge vertical gradient strip** (`--joint-strip` raw colors, `.joint::before` at `left:-4px`, radius matched per card) plus an **overlapping avatar stack** — `Users` lucide icon + one initial badge per owner (`OwnerBadges`), caption "Zajednički: Ime1, Ime2" (clamped: 1 line ellipsis in month grid/pending, 2 lines on mobile day cards) and a tooltip with all names. (Earlier iteration used a segmented horizontal gradient background — replaced by the average tint as "easier on the eyes".) Verified visually via the e2e recipe below (screenshots in session scratchpad `e2e/shots3/`). Push notifications on create/update/delete (own changes excluded).
- **Users admin** (`/users`): paged list, search, role filter; Admin can assign any role + soft-delete/restore/hard-delete; Admin/Owner can set user color and assign roles (Owner limited to Worker/User).
- **Site settings**: Admin/Owner edit homepage hero/about/contact/footer/services via `SiteSettingsController` (reorder services, add/update/remove).
- **Gallery** (`/projects`): shared projects with photos (multi-upload, 20 MB each, retry failed ones), lightbox with arrows/swipe, edit/delete (cascade), direct image links are public if the URL is known.

## 11. Gotchas / things to preserve

- **Prod 404 on `PUT /api/Appointment/{id}/owners` = backend container is not running this branch** (frontend can be new while backend is old — the route then 404s for old AND new appointments). Verified: on this branch the same call returns 204 for both migration-backfilled ("old") and newly created appointments; error cases are 400 (role/validation, plain-string or ProblemDetails body), 404 (unknown appointment), 403 (non Admin/Owner). Redeploy = rebuild the backend image from the feature branch (`docker compose build backend && docker compose up -d backend`); migration `AddAppointmentOwners` + backfill apply automatically on startup via `MigrateAsync()`.
- **API error bodies are inconsistent**: some endpoints return plain strings (`BadRequest(ex.Message)`), `[ApiController]` validation returns ProblemDetails `{title, errors}`, 404s return ProblemDetails/empty. The schedule page therefore uses `apiErrorMessage(response, fallback)` (in `schedule/page.js`) which handles string / `{message}` / ProblemDetails and appends ` (HTTP <status>)` — use this pattern for any new `data?.message` reads so failures are diagnosable in the UI.

- Croatian user-facing text everywhere (API messages, validation, emails, toasts, UI labels).
- All timestamps UTC; frontend converts for display.
- Role GUIDs and seed data in `AppDbContext` are load-bearing.
- `Frontend/quintus/AGENTS.md` block is regenerated by `next dev` — keep it.
- Don't log EF command details (filtered in `Program.cs`); don't commit `.env`.
- CORS: dev origins hardcoded list in `Program.cs` (`localhost:3000/3001`, `192.168.1.5`, `192.168.0.110`), prod = `https://www.instalacije-quintus.hr`; exposed headers include `Content-Disposition`, `X-Offer-Id`.
- Refresh flow: payload key must be lowercase `token` (`RefreshInfo.Token` binding); access/refresh tokens stored in `localStorage`; 403 on `getCurrentUser` is treated as logged-out without noise.
