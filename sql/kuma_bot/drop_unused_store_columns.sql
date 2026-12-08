-- =============================================================================
-- sql/kuma_bot/drop_unused_store_columns.sql
-- ลบคอลัมน์ระบบร้านค้าที่เลิกใช้งานแล้ว (ส่วนลดตามยศ, เงื่อนไขชนะขั้นต่ำ, ยศที่ต้องมีก่อนแลก)
-- รันใน Supabase SQL Editor เมื่อพร้อมล้างโครงสร้างฐานข้อมูล
-- =============================================================================

ALTER TABLE IF EXISTS public.tenant_store_items_v2
  DROP COLUMN IF EXISTS wins_required,
  DROP COLUMN IF EXISTS required_role_id;

ALTER TABLE IF EXISTS public.tenant_store_configs
  DROP COLUMN IF EXISTS role_discounts;
