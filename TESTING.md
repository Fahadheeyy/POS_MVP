# TIKKIT (`POS_MVP`) — Test Plan

**Prepared:** 3 December 2026 · **App version:** 2.0.0 · **Migrations:** `00001`–`00028`

This plan has three parts, in the order you should work through them:

| Part | What it is | Who or what runs it | Count |
|---|---|---|---|
| **A. Code testing** | Checks on individual functions, modules and database functions. No browser. | `npm test`, lint, type check | Built: 242 tests in 20 files plus the 5 original suites (see A.6) |
| **B. Automated testing** | Browser, API and concurrency tests that run on their own in CI. | CI pipeline (none of these exist yet) | 60 scenarios to build, plus 6 harness changes |
| **C. Manual testing** | Step-by-step cases for you to run by hand on real devices. | You | 449 cases in 24 sections |

**ID scheme:** `CT-` code test, `AT-` automated test, `MT-` manual test.
**Priority:** P1 = money, tax, security or data loss. P2 = a core workflow breaks. P3 = polish.
**"Known:"** in a case means the code already shows the app will not meet the expected result. Those were found by reading the code, not by running the app, unless the case says otherwise.

---

## 0. Where things stand today

### 0.1 Baseline run (3 December 2026, this machine)

| Check | Command | Result |
|---|---|---|
| GST engine | `tests/gstEngine.test.ts` | 25 passed |
| Roles and plans | `tests/rbacAndIsolation.test.ts` | 22 passed |
| Demo store onboarding | `tests/outletOnboardingAndAuth.test.ts` | 30 passed |
| Security hardening | `tests/securityHardening.test.ts` | 3 groups passed |
| Database operations | `tests/posOperations.test.mjs` | Passed, all 28 migrations applied |
| Lint | `npm run lint` | Clean |
| Types | `npx tsc --noEmit --incremental false` | Clean |
| Build | `npm run build` | Succeeded, 21 routes |

After Part A was built (same day): `npm test` runs 240 tests in 24 files in about 25 seconds. 219 pass, 0 fail, and 21 are reported as `todo` (known or new problems, listed in A.6). After finding 1 was fixed: 247 tests, 229 pass, 0 fail, 18 todo. After security batch 2 (findings 18, 19, 21 PIN part, 27 and SEC-18, migration `00030`): 250 tests, 236 pass, 0 fail, 14 todo. After the register fixes (findings 16, 17, migration `00031`): 251 tests, 239 pass, 0 fail, 12 todo. After the GST numbering fixes (findings 5, 20, 26, 29, 30, migration `00032`): 254 tests, 243 pass, 0 fail, 11 todo. After the receipt fixes (finding 31, migration `00033`): 266 tests, 255 pass, 0 fail, 11 todo. After plan limits and subscription status (finding 32, migration `00034`): 281 tests, 271 pass, 0 fail, 10 todo. After Razorpay subscriptions (migration `00035`): 293 tests, 283 pass, 0 fail, 10 todo. After the deployment commits: 296 tests, 286 pass, 10 todo. After the known-bug fixes (findings 3, 4, 21–24, SEC-06 and malformed GSTIN/FSSAI on onboarding; migration `00036`): **297 tests, 297 pass, 0 fail, 0 todo**. Lint, type check and build are still clean.

### 0.2 What preparing this plan already turned up

**Confirmed by running code**

1. ~~**The browser and the database can disagree on the total.**~~ **Fixed.** With paise prices plus a discount, the browser and `pos_checkout` disagreed in 3 of 500 random carts with rupee rounding on and 19 of 500 with it off, and the sale was refused with "Menu prices or taxes changed. Review the cart and try again." every time it was retried. There were two causes. (a) The browser added prices as floating-point numbers, so ₹12.49 + 2 × ₹33.33 came to 79.14999… and a 10% discount rounded to ₹7.91 instead of ₹7.92 (`CT-PAR-03b`). (b) The database split the discount across lines by dividing before multiplying, so a share of exactly half a paisa (₹2.50 / ₹3.00 × ₹0.99 = ₹0.825) came out as 0.82499… and rounded down (`CT-PAR-03c`). **Fix:** `lib/tax/checkoutTotals.ts` now works in whole paise and mirrors `pos_checkout` step by step, and migration `00029_exact_checkout_discount.sql` multiplies before dividing (one line changed from `00017`). Whole-rupee menus get exactly the same totals as before; only some paise-priced carts with a discount change, by a paisa or a rupee after rounding. Checked by `CT-PAR-01d`, `01e`, `03b`, `03c`, `CT-TOT-01`–`06`, and a one-off run of 9,000 more random carts. **The migration must be applied to Supabase** for (b); until it is, the rare half-paisa carts are still refused. `gstEngine.ts` (`calculateGst`) still uses floating point but no screen uses it any more.
2. **This machine's `.env` and `.env.local` point at the hosted Supabase project**, the same one `supabase/config.jsonc` pairs with `https://tikkit-pos.vercel.app`. Running `npm run dev` and working through Part C would create real orders and use up real invoice numbers there. Set up a separate database first (section 1).

**Found by the Part A tests (each was a `todo` test; all are now fixed except 25, which is pinned)**

| # | Area | Finding | Where | Test |
|---|---|---|---|---|
| 16 | Checkout | **Fixed.** The register now refuses a cart of more than 100 lines before saving it, and always removes the record it wrote when a sale is refused (`store/index.ts`, `CT-STORE-03b`, `03c`). Was: A refused cart of more than 100 lines stays saved and blocks every later checkout on that register with "The saved checkout is unreadable". The store saves any size of cart, but the saved-sale reader and the database both cap it at 100 lines, so the saved copy can never be read back and cleared. | `store/index.ts:569-588`, `services/orderService.ts:43` | `CT-STORE-03` (101 lines) |
| 17 | Kitchen | **Fixed (00031).** Ticking an item on a "new" ticket now moves it to "cooking" and keeps the tick (`CT-TKT-11`). Was: Ticking items on a ticket that is still "new" is undone straight away, so the ticks are lost and the ticket never becomes ready that way. | `00013_pos_ticket_refund.sql:61-64` | `CT-TKT-11` (new ticket) |
| 18 | Security | **Fixed (00030).** Every signed-in staff account can `TRUNCATE` every table, including other tenants' data; row-level security does not apply to it. Needs direct SQL access, not reachable through the app's API. Fix: `REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated`. | `00012:26-28`, `00027`, `00028` revoke only insert/update/delete | `CT-RLS-04b` |
| 19 | Security | **Fixed (00030).** The anonymous role can run five helper functions (`get_current_profile_id`, `get_user_outlet_ids`, `get_user_tenant_ids`, `has_permission`, `is_platform_admin`). They return nothing useful without a sign-in, so low risk. | `00005:7-40`, `00010`, `00011` | `CT-PICK-06`, `CT-RLS-08b` |
| 20 | Admin | **Fixed (00032).** Each demo payment gets its own reference (`CT-ADM-06`). Was: "Seed demo orders" fails the second time on the same outlet: card and UPI payments reuse the references `DEMO1`–`DEMO5`. | `00024:467, 513` | `CT-ADM-06` |
| 21 | Admin | **Fixed (PIN: 00030; reasons: 00036).** Each of the three now writes one audit row with the acting admin and a reason (`reason` in the update payload, or an optional `p_reason` argument; a default when none is given), seeding as `outlet.demo_orders_seeded`; the tenant page's "Recent activity" shows them. Was: Updating an outlet, archiving an outlet and seeding demo orders take no audit reason, and seeding writes no audit row at all. Outlet updates log the raw payload, including the owner PIN. | `00024:226-380, 385-521` | `CT-ADM-03c` to `03e` |
| 22 | Admin | **Fixed (00036).** `update_platform_outlet` checks the GSTIN layout and the 14-digit FSSAI number before writing anything and refuses with "Enter a valid 15-character GSTIN, or leave it blank" (22023). Was: A bad GSTIN in an admin outlet update shows a raw database error ("violates check constraint", "value too long"). | `00024` | `CT-ADM-05` |
| 23 | Menu | **Fixed (00036).** `pos_catalog` accepts at most ₹9,99,99,999.99 in whole paise; anything else gets "Enter a valid price". Was: A price of exactly ₹10,00,00,000 passes the check but overflows the column (max ₹9,99,99,999.99) with "numeric field overflow". | `00015:23` vs `00003:30, 63` | `CT-CAT-03b` |
| 24 | Tax | **Fixed.** The formatter now shortens the year, then cuts the prefix (keeping its `/` or `-`), never the sequence (`TIKKIT/26/10000`, `ABCDEFG/26/10000`). Was: A long invoice prefix cuts digits off the sequence number, so different invoices can get the same number. Only the demo store uses this formatter today, with short prefixes. | `lib/tax/gstEngine.ts:279-295` | `CT-TAX-12b` |
| 25 | Admin | A super admin with no staff profile cannot check out: the sale fails with a raw foreign-key error (23503). Nothing is written. | `00017` + `00024` session fallback | `CT-CHK-18` (pinned) |
| 26 | Tax | **Fixed (00032).** No invoice number is drawn when no invoice is issued; the receipt shows the invoice line only on a tax invoice (`CT-CHK-12`). Was: With GST off, a sale still draws an `INV/…` number and the receipt prints it as "Invoice No (Rule 46)", but no invoice row exists. | `00017`, `ReceiptModal.tsx:64` | `CT-CHK-12` (pinned) |
| 27 | Security | **Fixed (00030).** The owner PIN set in the admin console was stored in plain text in the outlet's settings, and every staff member at the outlet received those settings with the register, so any cashier or kitchen account could read it. It was also copied into each order's snapshot, each invoice snapshot and the audit log. Now only the admin console sees it, and the migration removes the copies already stored. Found while fixing finding 21. | `00012` `pos_outlet_settings`, `00024:145,326,356` | `CT-ADM-03f` to `03h` |
| 28 | Checkout | **Fixed.** The success panel read "Token Token #N created": connected orders are already numbered "Token #N" (`00029:93`) and the panel added "Token " again. Found while writing `MANUAL_TESTING_GUIDE.md`. | `features/payment/OrderSuccessfulModal.tsx:140` | `MT-PAY-02` |
| 29 | Tax | **Fixed (00032).** Every outlet counted invoices from its own counter with the same `INV/YY/` prefix, so outlets sharing one GSTIN issued the same invoice number twice, breaking Rule 46(b). Invoices and credit notes now have one series per GSTIN and financial year; an outlet that changes GSTIN never reuses its own numbers; existing counters carry over. Found by the production-readiness review. | `00013:147-158`, `00029:92` | `CT-INV-02b`, `05`, `06` |
| 30 | Admin | **Fixed (00032).** "Seed demo orders" wrote five real invoices into a live outlet's invoice series. Demo orders now get tokens but no invoices, and seeding is refused once an outlet has a real sale. Found by the production-readiness review. | `00024:458, 515` | `CT-ADM-06`, `06b` |
| 31 | Tax | **Fixed (00033).** Tax invoices lacked Rule 46 fields: the GSTIN was hidden when "Show GSTIN on receipt" was off, there was no place of supply, no CGST/SGST rates, no taxable value, the service line was always "Counter Pickup · SAC 996331", and a GST-registered buyer could not be billed (no GSTIN, name or address on the invoice; every invoice row was `B2C_SMALL`). Now a tax invoice always prints the GSTIN and legal name, place of supply ("Karnataka (29)"), "Reverse Charge: No", the real service mode and the items' SAC/HSN codes, taxable value, "CGST @ 2.5%" / "SGST @ 2.5%", and an "Authorised Signatory" line. The register has a "Business invoice (GSTIN)" button; `pos_checkout` checks the GSTIN's format and check character, needs a name and address, and writes `customer_gstin`, `customer_address` and `B2B` on the invoice. The monthly GST report gains supply type and buyer GSTIN columns. Found by the production-readiness review. **Still open:** a handwritten or digital signature (Rule 46(q)) is not produced; the printed line leaves space to sign. | `ReceiptModal.tsx`, `00032` `pos_checkout` | `CT-B2B-01`–`07`, `CT-RCPT-01`–`03`, `CT-STORE-03d`, `03e` |
| 32 | Billing | **Fixed (00034).** The plan a business was on changed nothing: any number of outlets and staff could be added, and an ended trial or unpaid subscription never stopped the register. Now database triggers refuse an outlet beyond the plan's `max_outlets` or an active staff account beyond `max_users`, whatever path adds it (one person at two outlets counts once; archived outlets and inactive staff do not count). `pos_checkout` refuses new sales once a trial ends, or 7 days after a paid period ends, or when the subscription is suspended or cancelled; refunds, the kitchen display, reports and retries of finished sales keep working. Invitations are refused when every seat is taken. The platform admin records renewals ("Paid until", status) on the tenant page; the register and owner dashboard show a banner from 7 days before the end. Two admin paths reset a suspended subscription to active on every outlet add or edit; both now keep the status. Existing businesses get the smallest fitting plan if they have none and at least 30 days from deployment. Found by the production-readiness review. Owners can now pay through Razorpay subscriptions (migration `00035`, `docs/BILLING_SETUP.md`; `CT-RZP-01`–`07`, `CT-RZP-U01`–`U05`). **Not built:** feature gates such as KDS on Starter are still not enforced; plan changes and cancellation happen on the Razorpay Dashboard. | `00002` `tenant_subscriptions`, `app/admin/actions.ts`, `00030` `update_platform_outlet` | `CT-PLAN-01`–`10`, `CT-BILL-01`–`04` |

**Part C rows now out of date** (found while writing `MANUAL_TESTING_GUIDE.md`, which already uses the current behaviour): `MT-PAY-22` and `MT-SET-06` hit finding 26; `MT-KDS-07`: since finding 17 was fixed, ticking an item on an Incoming ticket moves it to "In preparation"; `MT-KDS-25`: the button is "Return to Ready"; `MT-KDS-24`: "Print ticket (KOT)"; `MT-REF-07`: the reference field is required, so the browser blocks an empty one first; section 1.3: "Add Staff" cannot assign an existing cashier to a second outlet (`lib/operations/provisionStaff.ts:64`), use an `outlet_memberships` row; the kitchen target is 12 minutes in `/settings` but the admin outlet editor fills in and saves 7 (`features/admin/AdminPortalPage.tsx:457`); `MT-PRN-05`: auto-print is already on by default.

