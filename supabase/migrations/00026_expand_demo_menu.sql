-- =========================================================================
-- MIGRATION 00026: Expand Demo Menu Catalog (Indiranagar & Koramangala)
-- Description: Adds rich café, iced beverage, bakery, dessert, and savory items
--              with bundled images and modifier group links.
-- =========================================================================

DO $$
DECLARE
  v_tenant UUID := 'a0000000-0000-0000-0000-000000000001';
  v_indiranagar UUID := 'b0000000-0000-0000-0000-000000000001';
  v_koramangala UUID := 'b0000000-0000-0000-0000-000000000002';
  v_coffee_cat UUID := '10000000-0000-4000-8000-000000000020';
  v_iced_cat UUID := '10000000-0000-4000-8000-000000000021';
  v_bakery_cat UUID := '10000000-0000-4000-8000-000000000022';
  v_dessert_cat UUID := '10000000-0000-4000-8000-000000000023';
  v_savory_cat UUID := '10000000-0000-4000-8000-000000000024';
  v_kora_coffee UUID := '10000000-0000-4000-8000-000000000120';
  v_kora_bakery UUID := '10000000-0000-4000-8000-000000000121';
  v_kora_iced UUID := '10000000-0000-4000-8000-000000000122';
  v_kora_dessert UUID := '10000000-0000-4000-8000-000000000123';
  v_milk_group UUID := '20000000-0000-4000-8000-000000000010';
  v_espresso_group UUID := '20000000-0000-4000-8000-000000000011';
  v_bakery_group UUID := '20000000-0000-4000-8000-000000000012';
