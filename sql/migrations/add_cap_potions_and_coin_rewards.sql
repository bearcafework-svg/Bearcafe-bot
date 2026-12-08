-- ============================================================================
-- 🧪 ระบบขวดยาบัฟขยายเพดาน (Cap Potions) + รางวัลเหรียญกาชา (Coin Rewards)
-- ============================================================================

-- 1. ตารางแม่แบบขวดยาเพิ่มเพดาน (จัดการผ่านแท็บใหม่ใน /admin/gift)
CREATE TABLE IF NOT EXISTS public.cap_potion_templates (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    emoji_id TEXT DEFAULT NULL,
    emoji_name TEXT DEFAULT NULL,
    emoji_animated BOOLEAN NOT NULL DEFAULT false,
    buff_type VARCHAR(16) NOT NULL CHECK (buff_type IN ('daily_cap', 'max_cap', 'both')),
    daily_bonus INT NOT NULL DEFAULT 0 CHECK (daily_bonus >= 0),
    max_bonus INT NOT NULL DEFAULT 0 CHECK (max_bonus >= 0),
    duration_days INT NOT NULL DEFAULT 3 CHECK (duration_days > 0),
    item_expire_days INT DEFAULT NULL CHECK (item_expire_days IS NULL OR item_expire_days > 0),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cap_potion_templates_active
ON public.cap_potion_templates (is_active, id);

-- 2. ตารางคลังขวดยาและบัฟที่กำลังเปิดใช้งานของผู้เล่น
CREATE TABLE IF NOT EXISTS public.user_cap_potions (
    id BIGSERIAL PRIMARY KEY,
    discord_id VARCHAR(32) NOT NULL,
    potion_id BIGINT REFERENCES public.cap_potion_templates(id) ON DELETE SET NULL,
    potion_name TEXT NOT NULL,
    emoji_id TEXT DEFAULT NULL,
    emoji_name TEXT DEFAULT NULL,
    emoji_animated BOOLEAN NOT NULL DEFAULT false,
    buff_type VARCHAR(16) NOT NULL CHECK (buff_type IN ('daily_cap', 'max_cap', 'both')),
    daily_bonus INT NOT NULL DEFAULT 0 CHECK (daily_bonus >= 0),
    max_bonus INT NOT NULL DEFAULT 0 CHECK (max_bonus >= 0),
    duration_days INT NOT NULL DEFAULT 3 CHECK (duration_days > 0),
    status VARCHAR(16) NOT NULL DEFAULT 'inventory' CHECK (status IN ('inventory', 'active', 'expired', 'consumed')),
    item_expires_at TIMESTAMPTZ DEFAULT NULL,
    activated_at TIMESTAMPTZ DEFAULT NULL,
    buff_expires_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_cap_potions_user_status
ON public.user_cap_potions (discord_id, status);

CREATE INDEX IF NOT EXISTS idx_user_cap_potions_active_expiry
ON public.user_cap_potions (discord_id, status, buff_expires_at)
WHERE status = 'active';

-- 3. Enable RLS & Policies
ALTER TABLE public.cap_potion_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_cap_potions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'cap_potion_templates' AND policyname = 'Allow read cap potion templates') THEN
    CREATE POLICY "Allow read cap potion templates" ON public.cap_potion_templates FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'cap_potion_templates' AND policyname = 'Allow manage cap potion templates to authenticated') THEN
    CREATE POLICY "Allow manage cap potion templates to authenticated" ON public.cap_potion_templates FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'cap_potion_templates' AND policyname = 'Allow service_role manage cap potion templates') THEN
    CREATE POLICY "Allow service_role manage cap potion templates" ON public.cap_potion_templates FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_cap_potions' AND policyname = 'Allow service_role manage user cap potions') THEN
    CREATE POLICY "Allow service_role manage user cap potions" ON public.user_cap_potions FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_cap_potions' AND policyname = 'Allow read user cap potions to authenticated') THEN
    CREATE POLICY "Allow read user cap potions to authenticated" ON public.user_cap_potions FOR SELECT TO authenticated USING (true);
  END IF;
END $$;

