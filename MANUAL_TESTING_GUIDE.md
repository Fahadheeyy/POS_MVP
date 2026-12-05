# TIKKIT — Manual Testing Guide (end-to-end walkthrough)

**For:** a tester working through the whole app in one sitting, in the order a real restaurant would use it.
**Companion to:** `TESTING.md` Part C (449 cases, `MT-…` IDs). This guide does not repeat every case. It groups them into 13 sessions. Each step ends with the IDs it covers in brackets, so you can tick ✓ or ✗ in the last column of the matching row in `TESTING.md`.

**How to read a step**

- **Do** is the exact action. **Expect** is what you should see. Labels in "quotes" are copied from the code.
- **(known issue: finding N)** means `TESTING.md` section 0.2 already records this problem. Note the result but do not log a new bug.
- **(fixed: finding N — should now pass)** means the fix is in the code. If it fails, log it as a regression.
- **NEW** marks a place where the current code differs from what Part C says. Check it and log it once.

**Status of the findings in `TESTING.md` 0.2 (4 December 2026)**

| Fixed (checks should now pass) | Still open (expect the known behaviour) |
|---|---|
| 1 (checkout totals, migration `00029`), 5, 20, 26, 29 and 30 (invoice and token numbering, `00032`), 28 ("Token Token" on the success panel), 16 (100+ line cart no longer blocks the register), 17 (kitchen ticks kept on "new" tickets, migration `00031`), 18 and 19 (TRUNCATE and anonymous helper access, `00030`), 27 (owner PIN no longer sent to staff, `00030`), 21 PIN part (`00030`), 31 (tax invoice fields and business GSTIN billing, `00033`), 32 (plan limits and subscription status, `00034`) | 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 21 (audit reasons), 22, 23, 24, 25 |

---

## 0. Before you start

### 0.1 What you need

| Item | Why | Notes |
|---|---|---|
| Desktop or laptop, Chrome | Admin, owner, manager, reports | Window A. Use 1440 px wide. |
| A second browser or a Chrome profile | Kitchen screen, second staff member | Window B. A private window works too. |
| A third signed-out browser (or a TV) | Customer pickup board | Window C. |
| Phone (or DevTools device mode at 390 px) | Phone layout of POS and orders | Session 12. |
| Tablet, 768 and 1024 px | Counter and kitchen on touch | Sessions 5, 6, 12. |
| 80 mm thermal printer (optional) | Receipts and kitchen tickets | Without one, use "Save as PDF" in the print dialog and check the layout only. Mark `MT-PRN-09`, `MT-PRN-12` and `MT-E2E-05` "Blocked". |
| Supabase CLI and Docker | Local database | `TESTING.md` 1.1. The CLI is not installed on this machine yet. |
| Supabase Studio | Small database checks | `http://127.0.0.1:54323` once the local stack runs. |
| Local mail inbox | Invitation and password-reset emails | `http://127.0.0.1:54324` (local stack only). |
| A tally sheet | Money checks in Sessions 5, 8, 9, 13 | Write down every sale: token, items, payment mode, total. |

### 0.2 Local build or deployed preview?

| Option | Use for | Do not |
|---|---|---|
| **Local stack + `npm run dev`** (recommended) | Sessions 1–12 | — |
| **Local stack + `npm run build && npm start`** | The production-only checks in Session 11 (`MT-AUTH-23`, `MT-RBAC-10`, `MT-SEC-19`, `MT-SEC-20`) | — |
| **A separate hosted staging project** (with a preview deploy) | Printer, tablet and TV testing over Wi-Fi; HTTPS checks (`MT-SEC-11`, `MT-SEC-13`) | Never load demo seeds into a customer project. |
| **The project in `.env` / `.env.local` today** | Nothing | It is the hosted project behind `https://tikkit-pos.vercel.app`. Testing there creates real orders and uses up real invoice numbers (`TESTING.md` 0.2 item 2). |

**Migrations.** Whatever database you test against must have every migration in `supabase/migrations` applied, `00001` to `00031`. The fixes you are re-checking live in `00029` (finding 1), `00030` (findings 18, 19, 27, PIN part of 21) and `00031` (finding 17). On a hosted staging project, apply `00029`, `00030` and `00031` before you start, or those checks will fail for the wrong reason. A fresh local stack applies them all.

**Use `127.0.0.1`, not `localhost`.** `supabase/config.jsonc` sets the auth site URL to `http://127.0.0.1:3000`. Email links (invitations, password reset) come back to that address, and the sign-in cookie is per host. Open the app at `http://127.0.0.1:3000` everywhere, or every email link lands on the "could not be opened" banner.

### 0.3 Set up and reset to a clean state

Do this once before Session 1, and again whenever you want a clean run.

1. Start the local stack from the repo. Run `supabase status` and note the API URL, the publishable key and the service-role key. Do not paste them into bug reports.
2. Put the API URL and publishable key in `.env.local`, and add `SUPABASE_SERVICE_ROLE_KEY` (needed by "Add Staff" and by admin onboarding). Keep a copy of your old `.env.local`, since it points at the hosted project.
3. To reset: `supabase db reset`. This drops the local database, applies all migrations and loads `supabase/fixtures/demo_outlet.sql`, `demo_catalog.sql` and `seed.sql`.
4. Run `npm run seed:demo`. It creates the six sign-in accounts below. It refuses any non-local URL.
5. Run `npm run dev` and open `http://127.0.0.1:3000`.
6. In every test browser, clear site data for `127.0.0.1:3000` (DevTools → Application → Storage → "Clear site data"). This removes any saved pending sale (`tikkit:pending-sale:…`) and the `tikkit_outlet` cookie.
7. Empty the local mail inbox.

Check you are clean: `/admin` shows one owner (Daybreak Coffee), and `/orders` as the cashier says "No orders yet today".

### 0.4 Accounts and roles

**Never write a password in this guide, a ticket or a screenshot.** The seeded accounts all share one password, listed in `README.md` under "Local demo logins" (it is also set in `scripts/seed-demo-users.mjs`). Accounts you create yourself get a test password you choose; keep it in a private local note.

| Role | Account | Created by | Lands on |
|---|---|---|---|
| Platform admin | `admin@tikkit.test` | `npm run seed:demo` | `/admin` |
| Owner, tenant A | `owner@tikkit.test` | `npm run seed:demo` | `/owner` |
| Manager | `manager@tikkit.test` | `npm run seed:demo` | `/manager` |
| Cashier | `cashier@tikkit.test` | `npm run seed:demo` | `/pos` |
| Kitchen | `kitchen@tikkit.test`, `kitchen2@tikkit.test` | `npm run seed:demo` | `/kds` |
| Owner, tenant B | e.g. `owner-b@tikkit.test` | You, in Session 1 (admin → "+ Add Owner") | `/owner` |
| Invited owner | e.g. `owner-b2@tikkit.test` | You, in Session 1 (tenant page → "Invite outlet owner") | `/owner` |
| Extra staff | `qa-cashier@tikkit.test`, `qa-cashier-off@tikkit.test`, `qa-manager@tikkit.test` | You, in Session 4 ("Add Staff") | `/pos`, `/pos`, `/manager` |

Use made-up `@tikkit.test` addresses only. Local mail goes to the inbox at port 54324, not the internet.

**Tenant A** is the seeded "Daybreak Coffee · Indiranagar" (Karnataka, state 29, GSTIN `29AABCS1429B1Z8`, GST 5%, rupee rounding on). Most money checks run here. **Tenant B** is the one you create in Session 1. You use it for first-login checks, the setup wizard and isolation.

### 0.5 Test data you will create (from `TESTING.md` 1.3)

| Item | Created in |
|---|---|
| Products "QA Tea" ₹199, "QA Bun" ₹45, "QA Paise" ₹39.95, and "QA Free" ₹0 | Session 3 |
| Add-on category "QA Size" (min 1, max 1): "Small" ₹0, "Large" ₹30, linked to QA Tea | Session 3 |
| Add-on category "QA Extras" (min 0, max 2) with three items, linked to QA Tea | Session 3 |
| Second outlet in tenant A, "QA Branch" | Session 1 |
| Tenant B with its own owner | Session 1 |
| One paid order dated yesterday | End of Session 5. In Studio, set that order's `created_at` back one day, or leave a sale overnight |

### 0.6 Expected totals (GST 5%, rupee rounding on; `TESTING.md` 1.5)

Keep this table next to you. Tax is worked out and rounded per line, then added up.

| Cart | Subtotal | CGST | SGST | Before rounding | Rounding | Total |
|---|---|---|---|---|---|---|
| QA Tea ×1 | 199.00 | 4.98 | 4.98 | 208.96 | +0.04 | **209** |
| QA Bun ×1 | 45.00 | 1.13 | 1.13 | 47.26 | −0.26 | **47** |
| QA Tea ×1 + QA Bun ×1 | 244.00 | 6.11 | 6.11 | 256.22 | −0.22 | **256** |
| QA Tea ×3 | 597.00 | 14.93 | 14.93 | 626.86 | +0.14 | **627** |
| QA Paise ×1 | 39.95 | 1.00 | 1.00 | 41.95 | +0.05 | **42** |
| QA Tea (Large) ×1 | 229.00 | 5.73 | 5.73 | 240.46 | −0.46 | **240** |
| QA Tea ×1 at **12%** (Session 5) | 199.00 | 11.94 | 11.94 | 222.88 | +0.12 | **223** |
| QA Paise ×1 with **GST off** (Session 5) | 39.95 | — | — | — | none | **39.95** |

### 0.7 Things that are not in this build

Do not hunt for these. Record "not present" once under `MT-POS-23`.

- **Discounts.** There is no discount control on the counter. Discounts exist only in the database function (`MT-SEC-06` checks a cashier cannot send one).
- **Held or parked orders, customer details, loyalty, no-sale drawer, WhatsApp or email receipt sharing.** Those screens exist as files but nothing opens them (finding 15).
- **Removing a line, clearing the cart, or adding an order note.** A line goes only by pressing "Decrease" until it reaches zero.
- **A rounding setting.** Rounding is always to the rupee when GST is on. Neither Settings nor the setup wizard has a control for it.
- **Enabling or disabling payment modes from Settings.** That switch is in the admin console only (Session 5, step 5.22).

---

## Session 1 — Platform admin onboards a tenant and an outlet

**Goal:** the platform admin can sign in, create a new owner with an outlet, add a branch, manage tenants and send an owner invitation.
**Who / where:** `admin@tikkit.test` in window A (desktop). A private window for the invitation steps.
**Covers:** `MT-AUTH-01, 04–07, 24`, `MT-RBAC-08, 09`, `MT-ADM-01–17, 24, 26–35`, `MT-INV-01–14`, plus `MT-AUTH-03` for the admin.

### 1A. Sign-in page

| # | Do | Expect | IDs |
|---|---|---|---|
| 1.1 | Open `/login`. | Heading "Welcome back". Fields "Work Email Address" and "Password". Button "Sign in". The email placeholder reads `name@daybreak.test` (known: seeded accounts use `@tikkit.test`). | MT-AUTH-01, MT-AUTH-24 |
| 1.2 | Enter the admin email with a wrong password. Then enter an email that does not exist. | Both show "Unable to sign in with those credentials." Nothing tells you whether the account exists. | MT-AUTH-04, MT-AUTH-05 |
| 1.3 | Submit with both fields empty. Then type `abc` as the email. | The browser blocks the form both times. | MT-AUTH-06 |
| 1.4 | Click the eye icon twice. | The password shows and hides. The label switches between "Show password" and "Hide password". | MT-AUTH-07 |
| 1.5 | Sign in as admin. | Lands on `/admin`. | MT-AUTH-03 |

### 1B. Admin console tour

| # | Do | Expect | IDs |
|---|---|---|---|
| 1.6 | Look at `/admin`. | Title "Developer & Sales Admin". Three tabs: "Client Businesses & Outlets (n)", "Feature Flags & White-Labeling", "Diagnostics & Sales Demo Mock Engine". Daybreak is listed under its owner. | MT-ADM-01 |
| 1.7 | Search by brand, then by owner email. Use the tier filter ("All Tiers", "Trial", "Starter", "Growth", "Enterprise"). | The list filters. | MT-ADM-02 |
| 1.8 | Open the Diagnostics tab. Compare the counts with Studio (outlets, orders, open kitchen tickets, active products). Click each launcher button. | Counts match. Each button opens its page (`/pos`, `/kds`, `/orders`, `/settings`). | MT-ADM-35 |
| 1.9 | Open `/admin/login`. Then open `/admin/tenants/not-a-uuid`. | Redirect to `/login`. Then the not-found page. | MT-RBAC-09, MT-RBAC-08 |

### 1C. Onboard tenant B

