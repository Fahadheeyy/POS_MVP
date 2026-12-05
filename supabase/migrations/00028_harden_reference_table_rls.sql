-- =========================================================================
-- MIGRATION 00028: Harden Reference & Plan Table RLS (SEC-03)
-- =========================================================================
-- Enables RLS on platform reference and billing plan tables, revokes all
-- anonymous access and all direct writes, and grants read-only SELECT access
-- exclusively to authenticated sessions.

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.states ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.subscription_plans,
  public.plan_features,
  public.states
FROM PUBLIC, anon;

REVOKE INSERT, UPDATE, DELETE ON
  public.subscription_plans,
  public.plan_features,
  public.states
FROM authenticated;

GRANT SELECT ON
  public.subscription_plans,
  public.plan_features,
  public.states
TO authenticated;

CREATE POLICY "Authenticated users can read subscription plans"
  ON public.subscription_plans FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "Authenticated users can read plan features"
  ON public.plan_features FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "Authenticated users can read states"
  ON public.states FOR SELECT TO authenticated
  USING (true);