**Correction to `SECURITY_AUDIT.md`:** SEC-05 (staff reading other outlets' profiles) does not reproduce. The profiles read rule looks the caller up in `tenant_memberships`, and that table has row-level security on with no read rule, so staff only ever see their own profile. The protection is accidental: adding any read rule to `tenant_memberships` later would open every profile in the tenant. `CT-RLS-03b` now guards it. SEC-06's table-level part was real: kitchen staff could read their own outlet's invoices. **Fixed (00036):** reading invoices now needs `pos.access`, `reports.view` or `settings.manage` at the outlet (`CT-RLS-03c`).

**Found by reading code (not yet run)**

| # | Area | Finding | Where | Cases |
|---|---|---|---|---|
| 3 | Security | **Fixed.** Onboarding with an email that already has a login is refused ("A login already exists for this email…") and changes nothing; nothing is created. Was: Onboarding an owner with an email that already exists resets that person's password and overwrites their profile. Super-admin only, but the same class of flaw as the fixed SEC-01. | `app/admin/actions.ts:188-197, 298-306` | `MT-ADM-12`, `CT-ACT-09` |
| 4 | Data | **Fixed for owner onboarding** (`CT-ACT-10`, `10b`): every write is checked, and a failure removes the business (its subscription, outlet and the rest cascade), the outlet settings, the owner profile and the new login, then shows a plain message. Onboarding also refuses a malformed GSTIN or FSSAI number instead of silently dropping it (`CT-ACT-11`). **Add-outlet still has no rollback.** Was: Owner onboarding and add-outlet write 7+ tables one after another with no rollback. A failure midway leaves orphan rows. | `app/admin/actions.ts` | `MT-ADM-13`, `CT-ACT-10` |
| 5 | Tax | **Fixed (00032).** Credit notes and tokens now have their own series (`CT-INV-03`). Was: Invoices and credit notes share one counter per outlet and year, and token numbers come from the same counter. Every refund leaves a gap in the invoice series. | `00013:154-158`, `00017:87-88` | `MT-REF-13`, `CT-INV-03` |
| 6 | Checkout | An empty cash field counts as ₹0, so a cash checkout fails until "Exact" is tapped. A tendered amount is not reset when the cart changes. | `POSPage.tsx:612`, `store/index.ts:572` | `MT-PAY-03`, `MT-PAY-07` |
| 7 | Checkout | There is no UPI or card reference field. Digital sales are always saved with no reference. | `POSPage.tsx:182` | `MT-PAY-10` |
| 8 | Kitchen | The sound toggle does nothing, there is no new-order chime, the prep note is saved but never shown, "Hold ticket" does nothing, and the kitchen printout leaves out modifiers. | `KDSPage.tsx`, `TicketActionsMenu.tsx` | `MT-KDS-20` to `MT-KDS-27` |
| 9 | Staff | Owners and managers have no invite screen: the invitation form exists only on the admin tenant page, for owners. The README says otherwise. A disabled staff member cannot be re-enabled. | `app/admin/tenants/[tenantId]/page.tsx:106` | `MT-STAFF-13`, `MT-STAFF-17` |
| 10 | Access | `/join` sends a sign-in email to any address without checking an invitation exists, and sign-up is enabled. | `app/join/page.tsx`, `config.jsonc:206` | `MT-INV-08` |
| 11 | Reports | The export permission is never checked. The Sales Summary table shows only the first 20 orders with no indicator. | `ReportsPage.tsx:350-363, 557` | `MT-REP-13`, `MT-REP-04` |
| 12 | Settings | A manager can open Settings but any save that touches GST fields is refused. The setup wizard is refused for a manager when GST is off. | `00014:24-29` | `MT-SET-08`, `MT-WIZ-07` |
| 13 | Display | Several figures are hard-coded: "Counter 01", "Peak: 7 PM - 10 PM", bumped-history prep time "08:12", receipt-preview GST ₹29.50, and CGST/SGST "2.5%" labels in order details. | various | `MT-OWN-09`, `MT-KDS-26`, `MT-SET-12`, `MT-ORD-08` |
| 14 | Docs | The README says screens refresh every three seconds. The code uses 5 s (kitchen), 12 s (counter, orders) and 45 s (elsewhere). | `OutletWorkspace.tsx:10-14` | `MT-NET-01` |
| 15 | Dead code | Demo-mode branches of every operational screen are unreachable; only `/demo/admin` runs in demo mode. Eleven POS/payment modals, the shift page, the kitchen lock screen and the recipe modal are never opened. | — | — |

---

## 1. Test environment and data

### 1.1 Pick a database first

| Option | Use it for | Notes |
|---|---|---|
| **Local Supabase stack** (recommended) | Parts B and C | Docker is installed here; the Supabase CLI is not. Install it, start the stack from this repo, and confirm your CLI version reads `supabase/config.jsonc`. |
| **Separate hosted staging project** | Device and printer testing over the network | Apply `supabase/migrations` in order. Do not load demo seeds into a customer project. |
| **The project in `.env.local` today** | Nothing in this plan | It is the hosted project the deployed site uses. |

Local setup:

1. Start the local stack and note its API URL, publishable key and service-role key.
2. Put the URL and publishable key in `.env.local`. Add `SUPABASE_SERVICE_ROLE_KEY` (needed for "Add Staff" and admin onboarding).
3. Run `npm run seed:demo`. The script refuses any non-local URL.
4. Run `npm run dev` and open `http://localhost:3000`.

### 1.2 Accounts

All six share the password in the README section "Local demo logins".

| Role | Email | Lands on |
|---|---|---|
| Cashier | `cashier@tikkit.test` | `/pos` |
| Kitchen | `kitchen@tikkit.test`, `kitchen2@tikkit.test` | `/kds` |
| Manager | `manager@tikkit.test` | `/manager` |
| Owner | `owner@tikkit.test` | `/owner` |
| Platform admin | `admin@tikkit.test` | `/admin` |

Seeded outlet: "Daybreak Coffee · Indiranagar", Karnataka (state 29), GSTIN `29AABCS1429B1Z8`, GST 5%, rupee rounding on.

### 1.3 Extra data to create before Part C

| Item | How | Used by |
|---|---|---|
| Three test products: "QA Tea" ₹199, "QA Bun" ₹45, "QA Paise" ₹39.95 | Manager → Menu & Pricing → Add Product | `MT-PAY`, `MT-REP` |
| An add-on category "QA Size" (min 1, max 1) with "Small" ₹0 and "Large" ₹30, linked to QA Tea | Manager → Add-on Categories | `MT-POS-12` onward |
| An add-on category "QA Extras" (min 0, max 2) with three items, linked to QA Tea | same | `MT-POS-14` |
| A second outlet in the same tenant, with the cashier assigned to both | Admin → Add Outlet, then Add Staff | `MT-ISO` |
| A second tenant with its own owner | Admin → Add Owner | `MT-ISO`, `MT-SEC` |
| One paid order dated yesterday | Leave an order overnight, or set `created_at` back a day in the local database | `MT-REP-08`, `MT-OWN-05` |

### 1.4 Devices

| Device | Size | Used for |
|---|---|---|
| Phone | 390 px wide | Single-panel POS, order cards |
| Tablet, portrait and landscape | 768 px and 1024 px | Counter and kitchen |
| Desktop | 1440 px | Manager, owner, reports, admin |
| TV or any second browser | any | Pickup board |
| 80 mm thermal printer | — | Receipts and kitchen tickets |

### 1.5 Expected totals for hand checks (GST 5%, rupee rounding on)

| Cart | Subtotal | CGST | SGST | Before rounding | Rounding | Total |
|---|---|---|---|---|---|---|
| QA Tea ×1 | 199.00 | 4.98 | 4.98 | 208.96 | +0.04 | **209** |
| QA Bun ×1 | 45.00 | 1.13 | 1.13 | 47.26 | −0.26 | **47** |
| QA Tea ×1 + QA Bun ×1 | 244.00 | 6.11 | 6.11 | 256.22 | −0.22 | **256** |
| QA Tea ×3 | 597.00 | 14.93 | 14.93 | 626.86 | +0.14 | **627** |
| QA Paise ×1 | 39.95 | 1.00 | 1.00 | 41.95 | +0.05 | **42** |
| QA Tea (Large) ×1 | 229.00 | 5.73 | 5.73 | 240.46 | −0.46 | **240** |

Tax is worked out and rounded per line, then added up.

---

# Part A — Code testing

Tests of functions and database functions in isolation. They run with `npm test` in a few seconds and need no browser and no Supabase project.

## A.1 Static checks

| ID | Check | Command | Today |
|---|---|---|---|
| CT-STA-01 | Lint | `npm run lint` | Passes |
| CT-STA-02 | Type check | `npx tsc --noEmit --incremental false` | Passes |
| CT-STA-03 | Production build, 21 routes | `npm run build` | Passes |
| CT-STA-04 | All migrations apply to an empty database in order | part of `posOperations` | Passes |
| CT-STA-05 | Dependency audit | `npm audit --omit=dev` | Not run in CI |
| CT-STA-06 | `types/database.types.ts` matches the migrated schema | generate and diff | Not checked |
| CT-STA-07 | `supabase/schema.sql` is either regenerated or clearly marked historical | diff against migrations | Not checked |
| CT-STA-08 | No unused exports or unmounted components | a dead-code tool such as `knip` | Not checked; see finding 15 |

## A.2 What the five suites cover, and what they miss

| Module | Covered today | Not covered |
|---|---|---|
| `lib/tax/gstEngine.ts` | Intra-state split, rupee rounding, inter-state, service charge, invoice number length, IST day | Composition, tax-inclusive, discount prorating, boundaries, year rollover |
| `lib/tax/checkoutTotals.ts` | Nothing | Everything, including agreement with `pos_checkout` |
| `lib/tax/collections.ts` | Two assertions | Tender split, range edges, missing refund date |
| `lib/tax/monthlyReport.ts` | Nothing | Everything |
| `lib/rbac/permissions.ts` | Default roles, overrides, plan tiers | Agreement with the database seed |
| `lib/operations/provisionStaff.ts` | Duplicate email, orphan rollback, manager-creates-manager, happy path | Input validation, later-step failures |
| `lib/security/securityHeaders.mjs` | Well covered | — |
| `store/index.ts` | Demo onboarding and demo login only | Connected checkout, pending sale, workspace sync |
| `services/orderService.ts` | Nothing | Saved-checkout parsing, error mapping |
| `lib/supabase/middleware.ts`, `lib/auth/*`, server actions, `/auth/callback` | Nothing | Everything |
| `utils/*` | Indirectly | Date and currency formatting edges |
| CSV export in `ReportsPage.tsx` | Nothing | Escaping and formula guarding |
| SQL: checkout, refund, ticket, catalog, preferences, pickup, staff | One happy path each plus a few refusals | Most refusal paths and limits (A.5) |
| SQL: six platform-admin functions, `has_permission`, `get_user_*_ids` | Nothing | Everything |
| Row-level security | One tenant, catalog and reference tables | A second tenant; orders, invoices, profiles |

**About the harness itself**

- The five suites are chained with `&&`, so the first failure hides the rest.
- They are hand-rolled scripts with no test runner, so there are no per-test names, filters, timing or coverage.
- `posOperations` is one 280-line sequence. One early failure skips every later check.
- It mostly calls the legacy `get_pos_workspace`, not `get_register_workspace`, which is what the app uses.
- PGlite is a single connection. Nothing here can test two registers at once.

## A.3 Unit tests to add

### Tax engine — `lib/tax/gstEngine.ts`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-TAX-01 | P1 | Composition scheme on | All rates and tax 0; total equals taxable value |
| CT-TAX-02 | P2 | Tax-inclusive item ₹105 at 5% | Taxable 100.00, tax 5.00, line total 105.00 |
| CT-TAX-03 | P1 | Order discount ₹100 over three equal lines | Line discounts add up to 99.99, not 100.00. Decide whether the last line should absorb the remainder, then pin it |
| CT-TAX-04 | P1 | Discount larger than a line's gross | Taxable clamps at 0; no negative tax |
| CT-TAX-05 | P1 | Rounding boundary | 100.49 → 100, 100.50 → 101; strategy `none` gives adjustment 0 |
| CT-TAX-06 | P1 | `roundCurrency` half cases | 4.975 → 4.98, 1.005 → 1.01, 1.125 → 1.13 |
| CT-TAX-07 | P3 | Customer GSTIN valid and invalid | B2B only when the pattern matches |
| CT-TAX-08 | P2 | Empty item list | All totals 0; no `NaN` |
| CT-TAX-09 | P2 | HSN summary | Groups by code; group sums equal the totals |
| CT-TAX-10 | P2 | Rates 0, 12, 18 and 28 | Split is half and half; total correct |
| CT-TAX-11 | P1 | `getIndianFinancialYear` at the boundary | 31 Mar 23:59 IST → 2025-26; 1 Apr 00:00 IST (31 Mar 18:30 UTC) → 2026-27 |
| CT-TAX-12 | P2 | `formatRule46InvoiceNumber` | Never longer than 16; prefix stripped of odd characters; sequence 10000 keeps five digits |
| CT-TAX-13 | P3 | Doc comment says a six-digit sequence, code pads to four | Align one with the other |

### Client and server agreement

| ID | P | Case | Expected |
|---|---|---|---|
| CT-PAR-01 | P1 | For random carts (whole and paise prices, quantities 1–7, discounts 0–100%, rounding on and off), compare `calculateCheckoutTotals` with the total `pos_checkout` accepts | Always equal (finding 1, fixed) |
| CT-PAR-02 | P1 | Same, with add-ons on the lines | Always equal |
| CT-PAR-03 | P1 | GST off | Client total equals the subtotal; no rounding either side |
| CT-PAR-04 | P2 | `roundingStrategy` missing from saved settings | Both sides round to the rupee |
| CT-PAR-05 | P1 | The 15 role-permission pairs in `DEFAULT_ROLE_PERMISSIONS` against `role_permissions` after `00006` | Identical for all four roles |

### Collections and tax report — `lib/tax/collections.ts`, `monthlyReport.ts`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-COL-01 | P1 | Sale and refund on the same IST day | Sales counted, refund counted, net 0 |
| CT-COL-02 | P1 | Sale on day 1, refund on day 2 | Day 1 unchanged; day 2 net is negative by the full amount |
| CT-COL-03 | P1 | Refunded order with no `refundedAt` | Decide the rule; today the refund is never deducted |
| CT-COL-04 | P2 | Order at 23:59:59 IST and at 00:00:00 IST | Fall on different business dates |
| CT-COL-05 | P2 | `from` and `through` are both inclusive | Edge-day orders counted |
| CT-COL-06 | P1 | Tender split | cash + upi + card equals net |
| CT-COL-07 | P2 | Paid but cancelled order | Excluded |
| CT-COL-08 | P2 | 1,000 orders of ₹0.10 | Exact sum; no floating-point drift |
| CT-GSTR-01 | P1 | Invoice in March, credit note in April | Invoice row in March only; negative credit-note row in April only |
| CT-GSTR-02 | P1 | Order with no invoice number, no GSTIN, or GST off | Skipped |
| CT-GSTR-03 | P2 | Sort order | By date, then document number |
| CT-GSTR-04 | P1 | Taxable value | Subtotal minus discount; credit note mirrors it as a negative |
| CT-GSTR-05 | P2 | Rounding adjustment | Today it has no column. Decide and pin |

### Saved checkout and error mapping — `services/orderService.ts`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-PEND-01 | P1 | No saved record | Returns `null` |
| CT-PEND-02 | P1 | Valid saved record | Returned unchanged |
| CT-PEND-03 | P1 | Truncated JSON | Throws "The saved checkout is unreadable. Review Today's Orders before clearing it." |
| CT-PEND-04 | P1 | Quantity 0, 101 items, bad ID, unknown payment mode | Each throws the same message |
| CT-PEND-05 | P2 | `pendingCheckoutKey` | `tikkit:pending-sale:<outlet>:<user>` |
| CT-PEND-06 | P1 | Error code 42501 | `OutletAccessDenied` |
| CT-PEND-07 | P1 | Codes 23505 and P0001 | `RequestRejected`; P0001 keeps the server's message |
| CT-PEND-08 | P1 | Any other error, or the 15-second timeout | Plain `Error`, not `RequestRejected` |
| CT-PEND-09 | P2 | Checkout payload | `dine-in` sent as `dine_in`; items reduced to product, quantity, notes and add-on IDs |
| CT-PEND-10 | P2 | Workspace view from the path | `/kds` kitchen, `/owner` owner, `/owner/reports` reports, anything else counter |

### Store — `store/index.ts` (connected mode, with a fake `orderService`)

| ID | P | Case | Expected |
|---|---|---|---|
| CT-STORE-01 | P1 | Checkout | Saved record is written before the RPC is called |
| CT-STORE-02 | P1 | RPC succeeds | Saved record removed, cart cleared, `lastCreatedOrder` set |
| CT-STORE-03 | P1 | RPC throws `RequestRejected` | Saved record removed; cart kept |
| CT-STORE-04 | P1 | RPC throws a network error | Saved record kept; cart kept |
| CT-STORE-05 | P1 | New checkout while a record is saved | Throws "Resume the unfinished checkout first." |
| CT-STORE-06 | P1 | Resume with nothing saved | Throws "Checkout already resolved. Review today's orders." |
| CT-STORE-07 | P1 | Resume | Re-sends the stored request with the same ID |
| CT-STORE-08 | P2 | Empty cart; cash below total | The two matching error messages |
| CT-STORE-09 | P1 | Outlet or user changes while the RPC is in flight | The new session's cart is not cleared |
| CT-STORE-10 | P1 | `refreshOutletWorkspace`: a slow response arrives after a newer one | The stale response is dropped |
| CT-STORE-11 | P1 | `activateOutletWorkspace` for a different outlet or user | Cart, orders, tickets and staff are all emptied |
| CT-STORE-12 | P2 | `addToCart` with the same product and same add-ons | Merges into one line, capped at 1,000 |
| CT-STORE-13 | P2 | `updateCartItemQty` to zero | Line removed |
| CT-STORE-14 | P2 | Products whose category is missing from the workspace | Filtered out |
| CT-STORE-15 | P2 | Persisted demo state | `pin`, `ownerPassword` and `ownerPin` are stripped |

### Utilities, staff, CSV

| ID | P | Case | Expected |
|---|---|---|---|
| CT-UTIL-01 | P2 | `businessDate` for 18:29 and 18:30 UTC | Same IST day, then the next |
| CT-UTIL-02 | P3 | Rupee formatting | 100000 shows as 1,00,000; negatives and zero correct |
| CT-STAFF-01 | P1 | Bad email, 5-character password, 3-digit PIN, 121-character name | Each rejected before any account is created |
| CT-STAFF-02 | P1 | Role `owner` requested | Rejected |
| CT-STAFF-03 | P1 | Membership, PIN or audit insert fails after the profile is created | **Fixed:** the profile and Auth user are removed and failure is reported; a plan-limit refusal shows its own message (`CT-STAFF-03b`) |
| CT-STAFF-04 | P2 | PIN hash | bcrypt, cost 10 |
| CT-CSV-01 | P1 | Cells starting with `=`, `+`, `@`, tab or carriage return | Prefixed with `'` |
| CT-CSV-02 | P1 | `-5` and `-SUM(A1)` | The number is left alone; the formula is prefixed |
| CT-CSV-03 | P2 | Cell containing a quote, a comma or a line break | Quoted, with quotes doubled |
| CT-CSV-04 | P2 | File start | UTF-8 byte-order mark present |

`CT-CSV-*` need the export helper moved out of `ReportsPage.tsx` so it can be imported.

## A.4 Server-side modules to add (mock `next/headers` and the Supabase client)

| ID | P | Module | Case | Expected |
|---|---|---|---|---|
| CT-MW-01 | P1 | `updateSession` | No session on `/pos`, `/admin`, `/settings` | Redirect to `/login`, refreshed cookies carried over |
| CT-MW-02 | P1 | | No session on each of the eight public paths | Passes through |
| CT-MW-03 | P1 | | `/pickup/anything`, `/login/x`, `/join/x` | Treated as protected (exact match only) |
| CT-MW-04 | P1 | | `/demo/admin` in production | Protected |
| CT-MW-05 | P2 | | `getClaims` throws | Treated as signed out, not a 500 |
| CT-ACC-01 | P1 | `getOperationalAccess` | Cookie is not a UUID | Ignored; default outlet used |
| CT-ACC-02 | P1 | | Cookie outlet no longer valid | Falls back to the default outlet |
| CT-ACC-03 | P1 | | RPC error | Throws "Outlet access could not be loaded." |
| CT-ACC-04 | P1 | `requireOperationalAccess` | No session; missing permission | `/login?error=outlet`; `/access-denied` |
| CT-ACT-01 | P1 | `approveRefund` | Invalid input | "Enter the supervisor credentials and a refund reason." |
| CT-ACT-02 | P1 | | Operator lacks `orders.view` (or `kds.access` for a ticket cancel) | Refused before any sign-in attempt |
| CT-ACT-03 | P1 | | Supervisor password wrong | "Supervisor sign-in failed…"; refund never called |
| CT-ACT-04 | P1 | | Refund RPC throws | Temporary session is still signed out |
| CT-ACT-05 | P1 | | Outlet ID | Taken from the operator's session, never from the request |
| CT-ACT-06 | P1 | `switchOutlet` | Non-UUID; not a member | `/access-denied`; cookie not set |
| CT-ACT-07 | P2 | | Valid | Cookie is HttpOnly, SameSite lax, Secure in production |
| CT-ACT-08 | P1 | Admin actions | Caller is not a super admin | "Platform super admin access required" for every action |
| CT-ACT-09 | P1 | `onboardOwnerAndOutletAction` | Email already exists | Should refuse. **Fixed** (finding 3) |
| CT-ACT-10 | P1 | | Outlet insert fails after the tenant is created | Should leave nothing behind. **Fixed** (finding 4) |
| CT-ACT-11 | P2 | | Bad GSTIN or FSSAI | Should return an error. **Fixed** |
| CT-CB-01 | P1 | `/auth/callback` | No code, or exchange fails | 303 to `/login?error=recovery` |
| CT-CB-02 | P1 | | Invite accepted | 303 to `/auth/reset` |
| CT-CB-03 | P1 | | Invite rejected | 303 to `/join?expired=1` |
| CT-CB-04 | P1 | | Any `next` or `redirect` parameter | Ignored; only the three fixed targets are possible |

## A.5 Database function tests to add (PGlite, split into one file per function)

### `pos_checkout`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-CHK-01 | P1 | Cashier sends a discount above 0 | 42501 "Discount permission required" |
| CT-CHK-02 | P1 | Manager sends 10% and 100% | Totals correct; at 100% the total is 0 and no payment row is written |
| CT-CHK-03 | P2 | `dine_in` with no table number | "Invalid checkout request" |
| CT-CHK-04 | P2 | Unknown payment mode or order type; 0 items; 101 items | "Invalid checkout request" |
| CT-CHK-05 | P2 | Quantity 0 and 1001; note of 501 characters | "Invalid item quantity or note" |
| CT-CHK-06 | P1 | Payment mode switched off in settings | "This payment method is disabled" |
| CT-CHK-07 | P1 | Product marked unavailable | "An item is no longer available" |
| CT-CHK-08 | P1 | Product or add-on from another tenant or another outlet | "An item is no longer available" / "A modifier is no longer available" |
| CT-CHK-09 | P1 | Required add-on group left empty; group over its maximum | "Modifier selection does not match the menu" |
| CT-CHK-10 | P1 | Add-on not linked to the product; more than 30 add-ons | "A modifier is no longer available"; "Invalid modifiers" |
| CT-CHK-11 | P1 | Price changed after the cart was built | "Menu prices or taxes changed. Review the cart and try again." |
| CT-CHK-12 | P1 | GST off | Tax 0, no rounding, no invoice row, token still issued |
| CT-CHK-13 | P1 | GST on, outlet has no state | "Configure the outlet state before issuing invoices" |
| CT-CHK-14 | P1 | Same sale ID sent by a different cashier | Unique violation (23505); the first order is untouched |
| CT-CHK-15 | P1 | Ten checkouts | Invoice numbers `INV/26/000001` to `000010` with no gaps |
| CT-CHK-16 | P1 | A refused checkout between two good ones | No invoice number is used up |
| CT-CHK-17 | P2 | Reference of 81 characters; cash above 100,000,000 | Refused |
| CT-CHK-18 | P1 | Super admin with no profile row checks out | Works, or fails with a clear message. Not verified |
| CT-CHK-19 | P2 | Receipt snapshot when Wi-Fi printing is off | No `wifiPassword` in the saved order |
| CT-CHK-20 | P1 | Rows written | One each of order, ticket, payment and invoice; items and ticket items match the cart |

### `pos_refund`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-REF-01 | P1 | Cashier calls it | 42501 "Refund approval requires a supervisor assigned to this outlet" |
| CT-REF-02 | P1 | Manager of outlet A, order from outlet B | "Order not found" |
| CT-REF-03 | P1 | `p_outlet` differs from the caller's resolved outlet | 42501 |
| CT-REF-04 | P2 | Empty reason; 501-character reason | "Enter a refund reason" |
| CT-REF-05 | P1 | Credit note | Number `CN/26/…`; amounts equal the invoice |
| CT-REF-06 | P1 | GST off | No credit note; order still refunded |
| CT-REF-07 | P1 | Payment row | Status `refunded`; metadata holds reference, approver and time |
| CT-REF-08 | P1 | Audit log | One `order.refunded` row with amount, reason and credit note |
| CT-REF-09 | P1 | Cancel-ticket flag on a completed order | "Ticket is no longer active" |
| CT-REF-10 | P1 | Zero-total order paid by card | No reference required |
| CT-REF-11 | P1 | Second refund of the same order | Silent success; no second credit note |

### `pos_ticket` and `pos_set_ticket_item_ready`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-TKT-01 | P1 | Advance three times | new → cooking → ready → bumped; order becomes `completed` |
| CT-TKT-02 | P1 | Advance with an out-of-date expected status | No change, no error |
| CT-TKT-03 | P2 | Status `served` | "Invalid ticket status" |
| CT-TKT-04 | P2 | Recall a bumped ticket; recall a cooking ticket | Becomes ready; no change |
| CT-TKT-05 | P2 | Set to `new` | Every item un-ticked |
| CT-TKT-06 | P2 | Rush on and off | Priority `urgent` / `normal` |
| CT-TKT-07 | P2 | Note of 600 characters | Stored as 500 |
| CT-TKT-08 | P1 | Cancelled ticket; ticket from another outlet | "Ticket is no longer active" |
| CT-TKT-09 | P1 | Cashier calls it | 42501 "Kitchen access required" |
| CT-TKT-10 | P1 | Bump a ticket whose order was refunded | Order status stays `refunded` |
| CT-TKT-11 | P1 | Tick the last item | Ticket and order become ready |
| CT-TKT-12 | P1 | Un-tick an item on a ready ticket | Back to cooking / preparing |
| CT-TKT-13 | P2 | Tick an item on a bumped ticket | "Recall the ticket before editing items" |
| CT-TKT-14 | P2 | Item ID from another ticket | "Ticket item not found" |

### `get_register_workspace`, `get_pos_session`, `get_pos_outlets`

| ID | P | Case | Expected |
|---|---|---|---|
| CT-WSP-01 | P1 | Counter view | Only orders created today (IST), plus any refunded today |
| CT-WSP-02 | P1 | Owner view | Last 30 days |
| CT-WSP-03 | P1 | Reports view | All orders |
| CT-WSP-04 | P1 | Kitchen view | Includes yesterday's order if it is still preparing or ready |
| CT-WSP-05 | P1 | Staff list | Only with `staff.manage`; PIN always empty |
| CT-WSP-06 | P1 | `wifiPassword` | Hidden unless the caller has `settings.manage` or Wi-Fi printing is on |
| CT-WSP-07 | P2 | Unknown view | "Unknown workspace" |
| CT-WSP-08 | P1 | Cashier asks for owner or reports view | 42501 "Reporting permission required" |
| CT-WSP-09 | P1 | Outlet the caller does not belong to | 42501 |
| CT-WSP-10 | P2 | Bumped tickets | Only those completed today |
| CT-SES-01 | P1 | Inactive profile; inactive membership; inactive outlet; suspended tenant | `null` in each case |
| CT-SES-02 | P1 | Override grants a permission the role lacks | Present |
| CT-SES-03 | P1 | Override revokes a permission the role has | Absent |
| CT-SES-04 | P2 | Two memberships | Primary first; the other reachable by ID |
| CT-SES-05 | P1 | Super admin with no membership | Role `owner`, all 15 permissions, any active outlet |
| CT-SES-06 | P1 | Super admin, archived tenant | `null` |
| CT-SES-07 | P1 | Deactivated super admin | No fallback |
| CT-SES-08 | P1 | `has_permission`, `get_user_tenant_ids`, `get_user_outlet_ids` | Agree with `get_pos_session` for the same user |

### `update_pos_preferences`, `pos_catalog`, pickup, staff

| ID | P | Case | Expected |
|---|---|---|---|
| CT-PREF-01 | P1 | Cashier calls it | 42501 |
| CT-PREF-02 | P1 | Manager changes `gstRate`, `gstin`, `isGstEnabled`, `roundingStrategy` or `stateCode` | 42501 |
| CT-PREF-03 | P1 | Owner sets a GSTIN that fails the pattern, or whose first two digits differ from the state | "GST registration, tax rate, and outlet state must agree" |
| CT-PREF-04 | P2 | Rate −1 and 101; KDS target 0 and 181 | Refused |
| CT-PREF-05 | P2 | Unknown key in the payload | Dropped silently; other keys saved |
| CT-PREF-06 | P2 | Payload over 24,000 characters | "Invalid outlet settings" |
| CT-PREF-07 | P2 | Empty name; 121-character name | "Enter an outlet name" |
| CT-PREF-08 | P1 | Manager changes only the outlet name while GST is on with a valid GSTIN | Saved |
| CT-CAT-01 | P1 | Cashier: product, group, modifier | 42501 "Catalog permission required" |
| CT-CAT-02 | P1 | Kitchen: availability allowed, product edit refused | As stated |
| CT-CAT-03 | P1 | Price −1 and 100,000,001 | "Enter a valid price" |
| CT-CAT-04 | P1 | Edit a tenant-wide product | "This item is managed at tenant level or is unavailable" |
| CT-CAT-05 | P2 | Group with min 31, or max below min | "Enter a group name and valid selection limits" |
| CT-CAT-06 | P2 | Category from another tenant | "Choose an available category" |
| CT-CAT-07 | P2 | Remove a modifier | Marked inactive, not deleted |
| CT-CAT-08 | P2 | Unknown action | "Unknown catalog action" |
| CT-PICK-01 | P1 | Open twice | Same key both times |
| CT-PICK-02 | P1 | Disable, then open | New key; the old key returns `null` |
| CT-PICK-03 | P1 | Queue contents | Only `outlet`, and `token` + `ready` per ticket |
| CT-PICK-04 | P1 | Refunded and bumped tickets | Not in the queue |
| CT-PICK-05 | P1 | Outlet archived or tenant suspended | `null` |
| CT-PICK-06 | P1 | Anonymous role calls every other function | Permission denied for all except `pickup_queue` |
| CT-STF-01 | P1 | Manager invites a manager or an owner | Refused |
| CT-STF-02 | P1 | Owner invites a manager | Allowed |
| CT-STF-03 | P1 | Accept with a different email, or an unconfirmed email | "Invitation expired or email does not match" |
| CT-STF-04 | P1 | Accept after 48 hours | Same message |
| CT-STF-05 | P1 | Re-invite the same email | Old token dead; new one works |
| CT-STF-06 | P1 | Accept when already a member of the outlet | "This person already has an outlet assignment" |
| CT-STF-07 | P1 | Manager disables a manager or an owner | "This staff assignment cannot be disabled" |
| CT-STF-08 | P1 | Disable the only outlet membership | Tenant membership removed; pending invites deleted |

### Platform admin, row-level security, invoice counter

| ID | P | Case | Expected |
|---|---|---|---|
| CT-ADM-01 | P1 | Owner calls each of the six admin functions | 42501 "Platform super admin access required" |
| CT-ADM-02 | P1 | `configure_platform_tenant` with no reason | "An audit reason is required" |
| CT-ADM-03 | P1 | Every admin write | One audit row with actor and reason |
| CT-ADM-04 | P1 | `delete_platform_outlet` | Status `archived`; nothing deleted; tenant archived when it was the last outlet |
| CT-ADM-05 | P2 | `update_platform_outlet` with a bad GSTIN | A clear error, not a raw constraint message |
| CT-ADM-06 | P2 | `seed_platform_demo_orders` twice | Ten orders; invoice numbers continue the series |
| CT-RLS-01 | P1 | Tenant B staff select tenant A's orders, items, payments, invoices, credit notes, tickets | Zero rows |
| CT-RLS-02 | P1 | Tenant B staff select tenant A's profiles, products, categories, outlets | Zero rows |
| CT-RLS-03 | P1 | Outlet A cashier selects outlet B's orders and invoices in the same tenant | Zero rows. **Known open:** SEC-05, SEC-06 |
| CT-RLS-04 | P1 | Any staff role writes directly to orders, order items, payments, invoices, credit notes, tickets | Permission denied |
| CT-RLS-05 | P1 | Any staff role reads `staff_pins`, `staff_invitations`, `platform_admins`, `invoice_sequences` | Permission denied |
| CT-RLS-06 | P1 | Staff update their own profile's `is_active`, `email` or `auth_user_id` | Permission denied |
| CT-RLS-07 | P1 | Every table in `public` | Row-level security enabled (query the catalog; fail on any new table without it) |
| CT-RLS-08 | P1 | Every function in `public` | `SECURITY DEFINER` functions set an empty `search_path`; none executable by `anon` except `pickup_queue` |
| CT-INV-01 | P1 | Two financial years | Separate counters, each starting at 1 |
| CT-INV-02 | P1 | Two outlets | Separate counters |
| CT-INV-03 | P1 | Invoice, refund, invoice | Records the gap in the `INV/` series (finding 5). Decide whether credit notes need their own counter |
| CT-INV-04 | P2 | A sequence long enough to exceed 16 characters | "Invoice sequence exhausted" |

## A.6 What is built (3 December 2026)

Every case in A.3 to A.5 is now an automated test. The original five suites still run unchanged.

**How to run**

| Command | Runs |
|---|---|
| `npm test` | Everything: the 5 original suites plus `tests/unit` and `tests/db`, each file in its own process |
| `npm run test:unit` | `tests/unit` only (no database, about 1 second) |
| `npm run test:db` | `tests/db` only (in-memory PostgreSQL via PGlite) |
| `node --import tsx --experimental-test-module-mocks --test --test-name-pattern="CT-CHK-07" tests/db/posCheckout.test.ts` | One case |

**Conventions**

- Runner: Node's built-in `node:test`, so there are no new dependencies. Test names start with the plan ID.
- A case the app fails today is a `todo` test: it runs and shows as `⚠ … # Known: …` or `# NEW: …`, but does not fail the run. When the bug is fixed, delete `{ todo }` so the test guards against it coming back.
- Where the plan said "Decide", the test is named `(pins current behaviour)` and asserts what happens today. Change it once you decide.
- `tests/helpers/db.ts` builds the database once per file (all 28 migrations plus the demo fixtures, about 1 second). Each test gets its own copy (about 0.25 seconds). It links the cashier, manager, kitchen, owner and super-admin logins, adds a second outlet, and can add a second tenant B. `tests/db/posFlows.ts` has helpers for making sales.
- Next.js and Supabase are replaced by fakes in `tests/unit/serverActions.test.ts` and `proxySession.test.ts` (`mock.module`, keyed by file URL so the `@/` imports resolve to the same mock).

**Files and results**

| File | Plan IDs | Tests | Pass | Todo |
|---|---|---|---|---|
| `tests/unit/gstEngine.test.ts` | CT-TAX | 14 | 14 | — |
| `tests/unit/checkoutTotals.test.ts` | CT-TOT | 6 | 6 | — |
| `tests/unit/collections.test.ts` | CT-COL, CT-GSTR | 13 | 13 | — |
| `tests/unit/taxInvoice.test.ts` | CT-RCPT | 3 | 3 | — |
| `tests/unit/utils.test.ts` | CT-UTIL | 2 | 2 | — |
| `tests/unit/provisionStaff.test.ts` | CT-STAFF | 5 | 5 | — |
| `tests/unit/billingNotice.test.ts` | CT-BILL | 4 | 4 | — |
| `tests/unit/razorpay.test.ts` | CT-RZP-U | 5 | 5 | — |
| `tests/unit/csvExport.test.ts` | CT-CSV | 4 | 4 | — |
| `tests/unit/orderService.test.ts` | CT-PEND | 11 | 11 | — |
| `tests/unit/store.test.ts` | CT-STORE | 22 | 22 | — |
| `tests/unit/proxySession.test.ts` | CT-MW | 7 | 7 | — |
| `tests/unit/healthRoute.test.ts` | health route | 2 | 2 | — |
| `tests/unit/serverActions.test.ts` | CT-ACC, CT-ACT, CT-CB | 22 | 22 | — |
| `tests/db/checkoutParity.test.ts` | CT-PAR | 11 | 11 | — |
| `tests/db/posCheckout.test.ts` | CT-CHK | 20 | 20 | — |
| `tests/db/posRefund.test.ts` | CT-REF | 11 | 11 | — |
| `tests/db/posTicket.test.ts` | CT-TKT | 15 | 15 | — |
| `tests/db/invoiceCounter.test.ts` | CT-INV | 7 | 7 | — |
| `tests/db/businessInvoice.test.ts` | CT-B2B | 7 | 7 | — |
| `tests/db/planLimits.test.ts` | CT-PLAN | 10 | 10 | — |
| `tests/db/razorpayBilling.test.ts` | CT-RZP | 7 | 7 | — |
| `tests/db/workspaceAndSession.test.ts` | CT-WSP, CT-SES | 20 | 20 | — |
| `tests/db/preferencesAndCatalog.test.ts` | CT-PREF, CT-CAT | 18 | 18 | — |
| `tests/db/pickupAndStaff.test.ts` | CT-PICK, CT-STF | 16 | 16 | — |
| `tests/db/platformAdmin.test.ts` | CT-ADM | 15 | 15 | — |
| `tests/db/rowLevelSecurity.test.ts` | CT-RLS | 15 | 15 | — |
| **Total** | | **292** | **292** | **0** |

`npm test` adds the 5 original suites as one passing test each: 297 tests, 297 pass, 0 todo.

Findings 3, 4 and the silently dropped GSTIN are now confirmed by `CT-ACT-09`, `10` and `11`; the staff rollback gap by `CT-STAFF-03` (fixed with finding 32). The new findings are 16 to 26 in section 0.2.

**Source changes.** The CSV cell-escaping helper moved unchanged from `features/reports/ReportsPage.tsx` to `lib/reports/csv.ts` so it can be tested. Finding 1 was then fixed in `lib/tax/checkoutTotals.ts` and migration `00029`, findings 18, 19, 27, SEC-18 and the PIN part of 21 in migration `00030`, finding 16 in `store/index.ts`, finding 17 in migration `00031`, findings 5, 20, 26, 29 and 30 in migration `00032`, and finding 31 in migration `00033` with `lib/tax/gstin.ts`, `lib/tax/taxInvoice.ts` and `features/pos/BusinessInvoiceDialog.tsx` (see section 0.2).

**Where the tables above were wrong** (the tests follow the real behaviour)

| ID | Plan said | Actually |
|---|---|---|
| CT-PEND-03, CT-STORE-06 | `Today's`, `today's` | The messages use a curly apostrophe: `Today’s`, `today’s` |
| CT-STORE-08 | "the two matching error messages" | "Add an item before checkout." and "Cash tendered must cover the full amount." Both are thrown before any network call |
| CT-STORE-15 | Persisted demo state | Done by `persistState()` under `sign_laban_pos_v2`, not a Zustand `persist` option |
| CT-CSV-03 | Quoted when it contains a quote, comma or line break | Every cell is always quoted |
| CT-UTIL-02 | `1,00,000` | `formatINR` gives `₹1,00,000.00` |
| CT-STAFF-01 | Rejected | Rejected with the validation library's message, not a fixed string |
| CT-REF-05 | Credit note `CN/26/…` | It continues the shared counter, so the first one is `CN/26/000002` |
| CT-TKT-10 | Bump a refunded order's ticket | Impossible: a refund always cancels the ticket. The test checks that, and that the order stays `refunded` |
| CT-TKT-13, 14 | Plan messages | Those come from `pos_ticket`. The kitchen screen calls `pos_set_ticket_item_ready`, which says "Ticket item is no longer active" in both cases |
| CT-CHK-17 | "Refused" | "Payment reference must be 80 characters or fewer"; "Cash tendered must cover the full amount" |
| CT-WSP-09 | 42501 | "Active outlet access required" |
| CT-WSP-10 | Only bumped tickets completed today | Correct, and tickets that are not bumped appear in every view however old |
| CT-PREF-01, 02 | 42501 | "Outlet settings permission required"; "Tax configuration permission required". A manager is refused only when a tax value actually changes |
| CT-PREF-04 | Rate −1 and 101 refused | Refused only while GST is on ("GST registration, tax rate, and outlet state must agree"); with GST off a rate of 101 is saved |
| CT-STF-01 | Refused | "Staff invitation permission required" |
| CT-STF-08 | Pending invites deleted | Only invites for that outlet; the tenant membership stays if the person works at another outlet |
| CT-SES-05, 06 | Super admin | Reaches suspended tenants too; only archived tenants are excluded |
| CT-RLS-03 | Known open: SEC-05, SEC-06 | Passes: other outlets' orders and invoices are hidden. See the SEC-05 note in 0.2; SEC-06 is `CT-RLS-03c` |
| CT-ADM-02 | "An audit reason is required" | `manage_platform_tenant` says "A reason of 1–500 characters is required" |
| CT-ADM-03 | Actor | A super admin has no profile, so the actor is in `metadata.auth_user_id`, not `actor_profile_id` |

---

# Part B — Automated testing

Tests that drive the running app or a real database and run without you. None exist yet.

## B.1 Pipeline today

`.github/workflows/checks.yml` runs on every push and pull request: install, `npm test`, lint, type check, build. It has no browser tests, no real PostgreSQL, no coverage report and no test artifacts.

## B.2 Changes to the harness

| ID | P | Change | Why |
|---|---|---|---|
| AT-HAR-01 | P1 | Move the suites to a test runner (`node --test`, or Vitest) | Named tests, filters, and every failure reported instead of only the first. **Done** (`node --test`) |
| AT-HAR-02 | P1 | Split `posOperations` into one file per database function, sharing a helper that builds the database | One failure no longer hides the rest. **Done** for new tests (`tests/helpers/db.ts`, one file per function); `posOperations.test.mjs` itself is unchanged |
| AT-HAR-03 | P2 | Coverage report with a floor on `lib/` and `services/` | Shows the gaps in A.2 closing |
| AT-HAR-04 | P2 | Upload test results and Playwright traces as CI artifacts | A failed run can be diagnosed without re-running |
| AT-HAR-05 | P2 | Add a fixture for a second tenant | Needed by every isolation test. **Done** (`createTestDatabase({ secondTenant: true })`) |
| AT-HAR-06 | P3 | Add `npm audit` and a secret scan to CI | Cheap, catches regressions |

## B.3 Browser tests (Playwright against a local Supabase stack with `seed:demo`)

Each test signs in through the real login page unless stated. Run at 1440 px by default.

| ID | P | Scenario | Passes when |
|---|---|---|---|
| AT-E2E-01 | P1 | Sign in as each of the five roles | Each lands on its home route (section 1.2) |
| AT-E2E-02 | P1 | Route matrix: every role opens every route in `MT-RBAC-01` | Each cell matches |
| AT-E2E-03 | P1 | Signed out, open each protected route | Redirect to `/login` |
| AT-E2E-04 | P1 | Wrong password | "Unable to sign in with those credentials." |
| AT-E2E-05 | P1 | Cash sale of QA Tea with "Exact" | Success modal shows a token; total ₹209 |
| AT-E2E-06 | P1 | Card sale and UPI sale | Saved; payment mode shown in Today's Orders |
| AT-E2E-07 | P1 | Sale with a required add-on | "Add to Cart" disabled until chosen; total ₹240 for Large |
| AT-E2E-08 | P1 | After a sale, a second browser signed in as kitchen | The ticket appears in "Incoming" within 6 seconds |
| AT-E2E-09 | P1 | Kitchen: Start Prep → Mark Ready → Collected | Ticket moves through the lanes, then leaves the board |
| AT-E2E-10 | P1 | Pickup board in a third, signed-out browser | Token under "Preparing", then "Ready for pickup", then gone |
| AT-E2E-11 | P1 | Refund a cash order with manager credentials | Order shows cancelled; "Record refund" gone; ticket gone from the kitchen |
| AT-E2E-12 | P1 | Refund a card order with no reference | "Enter the refund reference from the payment provider or terminal" |
| AT-E2E-13 | P1 | Refund with the cashier's own credentials | "Refund approval requires a supervisor assigned to this outlet" |
| AT-E2E-14 | P1 | Abort the checkout request, reload | "Finish previous checkout" panel; Resume saves exactly one order |
| AT-E2E-15 | P1 | Let the checkout request reach the server but drop the response, reload, Resume | Still exactly one order, one payment, one ticket |
| AT-E2E-16 | P1 | Corrupt the saved record in `localStorage` | "Clear unreadable checkout" appears; the register is locked until cleared |
| AT-E2E-17 | P2 | Mark QA Bun out of stock from the kitchen | "Sold Out" on the POS within 13 seconds; checkout by API refused |
| AT-E2E-18 | P2 | Manager adds a product with an image | Appears on the POS with its photo |
| AT-E2E-19 | P2 | Manager changes a price while it sits in a cashier's cart | Checkout refused with "Menu prices or taxes changed…" |
| AT-E2E-20 | P2 | Owner adds a cashier; that cashier signs in | Lands on `/pos` |
| AT-E2E-21 | P2 | Manager disables that cashier while they are signed in | Their next refresh locks the screen or redirects to `/login?error=outlet` |
| AT-E2E-22 | P2 | Admin creates an owner invitation; open the link; read the email from the local mail catcher; set a password | The owner can sign in |
| AT-E2E-23 | P2 | Cashier assigned to two outlets switches outlet | Menu, orders and cart all change; nothing from the first outlet remains |
| AT-E2E-24 | P2 | Owner saves a new receipt footer | Shown on the next receipt |
| AT-E2E-25 | P2 | Manager saves a GST change | "Your outlet access does not allow this operation." |
| AT-E2E-26 | P2 | Get the pickup link, disable it | The board shows "Display disconnected. Request a new link from the outlet." |
| AT-E2E-27 | P1 | Reports: export CSV for each of the ten reports | File downloads; parses; totals equal the on-screen cards |
| AT-E2E-28 | P1 | A product named `=1+1` | The exported cell starts with `'` |
| AT-E2E-29 | P2 | GST working papers for the current month | One invoice row per GST order; one negative row per refund |
| AT-E2E-30 | P2 | Admin onboards a new owner and outlet | The new owner signs in and reaches `/owner` |
| AT-E2E-31 | P2 | Admin archives an outlet | Its staff can no longer sign in to it |
| AT-E2E-32 | P2 | Receipt in print media (`emulateMedia`) | Only the receipt is visible; width 80 mm |
| AT-E2E-33 | P2 | POS at 390, 768, 1024 and 1440 px | Add, customise, change quantity and pay all work; no horizontal scroll |
| AT-E2E-34 | P3 | Accessibility scan (axe) on every route | No critical violations |
| AT-E2E-35 | P3 | Keyboard only: "/" focuses search, Tab through a sale, Esc closes dialogs | Sale completes without a mouse |
| AT-E2E-36 | P2 | Sign out, press Back | No operational data shown |
| AT-E2E-37 | P2 | Product named `<img src=x onerror=alert(1)>`; same text in a refund reason and prep note | Shown as text everywhere; no dialog |

## B.4 API and security tests (the Supabase client against the local stack, no browser)

| ID | P | Scenario | Passes when |
|---|---|---|---|
| AT-API-01 | P1 | Anonymous key: select from every table | No rows or permission denied for all |
| AT-API-02 | P1 | Anonymous key: call every function | Only `pickup_queue` runs |
| AT-API-03 | P1 | Cashier token: insert, update and delete on products, orders, payments, invoices | All refused |
| AT-API-04 | P1 | Cashier token: `pos_refund`, `pos_catalog('product')`, `update_pos_preferences`, `invite_outlet_staff`, `disable_outlet_staff` | All refused |
| AT-API-05 | P1 | Cashier token: `pos_checkout` with a 50% discount | "Discount permission required" |
| AT-API-06 | P1 | Cashier token: `pos_checkout` with an `expectedTotal` of ₹1 | "Menu prices or taxes changed…" |
| AT-API-07 | P1 | Tenant B owner token: read and act on tenant A's outlet ID in every function | Refused or empty |
| AT-API-08 | P1 | Storage: upload to another outlet's folder; upload `.svg`; upload 6 MB; upload as cashier | All refused |
| AT-API-09 | P1 | Response headers on `/login` and `/pos` | CSP, `X-Frame-Options: DENY`, `nosniff`, referrer policy present; HSTS over HTTPS |
| AT-API-10 | P2 | Legacy `get_pos_workspace` | Decide: remove, or confirm it returns nothing the new function hides (SEC-12) |
| AT-API-11 | P1 | A disabled staff member's still-valid token | Every function refuses |
| AT-API-12 | P1 | Server action `approveRefund` called directly with another outlet's order ID | "Order not found" |
| AT-API-13 | P1 | Server action `createOutletStaffAction` called by a cashier | Redirect to `/access-denied` |
| AT-API-14 | P2 | Twenty wrong-password attempts | Rate limiting engages; a correct password works afterwards |

## B.5 Concurrency and load (real PostgreSQL; PGlite cannot do this)

| ID | P | Scenario | Passes when |
|---|---|---|---|
| AT-CON-01 | P1 | Two registers, 100 checkouts each, in parallel | 200 orders; invoice numbers unique and consecutive |
| AT-CON-02 | P1 | The same sale ID sent twice at once | One order; both callers get the same receipt |
| AT-CON-03 | P1 | Two supervisors refund the same order at once | One credit note |
| AT-CON-04 | P1 | Kitchen bumps a ticket while a supervisor refunds it | Order ends `refunded`; no error left on either screen |
| AT-CON-05 | P2 | Two cooks tick different items on one ticket at once | Both ticks kept |
| AT-CON-06 | P2 | Checkout while a manager edits that product | Either the old price is honoured or the checkout is refused; never a mixed total |
| AT-CON-07 | P2 | 50 sign-ins within 5 seconds | All succeed within the retry window |
| AT-CON-08 | P2 | Workspace call with 10,000 orders today, and with 500,000 in history | Counter view stays under a set time; reports view time recorded |
| AT-CON-09 | P3 | 20 kitchen screens polling for an hour | Database connections stay under the pool limit |

## B.6 CI layout

| Stage | Runs | When | Blocks merge |
|---|---|---|---|
| 1. Static | lint, types, audit | every push | yes |
| 2. Code tests | Part A | every push | yes |
| 3. Build | `npm run build` | every push | yes |
| 4. Browser + API | B.3 P1 cases, B.4 | every pull request | yes |
| 5. Full browser | all of B.3 at four widths | nightly | no; report |
| 6. Concurrency + load | B.5 | nightly, and before each release | no; report |
| 7. Staging smoke | sign-in, one sale, one refund against staging | after each deploy | alert |

---

# Part C — Manual test cases

Work top to bottom on the test database from section 1. Fill the last column with ✓ or ✗ and note the build you tested. Sections C.1–C.8 are the minimum before any release.

## C.1 Sign-in and session — `MT-AUTH`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-AUTH-01 | P1 | Open `/login`. | Heading "Welcome back"; fields "Work Email Address" and "Password"; button "Sign in". | |
| MT-AUTH-02 | P1 | Sign in as cashier. | Lands on `/pos`. | |
| MT-AUTH-03 | P1 | Sign in as kitchen, manager, owner, admin in turn. | `/kds`, `/manager`, `/owner`, `/admin`. | |
| MT-AUTH-04 | P1 | Correct email, wrong password. | "Unable to sign in with those credentials." | |
| MT-AUTH-05 | P1 | An email that does not exist. | The same message as `MT-AUTH-04`; nothing reveals whether the account exists. | |
| MT-AUTH-06 | P2 | Leave both fields empty; then type `abc` as the email. | The browser blocks submission both times. | |
| MT-AUTH-07 | P2 | Toggle the eye icon. | Password shows and hides; the label switches between "Show password" and "Hide password". | |
| MT-AUTH-08 | P1 | Sign in as a user whose outlet membership is disabled (do `MT-STAFF-14` first). | "Your account has no active outlet assignment." and you stay signed out. | |
| MT-AUTH-09 | P2 | Open `/login?error=outlet`, `/login?error=recovery`, `/login?reset=success`. | The three matching banners; the last one is green. | |
| MT-AUTH-10 | P2 | Open `/login?error=<script>alert(1)</script>`. | No banner, no dialog. | |
| MT-AUTH-11 | P2 | Click "Forgot password?", submit your email. | "Password reset instructions have been sent to your registered email address." An email arrives. | |
| MT-AUTH-12 | P1 | Open the reset link in the same browser. | "Choose a new password" page. | |
| MT-AUTH-13 | P1 | Enter two different passwords; then a 7-character password. | "Use matching passwords of at least eight characters and try again." | |
| MT-AUTH-14 | P1 | Enter a valid new password twice. | Signed out; `/login` shows "Password updated. Sign in with your new password." The old password no longer works. | |
| MT-AUTH-15 | P2 | Open the reset link in a different browser. | `/login` with "This sign-in or recovery link could not be opened…" | |
| MT-AUTH-16 | P2 | Use the same reset link a second time. | Refused. | |
| MT-AUTH-17 | P1 | While signed in as cashier, open `/auth/reset` directly. | Decide whether this should ask for the current password. **Known:** it lets any signed-in user set a new one without it. | |
| MT-AUTH-18 | P1 | Account menu → "Sign Out". | Back on `/login`. | |
| MT-AUTH-19 | P1 | After signing out, press Back, then open `/pos` directly. | No menu or orders visible; redirected to `/login`. | |
| MT-AUTH-20 | P2 | Sign in, close the browser, reopen `/pos`. | Still signed in. | |
| MT-AUTH-21 | P2 | Sign in on two tabs; sign out on one; act on the other. | The second tab stops working and returns to `/login` on its next request. | |
| MT-AUTH-22 | P2 | While signed in, open `/login`. | Note the behaviour. **Known:** the form shows again; there is no redirect. | |
| MT-AUTH-23 | P3 | In a production build, look for "Fill development demo login". | Not present. | |
| MT-AUTH-24 | P3 | Look at the email placeholder. | **Known:** it reads `name@daybreak.test`, while the seeded accounts use `@tikkit.test`. | |

## C.2 Routing and permissions — `MT-RBAC`

**MT-RBAC-01 (P1).** Sign in as each role and type each address. ✓ = page loads; ✗ = "Access restricted" page.

| Route | Cashier | Kitchen | Manager | Owner | Admin |
|---|---|---|---|---|---|
| `/pos` | ✓ | ✗ | ✓ | ✓ | ✓ |
| `/orders` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/kds` | ✗ | ✓ | ✓ | ✓ | ✓ |
| `/manager` | ✗ | ✗ | ✓ | ✓ | ✓ |
| `/owner` | ✗ | ✗ | ✓ | ✓ | ✓ |
| `/owner/reports` | ✗ | ✗ | ✓ | ✓ | ✓ |
| `/settings` | ✗ | ✗ | ✓ | ✓ | ✓ |
| `/setup` | ✗ | ✗ | ✓ | ✓ | ✓ |
| `/admin` | ✗ | ✗ | ✗ | ✗ | ✓ |

The admin reaches outlet pages as a stand-in owner of the default active outlet.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-RBAC-02 | P1 | Signed out, open each route in the table. | All redirect to `/login`. | |
| MT-RBAC-03 | P1 | Signed out, open `/pickup`, `/join`, `/ui-kit`, `/access-denied`. | All load without signing in. | |
| MT-RBAC-04 | P2 | On the "Access restricted" page, click "My workspace", then "Switch account". | Your home page; then `/login`. **Known:** "Switch account" does not sign you out. | |
| MT-RBAC-05 | P1 | As each role, open the account menu. | "Authorized Modules" lists only what that role can open. | |
| MT-RBAC-06 | P2 | As kitchen, open `/orders` and click "POS Counter". | **Known:** the link is shown and leads to "Access restricted". | |
| MT-RBAC-07 | P1 | As owner, open `/admin/tenants/<any id>`. | "Access restricted". | |
| MT-RBAC-08 | P2 | As admin, open `/admin/tenants/not-a-uuid`. | Not-found page. | |
| MT-RBAC-09 | P2 | Open `/admin/login`. | Redirects to `/login`. | |
| MT-RBAC-10 | P2 | In a production build, open `/demo/admin`. | Not-found page. | |
| MT-RBAC-11 | P2 | Open `/no-such-page` signed out and signed in. | `/login`; then the not-found page. | |
| MT-RBAC-12 | P1 | Grant a cashier a permission override in the database (for example `kds.access`), then refresh. | `/kds` opens for that cashier only. | |
| MT-RBAC-13 | P1 | Revoke `orders.view` from one cashier by override. | `/orders` shows "Access restricted" for them. | |

## C.3 Counter: menu and cart — `MT-POS`

Signed in as cashier on `/pos`.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-POS-01 | P1 | Open the page. | Title "POS Express Counter"; category chips; products with photo, name and price; cart says "Tap a menu item to start this order." | |
| MT-POS-02 | P2 | Type in "Search menu…". | List filters by name and description; "Clear" appears. | |
| MT-POS-03 | P2 | Press "/". | Search gains focus. | |
| MT-POS-04 | P2 | Search for `zzzz`. | "No matching items" with "Show all items". | |
| MT-POS-05 | P2 | Click each category chip. | List and heading change; "All items" restores everything. | |
| MT-POS-06 | P2 | Click the round "Reset Filters" icon. | Category back to All; search cleared. | |
| MT-POS-07 | P1 | Tap QA Bun. | One line in the cart; quantity badge 1. | |
| MT-POS-08 | P1 | Tap QA Bun again. | Same line, quantity 2. | |
| MT-POS-09 | P1 | Use "Increase" and "Decrease". | Quantity and totals follow. | |
| MT-POS-10 | P1 | Decrease a quantity-1 line. | Line removed. | |
| MT-POS-11 | P3 | Raise a line to 1,000. | "Increase" disabled at 1,000. | |
| MT-POS-12 | P1 | Tap QA Tea (has add-ons). | "Customize item" dialog; "QA Size" shows "Required: 1–1". | |
| MT-POS-13 | P1 | Without choosing a size, look at "Add to Cart". | Disabled. | |
| MT-POS-14 | P1 | In "QA Extras" (max 2) tap three items. | The third tap is ignored. | |
| MT-POS-15 | P1 | Choose Large, one extra, quantity 2, "Add to Cart". | Line shows the unit price with add-ons and "Toppings: …". | |
| MT-POS-16 | P2 | Add QA Tea again with the same choices; then with different choices. | Same choices merge into the line; different choices make a new line. | |
| MT-POS-17 | P2 | In the dialog press Esc, then reopen and click X. | Dialog closes both ways; nothing added. | |
| MT-POS-18 | P1 | Mark QA Bun out of stock (`MT-86-02`), wait 12 seconds. | Card shows "Sold Out" and cannot be tapped. | |
| MT-POS-19 | P1 | Mark one add-on out of stock. | It shows "Sold out" in the dialog and cannot be picked. | |
| MT-POS-20 | P2 | Click the "Add-ons" chip and add an add-on on its own. | It sells as a standalone item. | |
| MT-POS-21 | P1 | Build each cart in section 1.5. | Subtotal, tax line and Total match the table. | |
| MT-POS-22 | P2 | Look at the tax line. | "Total sales tax (GST 5%)". With GST off: "Tax — Non-GST (₹0.00)". | |
| MT-POS-23 | P3 | Look for a way to remove a line, clear the cart, add a note, or apply a discount. | **Known:** none exists. Lines go only by decreasing to zero. | |
| MT-POS-24 | P3 | Look at the header subtitle. | **Known:** always "Counter 01". | |
| MT-POS-25 | P2 | Click "Today's Sales: ₹X". | Revenue panel; total equals today's paid orders minus refunds; UPI + cash + card equals the total. | |
| MT-POS-26 | P3 | In that panel press Esc. | **Known:** nothing happens although the button says "Close (Esc)". | |
| MT-POS-27 | P2 | An outlet with no products. | "Menu is empty" with "Add a menu item from menu management to start selling." | |

## C.4 Payment and checkout — `MT-PAY`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-PAY-01 | P1 | Empty cart. | Button reads "Checkout" and is disabled. | |
| MT-PAY-02 | P1 | Add QA Tea, select Cash, tap "Exact", tap Checkout. | "Order Successful!"; "Token #N created · Order queued in kitchen"; total ₹209. | |
| MT-PAY-03 | P1 | Add QA Tea, select Cash, leave "Cash tendered" empty, tap Checkout. | The sale should go through or the field should say what is missing. **Known:** "Cash tendered must cover the full amount." although the placeholder shows the total. | |
| MT-PAY-04 | P1 | Enter ₹200 for a ₹209 cart. | "Cash tendered must cover the full amount." No order created. | |
| MT-PAY-05 | P1 | Enter ₹500. | "Change Return: ₹291". After checkout the receipt shows tendered 500 and change 291. | |
| MT-PAY-06 | P2 | Look at the quick buttons for a ₹209 cart. | "Exact", "₹500", "₹1000", "₹2000"; none below the total. | |
| MT-PAY-07 | P1 | Tap "Exact" for QA Tea, then add QA Bun, then Checkout. | The tendered amount should follow the new total. **Known:** it stays at 209 and checkout fails. | |
| MT-PAY-08 | P1 | Add QA Tea, select UPI, Checkout. | Saved; payment mode UPI. | |
| MT-PAY-09 | P1 | Add QA Tea, select Card, Checkout. | Saved; payment mode Card. | |
| MT-PAY-10 | P1 | Look for a reference field for UPI or card. | **Known:** none. Decide whether a reference must be captured (SEC-07). | |
| MT-PAY-11 | P1 | As admin, turn off Card for the outlet (`MT-ADM-19`). Wait 12 seconds. | Card button disabled on the POS. | |
| MT-PAY-12 | P1 | Turn off all three. | "No payment method enabled"; checkout impossible. | |
| MT-PAY-13 | P2 | Make a card sale, reload. | Note which mode is preselected. It should follow the outlet default. | |
| MT-PAY-14 | P1 | Tap Checkout twice quickly. | One order only; the button shows "Saving order…" and is disabled. | |
| MT-PAY-15 | P1 | With QA Tea in the cart, have the manager change its price, then Checkout within 12 seconds. | "Menu prices or taxes changed. Review the cart and try again." No order. After the next refresh the cart shows the new price. | |
| MT-PAY-16 | P1 | With QA Bun in the cart, have the kitchen mark it out of stock, then Checkout. | "An item is no longer available". No order. | |
| MT-PAY-17 | P2 | With the cart filled and focus on the page body, press Enter. | Checkout runs. | |
| MT-PAY-18 | P3 | Tap a product card, then press Enter. | **Known:** adds the product again instead of checking out. | |
| MT-PAY-19 | P1 | After a sale, check the success panel. | Order number, "Takeaway", "Guest", payment method, items, totals. | |
| MT-PAY-20 | P1 | Click "Start New Order". | Cart empty; tender cleared; ready for the next sale. | |
| MT-PAY-21 | P1 | Make three sales in a row. | Token numbers rise by one each time. | |
| MT-PAY-22 | P1 | Turn GST off for the outlet (owner, `MT-SET-06`), sell QA Paise. | Total ₹39.95; no tax; receipt headed "TOKEN RECEIPT"; no invoice number. | |
| MT-PAY-23 | P1 | Sell 20 different lines in one order. | Saved; receipt lists all 20. | |
| MT-PAY-24 | P2 | Sell an order of ₹0 (a ₹0 product). | Saved with no error. | |

## C.5 Interrupted checkout — `MT-REC`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-REC-01 | P1 | Fill the cart. In DevTools set the network to Offline. Tap Checkout. | Error "Could not save or load the outlet data. Check your session and connection." Then a panel "Finish previous checkout" with "Resume checkout". | |
| MT-REC-02 | P1 | While that panel shows, try to tap products and payment buttons. | Menu and cart do not respond. | |
| MT-REC-03 | P1 | Go back online, tap "Resume checkout". | Success modal. Today's Orders shows exactly one order. | |
| MT-REC-04 | P1 | Fill the cart, tap Checkout, and close the tab within a second. Reopen `/pos`. | "Finish previous checkout" appears. | |
| MT-REC-05 | P1 | Tap "Resume checkout". | The receipt for the original sale. Exactly one order, one ticket and one payment exist. | |
| MT-REC-06 | P1 | Repeat `MT-REC-01`, then reload the page and restart the browser before resuming. | The panel survives both. | |
| MT-REC-07 | P1 | With a sale pending, open `/pos` in a second tab. | The second tab also shows the panel. | |
| MT-REC-08 | P1 | Resume in one tab, then look at the other. | The panel clears there too. | |
| MT-REC-09 | P1 | With a sale pending as cashier A, sign out and sign in as cashier B on the same browser. | B sees no pending sale. A sees it again on return. | |
| MT-REC-10 | P1 | In DevTools → Application → Local Storage, edit the `tikkit:pending-sale:…` value to `{bad`. Reload. | "The saved checkout is unreadable. Review Today's Orders before clearing it." with "Clear unreadable checkout". | |
| MT-REC-11 | P1 | Click "Clear unreadable checkout". | Register usable again. | |
| MT-REC-12 | P1 | Trigger a refusal (`MT-PAY-15`), then reload. | No pending panel; the cart is still there before reload. | |
| MT-REC-13 | P2 | Look for a way to discard a readable pending sale. | **Known:** there is none. The only way forward is Resume. Decide whether a supervised discard is needed. | |
| MT-REC-14 | P1 | With a sale pending, have the manager change the price of an item in it, then Resume. | Note the outcome. The sale should either complete at the original total or be clearly refused and cleared. | |

## C.6 Receipts and printing — `MT-PRN`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-PRN-01 | P1 | Complete a GST sale; click "Reprint Bill". | Print dialog shows only the receipt, 80 mm wide. | |
| MT-PRN-02 | P1 | Read the printed receipt. | Store name, legal name (if different), address, GSTIN (even with "Show GSTIN on receipt" off), FSSAI, "TAX INVOICE", token, "Invoice No (Rule 46)" as `INV/26/…`, service mode and SAC, "Place of Supply: Karnataka (29)", "Reverse Charge: No", cashier name, items with add-ons, Subtotal, Taxable Value, "CGST @ 2.5%", "SGST @ 2.5%", Rounding, Total, payment method, "Authorised Signatory", footer. | |
| MT-PRN-03 | P1 | Check the arithmetic on paper against section 1.5. | Matches to the paisa. | |
| MT-PRN-04 | P1 | Cash sale. | "Tendered / Change" line present and correct. | |
| MT-PRN-05 | P2 | Turn on "Auto-Print Thermal Receipt" (admin), make a sale. | Print dialog opens by itself about half a second after the success modal. | |
| MT-PRN-06 | P2 | With auto-print off. | No dialog; the pill reads "Use Reprint Bill to print a receipt". | |
| MT-PRN-07 | P2 | Turn on "Print Guest WiFi credentials" with a password; sell. | "Guest WiFi:" on the receipt. Turn it off: the line is gone on new receipts. | |
| MT-PRN-08 | P1 | Change the receipt footer, then reprint an order made before the change. | The old receipt keeps its original footer. | |
| MT-PRN-09 | P1 | Print a 25-line order on the thermal printer. | Every line prints. **Check:** the item list may be clipped to a short scroll area. | |
| MT-PRN-10 | P1 | Reprint a refunded order. | Shows "Credit Note (Sec 34)" with a `CN/26/…` number. | |
| MT-PRN-11 | P2 | Cancel the print dialog. | The sale is unaffected and can be reprinted from Today's Orders. | |
| MT-PRN-12 | P2 | Printer out of paper mid-print. | Reprint later produces the same token and invoice number; no new sale. | |
| MT-PRN-13 | P2 | POS → "Today's Sales" → "Print Daily Summary". | A slip headed "DAILY CASHIER REVENUE SUMMARY" with the same figures as the panel. | |
| MT-PRN-14 | P3 | Sell dine-in at table T4, then takeaway; read the service line. | "Dine-in · Table T4 · SAC 996331", then "Takeaway · SAC 996331" (finding 31). | |
| MT-PRN-15 | P1 | Add an item; click "Business invoice (GSTIN)"; enter GSTIN `27AAPFU0939F1ZV`, a business name and address; sell. | The cart shows "Bill to <name> <GSTIN>". The receipt has a "Billed To" block with name, address and GSTIN; the next sale starts as "Walk-in customer". | |
| MT-PRN-16 | P1 | In the same dialog enter `27AAPFU0939F1ZW` (last character changed), or leave the address empty. | Refused with a message; nothing is billed. | |
| MT-PRN-17 | P2 | Reports → GST working papers for this month. | The business sale shows Supply "B2B" with the buyer's GSTIN; other sales show "B2C". | |

## C.7 Today's orders — `MT-ORD`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-ORD-01 | P1 | Open `/orders` after several sales. | "N orders recorded today"; newest first. | |
| MT-ORD-02 | P2 | Search a token number, then a customer name. | List filters. | |
| MT-ORD-03 | P2 | Use each status chip and the payment select. | List filters; combining them narrows further. | |
| MT-ORD-04 | P2 | Filter to nothing. | "No matching orders" with "Clear filters". | |
| MT-ORD-05 | P2 | A new outlet with no sales. | "No orders yet today" / "Completed checkouts appear here." | |
| MT-ORD-06 | P1 | Click an order. | Side panel with type, customer, payment mode, status, items and totals matching the receipt. | |
| MT-ORD-07 | P1 | Click the printer icon; click "Reprint Bill". | Receipt dialog; prints the original receipt. | |
| MT-ORD-08 | P3 | Set GST to 12% (owner), make a sale, open its detail. | **Known:** labels still read "CGST (2.5%)" and "SGST (2.5%)". | |
| MT-ORD-09 | P1 | Make a sale on another register. | Appears here within 12 seconds without reloading. | |
| MT-ORD-10 | P1 | Look at yesterday's order (section 1.3). | Not listed. | |
| MT-ORD-11 | P2 | At 390 px. | Orders show as cards, not a table. | |
| MT-ORD-12 | P3 | In the receipt dialog press Enter. | **Known:** the button says "Next Customer [Enter]" but Enter reprints. | |

## C.8 Refunds — `MT-REF`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-REF-01 | P1 | As cashier, open a paid cash order → "Record refund". | Dialog "Authorize refund" / "Refund Token #N (₹total)". | |
| MT-REF-02 | P1 | Submit with empty fields. | Blocked. | |
| MT-REF-03 | P1 | Enter the cashier's own email and password, with a reason. | "Refund approval requires a supervisor assigned to this outlet". | |
| MT-REF-04 | P1 | Manager email, wrong password. | "Supervisor sign-in failed. Check the credentials and try again." Password field cleared. | |
| MT-REF-05 | P1 | Manager email and password, reason "Wrong item". | Dialog closes. Order status "cancelled". "Record refund" no longer offered. | |
| MT-REF-06 | P1 | After `MT-REF-05`, check the cashier is still signed in as the cashier. | Yes. The supervisor is not signed in on this terminal. | |
| MT-REF-07 | P1 | Refund a UPI order with no reference. | "Enter the refund reference from the payment provider or terminal". | |
| MT-REF-08 | P1 | Same, with reference `UPI-REV-123`. | Refund recorded. | |
| MT-REF-09 | P1 | Refund an order whose ticket is still on the kitchen board. | The ticket leaves the kitchen board and the pickup board within their refresh times. | |
| MT-REF-10 | P1 | Reprint the refunded order. | Credit note number shown. | |
| MT-REF-11 | P1 | In the database, check `credit_notes`, `payments`, `audit_logs`. | One credit note equal to the invoice; payment `refunded` with reference and approver; one `order.refunded` audit row naming the supervisor. | |
| MT-REF-12 | P1 | Two tabs open on the same order; refund in both. | One credit note only; the second attempt closes quietly. | |
| MT-REF-13 | P1 | Note the last invoice number, refund an order, make a new sale. | **Known:** the new invoice skips a number, because the credit note took it. Confirm with your accountant whether the series may have gaps. | |
| MT-REF-14 | P1 | Refund using a manager from a different outlet. | "Refund approval requires a supervisor assigned to this outlet". | |
| MT-REF-15 | P1 | Refund using a manager who has been disabled. | Refused. | |
| MT-REF-16 | P2 | Reason of 501 characters. | Field stops at 500. | |
| MT-REF-17 | P1 | Refund yesterday's order (from Reports or by ID). | Note whether the UI offers it. Today's Orders lists only today, so there may be no way to refund an older order from the screen. | |
| MT-REF-18 | P2 | After a refund, look for a "refunded" filter or badge. | **Known:** none; refunded orders appear as "cancelled". | |
| MT-REF-19 | P1 | POS → "Today's Sales" after a cash refund. | Total and "Cash in Drawer" both drop by the refund. | |
| MT-REF-20 | P2 | In the refund dialog press Esc. | **Known:** nothing happens; use "Cancel". | |

## C.9 Kitchen display — `MT-KDS`

Signed in as kitchen on `/kds`. Keep a cashier session open in another browser.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-KDS-01 | P1 | Make a sale at the counter. | A ticket appears under "Incoming" within 6 seconds, with the same token as the receipt. | |
| MT-KDS-02 | P1 | Read the card. | Token, "Takeaway", timer, each item as "2x QA Tea" with its add-ons. | |
| MT-KDS-03 | P1 | Click "Start Prep". | Moves to "In preparation". | |
| MT-KDS-04 | P1 | Click "Mark Ready". | Moves to "Ready for pickup"; all items ticked. | |
| MT-KDS-05 | P1 | Click "Collected". | Leaves the board. Order shows "completed" in Today's Orders. | |
| MT-KDS-06 | P1 | Click "Back" on a ready ticket, then on a preparing ticket. | Returns one lane each time. | |
| MT-KDS-07 | P1 | On a two-item ticket in Incoming, tick one item. | Stays in its lane. | |
| MT-KDS-08 | P1 | Tick the second item. | Jumps to "Ready for pickup". | |
| MT-KDS-09 | P1 | Move it "Back", un-tick one item. | In "In preparation" with one item un-ticked. | |
| MT-KDS-10 | P2 | Drag a card from Incoming to Ready with a mouse. | Moves. | |
| MT-KDS-11 | P1 | Drag a card on a touchscreen. | **Check:** dragging may not work by touch; the buttons must be enough. | |
| MT-KDS-12 | P2 | Arrow keys, Space, R. | Selection moves; Space advances; R recalls the last collected ticket. | |
| MT-KDS-13 | P2 | Set "Station" to Grill. | Only tickets with a Grill item; the header count follows. | |
| MT-KDS-14 | P2 | Reload. | Station filter back to "All stations". | |
| MT-KDS-15 | P1 | Leave a ticket in Incoming for over 12 minutes. | Timer turns red and the card is highlighted. A ready ticket never turns red. | |
| MT-KDS-16 | P2 | Click a token to open the drawer. | Item lines, portions, station breakdown, and a button "Start cooking" / "Mark ready" / "Bump ticket". | |
| MT-KDS-17 | P2 | Drawer → "…" → "Mark as rush". | Card gains a red border. "Remove rush priority" clears it. | |
| MT-KDS-18 | P1 | Drawer → "…" → "Cancel ticket...". Approve with manager credentials and a reason. | Ticket gone; order refunded; credit note issued. | |
| MT-KDS-19 | P1 | Try to cancel a ticket that was already collected. | "Ticket is no longer active". | |
| MT-KDS-20 | P2 | Click "Sound off", then advance a ticket. | The tone should stop. **Known:** the toggle has no effect. | |
| MT-KDS-21 | P1 | With sound on, make a new sale and listen. | A chime should announce it. **Known:** there is none. | |
| MT-KDS-22 | P2 | "…" → "Add preparation note", save "No onions". | The note should show on the card. **Known:** it is saved but shown nowhere. | |
| MT-KDS-23 | P2 | "…" → "Hold ticket". | **Known:** plays a sound and does nothing else. | |
| MT-KDS-24 | P1 | "Print ticket". | 80 mm slip headed "KITCHEN ORDER TICKET (KOT)" with items. **Known:** add-ons, table, rush and note are missing. | |
| MT-KDS-25 | P2 | Click "Bumped History". | Today's collected tickets; search works; "Recall ticket" returns one to Ready. | |
| MT-KDS-26 | P3 | Read the "Prep time" column. | **Known:** every row says "08:12". | |
| MT-KDS-27 | P3 | Read an item with an add-on. | **Known:** shows a double plus, "++Large". | |
| MT-KDS-28 | P1 | Two kitchen screens: click "Start Prep" on the same ticket on both within a second. | Ticket ends in "In preparation", not "Ready". | |
| MT-KDS-29 | P1 | Two kitchen screens: act on one. | The other follows within 6 seconds. | |
| MT-KDS-30 | P1 | Go offline, click "Start Prep". | Banner with "Could not save or load the outlet data…"; the card does not move. | |
| MT-KDS-31 | P2 | Stay offline for 10 seconds. | "Live updates paused · …" with "Reconnect". Timers stop updating. | |
| MT-KDS-32 | P2 | No tickets at all. | "All caught up", "Station idle", "Counter clear". | |
| MT-KDS-33 | P2 | At 390 px. | Lane tabs "Incoming (n)", "Preparing (n)", "Ready (n)". | |
| MT-KDS-34 | P1 | Leave a ticket un-collected overnight. | Still on the board next morning. | |
| MT-KDS-35 | P2 | Thirty open tickets. | Board scrolls and stays responsive. | |

## C.10 Out-of-stock (86) — `MT-86`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-86-01 | P2 | Kitchen → "Stock (n sold out)". | "Kitchen 86 / Line Availability" dialog listing dishes. | |
| MT-86-02 | P1 | Click "In Stock" on QA Bun. | Becomes "86'd (OOS)"; the button count rises. | |
| MT-86-03 | P1 | Watch the POS. | "Sold Out" within 12 seconds. | |
| MT-86-04 | P1 | Click "86'd (OOS)" again. | Back on sale within 12 seconds. | |
| MT-86-05 | P2 | Search and station chips in the dialog. | Filter the list. | |
| MT-86-06 | P2 | Try a tenant-wide product, if one exists. | "This item is managed at tenant level or is unavailable". **Check:** the message may sit behind the dialog. | |
| MT-86-07 | P2 | Manager → Menu → availability pill. | Same effect as the kitchen toggle. | |

## C.11 Pickup board — `MT-PICK`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-PICK-01 | P1 | Owner → Settings → "Pickup display" → "Get display link". | A link `…/pickup#<id>` and "Open this link in the pickup screen's browser." | |
| MT-PICK-02 | P1 | Open the link in a signed-out browser. | Outlet name; lanes "Preparing" and "Ready for pickup". | |
| MT-PICK-03 | P1 | Make a sale. | Its number appears under "Preparing" within 3 seconds, without "Token #". | |
| MT-PICK-04 | P1 | Kitchen: "Start Prep". | Stays under "Preparing". | |
| MT-PICK-05 | P1 | Kitchen: "Mark Ready". | Moves to "Ready for pickup". | |
| MT-PICK-06 | P1 | Kitchen: "Collected". | Disappears. | |
| MT-PICK-07 | P1 | Refund an order that is on the board. | Disappears. | |
| MT-PICK-08 | P1 | Inspect the network response in DevTools. | Only the outlet name and, per ticket, a token and a ready flag. No names, items or prices. | |
| MT-PICK-09 | P1 | Open `/pickup` with no `#…`; with `#abc`. | "Open the display link from outlet settings." | |
| MT-PICK-10 | P1 | Open `/pickup#` followed by a random valid-looking ID. | "Display disconnected. Request a new link from the outlet." | |
| MT-PICK-11 | P1 | Click "Disable display link" in Settings. | The board shows "Display disconnected…" within 3 seconds. | |
| MT-PICK-12 | P1 | Click "Get display link" again. | A new link. The old one stays dead. | |
| MT-PICK-13 | P2 | Take the board offline for 20 seconds, then back. | "Reconnecting · order updates paused" with the last tokens still shown; recovers by itself. | |
| MT-PICK-14 | P2 | After "Display disconnected", re-enable with the same link. | **Known:** the board does not retry; it needs a reload and the new link. | |
| MT-PICK-15 | P2 | Reload Settings → "Pickup display". | **Known:** the link is not shown until "Get display link" is pressed again. | |
| MT-PICK-16 | P2 | No orders. | "No orders in preparation." and "Ready orders will appear here." | |
| MT-PICK-17 | P2 | Leave the board running for four hours on the TV. | Still updating; no memory growth or blank screen. | |
| MT-PICK-18 | P1 | As manager and as cashier, try to get the link. | Manager can; cashier cannot reach Settings. | |

## C.12 Menu management — `MT-MENU`

Signed in as manager on `/manager` → "Menu & Pricing".

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-MENU-01 | P1 | "Add Product": name, price 199, category, station, "Create Product". | Listed; on the POS within 12 seconds. | |
| MT-MENU-02 | P1 | Leave the name blank, or only spaces. | "Enter an item name, an available category and a valid price." | |
| MT-MENU-03 | P2 | Price 0; price −1; price 100000001; price 100000000. | 0 saves; the other three are refused with "Enter a valid price". | |
| MT-MENU-04 | P2 | Price 39.95. | Saved to the paisa. | |
| MT-MENU-05 | P1 | Edit a product's price. | New price on the POS after the next refresh; old orders unchanged. | |
| MT-MENU-06 | P1 | Upload a 1 MB JPEG, a PNG and a WebP. | Each shows on the POS card. | |
| MT-MENU-07 | P1 | Upload a 6 MB image; a GIF; a PDF renamed to `.jpg`. | "Select a JPEG, PNG or WebP image up to 5 MB." or "Could not read this image. Choose another file." | |
| MT-MENU-08 | P2 | Upload an SVG. | Refused. | |
| MT-MENU-09 | P2 | Edit a product that has no image and save without adding one. | No image should be stored. **Known:** a cappuccino placeholder is saved. | |
| MT-MENU-10 | P1 | Link "QA Size" to a product. | The POS dialog shows the group for that product. | |
| MT-MENU-11 | P1 | "+ New Add-on Category": name, min 1, max 1. | Created; shows "Min: 1 · Max: 1". | |
| MT-MENU-12 | P2 | Min 3, max 2; empty name. | "Enter a category name and set a maximum at least as high as the minimum." | |
| MT-MENU-13 | P1 | "+ Add Modifier Item" with a price of 30. | Listed in its category; on the POS dialog as "+₹30". | |
| MT-MENU-14 | P2 | No category chosen, or no name. | "Choose an add-on category and enter an item name." | |
| MT-MENU-15 | P1 | Click an add-on's "In Stock" pill. | "Out"; shown "Sold out" on the POS. | |
| MT-MENU-16 | P2 | Click the trash icon on an add-on and confirm. | It should be gone. **Known:** it comes back as "Out" and can be switched on again. | |
| MT-MENU-17 | P2 | Search dishes; filter by category. | List filters. | |
| MT-MENU-18 | P2 | Look for ways to delete a product, add a menu category, edit an add-on, or edit a category's limits. | **Known:** none exist. | |
| MT-MENU-19 | P1 | As cashier, open `/manager`. | "Access restricted". | |
| MT-MENU-20 | P2 | With two outlets, edit a product in outlet A. | Outlet B's menu is unchanged. | |
| MT-MENU-21 | P2 | Go offline and save a product. | A clear error; the dialog keeps what you typed. | |
| MT-MENU-22 | P3 | Name of 200 characters; name with emoji; name in Hindi or Kannada. | Saved and shown without breaking the card or the receipt. | |

## C.13 Staff — `MT-STAFF`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-STAFF-01 | P1 | Owner → `/manager` → "Staff". | Everyone at this outlet with role, contact and status. | |
| MT-STAFF-02 | P1 | "Add Staff": name, Cashier, new email, 6+ character password, 4-digit PIN → "Create Member". | Listed as Active. That person can sign in at once and lands on `/pos`. | |
| MT-STAFF-03 | P1 | Same as owner, with role "Store Manager". | Created; lands on `/manager`. | |
| MT-STAFF-04 | P1 | As manager, open "Add Staff". | Role list has no "Store Manager". | |
| MT-STAFF-05 | P2 | Empty name. | "Enter the staff member full name." | |
| MT-STAFF-06 | P2 | PIN `12`. | "PIN must be 4 digits." | |
| MT-STAFF-07 | P2 | 5-character password, or no email. | "Provide a work email and a password of at least 6 characters." | |
| MT-STAFF-08 | P1 | Use the email of an existing account at this outlet. | "Unable to create this staff account. Verify the details or use a different work email." That person's password still works. | |
| MT-STAFF-09 | P1 | Use the email of the platform admin, then of the other tenant's owner. | The same message. Both can still sign in with their old passwords. (Retest of SEC-01.) | |
| MT-STAFF-10 | P2 | Remove `SUPABASE_SERVICE_ROLE_KEY` and restart; add staff. | "Direct account creation requires SUPABASE_SERVICE_ROLE_KEY on the server. Use the invite link instead." | |
| MT-STAFF-11 | P2 | Leave the PIN at its prefilled value. | **Check:** the default is `1234` for everyone. Decide whether a default is acceptable. | |
| MT-STAFF-12 | P2 | Password rules. | Staff creation accepts 6 characters; the reset page demands 8. Decide on one rule. | |
| MT-STAFF-13 | P1 | As owner and as manager, look for a way to invite staff by link. | **Known:** there is none, although the README and the error in `MT-STAFF-10` both mention it. | |
| MT-STAFF-14 | P1 | Click the "Active" pill on a cashier; confirm "Disable <name> at this outlet?". | "Deactivated". That person can no longer sign in to this outlet. | |
| MT-STAFF-15 | P1 | Disable a cashier who is signed in and mid-sale. | Their next action or refresh is refused and the screen locks. No sale is saved after the disable. | |
| MT-STAFF-16 | P1 | As manager, disable another manager; disable the owner. | "Could not disable this staff assignment." | |
| MT-STAFF-17 | P1 | Try to re-enable a disabled person, or add them again with the same email. | **Known:** neither works from the screen. | |
| MT-STAFF-18 | P2 | Disable someone who works at two outlets, at one outlet only. | They keep access to the other. | |
| MT-STAFF-19 | P2 | Search staff by name. | Filters. | |
| MT-STAFF-20 | P2 | Owner dashboard → team card → "Add Staff". | Same dialog and rules. | |
| MT-STAFF-21 | P2 | In "Add Team Member" press Esc. | **Known:** does not close. | |
| MT-STAFF-22 | P2 | Check `audit_logs` after `MT-STAFF-02`. | One `staff.created` row naming the creator. | |

## C.14 Invitation and enrolment — `MT-INV`

Only the platform admin can create invitations today, and only for owners.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-INV-01 | P1 | Admin → an owner row → "View Details" → "Invite outlet owner": name and email → "Create invitation". | "Share this invitation with the employee. It expires in 48 hours." and a link `…/join#<token>`. | |
| MT-INV-02 | P1 | Open the link signed out. Enter the invited email → "Send sign-in link". | "Check your email on this browser to finish joining." An email arrives. | |
| MT-INV-03 | P1 | Open the email link in the same browser. | "Choose a new password". | |
| MT-INV-04 | P1 | Set a password. | Signed out; sign in works; lands on `/owner` for that outlet. | |
| MT-INV-05 | P1 | Open the invitation link again and repeat. | "This invitation expired or belongs to another address. Ask your manager for a new link." | |
| MT-INV-06 | P1 | On `/join`, enter a different email from the one invited, and follow its email link. | Same expiry message; no access granted. | |
| MT-INV-07 | P2 | Open `/join` with no token, or `#short`. | "Open the full invitation link from your manager." | |
| MT-INV-08 | P1 | Open `/join#` plus any 36 hex characters; enter an email with no invitation. | An email should not be sent. **Known:** it is, and an account is created with no outlet. | |
| MT-INV-09 | P1 | Create an invitation, set its expiry back 49 hours in the database, then accept. | Expiry message. | |
| MT-INV-10 | P1 | Invite the same email twice. | Only the second link works. | |
| MT-INV-11 | P2 | Open the email link in a different browser. | `/login` with the "could not be opened" banner. | |
| MT-INV-12 | P1 | On the tenant page, "Add outlet", then invite an owner for it straight away. | **Known:** the outlet starts "Temporarily closed", so acceptance fails with the expiry message. Set it Active first. | |
| MT-INV-13 | P1 | After the email link, close the tab at "Choose a new password" without setting one. | **Check:** the person is already signed in and has access with no password set. | |
| MT-INV-14 | P2 | Invite someone who already works at the outlet. | "This person already has an outlet assignment" is the rule; the screen shows the generic expiry message. | |

## C.15 Owner dashboard — `MT-OWN`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-OWN-01 | P1 | Owner opens `/owner` after a known set of sales (say QA Tea ×1 cash, QA Bun ×1 UPI, QA Tea ×3 card). | "Net collections" ₹883; "Total Orders" 3; "Avg Order Value" ₹294.33. | |
| MT-OWN-02 | P1 | Payment Mix. | Cash 24%, UPI 5%, Card 71%. | |
| MT-OWN-03 | P1 | Refund the cash order. | Net collections ₹674; Total Orders still 3; cash share falls to 0%. | |
| MT-OWN-04 | P2 | Period "Yesterday", "7 Days", "30 Days". | Figures change; yesterday's order appears only where it should. | |
| MT-OWN-05 | P1 | Refund yesterday's order today. View "Today". | Today's net falls by that amount and can go negative; yesterday's figures are unchanged. | |
| MT-OWN-06 | P2 | "Top 5 Items". | Ranked by revenue, with units sold. | |
| MT-OWN-07 | P2 | "Hourly Sales Curve". | Bars at the IST hours of your sales. | |
| MT-OWN-08 | P2 | A period with no sales. | "No sales or refunds in this period." | |
| MT-OWN-09 | P3 | Look for "Peak: 7 PM - 10 PM". | **Known:** fixed text, not computed. | |
| MT-OWN-10 | P2 | "Full Reports", "Team & Staff", "Settings". | Open the right pages. | |
| MT-OWN-11 | P1 | Make a sale at the counter. | Dashboard updates within 45 seconds without reloading. | |
| MT-OWN-12 | P1 | Compare "Net collections" for 30 days with Reports → "Last 30 Days". | Equal. **Check:** a refund made today on an order older than 30 days is counted in Reports but may be missed here. | |
| MT-OWN-13 | P2 | As manager, click the "Active" pill on another manager. | **Known:** the pill is offered but the action fails. | |

## C.16 Reports and GST — `MT-REP`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-REP-01 | P1 | Open `/owner/reports`. | Ten reports in the select; "Last 30 Days" selected. | |
| MT-REP-02 | P1 | "1. Sales Summary", period "Today". | "Gross Revenue", "Total Orders", "GST on sales", "Net collections" match your hand tally. | |
| MT-REP-03 | P1 | Gross − refunds = net. | Holds for every period. | |
| MT-REP-04 | P2 | With more than 20 orders, count the rows. | **Known:** only the first 20 show, with no "more" indicator. | |
| MT-REP-05 | P1 | "2. Item-wise" and "3. Category-wise". | Units and revenue per item and per category add up to the subtotal of all orders. | |
| MT-REP-06 | P1 | "4. Payment-mode". | Cash + UPI + Card = net collections. | |
| MT-REP-07 | P2 | "5. Hourly" and "6. Staff/Cashier". | Sales sit in the right IST hour and under the right cashier. | |
| MT-REP-08 | P1 | "7. Discount & Refund" after a next-day refund. | The refund is listed on the day it was made. | |
| MT-REP-09 | P1 | "8. GST (CGST/SGST)". | Per order: taxable, CGST, SGST. Column totals equal the sum of the receipts. | |
| MT-REP-10 | P2 | "9. Kitchen Performance". | Minutes from order to ready; "On time" or "Late" against the 12-minute target. | |
| MT-REP-11 | P1 | "10. GST monthly working papers", this month. | One "Invoice" row per GST sale; one negative "Credit note" row per refund. | |
| MT-REP-12 | P1 | A sale in one month refunded in the next (adjust dates in the test database). | Invoice in the first month only; credit note in the second only. | |
| MT-REP-13 | P1 | As a user without `reports.export` (revoke it by override), click "Export CSV". | Should be refused. **Known:** it works. | |
| MT-REP-14 | P1 | "Export CSV" for each report; open in Excel and in Google Sheets. | Opens cleanly; rupee sign and Indian names readable; totals equal the screen. | |
| MT-REP-15 | P1 | Rename a product to `=HYPERLINK("http://x","click")`, sell it, export Item-wise. | The cell shows as text starting with `'`; no link, no formula. | |
| MT-REP-16 | P1 | "Download working papers JSON". | File `GST-working-papers_<month>.json` with `month`, `timeZone` "Asia/Kolkata" and the same rows as the screen. | |
| MT-REP-17 | P2 | "Print A4". | Report title, outlet name and date range in IST; no buttons printed. | |
| MT-REP-18 | P1 | Make a sale at 23:58 IST and another at 00:02 IST. | They fall on different days in every report. | |
| MT-REP-19 | P1 | Set the test clock or data to 31 March 23:59 IST and 1 April 00:01 IST; make a sale at each. | Invoice numbers `INV/25/…` then `INV/26/000001`; the counter restarts. | |
| MT-REP-20 | P2 | An order from a GST-off period. | Absent from the GST report and working papers; present in Sales Summary. | |
| MT-REP-21 | P1 | Hand your accountant one month's CSV and JSON. | They can reconcile it to the receipts without asking what a column means. Note that it is a working paper, not the GST portal's upload format. | |
| MT-REP-22 | P2 | As cashier, open `/owner/reports`. | "Access restricted". | |
| MT-REP-23 | P2 | With 5,000 orders in history, open Reports. | Loads; note the time. | |

## C.17 Settings — `MT-SET`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-SET-01 | P1 | Owner opens `/settings`. | Tabs: "Business Profile", "Taxes (GST)", "Receipt Designer", "Receipt Printer", "Pickup display", "Payment Modes". | |
| MT-SET-02 | P1 | Look for "Roles & Permissions", "Database & Reset", and the network/printer simulators. | Not present. | |
| MT-SET-03 | P1 | Change the outlet name → "Save Settings". | "Settings Saved!"; the header and the next receipt show the new name. | |
| MT-SET-04 | P2 | Save with no changes. | "Settings Saved!" | |
| MT-SET-05 | P1 | Change "GST Rate (%)" to 12%; make a sale of QA Tea. | CGST 11.94, SGST 11.94, total ₹223. Set it back to 5%. | |
| MT-SET-06 | P1 | Untick "Enable GST on Orders"; make a sale. | No tax, no invoice number. Re-enable. | |
| MT-SET-07 | P1 | Enter GSTIN `27AABCS1429B1Z8` (state 27, outlet is 29). | "GST registration, tax rate, and outlet state must agree". | |
| MT-SET-08 | P1 | As manager, change the outlet name only; then change the GST rate. | Name saves. Rate change: "Your outlet access does not allow this operation." | |
| MT-SET-09 | P2 | Enter the GSTIN in lowercase. | It should be accepted or upper-cased. **Known:** refused. | |
| MT-SET-10 | P2 | With GST off, clear the GSTIN and save. | Should save. **Known:** the field is required regardless. | |
| MT-SET-11 | P2 | Receipt Designer: change header and footer. | The preview and the next printed receipt both change. | |
| MT-SET-12 | P3 | Receipt preview with the rate at 12%, and with GST off. | **Known:** always shows GST ₹29.50. | |
| MT-SET-13 | P2 | "Print Guest WiFi credentials" on, with a password. | Printed on receipts. As cashier, check the network response: the password is present only while printing is on. | |
| MT-SET-14 | P2 | "Receipt Printer" → "Test Feed". | Button reads "Test Feed Sent". **Known:** nothing is printed. | |
| MT-SET-15 | P2 | "Payment Modes" → set a UPI ID. | Saved. | |
| MT-SET-16 | P2 | Outlet name of 121 characters; empty name. | "Enter an outlet name". | |
| MT-SET-17 | P2 | Go offline and save. | An error; your edits stay on screen. **Known:** the error shows twice. | |
| MT-SET-18 | P1 | Change a setting on one device. | Other devices pick it up at their next refresh. | |
| MT-SET-19 | P2 | Look for the kitchen target time (12 minutes). | **Known:** no field for it here. | |
| MT-SET-20 | P2 | Check `pos_preferences` in the database after saves. | Only known keys stored. | |

## C.18 Setup wizard — `MT-WIZ`

Reached only by typing `/setup`.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-WIZ-01 | P2 | Owner opens `/setup`. | "Restaurant Onboarding Wizard", "Step 1 of 6". | |
| MT-WIZ-02 | P2 | Step 1 with no brand name. | "Please enter a valid restaurant brand name." | |
| MT-WIZ-03 | P2 | Step 2 with a 5-digit pincode. | "Pincode must be exactly 6 digits." | |
| MT-WIZ-04 | P1 | Step 3: GSTIN `ABC`; then a valid GSTIN for the wrong state. | "Invalid GSTIN format…"; "GSTIN state code prefix (xx) does not match selected state (yy)." | |
| MT-WIZ-05 | P2 | Step 4: FSSAI of 13 digits. | "FSSAI license number must be exactly 14 digits." | |
| MT-WIZ-06 | P1 | Complete all six steps → "Complete Onboarding & Launch Counter". | Lands on `/pos`; Settings shows the new address, GSTIN, receipt text. | |
| MT-WIZ-07 | P1 | As manager, complete it with GST billing off. | Should save the non-tax fields. **Known:** refused entirely. | |
| MT-WIZ-08 | P2 | Check brand name, legal name, category, head cashier afterwards. | **Known:** none of these are saved. | |
| MT-WIZ-09 | P2 | Run the wizard a second time without changing the address. | **Known:** city and pincode are appended to the address again. | |
| MT-WIZ-10 | P2 | "Skip to POS" on step 1. | `/pos`; nothing saved. | |
| MT-WIZ-11 | P2 | State list. | **Known:** only five states are offered. | |

## C.19 Platform admin — `MT-ADM`

Signed in as admin on `/admin`. Use the test database only.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-ADM-01 | P1 | Open `/admin`. | "Developer & Sales Admin"; three tabs; every outlet grouped under its owner. | |
| MT-ADM-02 | P2 | Search by brand, by owner email; use the tier filter. | List filters. | |
| MT-ADM-03 | P1 | "Add Owner": fill all five steps with new details → "Create Owner & Outlet". | Toast "Onboarded <name>! <email> can now sign in at /login." | |
| MT-ADM-04 | P1 | Sign in as that owner. | Lands on `/owner` for the new outlet; menu has a default category; settings carry the details entered. | |
| MT-ADM-05 | P1 | Step 1 with a 5-character password, or an empty name. | "Next" stays disabled. | |
| MT-ADM-06 | P2 | Skip ahead by clicking a later step tab with step 1 empty, then submit. | A clear, named error. **Known:** the message is generic and names no field. | |
| MT-ADM-07 | P1 | GSTIN `BADGSTIN`. | Should be refused. **Fixed:** "Enter a valid 15-character GSTIN, or leave it blank." | |
| MT-ADM-08 | P1 | GSTIN valid but for a different state than the one chosen. | Should be refused. **Fixed:** "The GSTIN must start with the outlet's state code." (onboarding, add outlet and outlet edit) | |
| MT-ADM-09 | P2 | FSSAI of 10 digits. | Should be refused. **Fixed:** "Enter the 14-digit FSSAI licence number, or leave it blank." | |
| MT-ADM-10 | P2 | Look at the prefilled GSTIN and FSSAI on a second new outlet. | **Known:** the same defaults every time. | |
| MT-ADM-11 | P2 | Plan cards against the database plans. | **Known:** names and prices differ ("Pro Plan ₹3,999" against "Growth" 3,499). | |
| MT-ADM-12 | P1 | "Add Owner" using the email of an existing cashier, with a new password. Then try the cashier's old password. | Onboarding should be refused. **Fixed:** refused, nothing changed. | |
| MT-ADM-13 | P1 | Force a mid-way failure (for example reuse an outlet slug or code that must be unique) and check the database. | No half-created tenant should remain. **Fixed for onboarding;** add-outlet still has no rollback. | |
| MT-ADM-14 | P1 | "Add Outlet" under an existing owner. | Toast "Added branch <name> under <owner>". The owner can switch to it. | |
| MT-ADM-15 | P1 | In "Add Outlet" choose a different plan. | **Known:** the whole tenant's plan changes. | |
| MT-ADM-16 | P2 | Edit icon → change the address → "Save Outlet Configuration". | Saved; shows on receipts. | |
| MT-ADM-17 | P2 | Edit: lower the table count; set it to 0. | **Known:** tables are never removed, and 0 becomes 16. | |
| MT-ADM-18 | P1 | "Feature Flags" → choose an outlet → toggle "Indian GST Tax Engine". | That outlet's POS drops or adds tax at its next refresh. | |
| MT-ADM-19 | P1 | Toggle "Card" off under "Accepted Payment Tenders". | Card disabled on that outlet's POS. | |
| MT-ADM-20 | P1 | Type a receipt footer for outlet A, switch "Customising Outlet" to B, click into and out of the footer field. | B must keep its own footer. **Check:** A's text may be saved onto B. | |
| MT-ADM-21 | P1 | Trash icon → confirm `Archive outlet "<name>"? Historical invoices are preserved.` | "Archived <name>". Its staff cannot sign in to it. Orders and invoices remain in the database. | |
| MT-ADM-22 | P2 | Archive a tenant's only outlet. | The tenant becomes archived. **Known:** there is no way to restore it from the screen. | |
| MT-ADM-23 | P2 | "Seed Demo" once; then again. | Five orders each time, with real invoice numbers. Never use this on a live outlet. | |
| MT-ADM-24 | P1 | "Switch Outlet", then "Launch as Owner". | Opens `/owner` for that outlet with full access. | |
| MT-ADM-25 | P1 | As admin inside an outlet, make a sale and a refund. | Both work and are attributed to the admin in the audit log. Not verified in code. | |
| MT-ADM-26 | P2 | "Export JSON". | Downloads `tikkit_tenants_<date>.json`. **Known:** it includes the owner PIN in plain text (SEC-10). | |
| MT-ADM-27 | P1 | Tenant page → "Outlet status" → "Temporarily closed" with a reason. | Saved; staff of that outlet are locked out; "Recent activity" shows the change and reason. | |
| MT-ADM-28 | P2 | Change status with no reason. | Blocked. | |
| MT-ADM-29 | P2 | Tenant page → "Add outlet" with code `ab c`, PIN code `012345`, phone `123`. | "Check the form fields and try again." | |
| MT-ADM-30 | P2 | Add an outlet with a code already in use. | "This outlet code is already in use." | |
| MT-ADM-31 | P2 | "Subscription plan" → assign another plan. | "Configuration saved."; logged in recent activity. | |
| MT-ADM-32 | P2 | "Feature overrides" → Disable a feature. | Saved and logged. Note whether the feature actually disappears for that tenant. | |
| MT-ADM-33 | P2 | "Recent activity" after an onboarding and an archive. | **Known:** onboarding, configuration and archive entries do not show. | |
| MT-ADM-34 | P2 | An owner who owns two tenants. | **Known:** shown as one row; actions reach only the first tenant. | |
| MT-ADM-35 | P2 | Diagnostics tab. | Counts match the database; the five "Open …" buttons work. | |
| MT-ADM-36 | P1 | Tenant page → "Subscription and billing". | Plan, state ("Active", "Free trial", …), "Paid until <date>", "Outlets x of y · Staff accounts x of y". | |
| MT-ADM-37 | P1 | Assign a plan with fewer outlets than the tenant has; then, on a full plan, add an outlet. | Both refused: "The plan limit stops this: upgrade the plan, archive an outlet or disable staff first." | |
| MT-ADM-38 | P1 | Set billing status "Suspended"; as that tenant's cashier, sell; open Today's Orders and Reports. | Red banner "Your subscription is suspended"; checkout refused with "Billing is paused because this business's subscription has ended. Ask the owner to renew it."; orders and reports still open. Set "Active" with "Paid until" a month ahead: banner gone, sales work. | |
| MT-ADM-39 | P2 | Set "Active" with "Paid until" 3 days ago. | Amber banner "Payment overdue: billing stops after <paid-until + 7 days>"; sales still work. | |
| MT-ADM-40 | P2 | With every staff seat taken, invite one more person; and add staff directly from the manager console. | Both refused with "The <plan> plan allows N staff accounts. Disable a staff account or upgrade the plan."; no half-made account is left. | |
| MT-ADM-41 | P1 | With Razorpay test keys set: as owner, Owner dashboard → Billing → pick a plan → "Continue to Razorpay"; pay with a Razorpay test card. | Razorpay's page opens. Within a minute "Paid until" moves forward on Billing and on the admin tenant page, and "Renews automatically through Razorpay." is shown. | |
| MT-ADM-42 | P1 | As cashier or manager, open `/owner/billing`. | Access denied. | |
| MT-ADM-43 | P2 | Cancel the subscription on the Razorpay Dashboard. | Billing says automatic renewal has ended; "Paid until" does not change. | |
| MT-ADM-44 | P2 | Without Razorpay keys, open Billing as owner. | "Online payment is not set up yet. Contact the TIKKIT team to renew." | |

## C.20 Outlet and tenant isolation — `MT-ISO`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-ISO-01 | P1 | As the two-outlet cashier, open the account menu. | "Outlet" select with both, and "Switch". Single-outlet users do not see it. | |
| MT-ISO-02 | P1 | Add items to the cart at outlet A, switch to B. | Empty cart; B's menu, orders and settings. | |
| MT-ISO-03 | P1 | Make a sale at B. | Token and invoice numbers follow B's series, not A's. | |
| MT-ISO-04 | P1 | Switch back to A. | A's orders only. | |
| MT-ISO-05 | P1 | Leave a pending sale at A (`MT-REC-01`), switch to B. | B is usable. The pending sale waits at A. | |
| MT-ISO-06 | P1 | Open A in one tab and B in another, as the same user. | **Check:** the outlet is held in one cookie, so both tabs follow the last switch. Confirm a sale cannot be recorded against the wrong outlet. | |
| MT-ISO-07 | P1 | In DevTools, change the `tikkit_outlet` cookie to an outlet you do not belong to; reload. | You get your own default outlet; nothing from the other. | |
| MT-ISO-08 | P1 | Submit the outlet switch form with another tenant's outlet ID. | "Access restricted". | |
| MT-ISO-09 | P1 | Tenant B's owner signs in. | Sees only tenant B's outlets, staff, menu, orders and reports. | |
| MT-ISO-10 | P1 | Kitchen at A watches while a sale is made at B. | Nothing appears at A. | |
| MT-ISO-11 | P1 | Open outlet B's pickup link; make a sale at A. | Not shown. | |
| MT-ISO-12 | P1 | Refund an outlet-A order using a manager who belongs only to B. | Refused. | |
| MT-ISO-13 | P1 | Sign out as the two-outlet cashier on B; sign in as a single-outlet cashier of A on the same browser. | Lands in A with A's data. **Known:** the outlet cookie is not cleared at sign-out; confirm it causes no leak. | |

## C.21 Security spot checks — `MT-SEC`

Use the test database. Replace `$URL` and `$KEY` with the local API URL and publishable key. To act as a staff member, get a token from the auth endpoint with that test account and pass it as `Authorization: Bearer <token>`.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-SEC-01 | P1 | With only the publishable key, request `$URL/rest/v1/orders?select=*`, and the same for `profiles`, `invoices`, `products`, `staff_pins`. | Empty list or a permission error for each. | |
| MT-SEC-02 | P1 | With only the publishable key, call `rpc/get_register_workspace` and `rpc/pos_checkout`. | Permission denied. | |
| MT-SEC-03 | P1 | As cashier, `PATCH` a product's price to 0. | Permission denied. (Retest of SEC-02.) | |
| MT-SEC-04 | P1 | With only the publishable key, `PATCH` a row in `states`. | Permission denied. (Retest of SEC-03.) | |
| MT-SEC-05 | P1 | As cashier, call `rpc/pos_refund` on your own order. | "Refund approval requires a supervisor assigned to this outlet". | |
| MT-SEC-06 | P1 | As cashier, call `rpc/pos_checkout` with `discountPercent` 50. | "Discount permission required". | |
| MT-SEC-07 | P1 | As cashier, call `rpc/pos_checkout` with `expectedTotal` 1. | "Menu prices or taxes changed…" | |
| MT-SEC-08 | P1 | As tenant B's owner, call `rpc/get_register_workspace` with outlet A's ID. | Permission error. | |
| MT-SEC-09 | P1 | As cashier, select from `profiles` and from `orders` with no filter. | Only what a cashier at this outlet should see. **Known open:** SEC-05 and SEC-06 — record exactly what comes back. | |
| MT-SEC-10 | P1 | As cashier, call the legacy `rpc/get_pos_workspace`. | Record what it returns that `get_register_workspace` hides. **Known open:** SEC-12. | |
| MT-SEC-11 | P1 | `curl -I` the site. | `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`. Over HTTPS also `Strict-Transport-Security`. (Retest of SEC-08.) | |
| MT-SEC-12 | P2 | Put the app in an `<iframe>` on another page. | Refuses to load. | |
| MT-SEC-13 | P1 | DevTools → Application → Cookies. | Session cookies and `tikkit_outlet` are HttpOnly; Secure in production. | |
| MT-SEC-14 | P1 | View source of `/pos` as cashier; search for other staff emails, the Wi-Fi password, "pin". | None present beyond what the cashier's role needs. **Known open:** SEC-04. | |
| MT-SEC-15 | P1 | Load `/pos` as outlet A's cashier and `/owner` as tenant B's owner at the same moment, 20 times; inspect the HTML each time. | No data from the other tenant. **Known open:** SEC-04. | |
| MT-SEC-16 | P1 | Enter `<img src=x onerror=alert(1)>` as a product name, staff name, refund reason, prep note and receipt footer. | Shown as text on every screen and on the receipt. | |
| MT-SEC-17 | P1 | Upload an image as cashier; upload to another outlet's folder as manager. | Both refused. | |
| MT-SEC-18 | P2 | Open a product image URL signed out. | Loads; the bucket is public by design. Confirm no private images go there. | |
| MT-SEC-19 | P1 | Search the built JavaScript in `.next/static` for the service-role key and for "service_role". | Not present. | |
| MT-SEC-20 | P1 | Search the built JavaScript for seeded PINs and demo passwords. | **Known open:** SEC-09. Record what is found. | |
| MT-SEC-21 | P2 | Twenty wrong passwords for one account. | Rate limiting engages; the app shows "Login traffic is high right now…" | |
| MT-SEC-22 | P1 | Copy a session cookie, sign out, replay the cookie. | Refused. | |
| MT-SEC-23 | P1 | Disable a staff member, then replay their still-unexpired token against `rpc/pos_checkout`. | Refused. | |
| MT-SEC-24 | P2 | Open `/ui-kit`. | Loads signed out; its frame runs no scripts. | |

After this section, walk through the open items in `SECURITY_AUDIT.md` (SEC-04 to SEC-07, SEC-09 to SEC-23) and mark each still open, fixed, or accepted.

## C.22 Screen sizes, touch and accessibility — `MT-UI`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-UI-01 | P1 | POS at 1440 and 1024 px. | Menu and cart side by side; no page scroll; both panels scroll inside. | |
| MT-UI-02 | P1 | POS at 768 and 390 px. | A "Menu" / "Order (n) · ₹total" switch; one panel at a time. | |
| MT-UI-03 | P1 | At 390 px with items in the cart, on the Menu panel. | A bar "n item(s) in order … ₹total · Review →" that opens the order. | |
| MT-UI-04 | P1 | Complete a full sale at 390 px with the on-screen keyboard. | Possible without zooming; inputs do not trigger zoom on iPhone. | |
| MT-UI-05 | P1 | Tablet in landscape, then rotate mid-sale. | Layout adapts; cart kept. | |
| MT-UI-06 | P2 | Browser zoom 150% and 200%. | Nothing overlaps; Checkout stays reachable. | |
| MT-UI-07 | P2 | A short window (600 px high). | Checkout button reachable by scrolling the cart. | |
| MT-UI-08 | P1 | Every button on POS and KDS on a touchscreen. | Easy to hit; at least 44 px. | |
| MT-UI-09 | P2 | Kitchen at 1024 and 1440 px with 15 tickets. | Three lanes; readable from two metres. | |
| MT-UI-10 | P2 | Manager, Owner, Reports, Settings, Admin at 390 px. | Usable; tables turn into cards or scroll sideways within themselves. | |
| MT-UI-11 | P2 | Tab through POS, the customise dialog, and the refund dialog. | Focus is visible and stays inside open dialogs where they trap focus. | |
| MT-UI-12 | P2 | Screen reader on the POS. | Search, payment buttons, steppers and dialogs are announced. **Check:** the quantity steppers in the customise dialog and several icon buttons have no label. | |
| MT-UI-13 | P3 | Colour contrast of the orange and mustard on paper white. | Body text passes 4.5:1. | |
| MT-UI-14 | P2 | Safari on iPad, Chrome on Android, Chrome and Edge on Windows. | Sale, kitchen and print all work. | |
| MT-UI-15 | P2 | Slow 3G throttling: open `/pos`. | A loading screen "Opening <outlet>…", then the menu; no blank page. | |
| MT-UI-16 | P2 | Block a product image. | Card still usable. | |
| MT-UI-17 | P3 | "Full screen" on the kitchen header. | Enters and leaves full screen. | |
| MT-UI-18 | P3 | The account menu: click outside it; press Esc. | **Known:** it stays open. | |

## C.23 Network, sync and long sessions — `MT-NET`

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-NET-01 | P1 | Time the refresh in DevTools → Network on `/kds`, `/pos`, `/owner`. | About 5, 12 and 45 seconds, each varying by about 15%. | |
| MT-NET-02 | P2 | Switch to another tab for a minute. | No requests while hidden; one at once on return. | |
| MT-NET-03 | P1 | Go offline for 30 seconds on `/pos` with a cart. | "Live updates paused · …" with "Reconnect"; the cart and menu stay. | |
| MT-NET-04 | P1 | Come back online, or click "Reconnect". | Banner clears; data refreshes. | |
| MT-NET-05 | P1 | Stop the database (or block the API host) and open `/pos`. | An error screen "Outlet unavailable" with a retry, not a blank page. | |
| MT-NET-06 | P1 | Leave a register signed in and idle for nine hours, then sell. | The sale works, or you are sent to `/login` cleanly. No silent failure. | |
| MT-NET-07 | P1 | Let the session expire with items in the cart, sign in again. | Note whether the cart survives. | |
| MT-NET-08 | P2 | Change the device clock by ±1 day. | Receipts, reports and the financial year still use server time and IST. | |
| MT-NET-09 | P2 | Set the device time zone to New York. | Order times and business dates still show in IST. | |
| MT-NET-10 | P2 | Put the laptop to sleep for an hour with `/kds` open; wake it. | Board refreshes within seconds. | |
| MT-NET-11 | P3 | Look at the header status pill and the offline banner in connected mode. | Not shown. **Known:** the app has no real offline detection. | |
| MT-NET-12 | P2 | Clear site data while signed in. | Signed out; any pending sale is lost. Note this for staff training. | |

## C.24 A full service, start to finish — `MT-E2E`

Run this last, on the real devices, with a second person at the kitchen.

| ID | P | Steps | Expected | ✓/✗ |
|---|---|---|---|---|
| MT-E2E-01 | P1 | Admin onboards a brand-new owner and outlet with a real-format GSTIN for its state. | Owner can sign in. | |
| MT-E2E-02 | P1 | Owner adds a manager, a cashier and a cook. | All three can sign in and land on the right screens. | |
| MT-E2E-03 | P1 | Manager builds a ten-item menu with photos and two add-on categories. | Shows on the POS. | |
| MT-E2E-04 | P1 | Owner sets receipt text and gets the pickup link; open it on the TV. | Board shows the outlet name. | |
| MT-E2E-05 | P1 | Cashier takes 30 orders over an hour: a mix of cash, UPI and card, with add-ons. | Each prints; each reaches the kitchen and the TV. | |
| MT-E2E-06 | P1 | Kitchen works every ticket through to "Collected". | The TV follows; the board ends empty. | |
| MT-E2E-07 | P1 | Refund one cash and one UPI order with the manager's approval. | Both show cancelled; credit notes issued. | |
| MT-E2E-08 | P1 | Pull the network cable mid-sale once. | The sale is recovered with "Resume checkout"; no duplicate. | |
| MT-E2E-09 | P1 | Count the cash drawer. | Equals "Cash in Drawer" in "Today's Sales". | |
| MT-E2E-10 | P1 | Add up the card and UPI terminal totals. | Equal the card and UPI figures in Reports → Payment-mode. | |
| MT-E2E-11 | P1 | Owner opens the dashboard and Reports for today. | Orders, net collections and GST match your tally sheet. | |
| MT-E2E-12 | P1 | List today's invoice numbers. | No duplicates. Gaps appear only where a credit note took a number (`MT-REF-13`). | |
| MT-E2E-13 | P1 | Next morning, open every screen. | Today's Orders is empty; the kitchen shows only unfinished tickets; yesterday is in Reports. | |
| MT-E2E-14 | P1 | Export the day's GST report and working papers. | Totals equal the sum of the printed receipts. | |

---

## Sign-off

| Section | Cases | Passed | Failed | Blocked | Tester | Date | Build |
|---|---|---|---|---|---|---|---|
| C.1 Sign-in | 24 | | | | | | |
| C.2 Permissions | 13 | | | | | | |
| C.3 Menu and cart | 27 | | | | | | |
| C.4 Payment | 24 | | | | | | |
| C.5 Interrupted checkout | 14 | | | | | | |
| C.6 Receipts | 14 | | | | | | |
| C.7 Today's orders | 12 | | | | | | |
| C.8 Refunds | 20 | | | | | | |
| C.9 Kitchen | 35 | | | | | | |
| C.10 Out-of-stock | 7 | | | | | | |
| C.11 Pickup board | 18 | | | | | | |
| C.12 Menu management | 22 | | | | | | |
| C.13 Staff | 22 | | | | | | |
| C.14 Invitations | 14 | | | | | | |
| C.15 Owner dashboard | 13 | | | | | | |
| C.16 Reports and GST | 23 | | | | | | |
| C.17 Settings | 20 | | | | | | |
| C.18 Setup wizard | 11 | | | | | | |
| C.19 Platform admin | 35 | | | | | | |
| C.20 Isolation | 13 | | | | | | |
| C.21 Security | 24 | | | | | | |
| C.22 Screens and access | 18 | | | | | | |
| C.23 Network | 12 | | | | | | |
| C.24 Full service | 14 | | | | | | |

**Release rule of thumb:** every P1 in C.1–C.8, C.20 and C.24 passes, and every "Known:" item on a P1 case is either fixed or accepted in writing.

A production build passing does not show that touch works on an iPad, that the printer prints, or that a hosted install is clean. Record those separately.