| # | Do | Expect | IDs |
|---|---|---|---|
| 1.10 | Click "+ Add Owner". The dialog "Add Owner & First Outlet" has five steps: "1. Owner & Login Credentials", "2. First Outlet & Brand", "3. Plan Selection", "4. GST & Legal Profile", "5. Operations & Hardware". On step 1, enter a 5-character password, then leave the name empty. | The "Next: …" button stays disabled. | MT-ADM-05 |
| 1.11 | With step 1 empty, click a later step tab and try to submit. | A clear error naming the field is expected. **Known:** the message is generic. | MT-ADM-06 |
| 1.12 | Note the prefilled GSTIN and FSSAI. Compare the plan cards ("Basic Plan", "Pro Plan", "Custom Plan") with `subscription_plans` in Studio. | **Known:** the same defaults every time; plan names and prices differ from the database. | MT-ADM-10, MT-ADM-11 |
| 1.13 | Fill all five steps for real. Owner "QA Owner B", email `owner-b@tikkit.test`, a test password you choose, PIN of your choice. Outlet "QA Cafe B", state Maharashtra (27), GSTIN `27AABCS1429B1Z8`, a 14-digit FSSAI. Click "Create Owner & Outlet". | Toast "Onboarded QA Cafe B! owner-b@tikkit.test can now sign in at /login." | MT-ADM-03 |
| 1.14 | Run three more onboardings, each with a new owner email: (a) GSTIN `BADGSTIN`; (b) a valid GSTIN for Karnataka with state Maharashtra; (c) FSSAI of 10 digits. | Each is refused before anything is created: (a) "Enter a valid 15-character GSTIN, or leave it blank."; (b) "The GSTIN must start with the outlet's state code."; (c) "Enter the 14-digit FSSAI licence number, or leave it blank." Check in Studio that no new tenant appeared. | MT-ADM-07, MT-ADM-08, MT-ADM-09 |
| 1.15 | Onboard again, reusing tenant B's "URL Identifier / Slug". Then look in Studio at `tenants`, `outlets` and `profiles`. | If it fails, nothing is left behind: no new row in `tenants`, `outlets` or `profiles`, and no new user under Authentication. (The form adds a random suffix to the slug, so this may simply succeed; then archive the extra tenant in Session 10.) | MT-ADM-13 |
| 1.16 | Onboard once more with tenant B's owner email, **the same password**, and a new outlet name. Look at the owner list. | Refused: "A login already exists for this email. Use a different owner email, or add an outlet to that owner's business instead." Nothing is created and tenant B's owner can still sign in with their password. **Not supported yet:** one owner running two separate businesses. | MT-ADM-34 |

### 1D. Branch, edit and launch (tenant A)

| # | Do | Expect | IDs |
|---|---|---|---|
| 1.17 | On the Daybreak owner row, click "Add Outlet". Name it "QA Branch" and keep the plan. Click "Create Outlet". | Toast "Added branch QA Branch under <owner>". The owner can switch to it (checked in Session 10). | MT-ADM-14 |
| 1.18 | On one of the junk tenants from 1.14 (not Daybreak), click "Add Outlet" and choose a **different plan**. Check that tenant's plan on its tenant page. | **Known:** the whole tenant's plan changes. | MT-ADM-15 |
| 1.19 | On QA Branch click the edit icon ("Edit outlet details"). Change the address and click "Save Outlet Configuration". Then reopen it, lower the table count, then set it to 0, and save. | "Updated configuration for QA Branch". **Known:** tables are never removed, and 0 becomes 16. | MT-ADM-16, MT-ADM-17 |
| 1.20 | On Daybreak click "Switch Outlet", then "Launch as Owner". Come back with the browser's Back button. | `/owner` opens for Daybreak with full access. | MT-ADM-24 |
| 1.21 | Click "Export JSON". Open the file. | Downloads `tikkit_tenants_<date>.json`. **Known (SEC-10):** it includes the owner PIN in plain text. It is admin-only now: finding 27 is fixed, so no staff screen receives the PIN (checked in Session 11). | MT-ADM-26 |

### 1E. Tenant page

Open tenant B with "View Details" on its owner row.

| # | Do | Expect | IDs |
|---|---|---|---|
| 1.22 | Look at the page. | Tenant name, `slug · status`, then sections "Outlets", "Subscription and billing", "Feature overrides", "Recent activity". "Subscription and billing" shows the plan, its state, "Paid until <date>" and "Outlets x of y · Staff accounts x of y". | MT-ADM-36 |
| 1.23 | On QA Cafe B, set "Outlet status" to "Temporarily closed" and leave "Reason for change" empty. Then add a reason and click "Save outlet status". Set it back to "Active" the same way. | Blocked without a reason. With one: "Configuration saved." and the change and reason appear in "Recent activity". While closed, owner B cannot sign in to it. | MT-ADM-27, MT-ADM-28 |
| 1.24 | Under "Add outlet", enter code `ab c`, PIN code `012345`, phone `123`, then click "Create outlet". Then try a code that is already in use. | "Check the form fields and try again." Then "This outlet code is already in use." | MT-ADM-29, MT-ADM-30 |
| 1.25 | Under "Subscription and billing", choose a plan, give a reason and click "Assign plan". | "Configuration saved." and an entry in "Recent activity". | MT-ADM-31 |
| 1.25a | Assign "Starter QSR" (1 outlet). Under "Add outlet", create a second outlet. Then assign "Growth Multi-Branch" again. | The outlet is refused: "The plan limit stops this: upgrade the plan, archive an outlet or disable staff first." (fixed: finding 32) | MT-ADM-37 |
| 1.25b | Set "Billing status" to "Suspended" with a reason; "Save billing". Sign in as owner B on `/pos` and try a sale; open Today's Orders and `/owner/reports`. | Red banner "Your subscription is suspended … New sales are paused." Checkout fails with "Billing is paused because this business's subscription has ended. Ask the owner to renew it." Orders and reports still open. | MT-ADM-38 |
| 1.25c | Back as admin: "Active", "Paid until" 3 days ago, "Save billing". Reload `/pos` as owner B and sell. | Amber banner "Payment overdue: billing stops after <that date + 7 days>". The sale goes through. | MT-ADM-39 |
| 1.25d | Set "Active" with "Paid until" a month ahead. Reload `/pos`. | No banner; sales work. "Recent activity" lists each `subscription.updated` with its reason. | MT-ADM-38 |
| 1.25e | In Studio set `subscription_plans.max_users` for B's plan to B's current staff count. Invite a cashier from the outlet's invitation form. Set the value back. | "The <plan> plan allows N staff accounts. Disable a staff account or upgrade the plan." No invitation is created. | MT-ADM-40 |
| 1.25f | Only with Razorpay test keys set (`docs/BILLING_SETUP.md`). Sign in as owner B → Owner dashboard → "Billing". Pick a plan and click "Continue to Razorpay"; pay with the test card from that guide. Back on Billing, reload after a minute. | Razorpay's payment page opens. Afterwards "Paid until" has moved forward, the page says "Renews automatically through Razorpay.", and the tenant page's Recent activity lists `subscription.provider_event`. Without keys the page says "Online payment is not set up yet." | MT-ADM-41, MT-ADM-44 |
| 1.25g | As a cashier of B, open `/owner/billing`. Then cancel B's subscription on the Razorpay Dashboard (test mode) and reload Billing as owner B. | Cashier: access denied. Owner: "Automatic renewal has ended…", same "Paid until". | MT-ADM-42, MT-ADM-43 |
| 1.26 | Under "Feature overrides", set one feature (for example kds) to "Disable" with a reason and click "Save override". Sign in as owner B and look for that feature. Then set it back to "Use plan default". | Saved and logged. Note whether the feature really disappears. | MT-ADM-32 |
| 1.27 | Read "Recent activity". | **Known:** the onboarding from 1.13 is not listed. Check again after the archive in Session 10. | MT-ADM-33 |

### 1F. Owner invitation (tenant page, under an outlet)

| # | Do | Expect | IDs |
|---|---|---|---|
| 1.28 | Under QA Cafe B, "Invite outlet owner": name "QA Owner B2", email `owner-b2@tikkit.test`, then "Create invitation". | "Share this invitation with the employee. It expires in 48 hours." and a link ending in `/join#<token>`. | MT-INV-01 |
| 1.29 | In a signed-out private window, open the link. Page "Join your outlet". Enter the invited email in "Invited email address" and click "Send sign-in link". | "Check your email on this browser to finish joining." An email arrives in the local inbox. | MT-INV-02 |
| 1.30 | Open the email link in the same private window. | "Choose a new password". | MT-INV-03 |
| 1.31 | Enter a password twice and click "Update password". Sign in with it. | Signed out to `/login` with a green "Password updated…" banner. Sign-in lands on `/owner` for QA Cafe B. | MT-INV-04 |
| 1.32 | Open the same invitation link again and repeat. | "This invitation expired or belongs to another address. Ask your manager for a new link." | MT-INV-05 |
| 1.33 | Create a new invitation. On `/join`, enter a different email and follow that email's link. | The same expiry message. No access. | MT-INV-06 |
| 1.34 | Open `/join` with no `#…`, then `/join#short`, and click "Send sign-in link". | "Open the full invitation link from your manager." | MT-INV-07 |
| 1.35 | Open `/join#` followed by any 36 hex characters and enter an email that has no invitation. | No email should be sent. **(known issue: finding 10)** it is sent and an account with no outlet is created. | MT-INV-08 |
| 1.36 | Create an invitation. In Studio, move its expiry in `staff_invitations` back 49 hours. Accept it. | Expiry message. | MT-INV-09 |
| 1.37 | Invite the same email twice. Try both links. | Only the second works. | MT-INV-10 |
| 1.38 | Open an invitation email link in a different browser. | `/login` with "This sign-in or recovery link could not be opened. Request a new link and open it in the same browser." | MT-INV-11 |
| 1.39 | Under "Add outlet", create an outlet ("Create outlet") and invite an owner for it straight away. Accept. Then set the outlet "Active" and try a fresh invitation. | **Known:** the new outlet starts "Temporarily closed", so the first acceptance fails with the expiry message. After setting it Active it works. | MT-INV-12 |
| 1.40 | Accept another invitation, but close the tab at "Choose a new password". Open `/owner` in that window. | **Check:** you may already be signed in with no password set. Write down what happens. | MT-INV-13 |
| 1.41 | Invite `owner-b@tikkit.test` (already at QA Cafe B) and accept. | The rule is "This person already has an outlet assignment". The screen shows the generic expiry message. | MT-INV-14 |

---

## Session 2 — Owner first login and outlet settings

**Goal:** a new owner lands in the right place; password recovery works; the owner can set up GST, receipts and payment details; the setup wizard works.
**Who / where:** owner B (2A, 2B, 2E), `owner@tikkit.test` on Daybreak (2C), `manager@tikkit.test` (2C, 2E), admin (2D). Desktop.
**Covers:** `MT-ADM-04, 18, 20`, `MT-POS-27`, `MT-AUTH-03 (owner), 09, 11–16, 18, 20, 22`, `MT-SET-01–04, 07–20`, `MT-WIZ-01–11`.

### 2A. First login (owner B)

| # | Do | Expect | IDs |
|---|---|---|---|
| 2.1 | Sign in as `owner-b@tikkit.test`. | Lands on `/owner` for QA Cafe B. | MT-AUTH-03, MT-ADM-04 |
| 2.2 | Open `/settings`. Open `/pos`. | Settings show the address, GSTIN and receipt text entered in 1.13. The POS shows "Menu is empty" and "Add a menu item from menu management to start selling." `/manager` has a default category. | MT-ADM-04, MT-POS-27 |
| 2.3 | Close the browser completely, reopen it and open `/pos`. | Still signed in. | MT-AUTH-20 |
| 2.4 | While signed in, open `/login`. | Note the behaviour. **Known:** the form shows again; there is no redirect. | MT-AUTH-22 |
| 2.5 | Open the account menu (your name, top right) → "Sign Out". | Back on `/login`. | MT-AUTH-18 |

### 2B. Password recovery (owner B, not a seeded account)

| # | Do | Expect | IDs |
|---|---|---|---|
| 2.6 | Open `/login?error=outlet`, `/login?error=recovery`, `/login?reset=success`. | Three banners: "Your account has no active outlet assignment. Ask your manager…", "This sign-in or recovery link could not be opened…", and a green "Password updated. Sign in with your new password." | MT-AUTH-09 |
| 2.7 | Click "Forgot password?". In the "Reset Password" box enter owner B's email and click "Send Reset Link". | "Password reset instructions have been sent to your registered email address." An email arrives. | MT-AUTH-11 |
| 2.8 | Open the reset link in the same browser. | "Choose a new password". | MT-AUTH-12 |
| 2.9 | Enter two different passwords. Then a 7-character password twice. | "Use matching passwords of at least eight characters and try again." both times. | MT-AUTH-13 |
| 2.10 | Enter a valid new password twice and click "Update password". Try the old password, then the new one. | Signed out; green banner on `/login`. The old password fails; the new one works. | MT-AUTH-14 |
| 2.11 | Request another reset and open its link in a different browser. | `/login` with "This sign-in or recovery link could not be opened…". | MT-AUTH-15 |
| 2.12 | Use a reset link that was already used. | Refused. | MT-AUTH-16 |

