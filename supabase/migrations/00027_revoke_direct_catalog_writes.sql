-- =========================================================================
-- MIGRATION 00027: Revoke Direct Catalog Table Writes (SEC-02)
-- =========================================================================
-- Drops the permissive products FOR ALL policy and routes all menu catalog
-- mutations strictly through SECURITY DEFINER public.pos_catalog / service_role.

DROP POLICY IF EXISTS "Products modifiable by staff with menu permission" ON public.products;

REVOKE INSERT, UPDATE, DELETE ON
  public.categories,
  public.products,
  public.modifier_groups,
  public.modifier_options,
  public.product_modifier_groups
FROM PUBLIC, anon, authenticated;