-- 4. เพิ่มคอลัมน์รางวัลเหรียญกาชา (coins_reward) และขวดยา (potion_id) ใน gacha_coin_rewards
ALTER TABLE IF EXISTS public.gacha_coin_rewards
ADD COLUMN IF NOT EXISTS coins_reward INT NOT NULL DEFAULT 0;

ALTER TABLE IF EXISTS public.gacha_coin_rewards
ADD COLUMN IF NOT EXISTS potion_id BIGINT REFERENCES public.cap_potion_templates(id) ON DELETE SET NULL;

-- 5. อัปเดต Atomic RPC fn_roll_coin_gacha ให้รองรับการแจกเหรียญกาชาและส่ง potion_id กลับไปให้บอท
CREATE OR REPLACE FUNCTION public.fn_roll_coin_gacha(p_discord_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_coins INT;
    v_roll_chance NUMERIC;
    v_target_tier VARCHAR(16);
    v_reward RECORD;
    v_expires_at TIMESTAMPTZ := NULL;
    v_is_claimed BOOLEAN := false;
    v_claimed_at TIMESTAMPTZ := NULL;
    v_roll_id BIGINT;
    v_tier_list TEXT[] := ARRAY['god', 'epic', 'rare', 'common'];
    v_tier_idx INT;
    v_god_rate NUMERIC;
    v_epic_rate NUMERIC;
    v_rare_rate NUMERIC;
    v_god_threshold NUMERIC;
    v_epic_threshold NUMERIC;
    v_rare_threshold NUMERIC;
    v_coins_reward INT := 0;
BEGIN
    -- 1. ตรวจสอบเหรียญของผู้ใช้
    SELECT COALESCE(gacha_coins, 0) INTO v_user_coins
    FROM public.user_points
    WHERE discord_id = p_discord_id
    FOR UPDATE;

    IF v_user_coins IS NULL OR v_user_coins < 1 THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'INSUFFICIENT_COINS',
            'message', 'เหรียญกาชาของคุณไม่เพียงพอ',
            'remaining_coins', COALESCE(v_user_coins, 0)
        );
    END IF;

    -- 2. ดึงอัตราสุ่มจากตาราง gacha_coin_tier_rates
    SELECT COALESCE(rate_percent, 0.07) INTO v_god_rate
    FROM public.gacha_coin_tier_rates WHERE tier = 'god';
    IF v_god_rate IS NULL THEN v_god_rate := 0.07; END IF;

    SELECT COALESCE(rate_percent, 1.00) INTO v_epic_rate
    FROM public.gacha_coin_tier_rates WHERE tier = 'epic';
    IF v_epic_rate IS NULL THEN v_epic_rate := 1.00; END IF;

    SELECT COALESCE(rate_percent, 45.00) INTO v_rare_rate
    FROM public.gacha_coin_tier_rates WHERE tier = 'rare';
    IF v_rare_rate IS NULL THEN v_rare_rate := 45.00; END IF;

    v_god_threshold := (v_god_rate / 100.0);
    v_epic_threshold := v_god_threshold + (v_epic_rate / 100.0);
    v_rare_threshold := v_epic_threshold + (v_rare_rate / 100.0);

    v_roll_chance := random();

    IF v_roll_chance < v_god_threshold THEN
        v_target_tier := 'god';
        v_tier_idx := 1;
    ELSIF v_roll_chance < v_epic_threshold THEN
        v_target_tier := 'epic';
        v_tier_idx := 2;
    ELSIF v_roll_chance < v_rare_threshold THEN
        v_target_tier := 'rare';
        v_tier_idx := 3;
    ELSE
        v_target_tier := 'common';
        v_tier_idx := 4;
    END IF;

    -- 3. ค้นหาของรางวัลใน Tier (ถ้าหมดให้ Cascade ลง Tier ถัดไป)
    WHILE v_tier_idx <= 4 LOOP
        SELECT * INTO v_reward
        FROM public.gacha_coin_rewards
        WHERE tier = v_tier_list[v_tier_idx]
          AND is_active = true
          AND (is_unlimited = true OR stock > 0)
        ORDER BY random()
        LIMIT 1
        FOR UPDATE;

        IF v_reward.id IS NOT NULL THEN
            EXIT;
        END IF;

        v_tier_idx := v_tier_idx + 1;
    END LOOP;

    IF v_reward.id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'NO_ACTIVE_REWARDS',
            'message', 'ขณะนี้ไม่มีของรางวัลที่พร้อมสุ่มในตู้ กรุณาติดต่อแอดมิน',
            'remaining_coins', v_user_coins
        );
    END IF;

    -- 4. หักเหรียญ 1 เหรียญ (และบวกคืนทันทีหากรางวัลเป็นเหรียญกาชาแบบ auto)
    IF v_reward.reward_type = 'auto' THEN
        v_coins_reward := GREATEST(COALESCE(v_reward.coins_reward, 0), 0);
    END IF;

    UPDATE public.user_points
    SET gacha_coins = gacha_coins - 1 + v_coins_reward,
        updated_at = NOW()
    WHERE discord_id = p_discord_id;

    v_user_coins := v_user_coins - 1 + v_coins_reward;

    -- 5. หากเป็นของจำกัดสต็อก ให้หักสต็อก 1 ชิ้น
    IF NOT v_reward.is_unlimited THEN
        UPDATE public.gacha_coin_rewards
        SET stock = GREATEST(stock - 1, 0),
            updated_at = NOW()
        WHERE id = v_reward.id;
    END IF;

    -- 6. กำหนดสถานะการรับของรางวัล
    IF v_reward.reward_type = 'auto' THEN
        v_is_claimed := true;
        v_claimed_at := NOW();
        v_expires_at := NULL;
    ELSE
        v_is_claimed := false;
        v_claimed_at := NULL;
        v_expires_at := NOW() + INTERVAL '1 month';
    END IF;

    -- 7. บันทึกผลการสุ่มลง gacha_coin_rolls
    INSERT INTO public.gacha_coin_rolls (
        discord_id,
        reward_id,
        tier,
        reward_name,
        history_name,
        reward_type,
        is_claimed,
        claimed_at,
        expires_at,
        created_at
    ) VALUES (
        p_discord_id,
        v_reward.id,
        v_reward.tier,
        v_reward.name,
        v_reward.history_name,
        v_reward.reward_type,
        v_is_claimed,
        v_claimed_at,
        v_expires_at,
        NOW()
    ) RETURNING id INTO v_roll_id;

    -- 8. ส่งข้อมูลผลลัพธ์กลับ
    RETURN jsonb_build_object(
        'success', true,
        'roll_id', v_roll_id,
        'reward_id', v_reward.id,
        'reward_name', v_reward.name,
        'history_name', v_reward.history_name,
        'tier', v_reward.tier,
        'reward_type', v_reward.reward_type,
        'role_id', v_reward.role_id,
        'points_reward', COALESCE(v_reward.points_reward, 0),
        'coins_reward', v_coins_reward,
        'potion_id', v_reward.potion_id,
        'duplicate_compensation_points', COALESCE(v_reward.duplicate_compensation_points, 300),
        'is_claimed', v_is_claimed,
        'expires_at', v_expires_at,
        'remaining_coins', v_user_coins
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_roll_coin_gacha(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_roll_coin_gacha(TEXT) TO service_role;

-- 6. Atomic RPC Function สำหรับการโยนเหรียญสุ่มรางวัลหลายครั้งพร้อมกัน (เช่น 1 หรือ 5 ครั้ง)
CREATE OR REPLACE FUNCTION public.fn_roll_coin_gacha_multi(p_discord_id TEXT, p_count INT DEFAULT 1)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count INT := LEAST(GREATEST(COALESCE(p_count, 1), 1), 10);
    v_user_coins INT;
    v_god_rate NUMERIC;
    v_epic_rate NUMERIC;
    v_rare_rate NUMERIC;
    v_god_threshold NUMERIC;
    v_epic_threshold NUMERIC;
    v_rare_threshold NUMERIC;
    v_tier_list TEXT[] := ARRAY['god', 'epic', 'rare', 'common'];
    v_tier_idx INT;
    v_roll_chance NUMERIC;
    v_reward RECORD;
    v_expires_at TIMESTAMPTZ;
    v_is_claimed BOOLEAN;
    v_claimed_at TIMESTAMPTZ;
    v_roll_id BIGINT;
    v_coins_reward INT;
    v_rolls JSONB := '[]'::jsonb;
    v_i INT;
BEGIN
    -- 1. ตรวจสอบเหรียญของผู้ใช้แบบ Atomic
    SELECT COALESCE(gacha_coins, 0) INTO v_user_coins
    FROM public.user_points
    WHERE discord_id = p_discord_id
    FOR UPDATE;

    IF v_user_coins IS NULL OR v_user_coins < v_count THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'INSUFFICIENT_COINS',
            'message', format('เหรียญกาชาของคุณไม่เพียงพอ (ต้องการ %s เหรียญ แต่มี %s เหรียญ)', v_count, COALESCE(v_user_coins, 0)),
            'remaining_coins', COALESCE(v_user_coins, 0)
        );
    END IF;

    -- 2. ดึงอัตราสุ่มจากตาราง gacha_coin_tier_rates
    SELECT COALESCE(rate_percent, 0.07) INTO v_god_rate FROM public.gacha_coin_tier_rates WHERE tier = 'god';
    IF v_god_rate IS NULL THEN v_god_rate := 0.07; END IF;

    SELECT COALESCE(rate_percent, 1.00) INTO v_epic_rate FROM public.gacha_coin_tier_rates WHERE tier = 'epic';
    IF v_epic_rate IS NULL THEN v_epic_rate := 1.00; END IF;

    SELECT COALESCE(rate_percent, 45.00) INTO v_rare_rate FROM public.gacha_coin_tier_rates WHERE tier = 'rare';
    IF v_rare_rate IS NULL THEN v_rare_rate := 45.00; END IF;

    v_god_threshold := (v_god_rate / 100.0);
    v_epic_threshold := v_god_threshold + (v_epic_rate / 100.0);
    v_rare_threshold := v_epic_threshold + (v_rare_rate / 100.0);

    -- 3. หักเหรียญตามจำนวนครั้งที่เลือก
    UPDATE public.user_points
    SET gacha_coins = gacha_coins - v_count,
        updated_at = NOW()
    WHERE discord_id = p_discord_id;

    v_user_coins := v_user_coins - v_count;

    -- 4. สุ่มวนตามจำนวนรอบที่กำหนด
    FOR v_i IN 1..v_count LOOP
        v_roll_chance := random();
        IF v_roll_chance < v_god_threshold THEN
            v_tier_idx := 1;
        ELSIF v_roll_chance < v_epic_threshold THEN
            v_tier_idx := 2;
        ELSIF v_roll_chance < v_rare_threshold THEN
            v_tier_idx := 3;
        ELSE
            v_tier_idx := 4;
        END IF;

        v_reward := NULL;
        WHILE v_tier_idx <= 4 LOOP
            SELECT * INTO v_reward
            FROM public.gacha_coin_rewards
            WHERE tier = v_tier_list[v_tier_idx]
              AND is_active = true
              AND (is_unlimited = true OR stock > 0)
            ORDER BY random()
            LIMIT 1
            FOR UPDATE;

            IF v_reward.id IS NOT NULL THEN
                EXIT;
            END IF;
            v_tier_idx := v_tier_idx + 1;
        END LOOP;

        IF v_reward.id IS NULL THEN
            -- คืนเหรียญที่ยังไม่ถูกใช้หากตู้ไม่มีของรางวัลเลย
            RAISE EXCEPTION 'NO_ACTIVE_REWARDS';
        END IF;

        IF NOT v_reward.is_unlimited THEN
            UPDATE public.gacha_coin_rewards
            SET stock = GREATEST(stock - 1, 0),
                updated_at = NOW()
            WHERE id = v_reward.id;
        END IF;

        v_coins_reward := 0;
        IF v_reward.reward_type = 'auto' THEN
            v_coins_reward := GREATEST(COALESCE(v_reward.coins_reward, 0), 0);
            IF v_coins_reward > 0 THEN
                UPDATE public.user_points
                SET gacha_coins = gacha_coins + v_coins_reward,
                    updated_at = NOW()
                WHERE discord_id = p_discord_id;
                v_user_coins := v_user_coins + v_coins_reward;
            END IF;
            v_is_claimed := true;
            v_claimed_at := NOW();
            v_expires_at := NULL;
        ELSE
            v_is_claimed := false;
            v_claimed_at := NULL;
            v_expires_at := NOW() + INTERVAL '1 month';
        END IF;

        INSERT INTO public.gacha_coin_rolls (
            discord_id, reward_id, tier, reward_name, history_name, reward_type,
            is_claimed, claimed_at, expires_at, created_at
        ) VALUES (
            p_discord_id, v_reward.id, v_reward.tier, v_reward.name, v_reward.history_name, v_reward.reward_type,
            v_is_claimed, v_claimed_at, v_expires_at, NOW()
        ) RETURNING id INTO v_roll_id;

        v_rolls := v_rolls || jsonb_build_array(jsonb_build_object(
            'roll_id', v_roll_id,
            'reward_id', v_reward.id,
            'reward_name', v_reward.name,
            'history_name', v_reward.history_name,
            'tier', v_reward.tier,
            'reward_type', v_reward.reward_type,
            'role_id', v_reward.role_id,
            'points_reward', COALESCE(v_reward.points_reward, 0),
            'coins_reward', v_coins_reward,
            'potion_id', v_reward.potion_id,
            'duplicate_compensation_points', COALESCE(v_reward.duplicate_compensation_points, 300),
            'is_claimed', v_is_claimed,
            'expires_at', v_expires_at
        ));
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'count', v_count,
        'rolls', v_rolls,
        'remaining_coins', v_user_coins
    );