### 2C. Settings (Daybreak, as `owner@tikkit.test`)

| # | Do | Expect | IDs |
|---|---|---|---|
| 2.13 | Open `/settings`. | Header "Settings" with "Back to Dashboard". Tabs: "Business Profile", "Taxes (GST)", "Receipt Designer", "Receipt Printer", "Pickup display", "Payment Modes". | MT-SET-01 |
| 2.14 | Look for "Roles & Permissions", "Database & Reset", "Simulate Network / Printer Disconnection". | Not present (demo-only). | MT-SET-02 |
| 2.15 | Business Profile: change "Outlet / Brand Name" and click "Save Settings". | "Settings Saved!" The header shows the new name; the next receipt does too (Session 5). | MT-SET-03 |
| 2.16 | Click "Save Settings" again with no changes. | "Settings Saved!" | MT-SET-04 |
| 2.17 | Name of 121 characters; then an empty name. Save each. | "Enter an outlet name". | MT-SET-16 |
| 2.18 | "GSTIN (India)": enter `27AABCS1429B1Z8` (state 27; the outlet is 29). Save. | "GST registration, tax rate, and outlet state must agree". | MT-SET-07 |
| 2.19 | Enter the correct GSTIN in lowercase. Save. | It should be accepted or upper-cased. **Known:** refused. Put the original back. | MT-SET-09 |
| 2.20 | Taxes (GST): click "12%". Read "Current Tax Breakdown:". Do not save yet; the 12% sale is step 5.27. | CGST 6%, SGST 6%. The rate buttons are "5% (Standard Restaurant)", "12%", "18%". | — |
| 2.21 | Untick "Enable GST on Orders", clear the GSTIN and save. Then re-tick and restore the GSTIN. | It should save. **Known:** the GSTIN field is required regardless. | MT-SET-10 |
| 2.22 | Receipt Designer: change "Header Welcome Note" and "Footer Greeting". | The preview changes. The printed receipt is checked in Session 5. | MT-SET-11 |
| 2.23 | Look at GST in the receipt preview with the rate at 12%, and with GST off (do not save). | **Known (finding 13):** always ₹29.50. | MT-SET-12 |
| 2.24 | Tick "Print Guest WiFi credentials", enter a "Guest WiFi Password", and save. | Saved. Receipt and network checks are in Session 5 (step 5.39). | MT-SET-13 |
| 2.25 | Receipt Printer: click "Test Feed". | Button reads "Test Feed Sent". **Known:** nothing prints. | MT-SET-14 |
| 2.26 | Payment Modes: set "Store UPI VPA / ID" and save. | Saved. There are no on/off switches here (see 0.7). | MT-SET-15 |
| 2.27 | Look for the kitchen target time. | **Known:** not in Settings. It is only in the admin outlet editor, "KDS Screen & Target Time". | MT-SET-19 |
| 2.28 | DevTools → Network → Offline. Change something and save. Go back online. | An error, and your edits stay on screen. **Known:** the error shows twice. | MT-SET-17 |
| 2.29 | Change the outlet name on the desktop, then watch the POS in window B. | Window B picks it up at its next refresh (about 12 seconds on `/pos`). | MT-SET-18 |
| 2.30 | In Studio, open `pos_preferences` for Daybreak. | Only known setting keys are stored. | MT-SET-20 |
| 2.31 | Sign in as `manager@tikkit.test`, open `/settings`. Change only the outlet name and save. Then change the GST rate and save. | The name saves. The rate change shows "Your outlet access does not allow this operation." (known issue: finding 12) | MT-SET-08 |

### 2D. Admin feature flags (admin window)

| # | Do | Expect | IDs |
|---|---|---|---|
| 2.32 | Admin → "Feature Flags & White-Labeling". At "Customising Outlet:" pick Daybreak. Find "Indian GST Tax Engine", "Auto-Print Thermal Receipt" and "Accepted Payment Tenders" (Cash, UPI QR, Card). | All three are present. The GST toggle is checked on the POS in step 5.29; the tenders in 5.22. | MT-ADM-18 |
| 2.33 | Type a footer in "Receipt Footer Message" for Daybreak. Switch "Customising Outlet" to QA Branch. Click into the footer field and out again. Switch back and forth. | QA Branch must keep its own footer. **Check:** Daybreak's text may be saved onto QA Branch. | MT-ADM-20 |

### 2E. Setup wizard (`/setup`, typed by hand; do this on tenant B)

The wizard overwrites outlet settings, so run it as owner B, not on Daybreak.

| # | Do | Expect | IDs |
|---|---|---|---|
| 2.34 | As owner B, open `/setup`. | "Restaurant Onboarding Wizard", "Step 1 of 6 · Brand". Steps: Brand, Outlet, GST & Tax, FSSAI & Receipt, Operations, Catalog & Team. | MT-WIZ-01 |
| 2.35 | Click "Skip to POS". Come back to `/setup`. | `/pos`; nothing saved. | MT-WIZ-10 |
| 2.36 | Step 1 with "Restaurant Brand Name" empty → "Continue to Step 2". | "Please enter a valid restaurant brand name." | MT-WIZ-02 |
| 2.37 | Step 2 with a 5-digit "Pincode". Open the "State Code" list. | "Pincode must be exactly 6 digits." **Known:** only five states (29, 27, 07, 33, 36). | MT-WIZ-03, MT-WIZ-11 |
| 2.38 | Step 3: GSTIN `ABC`; then a valid GSTIN for the wrong state. | "Invalid GSTIN format. Must be 15 characters (e.g. 29AABCS1429B1Z8)." Then "GSTIN state code prefix (xx) does not match selected state (yy)." Note: only 5% and 18% are offered here (Settings also offers 12%). | MT-WIZ-04 |
| 2.39 | Step 4: FSSAI of 13 digits. | "FSSAI license number must be exactly 14 digits." | MT-WIZ-05 |
| 2.40 | Complete all six steps → "Complete Onboarding & Launch Counter". Open Settings. | Lands on `/pos`. Settings show the new address, GSTIN and receipt text. | MT-WIZ-06 |
| 2.41 | Check brand name, legal name, category and head cashier afterwards (Settings, Studio). | **Known:** none of these are saved. | MT-WIZ-08 |
| 2.42 | Run the wizard again without changing the address. | **Known:** city and pincode are appended to the address again. | MT-WIZ-09 |
| 2.43 | As `manager@tikkit.test` on Daybreak, open `/setup`, untick "Enable GST Billing" and complete it. | It should save the non-tax fields. **Known (finding 12):** refused entirely, so Daybreak is unchanged. | MT-WIZ-07 |

---

## Session 3 — Menu, catalog and add-ons

**Goal:** a manager can build the menu that the rest of the test uses.
**Who / where:** `manager@tikkit.test` → `/manager` → tab "Menu & Pricing". Cashier `/pos` in window B to see changes arrive.
**Covers:** `MT-MENU-01–04, 06–19, 21, 22`, `MT-86-07`. (`MT-MENU-05` is in Session 5, `MT-MENU-20` in Session 10.)

| # | Do | Expect | IDs |
|---|---|---|---|
| 3.1 | Click "Add Product". In "Add Menu Item" enter "QA Tea", price 199, a category, a station ("Cold Station", "Expo Pass", "Grill Station" or "Fry Station"), and click "Create Product". | Listed in the table. Appears on the POS within about 12 seconds. | MT-MENU-01 |
| 3.2 | Create "QA Bun" ₹45 and "QA Paise" ₹39.95. | QA Paise is saved to the paisa (₹39.95). | MT-MENU-04 |
| 3.3 | Try a blank name, then a name of only spaces. | "Enter an item name, an available category and a valid price." | MT-MENU-02 |
| 3.4 | Price 0 (name it "QA Free"), then −1, then 100000001. Then exactly 100000000. | 0 saves. −1, 100000001 and 100000000 are refused with "Enter a valid price"; 99999999.99 is the highest price that saves. | MT-MENU-03 |
| 3.5 | Edit QA Tea, QA Bun and QA Paise and upload a 1 MB JPEG, a PNG and a WebP. | Each shows on its POS card. | MT-MENU-06 |
| 3.6 | Upload a 6 MB image, a GIF, a PDF renamed to `.jpg`, and an SVG. | "Select a JPEG, PNG or WebP image up to 5 MB." or "Could not read this image. Choose another file." The SVG is refused. | MT-MENU-07, MT-MENU-08 |
| 3.7 | Edit QA Free (no image) and save without adding one. Look at its image in Studio. | No image should be stored. **Known:** a cappuccino placeholder is saved. | MT-MENU-09 |
| 3.8 | Click "+ New Add-on Category". In "New Add-on Category" set "Category Name" QA Size, "Min Selection" 1, "Max Selection" 1 → "Create Category". | Created; shows "Min: 1 · Max: 1". | MT-MENU-11 |
| 3.9 | Create "QA Extras" with min 0, max 2. Then try min 3 / max 2, and an empty name. | QA Extras is created. The bad ones show "Enter a category name and set a maximum at least as high as the minimum." | MT-MENU-12 |
| 3.10 | "+ Add Modifier Item" → "Add New Modifier Item": target QA Size, "Small" price 0 → "Save Add-on Item". Then "Large" 30. Add three items to QA Extras (for example "Extra Shot" 20, "Oat Milk" 25, "Caramel" 15). | Listed in their categories. On the POS dialog "Large" shows as "+₹30.00" and "Small" as "Free". | MT-MENU-13 |
| 3.11 | Open the add-item dialog with no category chosen, or no name. | "Choose an add-on category and enter an item name." | MT-MENU-14 |
| 3.12 | Edit QA Tea → "Applicable Add-on Categories": tick QA Size and QA Extras → "Save Changes". | The POS dialog for QA Tea shows both groups (checked in Session 5). | MT-MENU-10 |
| 3.13 | Click the "In Stock" pill on "Caramel". | It reads "Out" and shows "Sold out" in the POS dialog (step 5.10). Switch it back afterwards. | MT-MENU-15 |
| 3.14 | Add a throwaway add-on, click its trash icon ("Delete modifier") and confirm `Remove "<name>" from this category?`. | It should be gone. **Known:** it comes back as "Out" and can be switched on again. | MT-MENU-16 |
| 3.15 | Use "Search dishes..." and the category filter. | The list filters. | MT-MENU-17 |
| 3.16 | Look for ways to delete a product, add a menu category, edit an add-on, or change a category's limits. | **Known:** none exist. | MT-MENU-18 |
| 3.17 | Click a product's availability pill ("In Stock (Live)" ↔ "Out of Stock"). Watch the POS. Set it back. | Same effect as the kitchen toggle in Session 6. | MT-86-07 |
| 3.18 | DevTools → Offline. Edit a product and save. | A clear error; the dialog keeps what you typed. | MT-MENU-21 |
| 3.19 | Create products named with 200 characters, with an emoji, and in Hindi or Kannada. Sell one in Session 5. | Saved and shown without breaking the card or the receipt. | MT-MENU-22 |
| 3.20 | As `cashier@tikkit.test`, open `/manager`. | "Access restricted". | MT-MENU-19 |

---

## Session 4 — Staff, roles and permissions

**Goal:** owners and managers can add staff with the right roles; each role reaches only its screens; disabling works.
**Who / where:** `owner@tikkit.test` and `manager@tikkit.test` on Daybreak, `/manager` → "Staff". Window B for signing in as the new people.
**Covers:** `MT-STAFF-01–17, 19–22`, `MT-AUTH-02, 03, 08`, `MT-RBAC-01, 05, 12, 13`, `MT-OWN-13`. (`MT-STAFF-18` is in Session 10.)

### 4A. Adding staff

