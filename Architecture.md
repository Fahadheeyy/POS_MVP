# TIKKIT (`POS_MVP`) — Comprehensive End-to-End Architecture

**Version:** `2.0.0` (`package.json`)  
**Stack:** Next.js `16.4.6` App Router (`webpack` production build, `proxy.ts`), React `19.2.4`, TypeScript `5.9.3`, Zustand `5.0.11`, Tailwind CSS `3.4.19`, `@supabase/ssr` `0.12.7`, `@supabase/supabase-js` `2.119.0`, PostgreSQL `17` (Supabase Auth, PostgREST RPCs, Storage), `Zod` `4.6.7`, `bcryptjs` `3.0.3`, `Recharts` `2.15.1`, `@electric-sql/pglite` `0.6.0` (test runtime).

---

## 1. System Overview & Core Design Principles

TIKKIT is a multi-tenant Quick Service Restaurant (QSR) Point-of-Sale SaaS built for Indian hospitality compliance (GST Rule 46 invoicing, IGST Section 12(4) intra/inter-state supply, Section 34 credit notes, April 1 Indian Financial Year rollover, `Asia/Kolkata` business dates).

### Core Architectural Tenets
1. **Shiftless Takeaway-First Operations:** Operational workflows center on fast counter billing (`POSPage`), Kitchen Display System dispatch (`KDSPage`), public customer pickup status (`PickupPage`), refunds/orders (`TodayOrdersPage`), menu/staff console (`ManagerConsolePage`), owner analytics (`OwnerDashboardPage`, `ReportsPage`), and outlet configuration (`SettingsPage`, `SetupWizardPage`). The legacy cash-shift workflow (`pos_shift`) was retired in `00016_retire_pos_shifts.sql`.
2. **Database-Authoritative Transactions:** All financial calculations (unit pricing, modifier pricing, discounts, CGST/SGST tax, Rule 46 rounding), invoice sequencing, refunds, catalog edits, and staff permissions are enforced server-side inside PostgreSQL `SECURITY DEFINER` RPCs—never trusted from client payloads.
3. **Dual-Runtime Execution:** Operational and Admin screens run cleanly against **Cloud/Local Supabase (`connectedOutlet !== null` / `mode="supabase"`)**, while local development and interactive demos support a **Browser Demo/Offline Runtime (`connectedOutlet === null` / `mode="demo"`)** backed by `localStorage` and `BroadcastChannel`.
4. **High-Concurrency Resilience:** Optimized for 50+ concurrent terminal logins via local JWKS verification (`auth.getClaims()`), jittered 429 auth retry backoff, SSR initial workspace hydration (`React.cache`), adaptive visibility-aware polling, and 5 covering/partial PostgreSQL indexes (`00025`).

```mermaid
flowchart TB
    subgraph Clients["Client Layer (Browser / POS Tablet / KDS Screen / TV)"]
        UI["React 19 Feature Modules<br/>(POS, KDS, Orders, Manager, Owner, Reports, Admin, Pickup)"]
        Store["Zustand Store (store/index.ts)<br/>+ Write-Ahead Pending Sale + Demo LocalStorage"]
        Svc["orderService.ts / authService.ts<br/>(15s AbortSignal Timeout + 429 Retry)"]
    end

    subgraph EdgeServer["Next.js 16.4.6 App Router Server"]
        Proxy["proxy.ts -> updateSession()<br/>Local JWKS getClaims() Gate"]
        Headers["next.config.mjs + securityHeaders.mjs<br/>CSP, HSTS, X-Frame-Options, nosniff"]
        RSC["Protected SSR Pages<br/>requireOperationalAccess / getUser()<br/>(React.cache Deduplication)"]
        Actions["Server Actions ('use server')<br/>staff.ts, supervisor.ts, outlet.ts, admin/actions.ts"]
    end

    subgraph Supabase["Supabase Backend (PostgreSQL 17)"]
        Auth["Supabase Auth (PKCE, Cookies, JWT)"]
        RPC["31 SQL Functions / SECURITY DEFINER RPCs<br/>(pos_checkout, pos_refund, pos_ticket, pos_catalog, etc.)"]
        Tables["40 Public Tables (100% RLS Enabled)<br/>Tenants, Outlets, RBAC, Menu, Orders, KDS, Invoices"]
        Storage["Supabase Storage Bucket: product-images<br/>(5 MiB, jpg/png/webp, menu.manage RLS)"]
    end

    UI --> Store
    Store --> Svc
    UI --> Actions
    Clients -- "HTTP Page / Server Action Requests" --> Proxy
    Proxy --> Headers
    Proxy --> RSC
    RSC --> Actions
    RSC -- "Cookie JWT" --> Auth
    RSC -- "Cookie JWT (get_pos_session, get_register_workspace)" --> RPC
    Actions -- "Service Role / Ephemeral Client / Cookie JWT" --> Auth
    Actions --> RPC
    Actions -- "Provisioning Inserts/Upserts" --> Tables
    Svc -- "Browser PKCE Client (Direct RPC)" --> RPC
    Svc -- "Auth Flows" --> Auth
    UI -- "Product Photo Upload" --> Storage
    RPC --> Tables
```

---

## 2. Repository Layout & Module Responsibilities

| Directory / File | Architectural Responsibility |
|---|---|
| `proxy.ts` | Next.js 16 request interception hook routing requests through Supabase SSR cookie/JWT guard (`updateSession`). |
| `next.config.mjs` & `lib/security/securityHeaders.mjs` | Global security headers, CSP directives (environment & Supabase origin aware), `/admin/login -> /login` redirect, unoptimized images, immutable asset caching. |
| `app/` | Next.js App Router pages, root layout/Suspense shell (`app/layout.tsx`), route-level `loading.tsx`, `error.tsx`, `global-error.tsx`, `not-found.tsx`, Server Actions (`app/admin/`, `app/operations/`), and PKCE callback (`app/auth/callback/route.ts`). |
| `components/` | Cross-cutting UI shells & wrappers: `OutletWorkspace`, `Header`, `ManagerPinModal`, `AddTeamMemberModal`, `StaffInvitation`, `DatabaseResetModal`, `OfflineBanner`, `ScreenStates`, `AccessDenied`, `Keypad`, `TikkitLogo`, `StoreHydrator`. |
| `features/` | Domain UI views grouped by vertical (`auth`, `pos`, `payment`, `kds`, `orders`, `manager`, `owner`, `reports`, `settings`, `setup`, `admin`, `uikit`, `shift`). |
| `store/index.ts` | Global Zustand store managing dual-runtime state (connected workspace vs local demo), cart state, write-ahead checkout recovery, demo persistence, and cross-tab demo sync. |
| `services/orderService.ts` & `services/api.ts` | Client RPC boundary wrapping browser Supabase RPC calls with 15s abort timeouts, SQLSTATE error mapping, and checkout payload Zod recovery validation. |
| `lib/auth/` | Server request access guards (`operationalAccess.ts` with `React.cache` and cookie switching) and browser/demo credential service (`authService.ts`). |
| `lib/rbac/permissions.ts` | Canonical 15 permissions (`PERMISSION_CODES`), built-in role matrices, per-user override resolver, and subscription tier feature entitlements. |
| `lib/operations/provisionStaff.ts` | Tested server-side staff provisioning module invoked by `app/operations/staff.ts` (Zod validation, role hierarchy enforcement, `createUser`, `bcrypt` PIN hashing, rollback cleanup). |
| `lib/supabase/` | Environment-isolated clients: `client.ts` (PKCE browser client), `server.ts` (cookie SSR client), `middleware.ts` (proxy session/JWKS validator), `admin.ts` (`service_role` client). (`lib/supabase.ts` is legacy/unimported.) |
| `lib/tax/` | India GST calculation engine (`gstEngine.ts`), checkout helper (`checkoutTotals.ts`), IST payment collection summary (`collections.ts`), and GSTR-1 invoice/credit-note ledger builder (`monthlyReport.ts`). |
| `hooks/` & `utils/` | `useDialogFocus.ts` (modal focus trap & Escape handling), `audio.ts` (Web Audio synthesizer), `businessDate.ts` (`Asia/Kolkata` dates), `formatters.ts` (Indian INR numbering & IST timestamps). |
| `data/` & `public/assets/` | Client demo seed generator (`data/seedData.ts`), default café menu (`public/assets/menu.json`), product/logo imagery, and sandboxed `/assets/design/tikkit-ui-kit.html`. |
| `supabase/` | Sequential migrations `00001`–`00028`, `config.jsonc` (local/remote Supabase config), `fixtures/demo_outlet.sql`, `fixtures/demo_catalog.sql`, `seed.sql`, and snapshot `schema.sql`. |
| `scripts/` & `tests/` & `.github/` | Local demo user seeder (`seed-demo-users.mjs`), UI-kit generator (`generate-uikit.js`), legacy test script (`test_backend_api.ts`), 5 automated verification suites (`tests/*`), and GitHub Actions CI (`.github/workflows/checks.yml`). |

