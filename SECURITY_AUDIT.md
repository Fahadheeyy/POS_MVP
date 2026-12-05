# Security Audit Report — TIKKIT (`POS_MVP`)

**Date:** 2026-12-01  
**Scope:** Strictly read-only Phase 1 security audit of the TIKKIT multi-tenant QSR POS SaaS codebase (`/Users/mac/Documents/POS_MVP`)  
**Stack Audited:** Next.js 16.4.6 App Router (`proxy.ts`, Server Components, Server Actions, Route Handlers), React 19, Zustand 5, Tailwind CSS, Supabase Auth & PostgREST (`@supabase/ssr`, `@supabase/supabase-js`), PostgreSQL migrations `00001`–`00026`, seed/fixture SQL, and CI/build config.

---

## 1. Executive Summary

**Overall Risk Posture:** **CRITICAL / HIGH RISK (Not Ready for Untrusted Multi-Tenant Production Without Immediate Remediation)**

While core transactional paths (`pos_checkout`, `pos_refund`, `pos_ticket`, `invite_outlet_staff`, `pickup_queue`, `configure_platform_tenant`) show strong PostgreSQL engineering—parameterized PL/pgSQL queries, row locking via `FOR UPDATE`, server-side price/tax recomputation, and strict `SET search_path = ''` on recent RPCs—**three Critical flaws** and several **High** flaws undermine tenant isolation and platform security right now:

- **By Severity:**
  - **Critical:** 3 (`SEC-01` – `SEC-03`)
  - **High:** 6 (`SEC-04` – `SEC-09`)
  - **Medium:** 8 (`SEC-10` – `SEC-17`)
  - **Low:** 5 (`SEC-18` – `SEC-22`)
  - **Info:** 1 (`SEC-23`)
  - **Total Findings:** 23

### Top 3 Things to Fix First (Immediate 24h Blockers)
1. **Close Cross-Tenant & Super-Admin Account Takeover (`SEC-01`):** `createOutletStaffAction` in `app/operations/staff.ts` uses `SUPABASE_SERVICE_ROLE_KEY` to overwrite any existing user's Supabase Auth password (`updateUserById`) and `profiles` row when an email already exists anywhere on the platform. Any outlet manager can reset a Platform Super Admin's or another tenant Owner's password and log in as them.
2. **Eliminate Direct PostgREST Catalog Price Tampering (`SEC-02`) & Missing RLS (`SEC-03`):**
   - `public.products` allows any tenant member (`cashier`, `kitchen` cook) to write ₹0 tenant-wide products (`outlet_id IS NULL`) via PostgREST because writes were never revoked and `00005` policy short-circuits `menu.manage` checks when `outlet_id IS NULL`.
   - `subscription_plans`, `plan_features`, and `states` lack RLS and `REVOKE INSERT/UPDATE/DELETE`, permitting unauthenticated `anon` writes that can break billing plans and GST checkout validation platform-wide.
3. **Eliminate Server-Side Zustand Singleton State Leakage (`SEC-04`):** `OutletWorkspace` mutates a process-wide Zustand singleton (`useAppStore`) synchronously during SSR rendering, enabling cross-request / cross-tenant leaks of user emails, staff PII, orders, Wi-Fi passwords, and plaintext `ownerPinDisplay` into `/admin` and concurrent SSR HTML streams.

---

## 2. Architecture and Attack Surface Summary