BEGIN
  IF EXISTS (SELECT 1 FROM public.outlets WHERE id = v_indiranagar)
     AND EXISTS (SELECT 1 FROM public.categories WHERE id = v_coffee_cat) THEN

    -- 1. New Indiranagar categories: Desserts & Savory Bowls
    INSERT INTO public.categories (id, tenant_id, outlet_id, name, slug, display_order, is_active) VALUES
      (v_dessert_cat, v_tenant, v_indiranagar, 'Desserts', 'desserts', 3, true),
      (v_savory_cat, v_tenant, v_indiranagar, 'Savory & Bites', 'savory', 4, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true, name = EXCLUDED.name, display_order = EXCLUDED.display_order;

    -- 2. Expanded Indiranagar menu (18 additional items across 5 categories)
    INSERT INTO public.products (id, tenant_id, outlet_id, category_id, name, description, price, image_url, display_order, pos_station, is_active) VALUES
      -- More Hot Coffees
      ('30000000-0000-4000-8000-000000000029', v_tenant, v_indiranagar, v_coffee_cat, 'Flat White', 'Velvety microfoam poured over a double ristretto shot.', 200, '/assets/coffee/studio/cappuccino.webp', 10, 'Expo', true),
      ('30000000-0000-4000-8000-000000000030', v_tenant, v_indiranagar, v_coffee_cat, 'Caramel Macchiato', 'Steamed milk layered with espresso and salted caramel.', 230, '/assets/coffee/studio/espresso.webp', 11, 'Expo', true),
      ('30000000-0000-4000-8000-000000000031', v_tenant, v_indiranagar, v_coffee_cat, 'Hazelnut Latte', 'Silky espresso latte infused with roasted hazelnut.', 220, '/assets/coffee/studio/cappuccino.webp', 12, 'Expo', true),
      ('30000000-0000-4000-8000-000000000032', v_tenant, v_indiranagar, v_coffee_cat, 'Dark Mocha', 'Rich 70% dark cocoa whisked into fresh espresso and milk.', 240, '/assets/coffee/studio/espresso.webp', 13, 'Expo', true),

      -- More Iced Drinks
      ('30000000-0000-4000-8000-000000000033', v_tenant, v_indiranagar, v_iced_cat, 'Iced Americano', 'Double shot espresso pulled crisp over crystal ice.', 180, '/assets/coffee/studio/cold-brew.webp', 14, 'Cold', true),
      ('30000000-0000-4000-8000-000000000034', v_tenant, v_indiranagar, v_iced_cat, 'Vietnamese Iced Coffee', 'Bold dark roast poured over chilled condensed milk.', 250, '/assets/coffee/studio/iced-latte.webp', 15, 'Cold', true),
      ('30000000-0000-4000-8000-000000000035', v_tenant, v_indiranagar, v_iced_cat, 'Iced Matcha Tonic', 'Ceremonial Uji matcha layered over sparkling tonic.', 275, '/assets/coffee/studio/matcha.webp', 16, 'Cold', true),
      ('30000000-0000-4000-8000-000000000036', v_tenant, v_indiranagar, v_iced_cat, 'Alphonso Mango Shake', 'Fresh Alphonso mango blended creamy with chilled cream.', 245, '/assets/products/sign_laban/Mango.png', 17, 'Cold', true),
      ('30000000-0000-4000-8000-000000000037', v_tenant, v_indiranagar, v_iced_cat, 'Berry Banana Cooler', 'Whisked strawberry and ripe banana chilled refresher.', 235, '/assets/products/sign_laban/BananaStrawberry.png', 18, 'Cold', true),

      -- More Bakery
      ('30000000-0000-4000-8000-000000000038', v_tenant, v_indiranagar, v_bakery_cat, 'Pain au Chocolat', 'Flaky laminated French pastry filled with dark batons.', 195, '/assets/coffee/studio/croissant.webp', 19, 'Expo', true),
      ('30000000-0000-4000-8000-000000000039', v_tenant, v_indiranagar, v_bakery_cat, 'Nutella Hazelnut Cookie', 'Warm stuffed cookie with melted hazelnut chocolate.', 160, '/assets/coffee/studio/cookie.webp', 20, 'Expo', true),
      ('30000000-0000-4000-8000-000000000040', v_tenant, v_indiranagar, v_bakery_cat, 'Roasted Herb Toastie', 'Toasted sourdough pressed with spiced herb cheddar.', 260, '/assets/coffee/studio/toastie.webp', 21, 'Grill', true),

      -- Desserts
      ('30000000-0000-4000-8000-000000000041', v_tenant, v_indiranagar, v_dessert_cat, 'Umm Ali Lotus', 'Warm puff pastry bread pudding finished with Lotus drizzle.', 290, '/assets/products/sign_laban/UmmAliLotus.png', 22, 'Expo', true),
      ('30000000-0000-4000-8000-000000000042', v_tenant, v_indiranagar, v_dessert_cat, 'Pistachio Qashtuta', 'Creamy milk cake layered with whipped cream and roasted pistachios.', 310, '/assets/products/sign_laban/QashtutaPistachio.png', 23, 'Cold', true),
      ('30000000-0000-4000-8000-000000000043', v_tenant, v_indiranagar, v_dessert_cat, 'Nutella Velvet Bowl', 'Silky chilled dessert bowl glazed in rich hazelnut spread.', 270, '/assets/products/sign_laban/Nutella.png', 24, 'Cold', true),
      ('30000000-0000-4000-8000-000000000044', v_tenant, v_indiranagar, v_dessert_cat, 'Lotus Biscoff Crown', 'Caramelized biscuit mousse topped with Lotus crumble.', 280, '/assets/products/sign_laban/Lotus.png', 25, 'Cold', true),

      -- Savory & Bites
      ('30000000-0000-4000-8000-000000000045', v_tenant, v_indiranagar, v_savory_cat, 'Paneer Makhani Melt', 'Grilled makhani cottage cheese panini on sourdough.', 295, '/assets/paneer-makhani.svg', 26, 'Grill', true),
      ('30000000-0000-4000-8000-000000000046', v_tenant, v_indiranagar, v_savory_cat, 'Peri-Peri Cafe Fries', 'Crispy shoestring fries tossed in spicy peri-peri dust.', 175, '/assets/peri-peri-fries.svg', 27, 'Fry', true),
      ('30000000-0000-4000-8000-000000000047', v_tenant, v_indiranagar, v_savory_cat, 'Crispy Herb Wings', 'Double-crunch chicken wings glazed with smoky garlic herb.', 285, '/assets/chicken-wings.svg', 28, 'Fry', true),
      ('30000000-0000-4000-8000-000000000048', v_tenant, v_indiranagar, v_savory_cat, 'Garden Greens Bowl', 'Crisp seasonal greens, cherry tomatoes, and house vinaigrette.', 230, '/assets/garden-salad.svg', 29, 'Cold', true)
    ON CONFLICT (id) DO NOTHING;

    -- Attach modifier groups to Coffee / Iced / Bakery items
    IF EXISTS (SELECT 1 FROM public.modifier_groups WHERE id = v_milk_group) THEN
      INSERT INTO public.product_modifier_groups (product_id, group_id, display_order) VALUES
        ('30000000-0000-4000-8000-000000000029', v_milk_group, 0),
        ('30000000-0000-4000-8000-000000000030', v_milk_group, 0),
        ('30000000-0000-4000-8000-000000000031', v_milk_group, 0),
        ('30000000-0000-4000-8000-000000000032', v_milk_group, 0),
        ('30000000-0000-4000-8000-000000000034', v_milk_group, 0)
      ON CONFLICT (product_id, group_id) DO NOTHING;
    END IF;

    IF EXISTS (SELECT 1 FROM public.modifier_groups WHERE id = v_espresso_group) THEN
      INSERT INTO public.product_modifier_groups (product_id, group_id, display_order) VALUES
        ('30000000-0000-4000-8000-000000000029', v_espresso_group, 1),
        ('30000000-0000-4000-8000-000000000030', v_espresso_group, 1),
        ('30000000-0000-4000-8000-000000000031', v_espresso_group, 1),
        ('30000000-0000-4000-8000-000000000032', v_espresso_group, 1),
        ('30000000-0000-4000-8000-000000000033', v_espresso_group, 0)
      ON CONFLICT (product_id, group_id) DO NOTHING;
    END IF;

    IF EXISTS (SELECT 1 FROM public.modifier_groups WHERE id = v_bakery_group) THEN
      INSERT INTO public.product_modifier_groups (product_id, group_id, display_order) VALUES
        ('30000000-0000-4000-8000-000000000038', v_bakery_group, 0),
        ('30000000-0000-4000-8000-000000000039', v_bakery_group, 0),
        ('30000000-0000-4000-8000-000000000040', v_bakery_group, 0)
      ON CONFLICT (product_id, group_id) DO NOTHING;
    END IF;
  END IF;

  -- 3. Also expand Daybreak Coffee · Koramangala so branch switching showcases a full menu
  IF EXISTS (SELECT 1 FROM public.outlets WHERE id = v_koramangala)
     AND EXISTS (SELECT 1 FROM public.categories WHERE id = v_kora_coffee) THEN
    INSERT INTO public.categories (id, tenant_id, outlet_id, name, slug, display_order, is_active) VALUES
      (v_kora_iced, v_tenant, v_koramangala, 'Iced drinks', 'iced', 2, true),
      (v_kora_dessert, v_tenant, v_koramangala, 'Desserts', 'desserts', 3, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true, name = EXCLUDED.name, display_order = EXCLUDED.display_order;

    INSERT INTO public.products (id, tenant_id, outlet_id, category_id, name, description, price, image_url, display_order, pos_station, is_active) VALUES
      ('30000000-0000-4000-8000-000000000129', v_tenant, v_koramangala, v_kora_coffee, 'Flat White', 'Velvety microfoam poured over a double ristretto shot.', 200, '/assets/coffee/studio/cappuccino.webp', 5, 'Expo', true),
      ('30000000-0000-4000-8000-000000000130', v_tenant, v_koramangala, v_kora_coffee, 'Caramel Macchiato', 'Steamed milk layered with espresso and salted caramel.', 230, '/assets/coffee/studio/espresso.webp', 6, 'Expo', true),
      ('30000000-0000-4000-8000-000000000131', v_tenant, v_koramangala, v_kora_iced, 'Iced Vanilla Latte', 'Espresso, chilled milk and house vanilla.', 240, '/assets/coffee/studio/iced-latte.webp', 7, 'Cold', true),
      ('30000000-0000-4000-8000-000000000132', v_tenant, v_koramangala, v_kora_iced, 'Matcha Latte', 'Stone-ground matcha whisked with milk.', 260, '/assets/coffee/studio/matcha.webp', 8, 'Cold', true),
      ('30000000-0000-4000-8000-000000000133', v_tenant, v_koramangala, v_kora_bakery, 'Dark Chocolate Cookie', 'Soft-baked cookie with dark chocolate chunks.', 130, '/assets/coffee/studio/cookie.webp', 9, 'Expo', true),
      ('30000000-0000-4000-8000-000000000134', v_tenant, v_koramangala, v_kora_bakery, 'Grilled Cheese Toastie', 'Griddled sourdough with melted cheese.', 280, '/assets/coffee/studio/toastie.webp', 10, 'Grill', true),
      ('30000000-0000-4000-8000-000000000135', v_tenant, v_koramangala, v_kora_dessert, 'Umm Ali Lotus', 'Warm puff pastry bread pudding with Lotus drizzle.', 290, '/assets/products/sign_laban/UmmAliLotus.png', 11, 'Expo', true),
      ('30000000-0000-4000-8000-000000000136', v_tenant, v_koramangala, v_kora_dessert, 'Pistachio Qashtuta', 'Creamy milk cake layered with roasted pistachios.', 310, '/assets/products/sign_laban/QashtutaPistachio.png', 12, 'Cold', true)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;