---

## 3. Routing, Middleware (`proxy.ts`), Security Headers & Auth Architecture

### 3.1 Request Lifecycle & Proxy Guard
Next.js 16 uses [`proxy.ts`](proxy.ts) instead of legacy `middleware.ts`. Its matcher excludes static bundles (`_next/static`, `_next/image`, `favicon.ico`, `assets/`, and image extensions).

[`updateSession`](lib/supabase/middleware.ts) runs on every matched route:
1. Instantiates `@supabase/ssr` `createServerClient` backed by request/response chunked cookies.
2. Validates the JWT locally using `supabase.auth.getClaims()` (zero auth-server round-trip once JWKS is cached).
3. Allows unauthenticated access **only** to `publicRoutes` (`['/join', '/pickup', '/', '/login', '/auth/callback', '/auth/reset', '/ui-kit', '/access-denied']`) and `/demo/admin` when `NODE_ENV === 'development'`.
4. Redirects unauthenticated requests on protected routes to `/login`, forwarding refreshed cookies.

### 3.2 Complete App Router Route Inventory (`21` Built Routes + `/admin/login` Redirect)

| Route | Component / Handler | Auth Verification | RBAC / Guard | Data Source & View |
|---|---|---|---|---|
| `/` | `app/page.tsx` (`HomePage`) | `auth.getUser()` | Super Admin -> `/admin`; else `getOperationalAccess()` role dispatch | `is_platform_super_admin`, `get_pos_session` |
| `/_not-found` | `app/not-found.tsx` (`NotFound`) | Public | 404 shell | `<TikkitNotFoundScreen />` |
| `/icon.png` | `app/icon.png` (Static metadata asset) | Public | App Router file convention | Browser / PWA app icon |
| `/login` | `app/(auth)/login/page.tsx` -> `AuthPage` | Public | `searchParams` (`error`, `reset`) | `authService.signInWithEmail` |
| `/join` | `app/join/page.tsx` (`JoinPage`) | Public | UUID hash regex | `signInWithOtp` (`emailRedirectTo: /auth/callback?invite=`) |
| `/auth/callback` | `app/auth/callback/route.ts` (`GET`) | PKCE Code | `exchangeCodeForSession(code)` + optional `accept_staff_invitation` | `303` -> `/auth/reset` or `/join?expired=1` |
| `/auth/reset` | `app/auth/reset/page.tsx` | `auth.getUser()` | Redirects `/login?error=recovery` if missing | Inline action updates password -> `signOut()` -> `/login?reset=success` |
| `/pickup` | `app/pickup/page.tsx` (`PickupPage`) | Public (`anon`+) | UUID `display_key` hash fragment | `pickup_queue` RPC every `2.5s` |
| `/ui-kit` | `app/ui-kit/page.tsx` -> `UIKitPage` | Public | Static display | `<iframe sandbox="" src="/assets/design/tikkit-ui-kit.html">` |
| `/access-denied` | `app/access-denied/page.tsx` | Public | 403 view | Static recovery links |
| `/pos` | `app/pos/page.tsx` -> `POSPage` | `getClaims()` | `pos.access` | `requireOperationalWorkspace('pos.access', 'counter')` |
| `/kds` | `app/kds/page.tsx` -> `KDSPage` | `getClaims()` | `kds.access` | `requireOperationalWorkspace('kds.access', 'kitchen')` |
| `/orders` | `app/orders/page.tsx` -> `TodayOrdersPage` | `getClaims()` | `orders.view` | `requireOperationalWorkspace('orders.view', 'counter')` |
| `/manager` | `app/manager/page.tsx` -> `ManagerConsolePage` | `getClaims()` | `staff.manage` | `requireOperationalWorkspace('staff.manage', 'counter')` |
| `/owner` | `app/owner/page.tsx` -> `OwnerDashboardPage` | `getClaims()` | `reports.view` | `requireOperationalWorkspace('reports.view', 'owner')` |
| `/owner/reports` | `app/owner/reports/page.tsx` -> `ReportsPage` | `getClaims()` | `reports.view` | `requireOperationalWorkspace('reports.view', 'reports')` |
| `/settings` | `app/settings/page.tsx` -> `SettingsPage` | `getClaims()` | `settings.manage` | `requireOperationalWorkspace('settings.manage', 'counter')` |
| `/setup` | `app/setup/page.tsx` -> `SetupWizardPage` | `getClaims()` | `settings.manage` | `requireOperationalAccess('settings.manage')` |
| `/admin` | `app/admin/page.tsx` -> `AdminPortalPage` | `auth.getUser()` | `is_platform_super_admin()` | `get_platform_admin_workspace` + `tikkit_outlet` cookie |
| `/admin/tenants/[tenantId]` | `app/admin/tenants/[tenantId]/page.tsx` | `auth.getUser()` | `is_platform_super_admin()` + `z.guid()` | Direct SSR queries on 8 tenant/plan/state/audit tables + `<StaffInvitation>` |
| `/admin/login` | `next.config.mjs` redirect | — | Temporary redirect (`307`) | Redirects to `/login` (`app/admin/login/` folder is empty) |
| `/demo/admin` | `app/demo/admin/page.tsx` | `pos_session` cookie | `NODE_ENV === 'development'` else `notFound()` | `<StoreHydrator />` + `<AdminPortalPage />` (demo mode) |