```text
Browser / Shared POS Terminal
  ├─ Next.js App Router Pages & Proxy (`proxy.ts` -> `lib/supabase/middleware.ts`)
  │    ├─ Public: `/`, `/login`, `/join`, `/pickup`, `/auth/callback`, `/auth/reset`, `/access-denied`, `/ui-kit`
  │    ├─ Protected Ops: `/pos`, `/kds`, `/orders`, `/manager`, `/owner`, `/owner/reports`, `/settings`, `/setup`
  │    ├─ Platform Admin: `/admin`, `/admin/tenants/[tenantId]`
  │    └─ Dev Only: `/demo/admin` (`NODE_ENV === 'development'`)
  ├─ Server Actions (`'use server'`)
  │    ├─ `app/admin/actions.ts` & `app/admin/tenants/[tenantId]/actions.ts` (service-role + RPCs)
  │    ├─ `app/operations/staff.ts` (`createOutletStaffAction` using service-role)
  │    ├─ `app/operations/supervisor.ts` (`approveRefund` using ephemeral auth client)
  │    ├─ `app/operations/outlet.ts` (`switchOutlet` sets `tikkit_outlet` cookie)
  │    └─ `app/auth/reset/page.tsx` (`resetPassword`)
  ├─ Direct Client-to-Supabase Data API (`lib/supabase/client.ts`, `services/orderService.ts`)
  │    ├─ Auth (`/auth/v1/*`: `signInWithPassword`, `signInWithOtp`, `resetPasswordForEmail`)
  │    ├─ PostgREST RPCs (`get_pos_session`, `get_register_workspace`, legacy `get_pos_workspace`,
  │    │   `pos_checkout`, `pos_refund`, `pos_catalog`, `pos_ticket`, `pickup_queue`, etc.)
  │    ├─ Direct PostgREST Table Access (governed by RLS + table `GRANT`s)
  │    └─ Storage (`product-images` bucket upload via `ProductEditor.tsx`)
  └─ Browser State: Zustand (`store/index.ts`) + `localStorage` (`sign_laban_pos_v2`, `tikkit_demo_outlets`, `tikkit:pending-sale:*`)
```

- **Authentication:** Managed by Supabase Auth (`@supabase/ssr` chunked cookies). `proxy.ts` and `getOperationalAccess()` verify JWTs locally via `supabase.auth.getClaims()`; `/`, `/admin`, `/auth/reset`, and admin Server Actions verify via `supabase.auth.getUser()`.
- **Authorization:** Database-enforced via `get_pos_session(p_outlet)`, `is_platform_super_admin()`, `has_permission()`, RLS policies, and column/table grants. Server Components also gate route rendering with `requireOperationalAccess(permission)`.
- **No AI/LLM features** or external payment gateway webhook handlers are present in this codebase (Category K not applicable; payments are cashier/supervisor recorded).

---

## 3. Findings Table

| ID | Severity | Category | Location | Status |
|---|---|---|---|---|
| **SEC-01** | Critical | Auth / Escalation (B) | `app/operations/staff.ts:43-96` | Confirmed |
| **SEC-02** | Critical | RLS / Price Tampering (B, H) | `supabase/migrations/00005_rls_and_security.sql:166-173` | Confirmed |
| **SEC-03** | Critical | Missing RLS / Table ACL (B) | `supabase/migrations/00001_extensions_and_platform.sql:11-35`, `00002:7-15` | Confirmed |
| **SEC-04** | High | SSR Cross-Tenant Leak (B, H) | `components/OutletWorkspace.tsx:25-31`, `store/index.ts:319,1710-1728`, `features/admin/AdminPortalPage.tsx:159-181` | Confirmed |
| **SEC-05** | High | Staff PII Exposure / RLS (B, I) | `supabase/migrations/00005_rls_and_security.sql:274-283` | Confirmed |
| **SEC-06** | High | Credential & History Exposure (A, B, I) | `00024_platform_admin_workspace.sql:145,326,356,471`, `00017:78-80`, `00016:283-346`, `00005:191-196,259-264` | Confirmed |
| **SEC-07** | High | Unverified Payment / Discounts (H) | `supabase/migrations/00017_direct_pos_checkout.sql:75-77,183-185` | Confirmed |
| **SEC-08** | High | Missing Security Headers / Clickjacking (D, F) | `next.config.mjs:7-19`, `lib/supabase/middleware.ts:4-58` | Confirmed |
| **SEC-09** | High | Bundled Credentials & Unguarded PIN/Password Checks (A, F) | `features/kds/DisplayLockedScreen.tsx:36,70`, `components/DatabaseResetModal.tsx:28,39`, `store/index.ts:298-317,375-403`, `data/seedData.ts` | Confirmed |
| **SEC-10** | Medium | 3VL NULL Validation Bypass / DoS (H) | `supabase/migrations/00014_pos_preferences.sql:46-62` | Confirmed |
| **SEC-11** | Medium | Stale Permission Override Persistence (B) | `supabase/migrations/00025_manager_role_and_performance.sql:59-76`, `00020:63-66` | Confirmed |
| **SEC-12** | Medium | Weak `WITH CHECK` & Deactivated User Updates (B) | `supabase/migrations/00005_rls_and_security.sql:133-141,183-188,285-290` | Confirmed |
| **SEC-13** | Medium | Password Reset Without Re-Auth / Recovery Check (A) | `app/auth/reset/page.tsx:4-39`, `supabase/config.jsonc:263` | Confirmed |
| **SEC-14** | Medium | Unauthenticated `/join` OTP Abuse & Callback Session Leak (A, H) | `app/join/page.tsx:14-23`, `app/auth/callback/route.ts:12-21` | Confirmed |
| **SEC-15** | Medium | Missing Lockout / Rate Limit on Supervisor Auth & Password Reset (A, H) | `app/operations/supervisor.ts:25-32`, `lib/auth/authService.ts:99-112,300-308` | Confirmed |
| **SEC-16** | Medium | `pos_checkout` ID Collision Oracle & Discount Rounding Edge Case (B, H) | `supabase/migrations/00017_direct_pos_checkout.sql:59-66,90,168-171` | Confirmed |
| **SEC-17** | Medium | Untyped Admin Payload, Silent Multi-Step Overwrites & `localStorage` PII (B, F, I) | `app/admin/actions.ts:188-197,469-485`, `store/index.ts:253-289,565-587` | Confirmed |
| **SEC-18** | Low | Missing `SET search_path` on `get_current_profile_id()` (C, B) | `supabase/migrations/00005_rls_and_security.sql:7-10,13-84` | Fixed in `00030` |
| **SEC-19** | Low | Verbose Error Leakage & Account Enumeration (A, F) | `app/admin/page.tsx:24`, `app/admin/actions.ts:194,481`, `app/operations/staff.ts:55,95`, `lib/auth/authService.ts:307` | Confirmed |
| **SEC-20** | Low | `getClaims()` Revocation Window & Banner Param Spoofing (A, D) | `lib/supabase/middleware.ts:37,50-52`, `lib/auth/operationalAccess.ts:21` | Confirmed |
| **SEC-21** | Low | Service-Role Fallback Footgun, Legacy `lib/supabase.ts` & Unvalidated Image URL (B, E) | `lib/supabase/admin.ts:10-18`, `lib/supabase.ts:105-184`, `00015_pos_catalog.sql:39,46` | Confirmed |
| **SEC-22** | Low | Script Secret Fallback, Prod Localhost Redirect, CSV & `window.open` Hardening (C, D, F) | `scripts/test_backend_api.ts:6`, `supabase/config.jsonc:504`, `features/payment/ShareWhatsAppModal.tsx:64`, `features/reports/ReportsPage.tsx:244` | Confirmed |
| **SEC-23** | Info | Shared Invoice Counter, Strict TS Disabled, CI Hardening, Offline Audit Gap (G, H, J) | `supabase/migrations/00004:35`, `.github/workflows/checks.yml`, `eslint.config.mjs`, `tsconfig.json:11` | Confirmed |

---

## 4. Detailed Findings

### SEC-01 — Cross-Tenant & Super-Admin Account Takeover via `createOutletStaffAction`
- **Severity:** **Critical** — Any authenticated user with `staff.manage` (any store manager or owner) can overwrite the Supabase Auth password and profile of any platform user—including Platform Super Admins and owners of unrelated tenants.
- **Location:** `app/operations/staff.ts:22-32, 43-61, 77-116`
- **Description:** `createOutletStaffAction` checks `requireOperationalAccess('staff.manage')` and restricts `d.role === 'manager'` to callers where `access.role === 'owner' || access.title === 'Platform Super Admin'`. However, when creating the Auth user with `SUPABASE_SERVICE_ROLE_KEY`, if `createUser` fails (for example, the email already belongs to an existing account anywhere on Supabase), the action queries `admin.auth.admin.listUsers({ perPage: 500 })`, matches by email, and unconditionally calls `updateUserById(existing.id, { password: d.password, email_confirm: true })` before upserting `profiles` on `email` and setting memberships/PINs. Additionally, line `29` checks the mutable display string `access.title` rather than `is_platform_super_admin()`, `listUsers` omits pagination past 500 users, and subsequent `upsert`/`insert` calls omit error checks and audit actor IDs.
- **Attack Scenario:**
  1. Attacker logs in as a Store Manager (`manager`) or Owner of Tenant A (holding `staff.manage`).
  2. Attacker opens `/manager` (or invokes the `createOutletStaffAction` Next.js Server Action directly), enters a victim's email (e.g., an admin listed in `platform_admins` or an Owner in Tenant B), sets `password` to `"AttackerPass123"`, and selects `role: 'cashier'` (passing the `d.role === 'manager'` guard).
  3. `admin.auth.admin.createUser` fails because the email exists. Lines 51–58 find the victim's `auth.users` ID across tenants and overwrite their password to `"AttackerPass123"`.
  4. Attacker opens `/login` and signs in with the victim's email and `"AttackerPass123"`. `app/page.tsx:9-10` and `app/admin/page.tsx:14` resolve `is_platform_super_admin()` (or Tenant B's memberships), granting full Platform Super Admin control or full Tenant B access.
- **Evidence (`app/operations/staff.ts:43-61, 77-92`):**
  ```ts
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: normalizedEmail,
    password: d.password,
    email_confirm: true,
    user_metadata: { name: d.name },
  });

  if (createErr) {
    const { data: listRes } = await admin.auth.admin.listUsers({ perPage: 500 });
    const users = (listRes?.users ?? []) as Array<{ id: string; email?: string }>;
    const existing = users.find((u) => u.email?.toLowerCase() === normalizedEmail);
    if (!existing) {
      return { success: false, error: createErr.message || 'Could not create auth account.' };
    }
    await admin.auth.admin.updateUserById(existing.id, { password: d.password, email_confirm: true });
    authUserId = existing.id;
  }
  ```
- **Remediation:** Never allow an outlet-scoped action to reset passwords or adopt arbitrary existing global users. Require new accounts only (reject with a generic `'Unable to provision that email address'` message if email exists), check `platform_admins` & cross-tenant `tenant_memberships`, enforce target role `NOT IN ('owner')` (and `'manager'` only if caller is verified `'owner'`), and verify all database mutations check errors cleanly:
  ```ts
  if (createErr) {
    return {
      success: false,
      error: 'An account with this email could not be created. Use a unique work email.',
    };
  }
  ```
- **Confidence:** **High**

---

### SEC-02 — Direct PostgREST Write & Price Tampering Bypass on `public.products`
- **Severity:** **Critical** — Any authenticated tenant user (including `cashier` and `kitchen` cooks lacking `menu.manage`) can create ₹0 tenant-wide products or reduce existing tenant-wide product prices to ₹0 and check out at those prices.
- **Location:** `supabase/migrations/00005_rls_and_security.sql:166-173`, `00012_pos_operations.sql:26-28`, `00017_direct_pos_checkout.sql:110-114`
- **Description:** Migration `00012` revoked `INSERT, UPDATE, DELETE` from `PUBLIC, anon, authenticated` on transactional tables (`orders`, `invoices`, `payments`, etc.), but left write grants intact on `public.products`. Meanwhile, policy `"Products modifiable by staff with menu permission"` uses `FOR ALL` (covering `INSERT`, `UPDATE`, `DELETE` because `WITH CHECK` defaults to `USING`) and short-circuits to `TRUE` whenever `outlet_id IS NULL` for any member of `get_user_tenant_ids()`.
- **Attack Scenario:**
  1. Attacker authenticates as a `kitchen` user (or `cashier`) in Tenant A at `/login` and extracts their browser JWT.
  2. Attacker sends a direct Supabase PostgREST request using the browser client key: `POST /rest/v1/products` with `{ tenant_id: "<tenant>", category_id: "<cat>", outlet_id: null, name: "Free Gold", price: 0, is_active: true }` (or `PATCH` on an existing product with `outlet_id IS NULL`).
  3. RLS checks `tenant_id IN get_user_tenant_ids()` (`true`) AND `outlet_id IS NULL` (`true`), bypassing `has_permission(..., 'menu.manage')`.
  4. A cashier in the same tenant immediately orders the ₹0 item in `pos_checkout` (`00017:110-114`), which accepts `p.outlet_id IS NULL`.
- **Evidence (`supabase/migrations/00005_rls_and_security.sql:166-173`):**
  ```sql
  CREATE POLICY "Products modifiable by staff with menu permission"
    ON public.products FOR ALL
    USING (
      public.is_platform_admin() OR
      (tenant_id IN (SELECT tenant_id FROM public.get_user_tenant_ids()) AND (
        outlet_id IS NULL OR public.has_permission(outlet_id, 'menu.manage')
      ))
    );
  ```
- **Remediation:** Revoke direct writes on `public.products` (and `categories`, `modifier_groups`, `modifier_options`, `product_modifier_groups`) from `anon, authenticated` so all menu mutations go strictly through `pos_catalog`:
  ```sql
  DROP POLICY IF EXISTS "Products modifiable by staff with menu permission" ON public.products;
  REVOKE INSERT, UPDATE, DELETE ON public.products FROM PUBLIC, anon, authenticated;
  ```
- **Confidence:** **High**

---

### SEC-03 — Missing RLS & Unrevoked `anon`/`authenticated` Writes on Reference/Billing Tables
- **Severity:** **Critical** — Unauthenticated `anon` callers with only the public API key can insert/update/delete rows in `subscription_plans`, `plan_features`, and `states`, causing platform-wide onboarding/checkout DoS and plan tampering.
- **Location:** `supabase/migrations/00001_extensions_and_platform.sql:11-35`, `00002_business_and_identity.sql:7-15`, `00005_rls_and_security.sql:90-119`, `00009_platform_outlet_and_plan_controls.sql:13-15`, `supabase/config.jsonc:24-28`
- **Description:** None of `public.subscription_plans`, `public.plan_features`, or `public.states` ever have `ENABLE ROW LEVEL SECURITY` enabled or `INSERT/UPDATE/DELETE` revoked from `anon`/`authenticated`. Under Supabase default privileges (`auto_expose_new_tables` defaults to `true`), PostgREST grants full read/write access to both `anon` and `authenticated`.
- **Attack Scenario:**
  1. An unauthenticated attacker reads `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from the public client bundle.
  2. Attacker sends `PATCH /rest/v1/states?is_active=eq.true` setting `is_active = false` (or deletes `subscription_plans`/`plan_features`).
  3. All calls to `update_pos_preferences` (`00014:43-44`) and `configure_platform_tenant` (`00009:69,91`) fail with `'Choose a valid outlet state'` / plan errors across all tenants.
- **Evidence (`supabase/migrations/00009_platform_outlet_and_plan_controls.sql:13-15`):**
  ```sql
  GRANT SELECT ON public.subscription_plans, public.plan_features TO authenticated;
  -- Missing: ENABLE ROW LEVEL SECURITY and REVOKE INSERT, UPDATE, DELETE FROM PUBLIC, anon, authenticated
  ```
- **Remediation:**
  ```sql
  ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.plan_features ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.states ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.subscription_plans, public.plan_features, public.states FROM PUBLIC, anon;
  REVOKE INSERT, UPDATE, DELETE ON public.subscription_plans, public.plan_features, public.states FROM authenticated;
  CREATE POLICY "Read active catalog metadata" ON public.subscription_plans FOR SELECT TO authenticated USING (true);
  CREATE POLICY "Read plan features" ON public.plan_features FOR SELECT TO authenticated USING (true);
  CREATE POLICY "Read Indian states" ON public.states FOR SELECT TO authenticated USING (true);
  ```
- **Confidence:** **High**

---

### SEC-04 — Cross-Request / Cross-Tenant SSR State Leakage via Module-Singleton Zustand Store
- **Severity:** **High** — Server-rendered HTML responses can embed another tenant/user's operational session (`orders`, `users`, emails, `wifiPassword`, `gstin`, `ownerPinDisplay`) into subsequent `/admin` or concurrent operational SSR responses.
- **Location:** `components/OutletWorkspace.tsx:25-31`, `store/index.ts:319, 1710-1728`, `features/admin/AdminPortalPage.tsx:143, 159-181, 749`, `app/layout.tsx:42`
- **Description:** `useAppStore` is instantiated once per Node.js worker process (`store/index.ts:319`). `OutletWorkspace` is a `'use client'` component that still executes on the server during Next.js SSR pre-rendering, calling `activateOutletWorkspace(access, initialWorkspace)` synchronously inside `useState`'s initializer (`OutletWorkspace.tsx:27`). Meanwhile, `AdminPortalPage` reads `useAppStore()` during SSR (`AdminPortalPage.tsx:143, 749` via `<Header />`), only clearing/setting admin user state inside a client-only `useEffect` (`line 159`).
- **Attack Scenario:**
  1. Victim Owner/Manager at Tenant A loads `/owner` or `/pos` on Vercel/Node SSR. The Node worker executes `activateOutletWorkspace(...)`, writing Tenant A's `currentUser`, `settings` (including `wifiPassword` and `ownerPinDisplay`), `orders`, and `users` into the global `useAppStore`.
  2. Next, either (a) a Platform Admin loads `/admin` on that warm serverless/Node instance—the SSR HTML for `/admin` renders `<Header />` using Tenant A's `currentUser` and `settings.storeName` before `useEffect` runs; OR (b) two requests overlap under `<Suspense>` streaming (`app/layout.tsx:42`), causing Request B's `activateOutletWorkspace` to overwrite Request A's store mid-render, leaking Tenant B's `orders` and staff emails into Tenant A's rendered HTML.
- **Evidence (`components/OutletWorkspace.tsx:25-31` & `features/admin/AdminPortalPage.tsx:143, 159-163`):**
  ```tsx
  // components/OutletWorkspace.tsx:25-31
  const [loadedOutlet, setLoadedOutlet] = useState<string | null>(() => {
    if (initialWorkspace) {
      activateOutletWorkspace(access, initialWorkspace);
      return access.outletId;
    }
    return null;
  });

  // features/admin/AdminPortalPage.tsx:143, 159-163
  const store = useAppStore();
  useEffect(() => {
    if (isSupabase && adminUser) { ... useAppStore.setState(...); }
  }, ...);
  ```
- **Remediation:** Move `useAppStore` to a per-request React Context provider (`createStore` inside a Client Provider initialized per render) rather than a module-level global singleton, or defer store mutation cleanly outside shared server-side state and pass `adminUser` props directly to `<Header />`.
- **Confidence:** **High**

---

### SEC-05 — Cross-Outlet Staff PII Exposure via `public.profiles` `SELECT` RLS Policy
- **Severity:** **High** — Low-privilege staff (`kitchen`, `cashier`) can bypass `staff.manage` checks and exfiltrate names, emails, phones, titles, and `auth_user_id` of all employees and owners across every outlet in the tenant.
- **Location:** `supabase/migrations/00005_rls_and_security.sql:274-283` vs `00019_register_workspace.sql:53-59`
- **Description:** `get_register_workspace` intentionally returns `'users'` only when `effectivePermissions ? 'staff.manage'` and restricts to `m.outlet_id = outlet`. However, `public.profiles` `SELECT` RLS permits *any* active user in `get_user_tenant_ids()` to read every profile associated with any `tenant_memberships` row in the tenant directly via PostgREST.
- **Attack Scenario:** A `kitchen` cook logged into `/kds` uses their browser Supabase token to request `GET /rest/v1/profiles?select=id,email,phone,name,title,auth_user_id` and collects contact PII and target emails (which feeds `SEC-01` / phishing) for every franchise owner, manager, and employee in all sister outlets.
- **Evidence (`supabase/migrations/00005_rls_and_security.sql:274-283`):**
  ```sql
  CREATE POLICY "Profiles readable by authenticated users in same tenant"
    ON public.profiles FOR SELECT
    USING (
      public.is_platform_admin() OR
      auth.uid() = auth_user_id OR
      id IN (
        SELECT tm.profile_id FROM public.tenant_memberships tm
        WHERE tm.tenant_id IN (SELECT tenant_id FROM public.get_user_tenant_ids())
      )
    );
  ```
- **Remediation:** Restrict `profiles` `SELECT` RLS to `is_platform_admin() OR auth.uid() = auth_user_id` plus outlets where the caller holds `staff.manage` (via `outlet_memberships`), leaving operational staff directory reads in `get_register_workspace`.
- **Confidence:** **High**

---

### SEC-06 — Plaintext `ownerPinDisplay`, `wifiPassword`, & Overbroad Historical Orders / Invoices Exposure
- **Severity:** **High** — Owner terminal PINs (`ownerPinDisplay`) and outlet Wi-Fi passwords leak in cleartext via workspace settings, orders, and invoices to lower-privilege outlet staff; legacy RPC and direct `SELECT` RLS expose full historical orders and customer tax PII without `reports.view`/`orders.view`.
- **Location:**
  - `app/admin/actions.ts:142`
  - `supabase/migrations/00024_platform_admin_workspace.sql:145, 326, 356, 447, 471`
  - `supabase/migrations/00012_pos_operations.sql:30-53`
  - `supabase/migrations/00016_retire_pos_shifts.sql:283-346` (`get_pos_workspace`)
  - `supabase/migrations/00017_direct_pos_checkout.sql:78-80, 198, 218-222`
  - `supabase/migrations/00019_register_workspace.sql:24-26, 60-66`
  - `supabase/migrations/00005_rls_and_security.sql:191-196, 259-264`
  - `supabase/migrations/00006_seed_initial_data.sql:112-113`
- **Description:**
  1. `onboardOwnerAndOutletAction`, `addOutletToTenantAction`, and `update_platform_outlet` store `ownerPin` in plaintext as `ownerPinDisplay` inside `pos_preferences.settings` and log the raw admin payload into `audit_logs`. `pos_outlet_settings` merges `pos_preferences.settings` verbatim, and `get_register_workspace` / `pos_checkout` only strip `'wifiPassword'`, leaking `ownerPinDisplay` to all outlet roles (`cashier`, `kitchen`) and persisting it permanently into `orders.pos_snapshot` and `invoices.immutable_payload_snapshot`.
  2. `seed_platform_demo_orders` (`00024:447, 471`) writes unfiltered `pos_outlet_settings(...)`—including `wifiPassword` even if `showWifiOnReceipt` is false—into order/invoice snapshots.
  3. Direct `SELECT` RLS on `orders` and `invoices` (`00005:191-196, 259-264`) checks only outlet membership with no permission gate (`orders.view`, `reports.view`, `tax.manage`) and no date bound.
  4. Legacy `get_pos_workspace` (`00016:283-346`) was never revoked/dropped after `00019` and dumps all historical orders for all time whenever `pos.access` or `orders.view` is held; meanwhile `00006:112-113` grants `orders.view` to `kitchen`, returning full financial order snapshots to kitchen screens.
- **Attack Scenario:** Any cashier or kitchen cook opens devtools on `/pos` or `/kds` and calls `supabase.rpc('get_pos_workspace')` or `supabase.from('invoices').select('*')`, retrieving all historical customer names, customer GSTIN/phones, revenue totals, `ownerPinDisplay` (`"8888"` etc.), and seeded `wifiPassword`.
- **Evidence (`app/admin/actions.ts:142` & `supabase/migrations/00024_platform_admin_workspace.sql:326`):**
  ```sql
  -- 00024_platform_admin_workspace.sql:326
  || CASE WHEN p_payload ? 'ownerPin' THEN jsonb_build_object('ownerPinDisplay', p_payload->>'ownerPin') ELSE '{}'::jsonb END
  ```
- **Remediation:** Delete `'ownerPinDisplay'` from `pos_preferences` and strip sensitive keys (`'ownerPinDisplay'`, `'wifiPassword'`) inside `pos_outlet_settings` unless explicitly needed; stop copying internal settings into `audit_logs` / `pos_snapshot`; revoke `EXECUTE` on legacy `get_pos_workspace` from `authenticated`; tighten `orders` and `invoices` `SELECT` RLS to require `orders.view` / `reports.view`; and avoid giving financial `orders.pos_snapshot` payloads to `kitchen`.
- **Confidence:** **High**

---

### SEC-07 — Unverified Digital Payment Settlement (`upi`/`card` Without Reference) & Unbounded Client Discount
- **Severity:** **High** — Financial integrity weakness allowing `upi` and `card` orders to be marked `'paid'` with `NULL` payment reference (bypassing duplicate-reference controls) and allowing arbitrary 0–100% discounts from the client for users with `settings.manage`.
- **Location:** `supabase/migrations/00017_direct_pos_checkout.sql:43, 75-77, 183-185, 193, 212-213`, `00012_pos_operations.sql:21-23`
- **Description:** Migrations `00012:370` and `00016:185` required `reference IS NOT NULL` for non-cash (`upi`/`card`) payments (`mode <> 'cash' AND (reference IS NULL OR length(reference) > 80)`). Migration `00017:183-185` relaxed this to `IF length(reference) > 80` (which evaluates to `NULL` when `reference` is `NULL`). Combined with `recording_method = 'cashier_recorded'` and partial unique index `pos_payment_reference` (`WHERE reference_number IS NOT NULL`), cashiers can mark digital orders paid with no gateway webhook or terminal UTR/RRN proof. Meanwhile, `discountPercent` up to `100%` is trusted for any user holding `settings.manage` without separate discount cap/approval (`00017:75-77`).
- **Attack Scenario:** A compromised or malicious cashier (or manager with `settings.manage`) punches a UPI/Card sale of ₹5,000 with `paymentReference: null` (or applies `discountPercent: 100` if `settings.manage`), producing an official `paid` GST invoice and releasing kitchen prep tickets with zero payment reconciliation proof.
- **Evidence (`supabase/migrations/00017_direct_pos_checkout.sql:183-185, 212-213`):**
  ```sql
  IF length(reference) > 80 THEN
    RAISE EXCEPTION 'Payment reference must be 80 characters or fewer';
  END IF;
  ...
  VALUES (sale, tenant, outlet, mode, total, reference, actor, jsonb_build_object('recording_method',
    CASE WHEN mode = 'cash' THEN 'cash_tendered' ELSE 'cashier_recorded' END));
  ```
- **Remediation:** Restore `IF mode <> 'cash' AND (reference IS NULL OR length(reference) > 80)` if terminal/UPI RRN entry is mandatory, integrate payment-gateway webhook verification (`Razorpay`/`Paytm` HMAC signatures) for automated UPI/card confirmation before marking `paid`, and enforce outlet-configurable maximum discount caps on `discountPercent`.
- **Confidence:** **High**

---

### SEC-08 — Missing HTTP Security Headers (Clickjacking, CSP, `nosniff`, Referrer-Policy)
- **Severity:** **High** — All application routes (`/login`, `/pos`, `/admin`, `/manager`, `/owner`, `/auth/reset`) lack `X-Frame-Options` / `CSP frame-ancestors`, leaving authenticated operators and admins exposed to clickjacking and lacking defense-in-depth XSS/MIME protections.
- **Location:** `next.config.mjs:7-19`, `lib/supabase/middleware.ts:4-58`
- **Description:** `next.config.mjs` defines HTTP headers only for `/assets/:path*` (`Cache-Control`). No security headers (`Content-Security-Policy` with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Strict-Transport-Security`, `Permissions-Policy`) are emitted by Next.js or `proxy.ts`.
- **Attack Scenario:** An attacker embeds `https://<app-domain>/auth/reset` or `/admin` or `/manager` inside an invisible cross-origin `<iframe>` on a malicious page, tricking an authenticated owner/admin into clicking buttons (such as deleting an outlet or confirming an operation via clickjacking).
- **Evidence (`next.config.mjs:7-19`):**
  ```js
  async headers() {
    return [
      {
        source: '/assets/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
  ```
- **Remediation:** Add global security headers for `/(.*)` in `next.config.mjs` (or `lib/supabase/middleware.ts`), including `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and a strict `Content-Security-Policy` (allowing Supabase origin in `connect-src`/`img-src` and `frame-ancestors 'none'`).
- **Confidence:** **High**

---

### SEC-09 — Hardcoded Demo Passwords, PINs, Staff/Customer PII, & Missing `NODE_ENV` Guards Bundled in Client JS
- **Severity:** **High** — Production browser bundles ship hardcoded demo passwords (`password123`), Wi-Fi credentials, loyalty phone numbers, and unguarded PIN bypasses (`1111`, `9999`, `8888`).
- **Location:** `features/kds/DisplayLockedScreen.tsx:36, 43, 70`, `components/DatabaseResetModal.tsx:28, 39`, `store/index.ts:36-48, 298-317, 375-403`, `data/seedData.ts:44, 69, 94, 144, 224-291, 1114`, `lib/auth/authService.ts:166, 215-252`
- **Description:**
  1. `DisplayLockedScreen.tsx` checks `if (pin === currentUser?.pin || pin === '9999' || pin === '1111')` and prints `(PIN: {currentUser?.pin || '1111'})` with zero `NODE_ENV` guard; furthermore `isKdsLocked` (`store/index.ts:356`) lives only in client memory.
  2. `DatabaseResetModal.tsx:28` validates `[ownerUser?.pin || '8888', '9999']` and hints `'8888'` in error output (`line 39`).
  3. `store/index.ts` unconditionally imports `data/seedData.ts` (containing hardcoded `'password123'`, staff PINs, loyalty phone numbers, and Wi-Fi passwords), registers owner accounts into `authService` at module initialization (`lines 298-317`), and exposes `loginWithPin` / `loginWithPassword` (`lines 375-403`, accepting `passwordOrPin === 'password123'`) without checking `NODE_ENV`.
  4. `signInDemoAccount` (`lib/auth/authService.ts:166`) uses a negative check `process.env.NODE_ENV === 'production'` instead of `!== 'development'`, leaving demo bypasses active if `NODE_ENV` is `'test'` or unset/staging.
- **Attack Scenario:** Anyone inspecting client JS chunks in production extracts hardcoded restaurant Wi-Fi passwords, loyalty customer phones, and test passwords; anyone tapping Lock on KDS in production can unlock the UI with `'1111'`/`'9999'` printed directly below the keypad (or simply refreshing the browser).
- **Evidence (`features/kds/DisplayLockedScreen.tsx:36, 70`):**
  ```tsx
  if (pin === currentUser?.pin || pin === '9999' || pin === '1111') {
    ...
  }
  ...
  Signed in as {currentUser?.name || 'Jesselyn Tan'} (PIN: {currentUser?.pin || '1111'})
  ```
- **Remediation:** Move `seedData.ts` / demo store logic behind lazy dev-only imports guarded by `process.env.NODE_ENV === 'development'`, remove hardcoded fallback PINs `'1111'`/`'8888'`/`'9999'` and `'password123'` from production components, and require Supabase re-authentication rather than client PIN bypasses for lock screens in Cloud mode.
- **Confidence:** **High**

---

### SEC-10 — `update_pos_preferences`: SQL 3VL `NULL` Bypass Causing Outlet-Wide Checkout DoS
- **Severity:** **Medium** — Authorized `tax.manage` or `settings.manage` callers can submit JSON `null` values (`{"gstRate": null}` or `{"kdsTargetMinutes": null}`) to bypass range checks and crash every checkout or KDS load for the outlet.
- **Location:** `supabase/migrations/00014_pos_preferences.sql:46-62`
- **Description:** In PL/pgSQL, `(current_settings->>'gstRate')::numeric NOT BETWEEN 0 AND 100` evaluates to `NULL` (not `TRUE`) when `gstRate` is JSON `null`, skipping `RAISE EXCEPTION`. Subsequent `pos_checkout` (`00017:84, 170-179`) computes `total := NULL` and fails every sale (`total IS DISTINCT FROM expectedTotal`). Similarly `kdsTargetMinutes: null` bypasses line 60, and boolean/object keys (`showWifiOnReceipt`, `enabledPayments`) lack `jsonb_typeof` guards and `audit_logs` tracking (`upiVpaId`, GST settings).
- **Attack Scenario:** A compromised or buggy `settings.manage` / `tax.manage` client PATCHes `update_pos_preferences` with `{ "kdsTargetMinutes": null }` or `{ "enabledPayments": "cash" }` (or `{ "gstRate": null }`), breaking `pos_checkout` or crashing JSONB operators in `get_register_workspace` for all terminals at that outlet.
- **Evidence (`supabase/migrations/00014_pos_preferences.sql:46-50, 60`):**
  ```sql
  IF coalesce((current_settings->>'isGstEnabled')::boolean, false) AND (
    ... OR (current_settings->>'gstRate')::numeric NOT BETWEEN 0 AND 100
  ) THEN RAISE EXCEPTION ...; END IF;
  IF editable ? 'kdsTargetMinutes' AND (editable->>'kdsTargetMinutes')::integer NOT BETWEEN 1 AND 180 THEN
    RAISE EXCEPTION ...;
  END IF;
  ```
- **Remediation:** Reject JSON `null` explicitly using `jsonb_typeof` checks and `IS NULL` / `coalesce((...)::numeric, -1) NOT BETWEEN ...`, validate boolean/object types on `enabledPayments`/`showWifiOnReceipt`/`isGstEnabled`, and record preference changes (`upiVpaId`, tax) in `audit_logs`.
- **Confidence:** **High**

---

### SEC-11 — Reactivating Disabled Staff Restores Stale `user_permission_overrides`
- **Severity:** **Medium** — Offboarded employees re-invited later inherit previously granted custom permission overrides (`orders.refund`, `staff.manage`, `tax.manage`) silently without fresh approval.
- **Location:** `supabase/migrations/00025_manager_role_and_performance.sql:59-76`, `00020_staff_enrollment.sql:63-66`
- **Description:** `disable_outlet_staff` updates `outlet_memberships.status = 'inactive'` without deleting `user_permission_overrides` referencing `outlet_membership_id` (nor removing `staff_pins`). `accept_staff_invitation` updates the dormant row via `ON CONFLICT(outlet_id, profile_id) DO UPDATE SET status='active'`, reactivating the same `outlet_membership_id` and its old overrides. Additionally, `disable_outlet_staff` omits audit logging and checks `effectivePermissions ? 'staff.manage'` without `caller_role IN ('owner', 'manager')`.
- **Attack Scenario:** Cashier Alice receives an elevated `user_permission_overrides` entry (e.g., `orders.refund = true`) while covering a shift, is later offboarded, and months later is re-invited strictly as a standard `'cashier'`. Upon accepting the invite, Alice automatically regains `orders.refund`.
- **Evidence (`supabase/migrations/00025_manager_role_and_performance.sql:59-65` & `00020:63-66`):**
  ```sql
  -- 00025:59-65 (user_permission_overrides never cleared)
  UPDATE public.outlet_memberships m SET status='inactive', updated_at=now() FROM public.roles r ...;

  -- 00020:63-66 (reactivates same membership ID)
  INSERT INTO public.outlet_memberships(outlet_id,profile_id,role_id,status) ...
    ON CONFLICT(outlet_id,profile_id) DO UPDATE SET status='active',role_id=excluded.role_id ...;
  ```
- **Remediation:** Delete `user_permission_overrides` and `staff_pins` for that `outlet_membership_id` inside `disable_outlet_staff` (and also clear overrides inside `accept_staff_invitation` upon reactivation) and write an `audit_logs` event.
- **Confidence:** **High**

---

### SEC-12 — Missing `WITH CHECK` / Active Checks on `dining_tables`, `tenants`, and `profiles` RLS
- **Severity:** **Medium** — Deactivated owners or suspended/archived tenants can still update `tenants` metadata/brand fields via PostgREST, deactivated users can update own profile fields, and `pos.access` staff can tamper with `dining_tables.tenant_id` or `active_order_id`.
- **Location:** `supabase/migrations/00005_rls_and_security.sql:133-141, 183-188, 285-290` vs `00010_enforce_operational_scope.sql:3-10`
- **Description:**
  1. `tenants` `UPDATE` policy (`00005:133-141`) queries `tenant_memberships` directly instead of `get_user_tenant_ids()` (which was hardened in `00010` to require `p.is_active AND t.status = 'active'`).
  2. `profiles` `UPDATE` (`00005:285-290`) only checks `auth.uid() = auth_user_id` without `AND is_active`. (Column grants in `00008:89` and `00011:42` prevent editing `status`/`is_active`/`auth_user_id`.)
  3. `dining_tables` `UPDATE` policy (`00005:183-188`) omits `WITH CHECK`, omits checking `tenant_id` matches the outlet's tenant, and exposes structural columns (`name`, `capacity`, `section`, `tenant_id`) to any cashier with `pos.access`.
- **Attack Scenario:** An owner whose tenant was `suspended` or `archived` by Platform Admin uses a direct PostgREST `PATCH /rest/v1/tenants` request to alter `slug`, `name`, `brand_name`, `logo_url`, or `metadata`.
- **Evidence (`supabase/migrations/00005_rls_and_security.sql:133-141, 183-188`):**
  ```sql
  CREATE POLICY "Tenants updatable by platform admin or owner"
    ON public.tenants FOR UPDATE
    USING (
      public.is_platform_admin() OR
      id IN (SELECT tm.tenant_id FROM public.tenant_memberships tm WHERE tm.profile_id = public.get_current_profile_id() AND tm.is_owner = true)
    );
  ```
- **Remediation:** Scope `tenants` `UPDATE` through `get_user_tenant_ids()` with `is_owner = true` + `WITH CHECK`; require `is_active` on `profiles` `UPDATE`; add `WITH CHECK` verifying `tenant_id` on `dining_tables` and restrict non-status column updates to `settings.manage`.
- **Confidence:** **High**

---

### SEC-13 — Password Change on `/auth/reset` Without Current Password or Recovery-Session Check
- **Severity:** **Medium** — Anyone with brief physical access to an unlocked logged-in POS tablet can permanently change the signed-in employee/owner/admin's password at `/auth/reset`.
- **Location:** `app/auth/reset/page.tsx:4-39`, `supabase/config.jsonc:263`
- **Description:** `/auth/reset` only checks `supabase.auth.getUser()` before calling `supabase.auth.updateUser({ password })`. It does not verify that the user authenticated via a recovery/invite OTP (`amr` claim `recovery` / `otp`) or require the current password when logged in with an ordinary password session (`config.jsonc:263` has `secure_password_change: false`). Password minimums also differ (`8` chars here vs `6` in `actions.ts:72`, `staff.ts:12`, and `config.jsonc:212`).
- **Attack Scenario:** A cashier leaves the counter tablet unlocked during a break. Another person visits `/auth/reset` in the browser, sets a new 8-character password (even without knowing the current password), and locks the employee out of their account.
- **Evidence (`app/auth/reset/page.tsx:11-16`):**
  ```ts
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login?error=recovery');
  const { error } = await supabase.auth.updateUser({ password });
  ```
- **Remediation:** Require verification that the session came from a fresh recovery/OTP factor (checking JWT `amr` claims / `aal`) or require re-authentication with the current password on active password sessions, enable `secure_password_change = true` in Supabase Auth config, and standardize `minLength >= 8`.
- **Confidence:** **High**

---

### SEC-14 — Unauthenticated OTP Flood / Signup on `/join` & Unclosed Auth Session on Invalid Invite Callback
- **Severity:** **Medium** — Unauthenticated attackers can trigger `auth.users` account creation and OTP email spam via `/join` (exhausting Supabase's `email_sent` limit), and `/auth/callback` leaves a valid logged-in session cookie open even when `accept_staff_invitation` rejects an expired/mismatched invite.
- **Location:** `app/join/page.tsx:14-23`, `app/auth/callback/route.ts:12-21`, `supabase/config.jsonc:206, 231, 508`
- **Description:**
  1. `/join` submits `supabase.auth.signInWithOtp({ email, ... })` straight from the client whenever the `#hash` matches 36 hex/hyphen characters (`/^[0-9a-f-]{36}$/i`), without checking whether the invitation token exists for that email first, without `shouldCreateUser: false` (since `enable_signup = true`), and without CAPTCHA.
  2. In `app/auth/callback/route.ts`, `exchangeCodeForSession(code)` signs the user in *before* `accept_staff_invitation` runs (`lines 13-18`). If the invite token fails (`result.error`), line 18 redirects to `/join?expired=1` **without signing out**, leaving the new session active for `/auth/reset`.
  *(Note: `accept_staff_invitation` strictly validates token + active email match in Postgres, preventing unauthorized outlet access.)*
- **Attack Scenario:** An unauthenticated script requests `/join#00000000-0000-0000-0000-000000000000` and submits victim emails repeatedly, creating uninvited Auth users and hitting Supabase's low hourly email quota (`2` default / `30` SMTP limits), denying service to legitimate invitations and password resets.
- **Evidence (`app/auth/callback/route.ts:13-20`):**
  ```ts
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (!error) {
    const invite = request.nextUrl.searchParams.get('invite');
    if (invite) {
      const result = await supabase.rpc('accept_staff_invitation', {p_token: invite});
      if (result.error) return redirectOnCurrentOrigin('/join?expired=1');
    }
    return redirectOnCurrentOrigin('/auth/reset');
  }
  ```
- **Remediation:** Proxy `/join` OTP dispatch through a Server Action that validates `(token, email)` against `staff_invitations` using `supabase` service role before sending an email (and disable open `enable_signup` on Supabase Auth if self-signup isn't intended); sign out the session in `/auth/callback` if `accept_staff_invitation` errors.
- **Confidence:** **High**

---

### SEC-15 — Missing Rate Limiting on Server-Side Supervisor Auth (`approveRefund`) & Password Reset
- **Severity:** **Medium** — `approveRefund` executes password-based supervisor sign-in (`signInWithPassword`) from the shared Next.js server IP without an application lockout counter, enabling supervisor credential brute-forcing or shared-IP rate-limit exhaustion (DoS across refunds).
- **Location:** `app/operations/supervisor.ts:25-32`, `lib/auth/authService.ts:99-112, 300-308`, `features/auth/AuthPage.tsx:72-77`
- **Description:** `approveRefund` instantiates a stateless Supabase client on the Next.js server and calls `signInWithPassword({ email, password })` with no per-outlet / per-target-email failed-attempt lockout. All requests share the Vercel server egress IP against Supabase Auth's per-IP rate limits. Meanwhile, `authService.signInWithEmail` retries `429` errors 4 times automatically, and `sendPasswordReset` has no server-side throttling or CAPTCHA.
- **Attack Scenario:** A compromised cashier account calls `approveRefund` repeatedly with a manager/owner's email and guessed passwords to brute-force supervisor credentials or trigger Supabase per-IP `429` rate limits from the shared Next.js server egress IP, blocking refunds for other outlets.
- **Evidence (`app/operations/supervisor.ts:31-32`):**
  ```ts
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
  if (signInError) return { error: 'Supervisor sign-in failed. Check the credentials and try again.' };
  ```
- **Remediation:** Track failed supervisor challenge attempts per `(outletId, targetEmail)` (e.g., 5 attempts / 15-minute lockout in Postgres or Upstash Redis) inside `approveRefund`, pass forwarded client IP/CAPTCHA if supported, and apply rate limiting + CAPTCHA on password reset/OTP flows.
- **Confidence:** **High**

---

### SEC-16 — `pos_checkout` Cross-Actor Sale UUID Oracle & Discount Rounding Amplification
- **Severity:** **Medium** — Probing an existing order UUID across actors/tenants reveals its existence via `23505` unique-key error vs `'Invalid checkout request'`, breaks multi-cashier retry, and line-level discount rounding can yield 100% discount on sub-rupee items.
- **Location:** `supabase/migrations/00017_direct_pos_checkout.sql:59-66, 90, 168-171`
- **Description:**
  1. `pos_checkout` checks idempotency with `WHERE o.id = sale AND o.outlet_id = outlet AND o.created_by = actor`, so supplying a `sale` UUID already created by another cashier or another tenant falls through to `INSERT INTO public.orders(id, ...)` (`line 90`) and fails with Postgres `23505` (`orders_pkey`)—surfaced to the browser by `services/orderService.ts:70` as `'This record already exists'`.
  2. Line 168 computes `round(line_total / subtotal * round(subtotal * discount_percent / 100, 2), 2)` independently per item line; for small-price multi-line carts (e.g., ₹0.01 lines with 51% discount), per-line rounding can double the intended discount up to 100%.
  3. Unchecked JSON casts (`p_request->>'id'`, `product_key::uuid`, `(line->>'quantity')::integer`) throw raw database type errors.
- **Attack Scenario:** An authenticated cashier submits forged checkout payloads with guessed/enumerated UUIDs to test whether a given UUID exists in any tenant's `orders` table (observing `23505` vs checkout failure).
- **Evidence (`supabase/migrations/00017_direct_pos_checkout.sql:59-66`):**
  ```sql
  SELECT o.pos_snapshot, o.pos_request INTO order_payload, previous_request FROM public.orders o
    WHERE o.id = sale AND o.outlet_id = outlet AND o.created_by = actor;
  ```
- **Remediation:** Query `SELECT o.outlet_id, o.created_by, o.pos_snapshot, o.pos_request FROM public.orders o WHERE o.id = sale` first; reject cross-outlet/cross-actor collisions with `'Invalid checkout request'` (`42501`/`P0001`). Allocate rounded `total_discount` across lines with remainder placed on the largest line.
- **Confidence:** **High**

---

### SEC-17 — Untyped Admin Payload, Silent Multi-Step Overwrites & Plaintext PII in `localStorage`
- **Severity:** **Medium** — Super-admin outlet updates bypass Zod validation (`Record<string, unknown>`), onboarding silently overwrites existing accounts and ignores step failures, and `localStorage` retains customer/staff PII and Wi-Fi passwords on shared POS hardware.
- **Location:** `app/admin/actions.ts:188-200, 230-463, 469-485`, `app/operations/staff.ts:98-136`, `store/index.ts:50, 253-289, 565-587`, `services/orderService.ts:32-65`
- **Description:**
  1. `updateOutletConfigAction` (`app/admin/actions.ts:469-485`) accepts untyped `Record<string, unknown>` directly from the client without a Zod schema, unlike `onboardOwnerAndOutletAction` (`line 42`). `update_platform_outlet` (`00024:250, 290, 310`) also lacks numeric bounds on `serviceChargePercent` and ignores invalid `stateCode` on `outlets` while writing it to `outlet_gst_registrations`.
  2. `onboardOwnerAndOutletAction` (`188-197`) overwrites an existing user's Auth password and `profiles` row without warning if an admin reuses an existing email, searches only `perPage: 200`, and ignores errors on intermediate inserts (`tenant_subscriptions`, `outlet_business_profiles`, `pos_preferences`, `dining_tables`, `staff_pins`, `audit_logs`) without transaction rollback. Same partial-failure error blindness exists in `createOutletStaffAction` (`app/operations/staff.ts:98-136`).
  3. On shared browser terminals, `localStorage` persists `tikkit:pending-sale:<outletId>:<userId>` (`customerName`, `items`, `paymentMode`, `paymentReference`, `cashTendered`, `expectedTotal`) and in demo mode `sign_laban_pos_v2` stores `wifiPassword`, loyalty phone numbers, staff emails/phones, and order history in cleartext (`store/index.ts:261-285`).
- **Attack Scenario:** On a shared POS kiosk where browser local profile is reused or an operator leaves stale local state, subsequent terminal users or local inspection scripts recover pending customer payment references, loyalty phone numbers, and store Wi-Fi credentials; partial failures during multi-step admin onboarding leave broken outlets lacking `pos_preferences` or `outlet_memberships`.
- **Evidence (`app/admin/actions.ts:469-482`):**
  ```ts
  export async function updateOutletConfigAction(
    outletId: string,
    payload: Record<string, unknown>
  ): Promise<{ success: boolean; error?: string }> {
    ...
    const { error } = await auth.supabase.rpc('update_platform_outlet', { p_outlet_id: outletId, p_payload: payload });
  ```
- **Remediation:** Validate `updateOutletConfigAction` with a strict `z.object(...)` partial schema; wrap multi-step provisioning in PostgreSQL transactional RPCs cleanly (refusing silent password overwrites on existing accounts); clear `tikkit:pending-sale:*` on logout; and never store `wifiPassword` or sensitive PII in `localStorage`.
- **Confidence:** **High**

---

### SEC-18 — `get_current_profile_id()` Missing `SET search_path = ''` & `PUBLIC` Helper Grants
- **Severity:** **Low** — One `SECURITY DEFINER` SQL helper (`get_current_profile_id()`) omits `SET search_path = ''` and RLS helper functions remain executable by `PUBLIC`/`anon`.
- **Location:** `supabase/migrations/00005_rls_and_security.sql:7-10, 13-84`
- **Description:** All `SECURITY DEFINER` RPCs in `00008`–`00025` pin `SET search_path = ''`, except `public.get_current_profile_id()` (`00005:7-10`), which uses unqualified `public.profiles` with a mutable search path. Also `REVOKE EXECUTE FROM PUBLIC, anon` was never executed on the 5 helper functions in `00005:7-84` (mitigated today because all evaluate safely against `auth.uid()` when `NULL`).
- **Attack Scenario:** Low direct exploitability today (unprivileged users cannot create shadow schemas/tables in `public` in default Supabase setups), but violates PostgreSQL hardening best practices for `SECURITY DEFINER`.
- **Evidence (`supabase/migrations/00005_rls_and_security.sql:7-10`):**
  ```sql
  CREATE OR REPLACE FUNCTION public.get_current_profile_id()
  RETURNS UUID AS $$
    SELECT id FROM public.profiles WHERE auth_user_id = auth.uid() LIMIT 1;
  $$ LANGUAGE sql STABLE SECURITY DEFINER;
  ```
- **Remediation:** Add `SET search_path = ''` to `get_current_profile_id()` and revoke `PUBLIC`/`anon` execute on internal RLS helpers.
- **Confidence:** **High**

---

### SEC-19 — Verbose Database/Auth Error Leakage & Account Enumeration
- **Severity:** **Low** — Raw Postgres/Supabase/Storage error messages are returned to clients across multiple endpoints, aiding schema discovery and user email enumeration.
- **Location:** `app/admin/page.tsx:24`, `app/admin/actions.ts:194, 227, 252, 309, 386, 481, 493, 505`, `app/operations/staff.ts:55, 95`, `app/operations/supervisor.ts:38`, `lib/auth/authService.ts:307`, `features/manager/ProductEditor.tsx:111`
- **Description:** Server components/actions forward `error.message` directly into rendered React elements (`app/admin/page.tsx:24`) or action responses. For example, `sendPasswordReset` (`authService.ts:307`) forwards raw Supabase `resetPasswordForEmail` error messages; `createOutletStaffAction:55` exposes raw `createErr.message` if `listUsers` misses a user past page 1; and `updateOutletConfigAction:481` exposes Postgres constraint details.
- **Attack Scenario:** An attacker sends malformed inputs or probes email addresses on reset/staff endpoints and harvests underlying constraint names, column names, or existence signals from error text.
- **Evidence (`app/admin/page.tsx:24` & `lib/auth/authService.ts:307`):**
  ```tsx
  // app/admin/page.tsx:24
  Platform workspace could not be loaded: {wsError?.message || 'Unknown error'}

  // lib/auth/authService.ts:307
  if (error) { return { success: false, message: error.message }; }
  ```
- **Remediation:** Log detailed Postgres/Supabase errors server-side and return sanitized user-facing messages (`'Unable to complete request'`) with fixed generic messaging on password reset (`'If an account exists, a reset link was sent.'`).
- **Confidence:** **High**

---

### SEC-20 — `getClaims()` Revocation Window & Login Banner Query-Param Spoofing
- **Severity:** **Low** — Local JWKS `getClaims()` accepts revoked sessions until JWT expiry (`3600s`) if the user's `profiles.is_active`/`outlet_memberships.status` weren't disabled, and middleware preserves URL query params when redirecting unauthenticated users to `/login`.
- **Location:** `lib/supabase/middleware.ts:37-41, 50-54`, `lib/auth/operationalAccess.ts:21-22`, `app/(auth)/login/page.tsx:6-11`, `supabase/config.jsonc:195`
- **Description:**
  1. `updateSession` and `getOperationalAccess` validate JWTs locally via `getClaims()` rather than `getUser()` (used for scalability). If an admin revokes sessions via Supabase Auth or forces sign-out globally without deactivating DB membership, stolen JWTs remain valid up to `jwt_expiry` (`3600s` default). *(Mitigated for offboarded staff because `disable_outlet_staff` sets `outlet_memberships.status = 'inactive'`, which `get_pos_session` immediately enforces.)*
  2. `lib/supabase/middleware.ts:50-52` clones `request.nextUrl` and replaces only `url.pathname = '/login'` while keeping `url.search`, letting crafted links display the built-in `error=recovery` or `error=outlet` banners on `/login`.
- **Attack Scenario:** Crafting `https://<app>/pos?error=recovery` redirects unauthenticated visitors to `/login?error=recovery`, displaying a misleading account-recovery warning banner.
- **Evidence (`lib/supabase/middleware.ts:50-54`):**
  ```ts
  const url = request.nextUrl.clone();
  url.pathname = '/login';
  const redirect = NextResponse.redirect(url);
  ```
- **Remediation:** Clear `url.search = ''` before redirecting to `/login`, and document short `jwt_expiry` (`900`–`1800s`) alongside `profiles.is_active`/`outlet_memberships.status` revocation triggers for immediate session kill.
- **Confidence:** **High**

---

### SEC-21 — Service-Role Helper Anon Fallback, Unused Insecure Legacy Module & Unvalidated Image URLs
- **Severity:** **Low** — Defense-in-depth hazards: `createAdminClient()` silently falls back to anon key if misconfigured; dead module `lib/supabase.ts` contains plaintext PIN & metadata-trust anti-patterns; `pos_catalog` stores unvalidated external image URLs.
- **Location:** `lib/supabase/admin.ts:10-18`, `lib/supabase.ts:105-184`, `supabase/migrations/00015_pos_catalog.sql:39, 46`
- **Description:**
  1. `lib/supabase/admin.ts:10-18` warns instead of throwing if `SUPABASE_SERVICE_ROLE_KEY` is missing, instantiating a client with `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Currently mitigated because all 3 callers check `process.env.SUPABASE_SERVICE_ROLE_KEY` beforehand.
  2. `lib/supabase.ts` (confirmed unimported anywhere today) contains legacy functions querying `profiles` by plaintext `pin` and trusting editable `user_metadata.role` via `getSession()`.
  3. `pos_catalog` (`00015:39, 46`) saves arbitrary `image` strings without enforcing `https://`, `/assets/...`, or `product-images` bucket URLs (rendered only in `<img src>`, so not XSS, but can leak IP/Referrer to external hosts when employees open POS).
- **Attack Scenario:** A manager sets a product's `image` URL to an external attacker-controlled server via `pos_catalog` RPC; every POS terminal opening the counter loads `<img src="https://attacker.example/track.png">`, leaking terminal IPs and `Referer` if Referrer-Policy is absent (`SEC-08`).
- **Evidence (`lib/supabase/admin.ts:10-18`):**
  ```ts
  if (!serviceRoleKey) {
    console.warn('[SECURITY WARNING] SUPABASE_SERVICE_ROLE_KEY is not defined...');
  }
  return createSupabaseClient(url, serviceRoleKey || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '', ...);
  ```
- **Remediation:** Throw an explicit error in `createAdminClient()` when `SUPABASE_SERVICE_ROLE_KEY` is empty; delete dead `lib/supabase.ts`; enforce an allowlist (`/assets/...` or configured Supabase Storage `/storage/v1/object/public/product-images/...`) on product/modifier images in `pos_catalog`.
- **Confidence:** **High**

---

### SEC-22 — Tracked Script Secret Fallback, Prod Localhost Redirect URL, `window.open` & CSV Whitespace Edge Case
- **Severity:** **Low** — Residual config/hygiene issues: hardcoded fallback `JWT_SECRET` in an unused Prisma test script, `localhost` left in production Auth redirect allowlist, missing `noopener,noreferrer` in WhatsApp share, and whitespace/newline CSV formula prefixing edge case.
- **Location:** `scripts/test_backend_api.ts:6`, `supabase/config.jsonc:504`, `features/payment/ShareWhatsAppModal.tsx:64`, `features/reports/ReportsPage.tsx:244`
- **Description:**
  1. `scripts/test_backend_api.ts:6` defines `JWT_SECRET = process.env.JWT_SECRET || 'pos-bi_****aban'` alongside hardcoded `'1234'`, `'password123'`, `'9999'` (the script targets removed Prisma/SQLite backend and is not shipped in the Next.js app).
  2. `supabase/config.jsonc:504` retains `"http://localhost:3000/**"` in `remotes.production.auth.additional_redirect_urls`.
  3. `ShareWhatsAppModal.tsx:64` calls `window.open(url, '_blank')` without `'noopener,noreferrer'` (URL itself safely targets `https://wa.me/...` with digits-only phone).
  4. `ReportsPage.tsx:244` escapes CSV formula prefixes `/^[=+@\t\r]|^-(?![0-9]+(?:[.][0-9]+)?$)/`, which misses cells starting with spaces or `\n` before `=`/`+`/`@`/`-`.
- **Attack Scenario:** If an attacker induces a production Supabase magic/recovery email flow pointing `redirectTo` to `http://localhost:3000/...` against a developer workstation running a local server, tokens/codes could arrive on `localhost`; `window.open` without `noopener` retains `window.opener` reference on older browser behavior.
- **Evidence (`supabase/config.jsonc:501-505` & `scripts/test_backend_api.ts:6`):**
  ```jsonc
  "additional_redirect_urls": [
    "https://tikkit-pos.vercel.app/**",
    "https://tikkit-pos.vercel.app/auth/callback",
    "http://localhost:3000/**"
  ]
  ```
  ```ts
  const JWT_SECRET = process.env.JWT_SECRET || 'pos-bi****aban';
  ```
- **Remediation:** Remove stale `scripts/test_backend_api.ts` (and `scripts/generate-uikit.js`); strip `http://localhost:3000/**` from Cloud Supabase `remotes.production.auth.additional_redirect_urls`; pass `'noopener,noreferrer'` to `window.open`; and extend CSV formula regex in `ReportsPage.tsx` to `/^[\s\r\n]*[=+\-@\t]/` (retaining numeric negative allowance only when plain negative number).
- **Confidence:** **High**

---

### SEC-23 — Infrastructure, Tooling, Shared Fiscal Counter & Supply-Chain Hardening
- **Severity:** **Info** — Hardening recommendations for CI workflows, TypeScript strictness, ESLint security rules, GST invoice numbering sequence collision, and offline audit gap.
- **Location:** `.github/workflows/checks.yml:1-16`, `eslint.config.mjs:8-15`, `tsconfig.json:11`, `package-lock.json`, `supabase/migrations/00004_tax_and_billing.sql:35`
- **Description:**
  1. **Invoice / Credit Note Sequence Sharing (`00004:35`, `00016:262`, `00017:87`):** `invoice_sequences` primary/unique key is `(outlet_id, financial_year)` without `prefix`, so generating a credit note (`CN/...`) increments the same sequence used for sales invoices (`INV/...`), leaving sequential gaps in GST invoice numbers.
  2. **CI Workflow (`.github/workflows/checks.yml`):** Uses safe `push`/`pull_request` triggers and `npm ci`, but lacks `permissions: contents: read`, SHA-pinned GitHub Actions (currently `@v4` tags), dependency auditing (`npm audit`), or secret scanning.
  3. **Static Tooling:** `tsconfig.json:11` sets `"strict": false`; `eslint.config.mjs` checks only 6 rules.
  4. **Dependencies & Lockfile:** Offline inspection of `package-lock.json` (`lockfileVersion: 3`, 329 package entries) confirmed 100% `https://registry.npmjs.org/` tarball origins, zero missing `integrity` SHA hashes, and `hasInstallScript` limited strictly to `esbuild@0.28.2` and `fsevents@2.3.3`. `npm audit` could not query vulnerability advisories due to offline sandbox (`ENOTFOUND registry.npmjs.org`).
- **Attack Scenario / Impact:** N/A (defense-in-depth and GST compliance auditability improvements).
- **Remediation:** Key `invoice_sequences` by `(outlet_id, financial_year, prefix)` or separate credit-note sequence; enable `strict: true` incrementally in `tsconfig.json`; pin Actions by SHA and add `permissions: contents: read` + online `npm audit --audit-level=high` in CI.
- **Confidence:** **High**

---

## 5. What Was Done Well

- **Parameterized SQL & Row-Locked Fiscal Calculations (`pos_checkout`, `pos_refund`, `pos_ticket`):** `pos_checkout` (`00017_direct_pos_checkout.sql`) completely ignores client-sent product prices, add-on prices, subtotals, tax amounts, and rounding values—recomputing everything authoritatively from PostgreSQL tables, enforcing `min_selection`/`max_selection` on modifier groups, locking the outlet row with `FOR UPDATE`, validating `expectedTotal`, and rejecting mismatches. Zero dynamic `EXECUTE` string-built SQL queries exist anywhere across all 26 migrations.
- **Server-Side Supervisor Challenge Without Session Pollution (`app/operations/supervisor.ts`):** `approveRefund` uses an isolated stateless client (`persistSession: false`), clears the supervisor password input client-side, signs out immediately in `finally`, and validates refund authority inside `pos_refund` (`00016:245`) using both `orders.refund` permission and outlet scope.
- **Strict Redirect Validation & Fragment Token Handling (`app/auth/callback/route.ts`, `app/join/page.tsx`, `app/pickup/page.tsx`):** `callback` redirects only to a closed union of 3 relative paths on the current origin (zero open-redirect risk), and `/join` + `/pickup` keep secret invite/display tokens in `location.hash` (never leaked in `Referer` or server HTTP access logs except during explicit callback exchange).
- **Locked-Down Sensitive Tables & Storage Path Guardrails (`00008`, `00011`, `00018`, `00020`, `00021`):** `platform_admins`, `staff_pins`, `invoice_sequences`, `pickup_displays`, and `staff_invitations` all have RLS enabled and all direct permissions revoked from `PUBLIC, anon, authenticated`. `product-images` bucket `INSERT` RLS (`00021:2-18`) strictly enforces `^[0-9a-f]{8}...` outlet UUID folder scoping and `menu.manage`.
- **Clean Git History & Secret Hygiene:** Inspection of `.env`, `.env.example`, `.env.local`, and `git log --all` confirmed zero committed private keys or `SUPABASE_SERVICE_ROLE_KEY` secrets in tracked files or git history; `.gitignore` covers `.env`, `.env*.local`, and `.vercel`.
- **Client XSS Hygiene:** Zero uses of `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or `new Function` across the entire repository; `/ui-kit` iframe applies `sandbox=""`; CSV export neutralizes common formula-injection characters and escapes quotes.

---

## 6. Areas Not Covered / Limitations

1. **Online Vulnerability Advisories (`npm audit`):** `npm audit` failed with `getaddrinfo ENOTFOUND registry.npmjs.org` because the Phase 1 sandbox runs offline without third-party network access. Run `npm audit` in CI or an online environment to check current CVEs against exact `package-lock.json` versions (`next@16.4.6`, `@supabase/ssr@0.12.7`, `recharts@2.15.1`, etc.).
2. **Live Production Infrastructure / Dashboard Settings:** Supabase Cloud project Auth settings (e.g., whether TOTP/MFA, leaked-password checks, email-confirmation overrides, or live rate limits match `supabase/config.jsonc`), Storage bucket public/private CORS settings, and Vercel runtime environment variables (`SUPABASE_SERVICE_ROLE_KEY`, deployment protection, headers injected at CDN/Vercel edge) were audited only from local repo/config files (`no traffic sent to production` per engagement rules).
3. **Runtime Browser / Active Pen-Testing:** No automated browser DAST or active PostgREST exploit scripts were executed against running services; all findings are derived from end-to-end static source code and SQL migration analysis.

---

## 7. Prioritized Remediation Roadmap

### Fix Now (24 Hours)
1. **`SEC-01` (`app/operations/staff.ts`):** Reject duplicate/existing Auth emails in `createOutletStaffAction` (never call `updateUserById` or upsert existing cross-tenant `profiles`), replace `access.title` check with `is_platform_super_admin()`, and validate every DB step + actor audit metadata.
2. **`SEC-02` (`supabase/migrations` new migration):** `REVOKE INSERT, UPDATE, DELETE ON public.products` (and `categories`, `modifier_groups`, `modifier_options`, `product_modifier_groups`) `FROM PUBLIC, anon, authenticated` and drop `"Products modifiable by staff with menu permission"`.
3. **`SEC-03` (`supabase/migrations` new migration):** Enable RLS and revoke `anon`/write privileges on `public.subscription_plans`, `public.plan_features`, and `public.states`.
4. **`SEC-04` (`components/OutletWorkspace.tsx`, `store/index.ts`, `features/admin/AdminPortalPage.tsx`):** Stop mutating a module-singleton `useAppStore` synchronously during SSR renders; move operational/admin workspace store state to a per-request React context provider.

### Fix This Week
5. **`SEC-05` & `SEC-06` (SQL migration + `app/admin/actions.ts`):** Remove `ownerPinDisplay` and cleartext `wifiPassword` from `pos_preferences` / `audit_logs` / `orders.pos_snapshot`; revoke `get_pos_workspace`; tighten `profiles`, `orders`, and `invoices` `SELECT` RLS policies; remove `orders.view` from `kitchen`.
6. **`SEC-07` (`pos_checkout`):** Decide payment assurance policy—restore mandatory non-cash payment reference or require gateway webhook / explicit supervisor override; bound `discountPercent`.
7. **`SEC-08` (`next.config.mjs`):** Deploy global security headers (`X-Frame-Options: DENY`, `CSP` with `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Strict-Transport-Security`).
8. **`SEC-09` (`DisplayLockedScreen.tsx`, `DatabaseResetModal.tsx`, `store/index.ts`, `seedData.ts`):** Strip hardcoded demo PINs/passwords and `seedData.ts` from production client bundles (`NODE_ENV === 'development'` dynamic isolation).
9. **`SEC-10`, `SEC-11`, `SEC-12` (SQL migration):** Patch 3VL `NULL` bypass in `update_pos_preferences`, delete `user_permission_overrides`/`staff_pins` on staff disable, and tighten `WITH CHECK` + `is_active` checks on `tenants`, `profiles`, and `dining_tables`.

### Fix This Month
10. **`SEC-13` & `SEC-14` (`/auth/reset`, `/join`, `/auth/callback`):** Require recovery-session claims or current-password check on `/auth/reset`, move `/join` OTP triggers behind server-side invite verification with CAPTCHA, sign out failed invite callbacks, and normalize password minimums (`>= 8`).
11. **`SEC-15` & `SEC-16` (`approveRefund`, `pos_checkout`):** Add per-outlet/per-target lockout on `approveRefund`; prevent `orders_pkey` enumeration oracle and fix multi-line discount rounding remainder in `pos_checkout`.
12. **`SEC-17` (`app/admin/actions.ts`, `localStorage`):** Add Zod schema to `updateOutletConfigAction`, remove silent password overwrites in `onboardOwnerAndOutletAction`, wrap onboarding in a Postgres transaction, and sanitize `localStorage` usage on logout.

### Hardening
13. **`SEC-18`–`SEC-23`:** Pin `SET search_path = ''` on `get_current_profile_id()`, sanitize verbose error messages, clear query params on `/login` middleware redirects, drop dead `lib/supabase.ts` and `scripts/test_backend_api.ts`, strip `http://localhost:3000/**` from production Auth URLs, add `noopener,noreferrer` to WhatsApp `window.open`, extend CSV whitespace formula guard, split `CN/` vs `INV/` `invoice_sequences`, enable TypeScript `strict: true`, and add `npm audit` + SHA-pinned GitHub Actions in CI.

---

*Phase 1 read-only audit complete. Awaiting your approval and selection of finding IDs before beginning Phase 2 remediation.*