| # | Do | Expect | IDs |
|---|---|---|---|
| 4.1 | As owner, open `/manager` → "Staff". | Everyone at this outlet with role, contact and status. | MT-STAFF-01 |
| 4.2 | "Add Staff" → "Add Team Member": name "QA Cashier", role Cashier, email `qa-cashier@tikkit.test`, a test password of 6+ characters, a 4-digit PIN → "Create Member". Sign in as that person in window B. | Listed as "Active". Window B lands on `/pos`. | MT-STAFF-02 |
| 4.3 | Repeat to create "QA Cashier Off" (`qa-cashier-off@tikkit.test`). You will disable this one. | Active. | MT-STAFF-02 |
| 4.4 | In Studio, look at `audit_logs` for the new rows. | One `staff.created` row per person, naming the creator. | MT-STAFF-22 |
| 4.5 | As owner, add "QA Manager" with role "Store Manager". Sign in as them. | Created; lands on `/manager`. | MT-STAFF-03 |
| 4.6 | As `manager@tikkit.test`, open "Add Staff" and open the role list. | No "Store Manager" (only Cashier and Kitchen Staff). | MT-STAFF-04 |
| 4.7 | Try an empty name; PIN `12`; a 5-character password; no email. | "Enter the staff member full name."; "PIN must be 4 digits."; "Provide a work email and a password of at least 6 characters." | MT-STAFF-05, 06, 07 |
| 4.8 | Use `cashier@tikkit.test` (already at this outlet) as the email. Then sign in as the cashier. | "Unable to create this staff account. Verify the details or use a different work email." The cashier's password still works. | MT-STAFF-08 |
| 4.9 | Use `admin@tikkit.test`, then `owner-b@tikkit.test`. Then sign in as each. | The same message. Both still sign in with their old passwords. (Retest of SEC-01.) | MT-STAFF-09 |
| 4.10 | Remove `SUPABASE_SERVICE_ROLE_KEY` from `.env.local`, restart `npm run dev`, try "Add Staff". Put the key back and restart. | "Direct account creation requires SUPABASE_SERVICE_ROLE_KEY on the server. Use the invite link instead." | MT-STAFF-10 |
| 4.11 | Look at the prefilled PIN. Compare the password rules here with the reset page. | **Check:** the default PIN is `1234` for everyone. Staff creation accepts 6 characters; the reset page demands 8. Record both for a decision. | MT-STAFF-11, MT-STAFF-12 |
| 4.12 | As owner and as manager, look for a way to invite staff by link. | **(known issue: finding 9)** none, although the README and the message in 4.10 mention it. | MT-STAFF-13 |
| 4.13 | Search staff with "Search staff members...". | The list filters. | MT-STAFF-19 |
| 4.14 | Owner dashboard → team card → "Add Staff". Press Esc inside "Add Team Member". | Same dialog and rules. **Known:** Esc does not close it. | MT-STAFF-20, MT-STAFF-21 |

### 4B. Who lands where, and who can open what

| # | Do | Expect | IDs |
|---|---|---|---|
| 4.15 | Sign in as cashier, kitchen, manager and owner in turn. | `/pos`, `/kds`, `/manager`, `/owner`. | MT-AUTH-02, MT-AUTH-03 |
| 4.16 | Signed in as each role, type each address in the table below. | ✓ = the page loads; ✗ = "Access restricted". The admin reaches outlet pages as a stand-in owner of the default active outlet. | MT-RBAC-01 |
| 4.17 | As each role, open the account menu. | "Authorized Modules" lists only what that role can open. | MT-RBAC-05 |
| 4.18 | In Studio, add a `user_permission_overrides` row granting `kds.access` to QA Cashier at Daybreak. Refresh as QA Cashier. | `/kds` opens for QA Cashier only. | MT-RBAC-12 |
| 4.19 | Add an override revoking `orders.view` from QA Cashier. | `/orders` shows "Access restricted" for them. Remove both overrides afterwards. | MT-RBAC-13 |
| 4.20 | Add an override revoking `reports.export` from QA Manager. Leave it for step 9.25. | — | (setup for MT-REP-13) |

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

### 4C. Disabling staff (use QA Cashier Off)

| # | Do | Expect | IDs |
|---|---|---|---|
| 4.21 | In window B, sign in as QA Cashier Off and add items to the cart. In window A (owner), click their "Active" pill and confirm "Disable QA Cashier Off at this outlet?". In window B, tap Checkout. | Window A shows "Deactivated". Window B's next action or refresh is refused and the screen locks. No sale is saved after the disable. | MT-STAFF-14, MT-STAFF-15 |
| 4.22 | Sign in as QA Cashier Off. | "Your account has no active outlet assignment." and you stay signed out. | MT-AUTH-08 |
| 4.23 | As `manager@tikkit.test`, try to disable QA Manager, then the owner. | "Could not disable this staff assignment." | MT-STAFF-16 |
| 4.24 | As manager, on the owner dashboard team card, click the "Active" pill ("Click to deactivate") on QA Manager. | **Known:** the pill is offered but the action fails. | MT-OWN-13 |
| 4.25 | Try to re-enable QA Cashier Off, or add them again with the same email. | **(known issue: finding 9)** neither works from the screen. | MT-STAFF-17 |

---

## Session 5 — Cashier: counter, payments and receipts

**Goal:** a cashier can sell every kind of cart with every payment mode, and the receipt is right to the paisa.
**Who / where:** `cashier@tikkit.test` on `/pos` (tablet or desktop). Window B: owner, manager or admin as each step says. Printer on.
**Covers:** `MT-POS-01–17, 19–26`, `MT-PAY-01–15, 17–24`, `MT-PRN-01–09, 11–16`, `MT-SET-05, 06`, `MT-MENU-05`, `MT-ADM-19`.

Write every sale on your tally sheet (token, items, mode, total). Sessions 8, 9 and 13 check against it.

### 5A. Menu and cart

| # | Do | Expect | IDs |
|---|---|---|---|
| 5.1 | Open `/pos`. | Title "POS Express Counter"; category chips starting with "All items"; product cards with photo, name and price; the cart says "Tap a menu item to start this order." | MT-POS-01 |
| 5.2 | Read the header subtitle. | **Known (finding 13):** always "Counter 01 · <name>". | MT-POS-24 |
| 5.3 | Type in "Search menu…". Press Esc, click the page, press "/". Search `zzzz`. | The list filters by name and description and "Clear" appears. "/" focuses search. `zzzz` shows "No matching items" with "Show all items". | MT-POS-02, 03, 04 |
| 5.4 | Click each category chip, then "All items". Click the round "Reset Filters" icon. | The list and heading change; "All items" restores everything. Reset returns to all items and clears search. | MT-POS-05, MT-POS-06 |
| 5.5 | Tap QA Bun, then again. Use "Increase" and "Decrease". Decrease to zero. | One line, quantity 1, then 2; totals follow; at zero the line is removed. | MT-POS-07–10 |
| 5.6 | Raise a line to 1,000. | "Increase" is disabled at 1,000. | MT-POS-11 |
| 5.7 | Tap QA Tea. | "Customize item" dialog. "QA Size" shows "Required: 1–1"; "QA Extras" shows "Optional: up to 2". | MT-POS-12 |
| 5.8 | Without choosing a size, look at "Add to Cart". Tap three QA Extras items. | "Add to Cart" is disabled. The third extra is ignored. | MT-POS-13, MT-POS-14 |
| 5.9 | Choose Large and one extra, quantity 2, "Add to Cart". Add QA Tea again with the same choices, then with different ones. | The line shows the unit price with add-ons and "Toppings: …". Same choices merge into the line; different choices make a new line. | MT-POS-15, MT-POS-16 |
| 5.10 | Open the dialog and press Esc. Reopen and click X. With "Caramel" set to "Out" (step 3.13), open QA Tea. | Closes both ways; nothing added. Caramel shows "Sold out" and cannot be picked. | MT-POS-17, MT-POS-19 |
| 5.11 | Click the "Add-ons" chip and add an add-on on its own. Sell it. | It sells as a standalone item. | MT-POS-20 |
| 5.12 | Build each cart in table 0.6 (the first six rows). Do not check out yet except where asked below. | Subtotal, the tax line and Total match the table. | MT-POS-21 |
| 5.13 | Read the tax line. | "Total sales tax (GST 5%)". (With GST off it reads "Tax — Non-GST (₹0.00)"; see 5.28.) | MT-POS-22 |
| 5.14 | Look for a way to remove a line, clear the cart, add a note, apply a discount, hold an order or share a receipt. | **Known:** none exist (see 0.7). | MT-POS-23 |

### 5B. Payments

| # | Do | Expect | IDs |
|---|---|---|---|
| 5.15 | Empty cart. | The button reads "Checkout" and is disabled. | MT-PAY-01 |
| 5.16 | Add QA Tea. Select Cash. Under "Tender Notes:" look at the quick buttons. | "Exact", "₹500", "₹1000", "₹2000"; none below the total. | MT-PAY-06 |
| 5.17 | Tap "Exact", then the button "Checkout (CASH) · ₹209.00". | "Order Successful!" and below it "Token #N created · Order queued in kitchen"; total ₹209. (fixed: finding 28 — should now pass) The word "Token" appears once, not "Token Token #N". | MT-PAY-02 |
| 5.18 | Check the left side of the success panel. | "Order Details": "Order Number", "Table / Type" Takeaway, "Customer" Guest, "Payment Method", items, Subtotal, tax, Total. | MT-PAY-19 |
| 5.19 | Click "Start New Order". | The cart and tendered amount are cleared. | MT-PAY-20 |
| 5.20 | Add QA Tea, select Cash, leave the cash field empty, Checkout. | The sale should go through, or the field should say what is missing. **(known issue: finding 6)** "Cash tendered must cover the full amount." although the placeholder shows the total. | MT-PAY-03 |
| 5.21 | Enter 200 for the ₹209 cart and check out. Then enter 500 and check out. Reprint. | 200: "Cash tendered must cover the full amount." and no order. 500: "Change Return:" ₹291.00 before checkout; the receipt shows "Tendered / Change" ₹500.00 / ₹291.00. | MT-PAY-04, MT-PAY-05, MT-PRN-04 |
| 5.22 | Tap "Exact" for QA Tea, then add QA Bun, then Checkout. | The tendered amount should follow the new total. **(known issue: finding 6)** it stays at 209 and checkout fails. | MT-PAY-07 |
| 5.23 | Sell QA Tea with UPI, then with Card. Look for a reference field. | Saved with mode UPI and Card. **(known issue: finding 7)** no reference field. | MT-PAY-08, 09, 10 |
| 5.24 | Admin window: "Feature Flags & White-Labeling" → Daybreak → "Accepted Payment Tenders" → turn Card off. Wait up to 12 seconds on the POS. Then turn Cash and UPI off too. Turn all back on. | Card is disabled on the POS. With all off: "No payment method enabled" and no checkout. | MT-PAY-11, MT-PAY-12, MT-ADM-19 |
| 5.25 | Make a card sale and reload. | Note which mode is preselected. It should follow the outlet default. | MT-PAY-13 |
| 5.26 | Tap Checkout twice quickly. Then make three sales in a row. | One order only; the button shows "Saving order…" and is disabled. Token numbers rise by one each time. | MT-PAY-14, MT-PAY-21 |
| 5.27 | Owner window: Settings → Taxes → "12%" → Save. Wait 12 seconds. Sell QA Tea. Set it back to 5%. | CGST 11.94, SGST 11.94, total ₹223. | MT-SET-05 |
| 5.28 | Owner: untick "Enable GST on Orders" and save. Sell QA Paise. Re-enable. | Total ₹39.95, no tax, tax line "Non-GST (₹0.00)", receipt headed "TOKEN RECEIPT". (fixed: finding 26 — should now pass) No "Invoice No (Rule 46)" line and no `INV/…` number. | MT-PAY-22, MT-SET-06 |
| 5.29 | Admin: toggle "Indian GST Tax Engine" off for Daybreak, sell QA Tea, toggle it back on. | Tax drops at the next POS refresh, then returns. | (MT-ADM-18) |
| 5.30 | With QA Tea in the cart, have the manager change its price (Session 3 editor), then check out within 12 seconds. | "Menu prices or taxes changed. Review the cart and try again." No order. After the next refresh the cart shows the new price. Put the price back. Old orders keep the old price. | MT-PAY-15, MT-MENU-05 |
| 5.31 | Fill the cart, click on an empty part of the page, press Enter. Then tap a product card and press Enter. | Enter on the page body checks out. **Known:** after tapping a card, Enter adds the product again. | MT-PAY-17, MT-PAY-18 |
| 5.32 | Sell 20 different lines in one order. | Saved; the receipt lists all 20 (see 5.37 for clipping). | MT-PAY-23 |
| 5.33 | Sell QA Free (₹0). | Saved with no error. | MT-PAY-24 |
| 5.34 | (fixed: finding 1 — should now pass) Sell several paise carts: QA Paise ×1 (₹42), QA Paise ×3, QA Paise + QA Tea (Large) + extras. | Each saves on the first try. None is refused with "Menu prices or taxes changed…". | (finding 1) |
| 5.35 | (fixed: finding 16 — should now pass) If the menu allows, build a cart of more than 100 different lines (vary add-ons to make more lines) and check out. | Refused before anything is saved with "A sale can have at most 100 different items. Remove some lines or split the order." The register stays usable; no "The saved checkout is unreadable" panel. | (finding 16) |

### 5C. Receipts and printing