*(Note: Every route renders through `app/layout.tsx`'s `<Suspense>` wrapper, root `app/loading.tsx` / `app/error.tsx` / `app/global-error.tsx` / `app/not-found.tsx`, plus route-specific `loading.tsx` screens for `/pos`, `/kds`, `/orders`, `/manager`, `/owner`, `/owner/reports`, `/settings`, and `/admin`.)*

### 3.3 Security Verification Split (`getClaims()` vs `getUser()`)
- **Fast Path (`getClaims()`):** Used in `updateSession` (`lib/supabase/middleware.ts`) and `getOperationalAccess` (`lib/auth/operationalAccess.ts`) for high-throughput operational requests. Every `getOperationalAccess()` call is immediately validated inside PostgreSQL by `get_pos_session` and `get_pos_outlets`, which join `profiles.is_active`, `outlet_memberships.status = 'active'`, `outlets.status = 'active'`, and `tenants.status = 'active'`.
- **Authoritative Path (`getUser()`):** Enforced on `/`, `/auth/reset`, `/admin`, `/admin/tenants/[tenantId]`, `app/admin/actions.ts`, `app/admin/tenants/[tenantId]/actions.ts`, and `app/operations/outlet.ts` to verify non-revoked session identity directly against Supabase Auth.

### 3.4 HTTP Security Headers & CSP Pipeline (`next.config.mjs` & `lib/security/securityHeaders.mjs`)
1. **Base Rule (`/(.*)`):** Emits `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()`, and `Content-Security-Policy`:
   - `default-src 'self'`
   - `script-src 'self' 'unsafe-inline'` (`'unsafe-eval'` included **only** when `NODE_ENV === 'development'`)
   - `style-src 'self' 'unsafe-inline'`
   - `img-src 'self' blob: data: https://*.supabase.co <NEXT_PUBLIC_SUPABASE_URL origin>`
   - `font-src 'self'`
   - `connect-src 'self' https://*.supabase.co wss://*.supabase.co <HTTP & WS Supabase origins>` (+ `127.0.0.1:54321` / `localhost:54321` in dev)
   - `frame-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`
2. **HTTPS Rule (`/(.*)` matching `x-forwarded-proto: https`):** Appends `Strict-Transport-Security: max-age=31536000; includeSubDomains` and `; upgrade-insecure-requests` (leaving local HTTP `next start` unaffected).
3. **UI-Kit Exception (`/assets/design/:path*`):** Overrides `X-Frame-Options` to `SAMEORIGIN` and restricts CSP to `default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'self'; ...` so `/ui-kit`'s sandboxed iframe renders cleanly without relaxing app routes.
4. **Asset Caching (`/assets/:path*`):** Retains `Cache-Control: public, max-age=31536000, immutable`.

### 3.5 Authentication & Enrollment Sequence Flows

```mermaid
sequenceDiagram
    autonumber
    participant Browser as Browser (/login, /join, /auth/*)
    participant AuthSvc as authService.ts / Supabase PKCE
    participant CB as /auth/callback & /auth/reset
    participant SupaAuth as Supabase Auth
    participant DB as Postgres RPCs

    Note over Browser,DB: Flow 1: Password Login (with 50-user burst retry)
    Browser->>AuthSvc: signInWithEmail(email, password)
    AuthSvc->>SupaAuth: signInWithPassword() [<=4 tries, jitter backoff on 429]
    SupaAuth-->>AuthSvc: Session cookies stored by @supabase/ssr
    AuthSvc->>DB: rpc('is_platform_super_admin')
    alt Super Admin
        Browser->>Browser: Hard navigate -> /admin
    else Outlet Staff
        AuthSvc->>DB: rpc('get_pos_session')
        DB-->>AuthSvc: active role + outletId + effectivePermissions
        Browser->>Browser: Hard navigate -> /manager | /owner | /pos | /kds | /orders
    end

    Note over Browser,DB: Flow 2: Staff PKCE Invitation Enrollment
    Browser->>DB: rpc('invite_outlet_staff', {p_outlet, p_email, p_name, p_role})
    DB-->>Browser: UUID token -> share /join#<token>
    Browser->>SupaAuth: signInWithOtp({email, emailRedirectTo: /auth/callback?invite=token})
    SupaAuth-->>CB: GET /auth/callback?code=...&invite=token
    CB->>SupaAuth: exchangeCodeForSession(code) [verifies PKCE verifier cookie]
    CB->>DB: rpc('accept_staff_invitation', {p_token})
    DB-->>CB: Links profile, tenant_membership, outlet_membership; deletes invite
    CB-->>Browser: 303 Redirect -> /auth/reset -> password update -> signOut -> /login?reset=success
```

---

## 4. Authorization, RBAC & Multi-Tenant Isolation Model

### 4.1 Hierarchical Isolation Chain
Every operational resource belongs to the strict containment hierarchy:
- **Platform Level (`platform_admins`):** Authenticated by `auth.uid() = user_id AND status = 'active' AND is_super_admin`. Verified via `is_platform_super_admin()` (`00008`, `is_platform_admin()` delegates here in `00011`). In `00024`, `get_pos_session` grants super admins read/operate fallback into active/non-archived outlets as synthetic `owner`.
- **Tenant Level (`tenants`, `tenant_memberships`):** Active status enforced by `get_user_tenant_ids()` (`00010`: `p.is_active AND t.status = 'active'`).
- **Outlet Level (`outlets`, `outlet_memberships`):** Active status enforced by `get_user_outlet_ids()` (`00010`: `p.is_active AND om.status = 'active' AND o.status = 'active' AND t.status = 'active'`).
- **Permission Resolution (`has_permission` & `get_pos_session`):** Evaluates `user_permission_overrides.granted` first (supporting explicit grants *or* revocations per employee/outlet), falling back to `role_permissions` for the employee's `outlet_memberships.role_id`. Mirrors client evaluation in `resolveEffectivePermissions()` (`lib/rbac/permissions.ts`).

### 4.2 Role & 15-Permission Matrix
Built-in system roles seeded in `00006_seed_initial_data.sql` match `DEFAULT_ROLE_PERMISSIONS` in [`lib/rbac/permissions.ts`](lib/rbac/permissions.ts):

| Permission Code | Category | Platform Admin / `owner` | `manager` | `cashier` | `kitchen` | Primary Enforcement |
|---|---|---|---|---|---|---|
| `pos.access` | `pos` | Yes | Yes | Yes | No | `/pos`, `pos_checkout`, `dining_tables` RLS |
| `orders.view` | `orders` | Yes | Yes | Yes | Yes | `/orders`, `get_register_workspace` |
| `orders.create` | `orders` | Yes | Yes | Yes | No | `pos_checkout`, `orders`/`order_items` RLS |
| `orders.cancel` | `orders` | Yes | Yes | No | No | `orders` RLS (`pos_refund` uses `orders.refund`) |
| `orders.refund` | `orders` | Yes | Yes | No | No | `pos_refund` (via supervisor step-up `approveRefund`) |
| `payments.manage` | `orders` | Yes | Yes | Yes | No | `pos_checkout`, `invoices` RLS |
| `menu.view` | `menu` | Yes | Yes | Yes | No | Catalog browsing |
| `menu.manage` | `menu` | Yes | Yes | No | No | `pos_catalog` (`'product'`, `'group'`, `'modifier'`), `product-images` Storage upload |
| `kds.access` | `kds` | Yes | Yes | No | Yes | `/kds`, `pos_ticket`, `pos_set_ticket_item_ready`, `pos_catalog('availability')` |
| `reports.view` | `reports` | Yes | Yes | No | No | `/owner`, `/owner/reports`, `get_register_workspace('owner'\|'reports')` |
| `reports.export` | `reports` | Yes | Yes | No | No | Export controls in `ReportsPage` |
| `staff.manage` | `staff` | Yes | Yes | No | No | `/manager`, `createOutletStaffAction`, `invite_outlet_staff`, `disable_outlet_staff`, `get_register_workspace` `'users'` |
| `roles.manage` | `settings` | Yes | No | No | No | Custom role administration |
| `settings.manage` | `settings` | Yes | Yes | No | No | `/settings`, `/setup`, `update_pos_preferences`, `manage_pickup_display`, `pos_checkout` discounts |
| `tax.manage` | `tax` | Yes | No | No | No | `update_pos_preferences` (`gstRate`, `gstin`, `isGstEnabled`, `roundingStrategy`, `stateCode`) |

### 4.3 Staff Management Authority Hierarchy
- **Direct Creation (`provisionOutletStaff` in `lib/operations/provisionStaff.ts`):** Requires `staff.manage`; only `owner` or `'Platform Super Admin'` may create `'manager'` accounts. `'manager'` may create `'cashier'` or `'kitchen'` only. Uses `insert` (not `upsert`) on `profiles`, hashes PINs via `bcryptjs` (`cost=10`), and rolls back new Auth accounts on failure.
- **Invitations (`invite_outlet_staff`, `00025`):** Super Admin invites `owner|manager|cashier|kitchen`; Outlet `owner` invites `manager|cashier|kitchen`; `manager` invites `cashier|kitchen`.
- **Deactivation (`disable_outlet_staff`, `00025`):** `owner`/Super Admin disables `manager|cashier|kitchen`; `manager` disables `cashier|kitchen`. Sets `outlet_memberships.status = 'inactive'`, deletes pending invites, and prunes orphaned non-owner `tenant_memberships`.

### 4.4 Plan Feature Entitlements (`subscription_plans`, `plan_features`, `tenant_feature_overrides`)
Evaluated by `isFeatureEntitled(planTier, featureKey, overrides)` (`lib/rbac/permissions.ts`):
- **`starter`:** `pos` only (`kds`, `reports_advanced`, `multi_outlet`, `custom_roles` disabled).
- **`growth`:** adds `kds`, `reports_advanced`, `multi_outlet`.
- **`enterprise`:** adds `custom_roles`, `analytics_advanced`.
- **`tenant_feature_overrides`:** per-tenant boolean overrides evaluated before plan defaults.

---

## 5. PostgreSQL Database Architecture (`00001`–`00028`)

### 5.1 Entity-Relationship Diagram

```mermaid
erDiagram
    subscription_plans ||--o{ plan_features : "defines"
    subscription_plans ||--o{ tenant_subscriptions : "subscribed_by"
    tenants ||--|| tenant_subscriptions : "holds"
    tenants ||--o{ tenant_feature_overrides : "customizes"
    tenants ||--o{ outlets : "owns"
    states ||--o{ outlets : "located_in"
    outlets ||--|| outlet_business_profiles : "configured_by"
    outlets ||--|| outlet_gst_registrations : "tax_registered_with"
    outlets ||--|| pos_preferences : "stores_json_prefs"
    outlets ||--o| pickup_displays : "publishes_queue"

    tenants ||--o{ tenant_memberships : "grants_scope"
    profiles ||--o{ tenant_memberships : "belongs_to"
    outlets ||--o{ outlet_memberships : "staffed_by"
    profiles ||--o{ outlet_memberships : "assigned_to"
    roles ||--o{ outlet_memberships : "assigns"
    roles ||--o{ role_permissions : "bundles"
    permissions ||--o{ role_permissions : "granted_by"
    outlet_memberships ||--o{ user_permission_overrides : "overrides"
    profiles ||--o{ staff_pins : "pin_hash"
    outlets ||--o{ staff_invitations : "invites"

    tenants ||--o{ categories : "menu_categories"
    categories ||--o{ products : "groups"
    products ||--o{ product_modifier_groups : "customizable_via"
    modifier_groups ||--o{ product_modifier_groups : "linked_to"
    modifier_groups ||--o{ modifier_options : "contains"

    outlets ||--o{ orders : "processes"
    orders ||--o{ order_items : "contains"
    order_items ||--o{ order_item_modifiers : "applies"
    orders ||--o{ payments : "settled_by"
    orders ||--o{ kds_tickets : "dispatched_to"
    kds_tickets ||--o{ kds_ticket_items : "tracks_item_ready"
    outlets ||--o{ invoice_sequences : "numbers_by_fy"
    orders ||--o| invoices : "issues_gst_bill"
    invoices ||--o{ credit_notes : "reversed_by"
```

*(Extensions in `00001`: `uuid-ossp`, `pgcrypto`. Triggers: `initialize_outlet_menu` `AFTER INSERT ON public.outlets` creates default `'Menu'` category. Views/materialized views: none.)*

### 5.2 Complete 40-Table Inventory & Security Posture

Every table in `public` has `ENABLE ROW LEVEL SECURITY` active as of migration `00028`.

#### A. Platform & Billing (5 tables)
- `subscription_plans` (`00001`), `plan_features` (`00001`): RLS enabled (`00028`), `PUBLIC`/`anon` revoked, read-only `SELECT` for `authenticated`.
- `platform_admins` (`00001`): `user_id` -> Auth UUID (`is_super_admin`, `status`), RLS enabled + all privileges revoked (`00008`).
- `tenant_subscriptions` (`00002`), `tenant_feature_overrides` (`00002`): RLS `SELECT` restricted to `is_platform_super_admin()` (`00009`).

#### B. Geography, Tenants & Outlets (4 tables)
- `states` (`00002`): 24 Indian states/UTs (`code`, `tin_code`, `alpha_code`), RLS + read-only `authenticated` (`00028`).
- `tenants` (`00002`): brand/legal entity + `status IN ('active','suspended','onboarding','archived')`; `UPDATE` column-restricted (`00008`, excludes `status`).
- `outlets` (`00002`): branch metadata + `state_id`, RLS `SELECT` for tenant members/admins.
- `outlet_business_profiles` (`00002`): FSSAI (14-char), currency, rounding strategy, receipt header/footer, service charge; RLS `SELECT` for `is_platform_super_admin()` (`00009`).

#### C. Identity, RBAC, Staff & Audit (10 tables)
- `profiles` (`00002`): links `auth_user_id` (`ON DELETE SET NULL`), `is_active`; `UPDATE` column-restricted to `(name, phone, avatar_initials)` (`00011`).
- `tenant_memberships`, `outlet_memberships`, `user_permission_overrides`, `roles`, `permissions`, `role_permissions` (`00002`): RLS enabled with **zero client policies** (default-deny; accessed via `SECURITY DEFINER` RPCs).
- `staff_pins` (`00002`), `staff_invitations` (`00020`): RLS enabled + **all** privileges revoked from `PUBLIC, anon, authenticated` (`00011`, `00020`).
- `audit_logs` (`00002`): `actor_profile_id`, `action`, `entity_type`, `old_values`, `new_values`, `metadata`; RLS allows `is_platform_super_admin()` `SELECT` for tenant/outlet config audit actions (`00008`, `00009`).

#### D. Menu Catalog & Modifiers (5 tables — writes revoked in `00027`)
- `categories` (`00003`), `products` (`00003` + `pos_station` in `00012`), `modifier_groups` (`00003`), `modifier_options` (`00003` + `pos_image` in `00012`), `product_modifier_groups` (`00003`): Direct `INSERT/UPDATE/DELETE` revoked from `PUBLIC, anon, authenticated` (`00027`), permissive `products` `FOR ALL` policy dropped; all writes route through `pos_catalog`. (`categories` & `products` allow tenant member `SELECT`).

#### E. POS Operations, Orders, Payments & KDS (10 tables)
- `dining_tables` (`00003`): legacy dine-in table definitions (`SELECT` for outlet staff, `UPDATE` for `pos.access`).
- `orders` (`00003` + `pos_snapshot`, `pos_request`, `pos_shift_id` in `00012`), `order_items` (`00003`), `order_item_modifiers` (`00003`), `payments` (`00003` + partial unique `pos_payment_reference` index in `00012`), `kds_tickets` (`00003` + `pos_snapshot` in `00012`), `kds_ticket_items` (`00003`): All direct `INSERT/UPDATE/DELETE` revoked (`00012`); mutated exclusively via `pos_checkout`, `pos_refund`, and `pos_ticket`.
- `pos_shifts` (`00012`), `pos_preferences` (`00012`), `pickup_displays` (`00018`): Zero client policies; `pickup_displays` completely revoked (`00018`) and exposed only via `manage_pickup_display` & `pickup_queue`.

#### F. Tax & Statutory GST Billing (6 tables)
- `outlet_gst_registrations` (`00002`): `chk_gstin_format` regex constraint, zero client policies.
- `tax_profiles` (`00004`), `tax_components` (`00004`): `CGST`/`SGST`/`IGST`, zero client policies.
- `invoice_sequences` (`00004`): `(outlet_id, financial_year)` atomic counter, all direct privileges revoked (`00011`).
- `invoices` (`00004`), `credit_notes` (`00004`): immutable billing records + `immutable_payload_snapshot`, direct writes revoked (`00012`).

### 5.3 Storage Bucket (`00021_product_images.sql`)
- Bucket: `product-images` (`public = true`, `5 MiB` max file size, MIME allowlist `['image/jpeg', 'image/png', 'image/webp']`).
- RLS Policy (`storage.objects` `INSERT TO authenticated`): Enforces path regex `<outlet_uuid>/<file_uuid>.(jpg|png|webp)` AND validates `get_pos_session(outlet_uuid)->'effectivePermissions' ? 'menu.manage'`.

### 5.4 Performance & Concurrency Indexes (`00025_manager_role_and_performance.sql`)
1. `idx_orders_outlet_created_snapshot` on `orders (outlet_id, created_at DESC) WHERE pos_snapshot IS NOT NULL` — accelerates counter/owner/reports snapshot reads.
2. `idx_kds_tickets_outlet_active_snapshot` on `kds_tickets (outlet_id, created_at DESC) WHERE pos_snapshot IS NOT NULL AND status <> 'cancelled'` — accelerates 5-second KDS Kanban polling.
3. `idx_outlet_memberships_active_lookup` on `outlet_memberships (outlet_id, status, profile_id)` — speeds up session checks & staff directories on concurrent logins.
4. `idx_products_tenant_outlet_active` on `products (tenant_id, outlet_id, display_order) WHERE is_active` — speeds up workspace menu hydration.
5. `idx_categories_tenant_outlet_active` on `categories (tenant_id, outlet_id, display_order) WHERE is_active` — speeds up active category tabs.

---

## 6. Database RPCs, Concurrency Control & Locking Model

All active RPCs execute as `SECURITY DEFINER SET search_path = ''` (with `EXECUTE` granted only to `authenticated`, except `pickup_queue`, which is explicitly granted to `anon, authenticated`). Internal functions (`pos_outlet_settings`, `generate_next_invoice_number`, and retired `pos_shift`) are revoked from `PUBLIC, anon, authenticated`.

| Domain | Function / RPC | Access Gate | Lock / Concurrency / Idempotency |
|---|---|---|---|
| **Auth / RLS Helpers** | `get_current_profile_id()` (`00005`), `is_platform_super_admin()` (`00008`), `is_platform_admin()` (`00011`), `get_user_tenant_ids()` (`00010`), `get_user_outlet_ids()` (`00010`), `has_permission()` (`00010`) | `auth.uid()` | `STABLE` membership + status verification; override takes precedence over role. |
| **Session & Discovery** | `get_pos_session(p_outlet)` (`00024`), `get_pos_outlets()` (`00024`), `pos_outlet_settings(p_outlet)` (`00012`, `INVOKER`) | Active membership OR Super Admin | Selects primary/requested active outlet; merges DB tax/outlet defaults with `pos_preferences`. |
| **Workspace Read** | `get_register_workspace(p_outlet, p_view)` (`00019`), legacy `get_pos_workspace(p_outlet)` (`00016`) | `pos.access \| orders.view \| reports.view \| settings.manage \| staff.manage \| kds.access` (`owner`\|`reports` require `reports.view`) | IST day boundaries (`Asia/Kolkata`); strips `wifiPassword` unless `settings.manage \| showWifiOnReceipt`; gates `users` on `staff.manage`. |
| **Checkout** | `pos_checkout(p_request, p_outlet)` (`00017`) | `pos.access`, `orders.create`, `payments.manage` (`settings.manage` for discounts) | Locks `outlets FOR UPDATE`, products/modifiers `FOR SHARE`; idempotent replay on `(id, outlet_id, created_by)` if `pos_request` matches; verifies `total == expectedTotal`. |
| **KDS Dispatch** | `pos_ticket(p_ticket, p_action, p_value, p_outlet)` (`00013`), `pos_set_ticket_item_ready(p_ticket, p_item, p_ready, p_outlet)` (`00022`) | `kds.access` | Locks `outlets` + `kds_tickets FOR UPDATE`; early exit if ticket stage/item readiness already at desired target; syncs parent `orders.status`. |
| **Refunds & Voids** | `pos_refund(p_order, p_reason, p_reference, p_outlet, p_cancel_ticket)` (`00016`) | `orders.refund` + exact outlet match | Locks `outlets` + `orders FOR UPDATE`; early return if already `'refunded'`; requires `p_reference` for non-cash refunds; creates `CN/` credit note & `audit_logs`. |
| **Catalog & Prefs** | `pos_catalog(p_action, p_item, p_outlet)` (`00015`), `update_pos_preferences(p_settings, p_outlet)` (`00014`) | `menu.manage` (or `kds.access` for `availability`); `settings.manage` (+ `tax.manage` for tax keys) | Locks `outlets FOR UPDATE`; `pos_catalog` restricts edits to outlet-scoped items (`outlet_id = outlet`). |
| **Pickup Display** | `manage_pickup_display(p_outlet, p_action)` (`00018`), `pickup_queue(p_key)` (`00018`) | `settings.manage` (management); secret UUID `p_key` (`anon`+) | Returns only `{ outlet, tickets: [{ token, ready }] }` for active non-archived outlets. |
| **Staff Lifecycle** | `invite_outlet_staff` (`00025`), `accept_staff_invitation` (`00020`), `disable_outlet_staff` (`00025`) | `staff.manage` + owner/manager role hierarchy | `accept_staff_invitation` locks invite `FOR UPDATE`, requires `email_confirmed_at IS NOT NULL`, rejects active reassignment. |
| **Fiscal Sequence** | `generate_next_invoice_number(p_outlet_id, p_fy, p_prefix)` (`00013`) | Internal `SECURITY DEFINER` only | Atomic `INSERT ... ON CONFLICT (outlet_id, financial_year) DO UPDATE` counter increment; enforces `<= 16` char GST Rule 46 limit. |
| **Platform Admin** | `manage_platform_tenant` (`00008`), `configure_platform_tenant` (`00009`), `get_platform_admin_workspace` (`00024`), `update_platform_outlet` (`00024`), `delete_platform_outlet` (`00024`), `seed_platform_demo_orders` (`00024`) | `is_platform_super_admin()` | Locks `tenants` / `outlets FOR UPDATE`, writes structured `audit_logs`, validates GSTIN/FSSAI/state/plan integrity. |

---

## 7. End-to-End Business Workflows & Data Pipelines

### 7.1 Takeaway Counter Checkout & Crash Recovery Pipeline
When `connectedOutlet !== null`, checkouts run an idempotent write-ahead local persistence pipeline so flaky POS Wi-Fi never causes duplicate orders or lost transactions:

```mermaid
sequenceDiagram
    autonumber
    participant Cashier as POSPage UI
    participant Store as Zustand store.checkout()
    participant LS as localStorage (pending-sale)
    participant RPC as pos_checkout RPC (Postgres)
    participant Print as OrderSuccessfulModal + Thermal Printer

    Cashier->>Store: Select items, modifiers, mode (UPI/Cash/Card) & tap Checkout
    Store->>Store: Compute client preview total (calculateCheckoutTotals)
    Store->>LS: Write {id: saleUUID, items, expectedTotal, paymentMode, ...}<br/>key: tikkit:pending-sale:<outletId>:<userId>
    Store->>RPC: rpc('pos_checkout', {p_outlet, p_request}) [15s AbortSignal]
    alt RPC Succeeds (or Idempotent Retry with identical p_request)
        Note over RPC: Lock outlets FOR UPDATE -> Look up DB prices/modifiers -> Compute GST & rounding -> Verify total == expectedTotal -> Increment invoice_sequences -> Insert orders, order_items, order_item_modifiers, kds_tickets, kds_ticket_items, payments, invoices
        RPC-->>Store: Canonical Order JSON snapshot
        Store->>LS: Remove tikkit:pending-sale key (if id matches)
        Store->>Store: Clear cart, set lastCreatedOrder, background refreshOutletWorkspace()
        Store-->>Print: Open OrderSuccessfulModal -> auto window.print() after 400ms (80mm .printable-receipt)
    else RequestRejected (42501 / 23505 / P0001)
        RPC-->>Store: Error thrown
        Store->>LS: Remove tikkit:pending-sale key
        Store-->>Cashier: Display rejection alert
    else Network Error / 15s Timeout
        RPC-->>Store: Transient connection error
        Note over Store,LS: Retain tikkit:pending-sale key; POSPage enters inert Pending Sale banner until user clicks Resume (replays exact saleUUID) or Discard
    end
```

### 7.2 Kitchen Display (KDS), 86 Availability & Customer Pickup Queue
1. **Kitchen Hydration:** `OutletWorkspace` refreshes `get_register_workspace(outletId, 'kitchen')` every `~5s` (with `±15%` jitter; pauses on hidden tab, immediately syncs on tab focus).
2. **Ticket State Machine:** `new` -> `cooking` -> `ready` -> `bumped`.
   - `toggleTicketItemReady` calls `pos_set_ticket_item_ready(ticketId, itemId, ready, outletId)`, flipping the ticket item and advancing/reverting `kds_tickets.status` and parent `orders.status` (`preparing`/`ready`). Once all items are marked ready, the ticket automatically moves to `'ready'`; unchecking reverts `'ready'` -> `'preparing'`.
   - Drag-and-drop / column advance calls `pos_ticket` (`'status'`, `'advance'`, `'rush'`, `'recall'`, `'note'`).
3. **Instant 86 Item Toggle:** `Item86Modal` invokes `quickToggle86Item` -> `pos_catalog('availability', { id, isAvailable }, outletId)`, updating `products.is_active` across counter POS and KDS screens on next refresh.
4. **Public Customer Pickup Board:** An outlet manager activates `manage_pickup_display(outletId, 'open')` inside `SettingsPage` -> `PickupDisplaySettings` to generate `/pickup#<display_key>`. TV/kiosk screens open `/pickup` anonymously, polling `pickup_queue(display_key)` every `2.5s` to display **Preparing** vs **Ready for pickup** numeric tokens without exposing customer names or pricing.

### 7.3 Refunds, Ticket Cancellation & Section 34 Credit Notes
1. Triggered from `TodayOrdersPage` (`Record refund`) or `KDSPage` -> `TicketActionsMenu` (`Cancel ticket...`).
2. `ManagerPinModal` collects supervisor **email**, **password**, **reason**, and (for non-cash paid orders) **external payment reversal reference**, submitting Server Action `approveRefund` (`app/operations/supervisor.ts`).
3. `approveRefund` checks the active operator has `orders.view` (or `kds.access` for KDS cancel), authenticates the supervisor using an ephemeral `persistSession: false` Supabase client, calls `pos_refund`, and signs out the ephemeral client immediately.
4. Inside Postgres, `pos_refund`:
   - Verifies supervisor holds `orders.refund` for `p_outlet`.
   - Locks `outlets` and `orders`, exits early if already `'refunded'`, enforces 1–80 char reversal reference on non-cash refunds, generates a Section 34 credit note (`CN/YY/...`) in `credit_notes` if an invoice exists, marks `orders` `'refunded'`, `kds_tickets` `'cancelled'`, `payments` `'refunded'`, and inserts an `audit_logs` record.

### 7.4 Menu Catalog & Image Upload Pipeline
1. `ManagerConsolePage` opens `ProductEditor` with categories and modifier groups.
2. When a user uploads an image (`image/jpeg`, `image/png`, `image/webp`):
   - Client validates dimensions/decodability via `URL.createObjectURL(file)` and `new Image().decode()`.
   - In **connected mode (`outletId`)**: limits size to `5 MiB`, uploads to `supabase.storage.from('product-images').upload('<outletId>/<uuid>.<ext>')` (validated by `00021` `menu.manage` RLS policy), then saves `publicUrl` via `store.addProduct`/`updateProduct` -> `pos_catalog('product', ...)`.
   - In **demo mode**: limits size to `256 KiB` and encodes a base64 `data:` URI stored locally.
3. No browser code writes directly to `products`, `categories`, `modifier_groups`, `modifier_options`, or `product_modifier_groups` (`00027`).

### 7.5 Multi-Tenant Admin Control Center & Provisioning Pipelines
- **SSR Load (`app/admin/page.tsx`):** Authenticates `auth.getUser()` + `is_platform_super_admin()`, loads `get_platform_admin_workspace()` (all active/non-archived outlets, tenant subscriptions, stats, active Indian states, plans), and reads `tikkit_outlet` cookie.
- **Tenant Lifecycle (`/admin/tenants/[tenantId]`):** Directly reads tenant/outlet/subscription/feature-override/plan/state/audit tables under super-admin session and runs `configureTenant` -> `configure_platform_tenant` RPC (`'outlet.created'`, `'outlet.status_changed'`, `'subscription.plan_changed'`, `'feature.override_changed'`).
- **Onboard Owner & Outlet (`app/admin/actions.ts`):** `onboardOwnerAndOutletAction` (Zod validated) & `addOutletToTenantAction` use `createAdminClient()` (`SUPABASE_SERVICE_ROLE_KEY`) to provision Auth users, `tenants`, `tenant_subscriptions`, `outlets`, `outlet_business_profiles`, `outlet_gst_registrations`, `pos_preferences`, `dining_tables`, `profiles`, memberships, bcrypt `staff_pins`, and `audit_logs`. Feature toggles in `AdminPortalPage` call `updateOutletConfigAction` -> `update_platform_outlet`.

---

## 8. India GST Compliance, Fiscal Year & Reporting Pipelines

1. **Client Preview vs Server Truth:** `calculateCheckoutTotals` (`lib/tax/checkoutTotals.ts`) calls `calculateGst` (`lib/tax/gstEngine.ts`) to show real-time subtotal, discount, CGST/SGST (`rate / 2`), and Rule 46 rounding in `POSPage`. On submit, `pos_checkout` ignores client math, recalculates line-by-line from database prices, verifies `total == expectedTotal`, and aborts on mismatch.
2. **GSTIN & Place of Supply:**
   - GSTIN format enforced via regex `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$` in schema (`00002`), `update_pos_preferences` (`00014`), `SetupWizardPage`, and `admin/actions.ts`, with first 2 digits required to match `stateCode`.
   - Under IGST Act Section 12(4), restaurant POS supply defaults intra-state (`CGST 2.5% + SGST 2.5%`, `IGST 0%`, HSN/SAC default `996331`). Composition-scheme outlets or disabled-GST outlets apply `0%` tax and omit tax invoices.
   - `calculateGst` (`lib/tax/gstEngine.ts`) also supports inter-state IGST, service charge taxation, and `B2B` vs `B2C_SMALL` classification for reporting/unit checks.
3. **Rule 46 Rounding & Numbering:**
   - Half-up to nearest rupee (`round(total) - total` stored in `rounding_adjustment`) when GST and rounding are enabled.
   - Invoice sequence format: `INV/<YY>/<6+-digit sequence>` (max `16` chars per GST Rule 46(b), e.g., `INV/26/000001`). Credit notes use `CN/<YY>/<sequence>`. *(Note: `invoice_sequences` primary/unique key `(outlet_id, financial_year)` shares one counter across `INV/` and `CN/` per outlet/FY.)*
4. **IST Timezone & April 1 Financial Year:**
   - Browser dates format via `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })` (`utils/businessDate.ts`).
   - Database computes `local_day := (now() AT TIME ZONE 'Asia/Kolkata')::date` and rolls the financial year on April 1 (`month < 4` belongs to previous calendar start year, e.g., `2026-27`).
5. **Financial Aggregations & Reports:**
   - `collections(orders, from, through)` (`lib/tax/collections.ts`): computes integer-paisa net sales/refunds and tender splits (`cash`/`upi`/`card`) strictly inside IST business dates, attribution split so next-day refunds deduct from the refund's business date.
   - `monthlyTaxReport(orders, month)` (`lib/tax/monthlyReport.ts`): compiles GSTR-1 invoice and credit-note ledger rows in IST (`ReportsPage` exports across 10 analytical report views + CA GSTR-1 JSON working papers).

---

## 9. Frontend State Management, Caching & Persistence Architecture

### 9.1 Zustand Store (`store/index.ts`)
- Holds both connected operational state (`connectedOutlet`, `orders`, `tickets`, `products`, `categories`, `addOnGroups`, `users`, `settings`, `cartItems`, `lastCreatedOrder`, `operationalError`) and demo-only extension arrays (`heldOrders`, `loyaltyCustomers`, `pettyCashExpenses`, `wasteLog`, `staffAttendance`, `kitchenAlert`, `auditLog`).
- `refreshOutletWorkspace(outletId)` increments a monotonic `latestWorkspaceRequest` counter so out-of-order HTTP responses from slow networks are discarded cleanly.
- `OutletWorkspace` (`components/OutletWorkspace.tsx`) hydrates `useAppStore` from Server Component `initialWorkspace` and maintains adaptive jittered polling (`5s` `/kds`, `12s` `/pos` & `/orders`, `45s` other routes). Transient polling errors display a non-destructive `"Live updates paused"` banner while preserving UI data; `OutletAccessDenied` (`42501`) immediately locks out the screen to `TikkitErrorScreen`.

### 9.2 Complete Client, Cookie & Cache Storage Map

| Store / Cookie / Primitive | Scope & Lifetime | Written By | Read By | Purpose & Isolation Rules |
|---|---|---|---|---|
| `tikkit:pending-sale:<outletId>:<userId>` (`localStorage`) | Connected checkout durability | `store.checkout` | `store.checkout`, `POSPage` | Write-ahead crash recovery; cleared on completion/rejection; prevents duplicate charges on retry. |
| `sign_laban_pos_v2` (`localStorage`) | Demo state (skipped when `connectedOutlet !== null`) | `store/index.ts` (`persistState`) | `rehydrateStoreFromStorage`, `SettingsPage` backup | Persists mock outlet state; strips `pin`, `ownerPassword`, `ownerPin` fields. |
| `tikkit_demo_outlets` (`localStorage`) | Multi-outlet demo snapshots | `store/index.ts` (`switchActiveBusiness`) | `rehydrateStoreFromStorage` | Switches isolated order/ticket/settings snapshots per demo business. |
| `pos_dynamic_accounts_v2` (`localStorage`) | Legacy cleanup | — | `rehydrateStoreFromStorage` (`removeItem`) | Purged automatically during hydration. |
| `sign_laban_sync` (`BroadcastChannel`) | Demo multi-tab sync | `persistState`, `resetDemoData` | `rehydrateStoreFromStorage` | Ignored whenever `connectedOutlet !== null`. |
| `tikkit_outlet` (`HttpOnly` cookie, `SameSite=Lax`) | Connected active outlet ID | `switchOutlet`, `switchAdminOutletAction` | `getOperationalAccess`, `app/admin/page.tsx` | Validated on every server render against active memberships via `get_pos_session`. |
| `pos_session` (JS cookie, 24h) | Dev demo admin (`NODE_ENV !== 'production'`) | `authService.signInDemoAccount` | `app/demo/admin/page.tsx` | Cleared on `signOutPlatformAdmin` / `authService.signOut`. |
| `React.cache()` | Single SSR request | `getOperationalAccess`, `getInitialOutletWorkspace` | Operational pages & actions | Deduplicates RPC calls across Server Components in the same request. |
| `revalidatePath()` | On-demand Next.js router cache invalidation | `app/admin/actions.ts`, `tenants/[tenantId]/actions.ts`, `app/operations/staff.ts` | Next.js App Router | Invalidates `/admin`, `/admin/tenants/[tenantId]`, `/manager` after mutations. |
| `@supabase/ssr` Browser Singleton | Browser session lifetime | `lib/supabase/client.ts` | All browser RPC/Auth/Storage callers | Single PKCE-configured client instance across modules. |

### 9.3 End-to-End Component -> Backend Connection Matrix

| UI Component / Route | Client Action / Store Method | Transport / Middleware | Backend Target / Tables Touched |
|---|---|---|---|
| `AuthPage` (`features/auth/AuthPage.tsx`) | `authService.signInWithEmail`, `sendPasswordReset` | Browser `@supabase/ssr` | Supabase Auth (`signInWithPassword`, `resetPasswordForEmail`), RPCs `is_platform_super_admin`, `get_pos_session` |
| `OutletWorkspace` (`components/OutletWorkspace.tsx`) | `activateOutletWorkspace`, `refreshOutletWorkspace` | Server SSR + `orderService.workspace` | RPC `get_register_workspace(p_outlet, p_view)` -> `outlets`, `categories`, `products`, `modifier_*`, `orders`, `kds_tickets`, `profiles` |
| `Header` (`components/Header.tsx`) | `switchOutlet`, `logout` | Server Action `app/operations/outlet.ts` | `auth.getUser()`, `rpc('get_pos_session')`, cookie `tikkit_outlet`, `auth.signOut()` |
| `POSPage` + `ProductCustomizationModal` | `addToCart`, `store.checkout` | `orderService.checkout` | RPC `pos_checkout` -> `invoice_sequences`, `orders`, `order_items`, `order_item_modifiers`, `kds_tickets`, `kds_ticket_items`, `payments`, `invoices` |
| `TodayOrdersPage` + `ManagerPinModal` | `approveRefund` | Server Action `app/operations/supervisor.ts` | Ephemeral client `signInWithPassword` -> RPC `pos_refund` -> `orders`, `credit_notes`, `kds_tickets`, `payments`, `audit_logs` |
| `KDSPage` + `TicketActionsMenu` + `ExpandedTicketDrawer` + `BumpedTicketsView` | `advanceTicketStatus`, `setTicketStatus`, `toggleTicketItemReady`, `markTicketRush`, `recallTicket*`, `addTicketPrepNote` | `orderService.ticket`, `orderService.setTicketItemReady` | RPCs `pos_ticket` & `pos_set_ticket_item_ready` -> `kds_tickets`, `kds_ticket_items`, `orders` |
| `Item86Modal` (`features/kds/Item86Modal.tsx`) | `quickToggle86Item` | `orderService.catalog` | RPC `pos_catalog('availability', ...)` -> `products` |
| `ManagerConsolePage` + `ProductEditor` | `addProduct`, `updateProduct`, `addAddOnGroup`, `addAddOnItem*`, `deleteAddOnItem`, `disable_outlet_staff` | Supabase Storage + `orderService.catalog` + direct RPC | Storage bucket `product-images`; RPC `pos_catalog` (`products`, `modifier_groups`, `modifier_options`, `product_modifier_groups`); RPC `disable_outlet_staff` |
| `AddTeamMemberModal` (`ManagerConsolePage` / `OwnerDashboardPage`) | `createOutletStaffAction` | Server Action `app/operations/staff.ts` -> `provisionStaff.ts` | Service-role `auth.admin.createUser`, `roles`, `profiles`, `tenant_memberships`, `outlet_memberships`, `staff_pins`, `audit_logs` |
| `StaffInvitation` + `JoinPage` + `AuthCallback` | `invite_outlet_staff`, `signInWithOtp`, `accept_staff_invitation` | Client RPC + PKCE Route Handler | `staff_invitations`, Auth OTP, `profiles`, `tenant_memberships`, `outlet_memberships` |
| `SettingsPage` + `SetupWizardPage` | `updateSettings` (diffed payload) | `orderService.settings` | RPC `update_pos_preferences` -> `pos_preferences`, `outlets`, validates `states` |
| `PickupDisplaySettings` & `PickupPage` | `manage_pickup_display`, `pickup_queue` | Browser Supabase RPC (`authenticated` / `anon`) | `pickup_displays`, `kds_tickets`, `outlets`, `tenants` |
| `AdminPortalPage` + `/admin/tenants/[tenantId]` | `onboardOwnerAndOutletAction`, `addOutletToTenantAction`, `updateOutletConfigAction`, `deleteOutletAction`, `seedDemoOrdersAction`, `switchAdminOutletAction`, `configureTenant` | Server Actions (`app/admin/**`) | RPCs `get_platform_admin_workspace`, `manage_platform_tenant`, `configure_platform_tenant`, `update_platform_outlet`, `delete_platform_outlet`, `seed_platform_demo_orders`, plus service-role tenant/outlet creation |

### 9.4 Legacy, Dev-Only & Unmounted Modules (Verified Zero Active Route Mounts)
- `lib/supabase.ts`: Legacy unimported auth/PIN module superseded by `lib/supabase/*` and `lib/auth/*`.
- `features/shift/ShiftPage.tsx` (and empty `app/shift/` directory): Superseded by shift-free checkout (`00016_retire_pos_shifts.sql`).
- Unmounted POS/Payment modals replaced by inline takeaway checkout: `EstimateReceiptModal`, `CustomerInfoModal`, `HeldOrdersModal`, `LoyaltyModal`, `NoSaleDrawerModal`, `SpecialInstructionsModal`, `PaymentModal`, `PaymentWaitingModal`, `PaymentSuccessModal`, `ShareEmailModal`, `ShareWhatsAppModal`.
- `KDSPage` mounts `DisplaySettingsModal` and `RecipeSpecModal` in JSX, though triggers for opening them are not currently surfaced in the toolbar/cards.

---

## 10. UI Engineering, Print/Export Pipelines & CI Verification

### 10.1 Design System, Accessibility & Mobile Engineering
- **Theme Tokens (`tailwind.config.js` & `app/globals.css`):** Neo-brutalist palette (`brand-orange` `#FF4F1A`, `brand-mustard` `#FFC72C`, `brand-ink` `#161412`, `brand-paper` `#FFF4E0`, `brand-oat` `#F3EEE6`), hard `2px` ink borders & offset shadows (`boxShadow: xs/subtle/card/modal`), self-hosted Google fonts via `next/font/google` (`Bowlby_One`, `Inter`, `Space_Mono`).
- **Responsive POS/KDS Layout (`app/globals.css`):**
  - Counter POS locks desktop viewport height (`100dvh`), switching below `1023px` (`data-panel="menu" | "order"`) to a single-pane toggle layout.
  - `@media (pointer: coarse)` enforces `44px` minimum tap targets and `16px` input text sizes to prevent iOS zoom.
- **Modals & Audio:** `useDialogFocus` enforces focus trapping, `Escape` dismissal, and trigger focus return across primary modals. `utils/audio.ts` synthesizes zero-asset tones using Web Audio `AudioContext`.
- **Resilience Screens (`components/ScreenStates.tsx`):** Unified `TikkitLoadingScreen`, `TikkitErrorScreen`, and `TikkitNotFoundScreen` wired across route `loading.tsx`, `error.tsx`, `global-error.tsx`, and `OutletWorkspace`.

### 10.2 Thermal Print & CSV/JSON Export Pipelines
1. **CSS `@media print` Engine (`app/globals.css`):** Hides interactive DOM (`visibility: hidden`, `.no-print { display: none !important; }`) while revealing `.printable-receipt` at `80mm` fixed courier width (`OrderSuccessfulModal`, `ReceiptSlip`, `CashierRevenueModal`, `KDSPage` hidden KOT frame) or `.printable-report` at full A4 width (`ReportsPage`).
2. **Formula-Safe CSV & GSTR-1 Export (`features/reports/ReportsPage.tsx`):**
   - `exportCSV` prepends UTF-8 BOM `\uFEFF` for Excel compatibility, escapes quotes per RFC 4180, prefixes dangerous formula starters (`=`, `+`, `@`, `\t`, `\r`, non-numeric `-`) with `'`, and triggers `Blob` + `URL.createObjectURL` download.
   - `downloadGstr1Json` exports IST-aligned GST working papers JSON from `monthlyTaxReport`.
   - `AdminPortalPage` and `SettingsPage` (demo tab) support JSON snapshot downloads (`tikkit_tenants_*.json` / `sign_laban_database_backup.json`).

### 10.3 Build, Seed, Test & CI/Deployment Topology
- **Scripts (`package.json`):**
  - `npm run dev` -> `next dev`
  - `npm run build` -> `next build --webpack`
  - `npm run lint` -> `eslint .` (`eslint.config.mjs` checks syntax/safety errors via `typescript-eslint` parser)
  - `npm run test` -> executes all 5 automated test suites:
    1. `tests/gstEngine.test.ts` (25 assertions: GST math, Rule 46 rounding, IST day attribution, credit notes)
    2. `tests/rbacAndIsolation.test.ts` (22 assertions: default roles, user overrides, plan entitlements)
    3. `tests/outletOnboardingAndAuth.test.ts` (30 assertions: demo store & onboarding flows)
    4. `tests/securityHardening.test.ts` (`SEC-01` staff provisioning guards, `SEC-08` CSP/header builder checks, `SEC-02` & `SEC-03` before/after exploit reproduction & closure in PGlite)
    5. `tests/posOperations.test.mjs` (full PGlite Postgres spinup applying all migrations `00001`–`00028` + fixtures, testing outlet isolation, checkout idempotency, KDS item readiness, refunds, `pos_catalog`, image upload RLS, staff invite/disable lifecycle, catalog write revocation, and reference table RLS)
  - `npm run seed:demo` -> `scripts/seed-demo-users.mjs` (local-only script provisioning `@tikkit.test` users via service role).
- **CI Pipeline (`.github/workflows/checks.yml`):** Runs on `push` and `pull_request` (`ubuntu-latest`, Node `22`), executing `npm ci`, `npm test`, `npm run lint`, `npx tsc --noEmit --incremental false`, and `npm run build`.
- **Supabase Environment Split (`supabase/config.jsonc`):**
  - Local dev (`project_id: POS_MVP`): PostgreSQL `17`, API `54321`, DB `54322`, Studio `54323`, auto-confirm email (`6`-digit OTP), seeds `demo_outlet.sql` -> `demo_catalog.sql` -> `seed.sql` (rebranding local tenant to `Daybreak Coffee` with `00023`/`00026` expanded menu).
  - Remote production (`project_id: cqouhpdntkvonvdmclsp`): `https://tikkit-pos-psi.vercel.app`, email confirmations enabled (`8`-digit OTP), TOTP MFA enabled, connection pooler configured (`default_pool_size: 15`, `max_client_conn: 200`).

---

## 11. Active Architectural Risks & Hardening Roadmap Context

While Batch 1 security controls (`SEC-01`, `SEC-02`, `SEC-03`, `SEC-08` implemented across `lib/operations/provisionStaff.ts`, `migrations/00027`, `migrations/00028`, and `next.config.mjs`) close critical account-takeover, catalog write-bypass, reference-table RLS, and HTTP header gaps, see [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md) for remaining queued work:
- **SSR State Isolation (`SEC-04`) & Demo Credential Stripping (`SEC-09`):** `OutletWorkspace` currently mutates module-singleton `useAppStore` synchronously during SSR (`components/OutletWorkspace.tsx:27`), and `store/index.ts` bundles `data/seedData.ts` alongside unguarded demo PINs (`DisplayLockedScreen`, `DatabaseResetModal`).
- **Operational RLS & Credential Leakage (`SEC-05`, `SEC-06`, `SEC-10`, `SEC-11`, `SEC-12`):** `profiles`, `orders`, and `invoices` `SELECT` RLS policies do not yet scope down cross-outlet PII/history, `ownerPinDisplay` and cleartext `wifiPassword` still persist through `pos_preferences` / `pos_snapshot`, and legacy `get_pos_workspace` remains callable.
- **Digital Payment Reference & Discount Ceilings (`SEC-07`):** `pos_checkout` currently permits `upi`/`card` orders with `NULL` payment references (`00017`) and up to `100%` discounts for `settings.manage`.