EXCEPTION
    WHEN OTHERS THEN
        IF SQLERRM = 'NO_ACTIVE_REWARDS' THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'NO_ACTIVE_REWARDS',
                'message', 'ขณะนี้ไม่มีของรางวัลที่พร้อมสุ่มในตู้ กรุณาติดต่อแอดมิน',
                'remaining_coins', v_user_coins
            );
        END IF;
        RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_roll_coin_gacha_multi(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_roll_coin_gacha_multi(TEXT, INT) TO service_role;

-- 7. เพิ่มแม่แบบขวดยาเริ่มต้น 5 ชนิด (หากยังไม่มีในตาราง)
INSERT INTO public.cap_potion_templates (name, description, buff_type, daily_bonus, max_bonus, duration_days, item_expire_days, is_active)
SELECT v.name, v.description, v.buff_type, v.daily_bonus, v.max_bonus, v.duration_days, v.item_expire_days, true
FROM (VALUES
    ('น้ำยาขยันเบาๆ', 'เพิ่มโควต้าแต้มรับวันนี้ +150 แต้ม เป็นเวลา 1 วัน', 'daily_cap', 150, 0, 1, 14),
    ('น้ำยาเร่งฟาร์ม', 'เพิ่มโควต้าแต้มรับวันนี้ +300 แต้ม เป็นเวลา 3 วัน', 'daily_cap', 300, 0, 3, 14),
    ('น้ำยาขยายกระเป๋า', 'เพิ่มพื้นที่กระเป๋าแต้มปัจจุบัน +1,500 แต้ม เป็นเวลา 7 วัน', 'max_cap', 0, 1500, 7, 30),
    ('น้ำยาหมีติดสปีด', 'เพิ่มแต้มรับวันนี้ +500 และพื้นที่กระเป๋า +2,000 แต้ม เป็นเวลา 5 วัน', 'both', 500, 2000, 5, 30),
    ('น้ำยามหาเทพหมี', 'เพิ่มแต้มรับวันนี้ +1,000 และพื้นที่กระเป๋า +5,000 แต้ม เป็นเวลา 7 วัน (ไม่หมดอายุก่อนใช้)', 'both', 1000, 5000, 7, NULL::INT)
) AS v(name, description, buff_type, daily_bonus, max_bonus, duration_days, item_expire_days)
WHERE NOT EXISTS (
    SELECT 1 FROM public.cap_potion_templates t WHERE t.name = v.name
);