| # | Do | Expect | IDs |
|---|---|---|---|
| 5.36 | Complete a GST sale. Note the pill on the success panel. | Auto-print is on by default: the print dialog opens by itself about half a second after the success panel, and the pill reads "Automatic printing enabled". | MT-PRN-05 |
| 5.37 | Click "Reprint Bill" and print. Read the paper. | Only the receipt, 80 mm wide. Store name, the legal name from the GST registration when it differs, address, GSTIN and FSSAI (a tax invoice always prints the GSTIN, even with "Print GSTIN & FSSAI license on receipt" off), "TAX INVOICE", "Order Token", "Invoice No (Rule 46)" as `INV/26/…`, "Service Mode / SAC", "Place of Supply" as "<state> (<code>)", "Reverse Charge: No", "Counter Staff", items with "+ <add-on>", Subtotal, Taxable Value, "CGST @ 2.5%", "SGST @ 2.5%", Rounding, Total, Payment Method, "For <legal name> / Authorised Signatory", footer. Arithmetic matches table 0.6 to the paisa. | MT-PRN-01, 02, 03 |
| 5.38 | Print a 25-line order. | Every line prints. **Check:** the item list may be clipped to a short scroll area. | MT-PRN-09 |
| 5.39 | With Guest Wi-Fi on (2.24), sell and print. As cashier, open DevTools → Network and find the workspace response; search for the Wi-Fi password. Turn the option off and sell again. | "Guest WiFi:" is printed. The password is in the cashier's response only while printing is on. With it off, new receipts have no Wi-Fi line. | MT-PRN-07, MT-SET-13 |
| 5.40 | Admin: turn "Auto-Print Thermal Receipt" off. Make a sale. | No print dialog. The pill reads "Use Reprint Bill to print a receipt". Turn it back on. | MT-PRN-06 |
| 5.41 | Owner: change the receipt footer. Reprint an order made before the change from Today's Orders. Print a new sale. | The old receipt keeps its original footer. The new one shows the new footer and header (2.22). | MT-PRN-08, MT-SET-11 |
| 5.42 | Cancel the print dialog. Open `/orders`, find the sale and reprint. | The sale is unaffected and reprints. | MT-PRN-11 |
| 5.43 | Run the printer out of paper mid-print. Reprint later. | Same token and invoice number; no new sale. | MT-PRN-12 |
| 5.44 | Sell dine-in at table T4, then a takeaway. Read the service line on each receipt. | "Dine-in · Table T4 · SAC 996331", then "Takeaway · SAC 996331". (fixed: finding 31) | MT-PRN-14 |
| 5.44a | Add QA Tea. Under the cart total click "Business invoice (GSTIN)". Enter GSTIN `27AAPFU0939F1ZV`, name "QA Traders Pvt Ltd", address "4 MG Road, Pune". Click "Bill to this business", then check out and print. | The cart shows "Bill to QA Traders Pvt Ltd 27AAPFU0939F1ZV". The receipt has a "Billed To" block with the name, address and GSTIN; place of supply is still the outlet's state, with CGST and SGST. The next cart shows "Walk-in customer". | MT-PRN-15 |
| 5.44b | Open the dialog again and enter `27AAPFU0939F1ZW` (last character changed); then a correct GSTIN with the address empty. Then click "Remove". | Each is refused with a message under the fields and nothing is billed. "Remove" returns the cart to "Walk-in customer". With GST off for the outlet (5.28) the button is not shown. | MT-PRN-16 |
| 5.45 | Click "Today's Sales: ₹X". | Panel "Today's Revenue" with "UPI / QR Payment", "Cash in Drawer", "Card Terminal". The total equals your tally of today's paid orders minus refunds; UPI + cash + card = total. | MT-POS-25 |
| 5.46 | In that panel press Esc. Then click "Print Daily Summary". | **Known:** Esc does nothing although the button says "Close (Esc)". The slip is headed "DAILY CASHIER REVENUE SUMMARY" with the same figures. | MT-POS-26, MT-PRN-13 |
| 5.47 | Make one more QA Tea cash sale and, in Studio, set its `created_at` back one day. This is "yesterday's order" for Sessions 8 and 9. | — | (setup) |

---

## Session 6 — Kitchen display

**Goal:** every sale reaches the kitchen, cooks can work it through the lanes, and out-of-stock reaches the counter.
**Who / where:** `kitchen@tikkit.test` on `/kds` in window B (tablet, landscape). Cashier on `/pos` in window A. `kitchen2@tikkit.test` in a third window for 6.27.
**Covers:** `MT-KDS-01–17, 20–35`, `MT-86-01–06`, `MT-POS-18`, `MT-PAY-16`. (`MT-KDS-18`, `19` are in Session 8.)

Screen map: header "Kitchen Display" with "Recall Last", "Bumped History" / "Back to Board", "Sound on" / "Sound off", "Full screen". Below it, "Station" and "Stock (n sold out)". Lanes: "Incoming", "In preparation", "Ready for pickup".

### 6A. A ticket's life

| # | Do | Expect | IDs |
|---|---|---|---|
| 6.1 | Make a sale at the counter. | A ticket appears under "Incoming" within about 6 seconds, with the same token as the receipt. | MT-KDS-01 |
| 6.2 | Read the card. | Token, order type (Takeaway), a timer, and each item as "2x QA Tea" with its add-ons underneath. **Known:** an add-on shows with a double plus, "++Large". | MT-KDS-02, MT-KDS-27 |
| 6.3 | Click "Start Prep", then "Mark Ready", then "Collected". Check `/orders` as cashier. | In preparation → Ready for pickup (all items ticked) → gone. The order shows "completed". | MT-KDS-03, 04, 05 |
| 6.4 | Click "Back" on a ready ticket, then on a preparing ticket. | Each moves back one lane. | MT-KDS-06 |
| 6.5 | (fixed: finding 17 — should now pass) Sell QA Tea + QA Bun. On the Incoming ticket, tick one item. | The tick stays, and the ticket moves to "In preparation" (starting an item starts the ticket). **NEW vs Part C:** `MT-KDS-07` says "stays in its lane"; since migration `00031` it moves to In preparation. Before `00031` the tick was lost. | MT-KDS-07 |
| 6.6 | Tick the second item. | The ticket jumps to "Ready for pickup". | MT-KDS-08 |
| 6.7 | Click "Back" on it, then un-tick one item. | In "In preparation" with one item un-ticked. | MT-KDS-09 |
| 6.8 | Drag a card from Incoming to Ready with a mouse. Then try dragging on the touchscreen. | Mouse drag works. **Check:** touch drag may not work; the buttons must be enough. | MT-KDS-10, MT-KDS-11 |
| 6.9 | Click empty board space. Use the arrow keys, Space, then R. | The outline moves between tickets; Space advances the selected ticket; R recalls the last collected ticket. | MT-KDS-12 |
| 6.10 | Set "Station" to Grill. Reload. | Only tickets with a Grill item; the header count follows. After reload: "All stations". | MT-KDS-13, MT-KDS-14 |
| 6.11 | Leave one ticket in Incoming for more than the target time (12 minutes by default). Also leave one in Ready. | The Incoming timer turns red and the card is highlighted. The Ready ticket never turns red. **Note:** the target comes from the outlet settings. If you saved the outlet in the admin editor, its form defaults to 7 minutes, so the target may now be 7. | MT-KDS-15 |

### 6B. The ticket drawer and its menu

| # | Do | Expect | IDs |
|---|---|---|---|
| 6.12 | Click a token on a card. | A drawer with item lines, status ("Not started" / "In progress" / "Ready for pickup") and a button "Start cooking", "Mark ready" or "Bump ticket". | MT-KDS-16 |
| 6.13 | Drawer → "…" → "Mark as rush". Then "Remove rush priority". | The card gains a red border, then loses it. | MT-KDS-17 |
| 6.14 | Click "Sound off", then advance a ticket. With sound on, make a new sale and listen. | **(known issue: finding 8)** the toggle has no effect, and there is no new-order chime. | MT-KDS-20, MT-KDS-21 |
| 6.15 | "…" → "Add preparation note", save "No onions". | **(known issue: finding 8)** saved but shown nowhere. | MT-KDS-22 |
| 6.16 | "…" → "Hold ticket". | **(known issue: finding 8)** plays a sound and does nothing else. | MT-KDS-23 |
| 6.17 | "…" → "Print ticket (KOT)". | An 80 mm slip headed "KITCHEN ORDER TICKET (KOT)" with items. **(known issue: finding 8)** add-ons, table, rush and note are missing. Part C calls the button "Print ticket". | MT-KDS-24 |
| 6.18 | Click "Bumped History". Search with "Search ticket, table or customer". On one row click "Return to Ready". Read the "Prep time" column. | Today's collected tickets ("Bumped tickets"). The ticket returns to Ready. **NEW vs Part C:** `MT-KDS-25` calls the button "Recall ticket"; the code says "Return to Ready" (`features/kds/BumpedTicketsView.tsx:236`). **(known issue: finding 13)** every prep time reads "08:12". | MT-KDS-25, MT-KDS-26 |

### 6C. Out of stock (86)

| # | Do | Expect | IDs |
|---|---|---|---|
| 6.19 | Click "Stock (n sold out)". | Dialog "Kitchen 86 / Line Availability" listing dishes. | MT-86-01 |
| 6.20 | Click "In Stock" on QA Bun. Watch the POS. | It becomes "86'd (OOS)" and the count rises. The POS card shows "Sold Out" within about 12 seconds and cannot be tapped. | MT-86-02, MT-86-03, MT-POS-18 |
| 6.21 | Before the POS refreshes, put QA Bun in a cart (do it with the cart already filled), then mark it out of stock, then Checkout. | "An item is no longer available". No order. | MT-PAY-16 |
| 6.22 | Click "86'd (OOS)" again. | Back on sale within about 12 seconds. | MT-86-04 |
| 6.23 | Use "Search dishes..." and the station chips in the dialog. | The list filters. | MT-86-05 |
| 6.24 | Try to toggle a tenant-wide product, if one exists. | "This item is managed at tenant level or is unavailable". **Check:** the message may sit behind the dialog. | MT-86-06 |

### 6D. Two screens, offline, layouts, volume

| # | Do | Expect | IDs |
|---|---|---|---|
| 6.25 | No tickets at all. | "All caught up", "Station idle", "Counter clear". | MT-KDS-32 |
| 6.26 | At 390 px. | Lane tabs "Incoming (n)", "Preparing (n)", "Ready (n)". | MT-KDS-33 |
| 6.27 | Open `/kds` as `kitchen2@tikkit.test` too. Click "Start Prep" on the same ticket on both within a second. Then act on one screen only. | The ticket ends in "In preparation", not "Ready". The other screen follows within about 6 seconds. | MT-KDS-28, MT-KDS-29 |
| 6.28 | Go offline and click "Start Prep". Stay offline 10 seconds. | A banner with "Could not save or load the outlet data…"; the card does not move. Then "Live updates paused · …" with "Reconnect"; timers stop. | MT-KDS-30, MT-KDS-31 |
| 6.29 | Create 30 open tickets. | The board scrolls and stays responsive. | MT-KDS-35 |
| 6.30 | Leave one ticket un-collected overnight. Check it in Session 13. | Still on the board next morning. | MT-KDS-34 |

---

## Session 7 — Customer pickup board

**Goal:** the TV shows token numbers only, follows the kitchen, and can be disconnected.
**Who / where:** owner on Daybreak `/settings` (window A), a signed-out browser or TV (window C), kitchen (window B), cashier.
**Covers:** `MT-PICK-01–18`.

| # | Do | Expect | IDs |
|---|---|---|---|
| 7.1 | Settings → "Pickup display" (heading "Customer pickup screen") → "Get display link". | A link `…/pickup#<id>`, the message "Open this link in the pickup screen’s browser." and "Open pickup screen". | MT-PICK-01 |
| 7.2 | Open the link in window C (signed out). | The outlet name, lanes "Preparing" and "Ready for pickup". With no orders: "No orders in preparation." and "Ready orders will appear here." | MT-PICK-02, MT-PICK-16 |
| 7.3 | Make a sale. | Its number appears under "Preparing" within about 3 seconds, without "Token #". | MT-PICK-03 |
| 7.4 | Kitchen: "Start Prep", "Mark Ready", "Collected". | Stays under Preparing; moves to Ready for pickup; disappears. | MT-PICK-04, 05, 06 |
| 7.5 | DevTools → Network on window C, open a `pickup_queue` response. | Only the outlet name and, per ticket, a token and a ready flag. No names, items or prices. | MT-PICK-08 |
| 7.6 | Open `/pickup` with no `#…`, then with `#abc`. | "Open the display link from outlet settings." | MT-PICK-09 |
| 7.7 | Open `/pickup#` followed by a random valid-looking ID (any UUID). | "Display disconnected. Request a new link from the outlet." | MT-PICK-10 |
| 7.8 | Take window C offline for 20 seconds, then back. | "Reconnecting · order updates paused" with the last tokens still shown; it recovers by itself. | MT-PICK-13 |
| 7.9 | Reload the Settings page and open "Pickup display" again. | **Known:** the link is not shown until "Get display link" is pressed again. (Pressing it returns the same link while enabled.) | MT-PICK-15 |
| 7.10 | Click "Disable display link". | "Display link disabled." Window C shows "Display disconnected…" within about 3 seconds. | MT-PICK-11 |
| 7.11 | Click "Get display link" again. Try the old link. | A new link. The old one stays dead. | MT-PICK-12 |
| 7.12 | Leave window C on the old, disconnected link, then re-enable. | **Known:** the board does not retry; it needs a reload with the new link. | MT-PICK-14 |
| 7.13 | As manager, get the link. As cashier, try to open Settings. | Manager can. Cashier gets "Access restricted". | MT-PICK-18 |
| 7.14 | Leave the board running for four hours on the TV, with sales now and then. Refunds are checked in Session 8 (step 8.12). | Still updating; no memory growth or blank screen. | MT-PICK-17 |

---

## Session 8 — Refunds and credit notes

**Goal:** a refund needs a supervisor, takes the order off every board, issues a credit note and moves the money figures.
**Who / where:** cashier on `/orders` (window A); the manager's email and password typed into the cashier's dialog; kitchen (window B); pickup board (window C).
**Covers:** `MT-REF-01–20`, `MT-KDS-18, 19`, `MT-PRN-10`, `MT-PICK-07`, `MT-ADM-25`.

The refund dialog ("Authorize refund") has "Supervisor email", "Supervisor password", "Refund reason", "Payment refund reference" (marked "(card or UPI only)" for cash), and buttons "Cancel" and "Approve and record refund".

| # | Do | Expect | IDs |
|---|---|---|---|
| 8.1 | Write down the last invoice number on a receipt. | — | (for MT-REF-13) |
| 8.2 | As cashier, open a paid cash order on `/orders` and click "Record refund". | Dialog "Authorize refund" / "Refund Token #N (₹209.00)". | MT-REF-01 |
| 8.3 | Submit with empty fields. Type 501 characters in "Refund reason". Press Esc. | Blocked by the browser. The reason field stops at 500. **Known:** Esc does nothing; use "Cancel". | MT-REF-02, MT-REF-16, MT-REF-20 |
| 8.4 | Enter the cashier's own email and password, with a reason. | "Refund approval requires a supervisor assigned to this outlet" | MT-REF-03 |
| 8.5 | Manager email, wrong password. | "Supervisor sign-in failed. Check the credentials and try again." The password field is cleared. | MT-REF-04 |
| 8.6 | Manager email and password, reason "Wrong item" → "Approve and record refund". Check the account menu. | The dialog closes. The order shows "cancelled". "Record refund" is no longer offered. You are still signed in as the cashier, not the manager. | MT-REF-05, MT-REF-06 |
| 8.7 | Look for a "refunded" filter or badge. | **Known:** none; refunded orders appear as "cancelled". | MT-REF-18 |
| 8.8 | Open "Today's Sales". | Total and "Cash in Drawer" have both dropped by ₹209. | MT-REF-19 |
| 8.9 | Reprint the refunded order. | "Credit Note (Sec 34)" with a `CN/26/…` number. Because invoices and credit notes share a counter, the credit-note number continues the invoice series. | MT-REF-10, MT-PRN-10 |
| 8.10 | Make a new sale and read its invoice number. Read the credit note number from 8.x. | (fixed: finding 5 — should now pass) The invoice number follows the previous invoice with no gap; credit notes have their own `CN/YY/…` series. | MT-REF-13 |
| 8.11 | Refund a UPI order: first leave the reference empty, then type a single space, then `UPI-REV-123`. | Empty: the browser blocks it (the field is required for card and UPI). A space: "Enter the refund reference from the payment provider or terminal". **NEW vs Part C:** `MT-REF-07` expects that message for an empty field; the screen stops it first (`features/orders/TodayOrdersPage.tsx:455`, `components/ManagerPinModal.tsx:65`). With `UPI-REV-123`: recorded. | MT-REF-07, MT-REF-08 |
| 8.12 | Refund an order whose ticket is still on the kitchen board and the pickup board. | The ticket leaves both within their refresh times (about 6 s and 3 s). | MT-REF-09, MT-PICK-07 |
| 8.13 | In Studio, read `credit_notes`, `payments` and `audit_logs` for that order. | One credit note equal to the invoice; payment `refunded` with the reference and approver; one `order.refunded` audit row naming the manager. | MT-REF-11 |
| 8.14 | Open the same order in two tabs. Refund in both. | One credit note only; the second attempt closes quietly. | MT-REF-12 |
| 8.15 | Refund with a manager from another outlet (do after Session 10 sets up QA Branch staff, or use tenant B's owner). Then with QA Cashier Off's details, or a disabled manager. | "Refund approval requires a supervisor assigned to this outlet". The disabled person is refused. | MT-REF-14, MT-REF-15 |
| 8.16 | Try to refund yesterday's order (from 5.47). | Note whether the screen offers it. Today's Orders lists only today, so there may be no way. | MT-REF-17 |
| 8.17 | Kitchen: on an active ticket, drawer → "…" → "Cancel ticket...". Dialog "Cancel and refund order". Approve with manager details and a reason. | The ticket is gone, the order refunded, a credit note issued. | MT-KDS-18 |
| 8.18 | With two kitchen screens open on one ticket: on screen 1 open "…" → "Cancel ticket..." and fill the dialog; on screen 2 click "Collected"; then approve on screen 1. | "Ticket is no longer active". | MT-KDS-19 |
| 8.19 | As admin, open Daybreak (admin → "Switch Outlet" → "Launch as Owner"), go to `/pos`, make a sale; then refund it. | Both should work and be attributed to the admin in `audit_logs`. **(known issue: finding 25)** a super admin with no staff profile cannot check out: the sale fails and nothing is written. | MT-ADM-25 |

---

## Session 9 — Today's orders, owner dashboard, reports and GST

**Goal:** every figure the owner sees matches your tally sheet, and the exports are usable by an accountant.
**Who / where:** cashier on `/orders`; owner on `/owner` and `/owner/reports` (desktop, 1440 px).
**Covers:** `MT-ORD-01–12`, `MT-OWN-01–12`, `MT-REP-01–23`, `MT-ADM-23`.

### 9A. Today's orders (cashier)

| # | Do | Expect | IDs |
|---|---|---|---|
| 9.1 | Open `/orders`. | "Today's Orders", subtitle "N orders recorded today", newest first. | MT-ORD-01 |
| 9.2 | Search a token number (e.g. `#104`), then a customer name, in "Search token number (e.g. #104) or customer...". | The list filters. | MT-ORD-02 |
| 9.3 | Use the status chips (all, preparing, ready, completed, cancelled) and the "All Payment Modes" select, alone and together. Filter to nothing. | The list narrows. With nothing left: "No matching orders" with "Clear filters". | MT-ORD-03, MT-ORD-04 |
| 9.4 | As owner B on QA Cafe B (no sales), open `/orders`. | "No orders yet today" / "Completed checkouts appear here." | MT-ORD-05 |
| 9.5 | Click an order. | A side panel with type, customer, payment mode, status, items and totals matching the receipt. | MT-ORD-06 |
| 9.6 | Click the printer icon ("Reprint Bill"), then "Reprint Bill" in the receipt dialog. Press Enter in the dialog. | It prints the original receipt. **Known:** the button says "Next Customer [Enter]" but Enter reprints. | MT-ORD-07, MT-ORD-12 |
| 9.7 | Set GST to 12% (owner), make a sale, open its detail, set it back to 5%. | **Known (finding 13):** the labels still read "CGST (2.5%)" and "SGST (2.5%)". | MT-ORD-08 |
| 9.8 | Make a sale on another register (window B). | Appears here within about 12 seconds without reloading. | MT-ORD-09 |
| 9.9 | Look for yesterday's order (5.47). | Not listed. | MT-ORD-10 |
| 9.10 | At 390 px. | Orders show as cards, not a table. | MT-ORD-11 |

### 9B. Owner dashboard

For exact numbers, start from a clean database (0.3) and make only these three sales today: QA Tea ×1 cash (₹209), QA Bun ×1 UPI (₹47), QA Tea ×3 card (₹627). Otherwise compare against your tally sheet.

| # | Do | Expect | IDs |
|---|---|---|---|
| 9.11 | Owner opens `/owner` ("Owner Dashboard"), period "Today". | "Net collections" ₹883, "Total Orders" 3, "Avg Order Value" ₹294.33. | MT-OWN-01 |
| 9.12 | Read "Payment Mix". | Cash 24%, UPI 5%, Card 71%. | MT-OWN-02 |
| 9.13 | Refund the cash order (Session 8 steps). | Net collections ₹674; Total Orders still 3; cash share 0%. | MT-OWN-03 |
| 9.14 | Switch the period to "Yesterday", "7 Days", "30 Days". | Figures change; yesterday's order appears only where it should. | MT-OWN-04 |
| 9.15 | Refund yesterday's order today, if 8.16 found a way. View "Today". | Today's net falls by that amount and can go negative; yesterday is unchanged. Otherwise mark Blocked. | MT-OWN-05 |
| 9.16 | Read "Top 5 Items" and "Hourly Sales Curve". | Ranked by revenue with units sold; bars at the IST hours of your sales. | MT-OWN-06, MT-OWN-07 |
| 9.17 | Pick a period with no sales (use QA Cafe B). | "No sales or refunds in this period." | MT-OWN-08 |
| 9.18 | Look for "Peak: 7 PM - 10 PM". | **Known (finding 13):** fixed text, not computed. | MT-OWN-09 |
| 9.19 | Click "Full Reports", "Team & Staff", "Settings". | They open `/owner/reports`, `/manager`, `/settings`. | MT-OWN-10 |
| 9.20 | Leave the dashboard open and make a sale at the counter. | It updates within about 45 seconds without reloading. | MT-OWN-11 |
| 9.21 | Compare "Net collections" for "30 Days" with Reports → "Last 30 Days". | Equal. **Check:** a refund made today on an order older than 30 days is counted in Reports but may be missed here. | MT-OWN-12 |

### 9C. Reports and GST (`/owner/reports`)

The report select lists "1. Sales Summary" to "10. GST monthly working papers". Periods are "Today", "Last 7 Days", "Last 30 Days"; report 10 uses a month picker. Buttons: "Export CSV", "Print A4", and on report 10 "Download working papers JSON".

| # | Do | Expect | IDs |
|---|---|---|---|
| 9.22 | Open `/owner/reports`. | Ten reports in the select; "Last 30 Days" selected. | MT-REP-01 |
| 9.23 | "1. Sales Summary", period "Today". Check gross − refunds = net for every period. | "Gross Revenue", "Total Orders", "GST on sales", "Net collections" match your tally. The identity holds for each period. | MT-REP-02, MT-REP-03 |
| 9.24 | With more than 20 orders, count the rows in the Sales Summary table. | **(known issue: finding 11)** only the first 20 show, with no "more" indicator. | MT-REP-04 |
| 9.25 | As QA Manager (export revoked in 4.20), click "Export CSV". | Should be refused. **(known issue: finding 11)** it works. Remove the override afterwards. | MT-REP-13 |
| 9.26 | "2. Item-wise Sales" and "3. Category-wise Sales". | Units and revenue add up to the subtotal of all orders. | MT-REP-05 |
| 9.27 | "4. Payment-mode Report". | Cash + UPI + Card = net collections. | MT-REP-06 |
| 9.28 | "5. Hourly Sales Report" and "6. Staff/Cashier Report". | Sales sit in the right IST hour and under the right cashier. | MT-REP-07 |
| 9.29 | "7. Discount & Refund Report" after the next-day refund (if done). | The refund is listed on the day it was made. | MT-REP-08 |
| 9.30 | "8. GST (CGST/SGST) Report". | Per order: taxable, CGST, SGST. Column totals equal the sum of the receipts. | MT-REP-09 |
| 9.31 | "9. Kitchen Performance". | Minutes from order to ready; "On time" or "Late" against the ticket's target. | MT-REP-10 |
| 9.32 | "10. GST monthly working papers", this month. | One "Invoice" row per GST sale; one negative "Credit note" row per refund. | MT-REP-11 |
| 9.33 | In Studio, move one sale into last month and leave its refund in this month. View both months. | Invoice in the first month only; credit note in the second only. | MT-REP-12 |
| 9.34 | "Export CSV" for each report. Open each in Excel and in Google Sheets. | Files `<report>_<period>.csv` (report 10: `GST-working-papers_<YYYY-MM>.csv`). They open cleanly; ₹ and Indian names readable; totals equal the screen. | MT-REP-14 |
| 9.35 | Rename a product to `=HYPERLINK("http://x","click")`, sell it, export Item-wise. | The cell is text starting with `'`; no link, no formula. Rename it back. | MT-REP-15 |
| 9.36 | Report 10 → "Download working papers JSON". | `GST-working-papers_<month>.json` with `month`, `timeZone` "Asia/Kolkata" and the same rows as the screen. | MT-REP-16 |
| 9.37 | "Print A4". | Report title, outlet name and IST date range; no buttons printed. | MT-REP-17 |
| 9.38 | Make a sale at 23:58 IST and another at 00:02 IST (or set `created_at` in Studio). | They fall on different days in every report. | MT-REP-18 |
| 9.39 | Optional, needs a database clock change: sales at 31 March 23:59 IST and 1 April 00:01 IST. | Invoice numbers `INV/25/…` then `INV/26/000001`; the counter restarts. Mark Blocked if you cannot set the clock. | MT-REP-19 |
| 9.40 | Find an order from the GST-off test (5.28). | Absent from the GST report and working papers; present in Sales Summary. | MT-REP-20 |
| 9.40b | Find the business sale from 5.44a in the GST working papers (table and CSV). | Supply "B2B" with buyer GSTIN `27AAPFU0939F1ZV` and the buyer's name; the other sales show "B2C" with no buyer GSTIN. | MT-PRN-17 |
| 9.41 | Hand your accountant one month's CSV and JSON. | They can reconcile it to the receipts without asking what a column means. It is a working paper, not the GST portal's upload format. | MT-REP-21 |
| 9.42 | As cashier, open `/owner/reports`. | "Access restricted". | MT-REP-22 |
| 9.43 | With 5,000 orders in history (use "Seed Demo" repeatedly on QA Branch, or a SQL script), open Reports. | It loads. Note the time. | MT-REP-23 |
| 9.44 | Admin → QA Branch (an outlet with no real sales) → "Seed Demo". Then click it again. Then try it on Daybreak, which has real sales. | (fixed: finding 20 — should now pass) Each run adds five demo orders with new tokens and **no** invoice numbers; the second run works. Daybreak is refused: "Demo orders can only be added to an outlet that has no real sales". | MT-ADM-23 |

---

## Session 10 — Multiple outlets and a second tenant

**Goal:** one person can work at two outlets without data crossing over, and two tenants never see each other.
**Who / where:** `owner@tikkit.test` (member of Daybreak and QA Branch since 1.17), `cashier@tikkit.test`, owner B, kitchen.
**Covers:** `MT-ISO-01–13`, `MT-MENU-20`, `MT-STAFF-18`, `MT-ADM-21, 22`.

**Two-outlet cashier.** "Add Staff" cannot add an existing person to a second outlet: it creates a new login and refuses an email that already exists (`lib/operations/provisionStaff.ts:5`). In Studio, add an `outlet_memberships` row for the cashier's profile at QA Branch (role cashier, status active), or use `owner@tikkit.test`, who already has both outlets.

| # | Do | Expect | IDs |
|---|---|---|---|
| 10.1 | As the two-outlet user, open the account menu. Then as a single-outlet user. | An "Outlet" select with both outlets and "Switch". Single-outlet users do not see it. | MT-ISO-01 |
| 10.2 | Add items to the cart at Daybreak, then switch to QA Branch. | An empty cart; QA Branch's menu, orders and settings. | MT-ISO-02 |
| 10.3 | Make a sale at QA Branch. | Token and invoice numbers follow QA Branch's own series. | MT-ISO-03 |
| 10.4 | Switch back to Daybreak. | Daybreak's orders only. | MT-ISO-04 |
| 10.5 | At Daybreak leave a pending sale (Session 12, step 12.1), then switch to QA Branch. | QA Branch is usable. The pending sale waits at Daybreak. | MT-ISO-05 |
| 10.6 | Open Daybreak in one tab and QA Branch in another as the same user. Make a sale in the first tab. | **Check:** the outlet lives in one cookie, so both tabs follow the last switch. Confirm the sale lands on the outlet you think it does. | MT-ISO-06 |
| 10.7 | DevTools → Cookies: change `tikkit_outlet` to tenant B's outlet ID. Reload. | You get your own default outlet; nothing from tenant B. | MT-ISO-07 |
| 10.8 | Edit the "Outlet" select's option value in DevTools to tenant B's outlet ID and click "Switch". | "Access restricted". | MT-ISO-08 |
| 10.9 | Sign in as owner B. | Only tenant B's outlets, staff, menu, orders and reports. | MT-ISO-09 |
| 10.10 | Kitchen at Daybreak watches while a sale is made at QA Branch. | Nothing appears at Daybreak. | MT-ISO-10 |
| 10.11 | Open QA Branch's pickup link (get it from QA Branch settings). Make a sale at Daybreak. | Not shown. | MT-ISO-11 |
| 10.12 | Refund a Daybreak order using owner B's details, or a QA Branch-only manager. | Refused. | MT-ISO-12 |
| 10.13 | Sign out as the two-outlet user while on QA Branch. Sign in on the same browser as a Daybreak-only cashier. | Lands in Daybreak with Daybreak's data. **Known:** the outlet cookie is not cleared at sign-out; confirm it causes no leak. | MT-ISO-13 |
| 10.14 | As owner, edit a product at Daybreak. Check QA Branch's menu. | QA Branch's menu is unchanged. | MT-MENU-20 |
| 10.15 | Disable the two-outlet cashier at QA Branch only. | They keep access to Daybreak. | MT-STAFF-18 |
| 10.16 | Admin → QA Branch → trash icon ("Archive outlet") → confirm `Archive outlet "QA Branch"? Historical invoices are preserved.` | "Archived QA Branch". Its staff cannot sign in to it. Orders and invoices remain in the database. Re-check "Recent activity" for `MT-ADM-33`. | MT-ADM-21 |
| 10.17 | Archive the only outlet of a junk tenant from 1.14. | The tenant becomes archived. **Known:** no way to restore it from the screen. | MT-ADM-22 |

---

## Session 11 — Security checks

**Goal:** signed-out users, wrong roles and other tenants cannot read or change anything they should not. Re-check the security fixes.
**Who / where:** a terminal with `curl`, DevTools, Studio's SQL editor. Local stack only.
**Covers:** `MT-SEC-01–24`, `MT-RBAC-02, 03, 04, 06, 07, 10, 11`, `MT-AUTH-10, 17, 19, 21, 23`, `MT-ADM-12`.

**Getting a token.** Set `URL` and `KEY` in your shell from `supabase status` (API URL and publishable key). For a staff token, call the auth endpoint with that test account and the README password, typed at the prompt rather than saved in shell history:

```sh
read -s PW
curl -s "$URL/auth/v1/token?grant_type=password" -H "apikey: $KEY" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"cashier@tikkit.test\",\"password\":\"$PW\"}"
# copy access_token into TOKEN; then send: -H "apikey: $KEY" -H "Authorization: Bearer $TOKEN"
```

### 11A. Signed out and wrong role

| # | Do | Expect | IDs |
|---|---|---|---|
| 11.1 | Signed out, open every route in the 4.16 table. | All redirect to `/login`. | MT-RBAC-02 |
| 11.2 | Signed out, open `/pickup`, `/join`, `/ui-kit`, `/access-denied`. | All load without signing in. | MT-RBAC-03 |
| 11.3 | On "Access restricted", click "My workspace", then "Switch account". | Your home page; then `/login`. **Known:** "Switch account" does not sign you out. | MT-RBAC-04 |
| 11.4 | As kitchen, open `/orders` and click "POS Counter". | **Known:** the link is shown and leads to "Access restricted". | MT-RBAC-06 |
| 11.5 | As owner, open `/admin/tenants/<tenant B id>`. | "Access restricted". | MT-RBAC-07 |
| 11.6 | Open `/no-such-page` signed out, then signed in. | `/login`; then the not-found page. | MT-RBAC-11 |
| 11.7 | Open `/login?error=<script>alert(1)</script>`. | No banner, no dialog. | MT-AUTH-10 |
| 11.8 | As cashier, open `/auth/reset` directly. | **Known:** it lets any signed-in user set a new password without the current one. Record it for a decision. Do not actually change the seeded password. | MT-AUTH-17 |
| 11.9 | Sign out, press Back, then open `/pos`. | No menu or orders visible; redirected to `/login`. | MT-AUTH-19 |
| 11.10 | Sign in on two tabs; sign out on one; act on the other. | The second tab stops working and returns to `/login` on its next request. | MT-AUTH-21 |
| 11.11 | Admin → "+ Add Owner" with `qa-cashier@tikkit.test` (from 4.2) and a new password. Then try QA Cashier's old password. | Refused: "A login already exists for this email…". QA Cashier's old password still works and their name is unchanged. | MT-ADM-12 |

### 11B. API and database

| # | Do | Expect | IDs |
|---|---|---|---|
| 11.12 | With only the publishable key: `curl "$URL/rest/v1/orders?select=*" -H "apikey: $KEY"`; repeat for `profiles`, `invoices`, `products`, `staff_pins`. | An empty list or a permission error each time. | MT-SEC-01 |
| 11.13 | With only the publishable key, `POST $URL/rest/v1/rpc/get_register_workspace` and `rpc/pos_checkout`. | Permission denied. | MT-SEC-02 |
| 11.14 | (fixed: finding 19 — should now pass) With only the publishable key, `POST` to `rpc/is_platform_admin`, `rpc/get_current_profile_id`, `rpc/get_user_outlet_ids`, `rpc/get_user_tenant_ids`, `rpc/has_permission`. | Permission denied for each (only `pickup_queue` is open to anonymous callers). | (finding 19) |
| 11.15 | (fixed: finding 18 — should now pass) In Studio's SQL editor run `begin; set local role authenticated; truncate public.states; rollback;` | "permission denied for table states". | (finding 18) |
| 11.16 | As cashier, `PATCH $URL/rest/v1/products?id=eq.<QA Tea id>` with `{"price":0}`. | Permission denied. (Retest of SEC-02.) | MT-SEC-03 |
| 11.17 | With only the publishable key, `PATCH` a row in `states`. | Permission denied. (Retest of SEC-03.) | MT-SEC-04 |
| 11.18 | As cashier, `rpc/pos_refund` on your own order. | "Refund approval requires a supervisor assigned to this outlet" | MT-SEC-05 |
| 11.19 | As cashier, `rpc/pos_checkout` with `discountPercent` 50; then with `expectedTotal` 1. | "Discount permission required"; then "Menu prices or taxes changed…". | MT-SEC-06, MT-SEC-07 |
| 11.20 | As owner B, `rpc/get_register_workspace` with Daybreak's outlet ID. | A permission error. | MT-SEC-08 |
| 11.21 | As cashier, select `profiles` and `orders` with no filter. | Only what a cashier at this outlet should see. Record exactly what comes back (SEC-05, SEC-06 notes in `TESTING.md` 0.2). | MT-SEC-09 |
| 11.22 | As cashier, `rpc/get_pos_workspace` (legacy). | Record what it returns that `get_register_workspace` hides (SEC-12). | MT-SEC-10 |

### 11C. Browser, pages and build

| # | Do | Expect | IDs |
|---|---|---|---|
| 11.23 | `curl -I http://127.0.0.1:3000/login` (and the staging HTTPS URL if you have one). | `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`. Over HTTPS also `Strict-Transport-Security`. | MT-SEC-11 |
| 11.24 | Put the app in an `<iframe>` on another local page. | Refuses to load. | MT-SEC-12 |
| 11.25 | DevTools → Application → Cookies. | Session cookies and `tikkit_outlet` are HttpOnly; Secure on HTTPS staging. | MT-SEC-13 |
| 11.26 | (fixed: finding 27 — should now pass) As cashier, view the source of `/pos` and the workspace network response. Search for other staff emails, the Wi-Fi password, `pin`, `ownerPin`, `ownerPinDisplay`. In Studio: `select count(*) from orders where pos_snapshot->'receiptSettings' ? 'ownerPinDisplay';` | No owner PIN anywhere; the count is 0. Nothing beyond what a cashier needs (SEC-04 still open: record anything else found). | MT-SEC-14 |
| 11.27 | Load `/pos` as a Daybreak cashier and `/owner` as owner B at the same moment, 20 times; inspect the HTML each time. | No data from the other tenant (SEC-04). | MT-SEC-15 |
| 11.28 | Enter `<img src=x onerror=alert(1)>` as a product name, staff name, refund reason, prep note and receipt footer. | Shown as text on every screen and on the receipt; no dialog. | MT-SEC-16 |
| 11.29 | Upload an image as cashier (via the storage API with the cashier token); as manager, upload into another outlet's folder. | Both refused. | MT-SEC-17 |
| 11.30 | Open a product image URL signed out. | Loads (the bucket is public by design). Confirm no private images go there. | MT-SEC-18 |
| 11.31 | Twenty wrong passwords for one account. | Rate limiting engages; the app shows "Login traffic is high right now. Please wait a second and tap Sign in again." A correct password works afterwards. | MT-SEC-21 |
| 11.32 | Copy a session cookie, sign out, replay the cookie. | Refused. | MT-SEC-22 |
| 11.33 | Get QA Cashier Off's token before 4.21 (or disable another throwaway now), then replay it against `rpc/pos_checkout`. | Refused. | MT-SEC-23 |
| 11.34 | Open `/ui-kit`. | Loads signed out; its frame runs no scripts. | MT-SEC-24 |
| 11.35 | Stop `npm run dev`. Run `npm run build && npm start`. Open `/login` and `/demo/admin`. | No "Fill development demo login" link. `/demo/admin` shows the not-found page. | MT-AUTH-23, MT-RBAC-10 |
| 11.36 | Search `.next/static` for the service-role key, for `service_role`, for seeded PINs and the demo password. | No service-role key. Record whatever PINs or passwords are found (SEC-09). | MT-SEC-19, MT-SEC-20 |

After this session, walk the open items in `SECURITY_AUDIT.md` (SEC-04 to SEC-07, SEC-09 to SEC-23) and mark each still open, fixed or accepted.

---

## Session 12 — Resilience, interrupted checkout and layouts

**Goal:** a lost network, a closed tab or a second tab never loses or duplicates a sale; every screen works on phone, tablet and desktop.
**Who / where:** cashier on `/pos` with DevTools; phone, tablet, desktop.
**Covers:** `MT-REC-01–14`, `MT-NET-01–12`, `MT-UI-01–18`.

### 12A. Interrupted checkout

| # | Do | Expect | IDs |
|---|---|---|---|
| 12.1 | Fill the cart. DevTools → Network → Offline. Tap Checkout. | "Could not save or load the outlet data. Check your session and connection." then a panel "Finish previous checkout" with "Resume checkout". | MT-REC-01 |
| 12.2 | While the panel shows, tap products and payment buttons. | The menu and cart do not respond. | MT-REC-02 |
| 12.3 | Go online, tap "Resume checkout". | The success panel. Today's Orders shows exactly one new order. | MT-REC-03 |
| 12.4 | Fill the cart, tap Checkout, and close the tab within a second. Reopen `/pos`. Tap "Resume checkout". | "Finish previous checkout" appears. Resume shows the original sale's receipt. Exactly one order, one ticket and one payment exist (check in Studio). | MT-REC-04, MT-REC-05 |
| 12.5 | Repeat 12.1, then reload, then restart the browser, before resuming. | The panel survives both. | MT-REC-06 |
| 12.6 | With a sale pending, open `/pos` in a second tab. Resume in one tab and look at the other. | The second tab shows the panel too; after Resume it clears there as well. | MT-REC-07, MT-REC-08 |
| 12.7 | With a sale pending as the cashier, sign out and sign in as QA Cashier on the same browser. Then switch back. | QA Cashier sees no pending sale. The cashier sees it again. | MT-REC-09 |
| 12.8 | DevTools → Application → Local Storage: set the `tikkit:pending-sale:…` value to `{bad`. Reload. Click "Clear unreadable checkout". | "The saved checkout is unreadable. Review Today’s Orders before clearing it." with "Clear unreadable checkout". After clearing, the register works. | MT-REC-10, MT-REC-11 |
| 12.9 | Trigger a refusal (price change, as in 5.30). Before reloading, look at the cart. Reload. | The cart is still there before the reload; no pending panel after it. | MT-REC-12 |
| 12.10 | Look for a way to discard a readable pending sale. | **Known:** none; the only way is Resume. Record whether a supervised discard is needed. | MT-REC-13 |
| 12.11 | With a sale pending, have the manager change the price of an item in it, then Resume. | Record the outcome. It should complete at the original total, or be clearly refused and cleared. | MT-REC-14 |

### 12B. Network, sync and long sessions

| # | Do | Expect | IDs |
|---|---|---|---|
| 12.12 | DevTools → Network: time the refresh on `/kds`, `/pos`, `/owner`. | About 5, 12 and 45 seconds, each varying by about 15%. **(known issue: finding 14)** the README says three seconds. | MT-NET-01 |
| 12.13 | Switch to another tab for a minute, then back. | No requests while hidden; one at once on return. | MT-NET-02 |
| 12.14 | Go offline for 30 seconds on `/pos` with a cart. Then come back online or click "Reconnect". | "Live updates paused · …" with "Reconnect"; the cart and menu stay. The banner clears and data refreshes. | MT-NET-03, MT-NET-04 |
| 12.15 | Stop the local database (`supabase stop`) and open `/pos`. Start it again. | An error screen "Outlet unavailable" with "Try again", not a blank page. | MT-NET-05 |
| 12.16 | Leave a register signed in and idle for nine hours, then sell. | The sale works, or you are sent to `/login` cleanly. No silent failure. | MT-NET-06 |
| 12.17 | Let the session expire with items in the cart, then sign in again. | Record whether the cart survives. | MT-NET-07 |
| 12.18 | Change the device clock by ±1 day; then set the device time zone to New York. | Receipts, reports and the financial year still use server time and IST. | MT-NET-08, MT-NET-09 |
| 12.19 | Sleep the laptop for an hour with `/kds` open; wake it. | The board refreshes within seconds. | MT-NET-10 |
| 12.20 | Look for a header status pill or offline banner. | Not shown. **Known:** no real offline detection. | MT-NET-11 |
| 12.21 | Clear site data while signed in with a sale pending. | Signed out; the pending sale is lost. Note it for staff training. | MT-NET-12 |

### 12C. Screen sizes, touch and accessibility

| # | Do | Expect | IDs |
|---|---|---|---|
| 12.22 | POS at 1440 and 1024 px. | Menu and cart side by side; no page scroll; both panels scroll inside. | MT-UI-01 |
| 12.23 | POS at 768 and 390 px. With items in the cart, stay on the Menu panel. | A "Menu" / "Order (n) · ₹total" switch, one panel at a time. A bar "n item(s) in order … ₹total · Review →" opens the order. | MT-UI-02, MT-UI-03 |
| 12.24 | Complete a full sale on a phone with the on-screen keyboard. | Possible without zooming; inputs do not trigger zoom on iPhone. | MT-UI-04 |
| 12.25 | Tablet in landscape; rotate mid-sale. | The layout adapts; the cart is kept. | MT-UI-05 |
| 12.26 | Browser zoom 150% and 200%; then a window 600 px high. | Nothing overlaps; Checkout stays reachable (by scrolling the cart). | MT-UI-06, MT-UI-07 |
| 12.27 | Tap every button on POS and KDS on the touchscreen. | Easy to hit; at least 44 px. | MT-UI-08 |
| 12.28 | Kitchen at 1024 and 1440 px with 15 tickets. | Three lanes, readable from two metres. | MT-UI-09 |
| 12.29 | Manager, Owner, Reports, Settings and Admin at 390 px. | Usable; tables become cards or scroll sideways inside themselves. | MT-UI-10 |
| 12.30 | Tab through the POS, the "Customize item" dialog and the refund dialog. | Focus is visible and stays inside dialogs that trap focus. | MT-UI-11 |
| 12.31 | Use a screen reader (VoiceOver) on the POS. | Search, payment buttons, steppers and dialogs are announced. **Check:** the customise dialog's quantity steppers and several icon buttons have no label. | MT-UI-12 |
| 12.32 | Check the contrast of orange and mustard on paper white. | Body text passes 4.5:1. | MT-UI-13 |
| 12.33 | Safari on iPad, Chrome on Android, Chrome and Edge on Windows. | Sale, kitchen and print all work. | MT-UI-14 |
| 12.34 | DevTools → Slow 3G, open `/pos`. | A loading screen "Opening <outlet>…", then the menu; no blank page. | MT-UI-15 |
| 12.35 | Block a product image URL in DevTools. | The card is still usable (a placeholder shows). | MT-UI-16 |
| 12.36 | Kitchen header "Full screen". | Enters and leaves full screen. | MT-UI-17 |
| 12.37 | Open the account menu; click outside it; press Esc. | **Known:** it stays open. | MT-UI-18 |

---

## Session 13 — Full service rehearsal and sign-off

**Goal:** one realistic hour of service on real devices, then a next-morning check and the release decision.
**Who / where:** a second person on the kitchen tablet, the TV, the printer. A brand-new tenant created for this run.
**Covers:** `MT-E2E-01–14`, and the overnight checks for `MT-KDS-34`.

| # | Do | Expect | IDs |
|---|---|---|---|
| 13.1 | Admin onboards a brand-new owner and outlet with a real-format GSTIN for its state. | The owner can sign in. | MT-E2E-01 |
| 13.2 | The owner adds a manager, a cashier and a cook ("Add Staff"). | All three sign in and land on the right screens. | MT-E2E-02 |
| 13.3 | The manager builds a ten-item menu with photos and two add-on categories. | Shows on the POS. | MT-E2E-03 |
| 13.4 | The owner sets receipt text and gets the pickup link; open it on the TV. | The board shows the outlet name. | MT-E2E-04 |
| 13.5 | The cashier takes 30 orders over an hour: cash, UPI and card, with add-ons. Keep the tally sheet. | Each prints; each reaches the kitchen and the TV. | MT-E2E-05 |
| 13.6 | The kitchen works every ticket through to "Collected". | The TV follows; the board ends empty. | MT-E2E-06 |
| 13.7 | Refund one cash and one UPI order with the manager's approval. | Both show cancelled; credit notes are issued. | MT-E2E-07 |
| 13.8 | Pull the network cable mid-sale once. | The sale is recovered with "Resume checkout"; no duplicate. | MT-E2E-08 |
| 13.9 | Count the cash drawer. | Equals "Cash in Drawer" in "Today's Sales". | MT-E2E-09 |
| 13.10 | Add up the card and UPI terminal totals. | Equal the Card and UPI figures in Reports → "4. Payment-mode Report". | MT-E2E-10 |
| 13.11 | The owner opens the dashboard and Reports for today. | Orders, net collections and GST match the tally sheet. | MT-E2E-11 |
| 13.12 | List today's invoice numbers (receipts or Studio), across every outlet that shares a GSTIN. | No duplicates and no gaps; credit notes use their own `CN/` series (findings 5 and 29 fixed). | MT-E2E-12 |
| 13.13 | Next morning, open every screen. Check the ticket left in 6.30. | Today's Orders is empty; the kitchen shows only unfinished tickets (including 6.30's); yesterday is in Reports. | MT-E2E-13, MT-KDS-34 |
| 13.14 | Export the day's GST report and working papers. | Totals equal the sum of the printed receipts. | MT-E2E-14 |
| 13.15 | Fill the sign-off table at the end of `TESTING.md` from your results. | Release rule: every P1 in C.1–C.8, C.20 and C.24 passes, and every "Known:" item on a P1 case is fixed or accepted in writing. | — |

---

## Results template

Copy this for each run. Tick the individual rows in `TESTING.md` Part C as you go; use this table for the summary.

**Build / commit:** ______ **Database:** local / staging ______ **Migrations applied up to:** ______ **Tester:** ______ **Date:** ______

| Session | Pass / Fail / Blocked | MT IDs failed | Notes (known issues seen, new bugs filed) |
|---|---|---|---|
| 1 Platform admin and onboarding | | | |
| 2 Owner first login and settings | | | |
| 3 Menu and add-ons | | | |
| 4 Staff and permissions | | | |
| 5 Counter, payments, receipts | | | |
| 6 Kitchen display | | | |
| 7 Pickup board | | | |
| 8 Refunds and credit notes | | | |
| 9 Orders, dashboard, reports, GST | | | |
| 10 Multi-outlet and second tenant | | | |
| 11 Security | | | |
| 12 Resilience and layouts | | | |
| 13 Full service and sign-off | | | |

**Fixed-finding re-checks:** finding 1 (5.34) ☐ · 16 (5.35) ☐ · 17 (6.5) ☐ · 18 (11.15) ☐ · 19 (11.14) ☐ · 27 and 21-PIN (11.26) ☐ · 31 (5.37, 5.44, 5.44a, 5.44b, 9.40b) ☐ · 32 (1.25a–1.25g) ☐

## How to report a bug

First check `TESTING.md` 0.2 and the "(known issue: finding N)" marks above. If it is already listed, add a note to the case instead of filing a new bug.

Give each report a one-line title naming the screen and the problem, then:

| Field | What to write |
|---|---|
| **Case** | The MT ID (and this guide's step number, e.g. "5.17 / MT-PAY-02") |
| **Steps** | Numbered, from a known starting point, short enough for someone else to repeat |
| **Expected** | What this guide or `TESTING.md` says should happen |
| **Actual** | What happened, including the exact error text |
| **Screenshot / video** | Attach. Hide any password, key, token or PIN before attaching |
| **Role and account** | e.g. Cashier, `cashier@tikkit.test` (never the password) |
| **Outlet / tenant** | e.g. Daybreak Coffee · Indiranagar, tenant A |
| **Time (IST)** | Date and time the bug happened, so it can be found in the logs |
| **Device and browser** | e.g. iPad Safari, 1024 px landscape |
| **Build and database** | Commit or build, local or staging, last migration applied |
| **Priority** | P1 money, tax, security or data loss · P2 a core workflow breaks · P3 polish |
