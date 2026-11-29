# Rule: Kuma Bot Engineering, Discord API & Supabase Safety Standards

กฎบังคับสำหรับโค้ดทุกส่วนของ Kuma Bot (`index-kuma.js`, `src/akari/**`, `src/commands/kumaSlashCommands.js`, `scripts/kuma-*`, และ SQL migrations) เพื่อป้องกันบัคซ้ำซ้อนจากปัญหา Discord Component V2, Supabase Query Builder, Race Condition, Privilege Escalation และ Data Loss

## 1. Supabase JS v2 & Database Integrity (STRICT)
1. **ห้ามเรียก `.catch()` บน Supabase Query Builder เด็ดขาด**:
   - `supabase.from(...).select/insert/update/delete/upsert` และ `supabase.rpc(...)` คืนค่า `PostgrestFilterBuilder` ซึ่งมีเฉพาะ `.then()` ไม่มี `.catch()` การเรียก `.catch()` จะทำให้เกิด `TypeError: ...catch is not a function` หรือกลืน error แบบเงียบๆ
   - **วิธีที่ถูกต้อง**: ใช้ `try { const { data, error } = await supabase...; if (error) ... } catch (err) { ... }` ทุกครั้ง
2. **ตรวจสอบ `{ error }` ก่อนทำงานต่อเสมอ**:
   - ห้ามล้าง Cache / หักแต้มใน buffer / ตั้ง Cooldown / ตอบข้อความสำเร็จ หาก DB query คืนค่า `error !== null`
   - ใน Sync / Broadcast / Stats Services ที่มี Pagination (`.range()`) ต้องวนดึงจนครบ (`pageSize = 1000`) แบบมี `.order("id")` ที่แน่นอน และ **Abort ทันที** หาก fetch หน้าใดล้มเหลว เพื่อไม่ให้เขียนทับข้อมูล `plan = 'premium'`, `active_voice_rooms`, หรือ `cachedStats` ด้วยค่าว่างหรือค่าเริ่มต้น
   - เมื่อ `guildCreate` ต้องเช็คข้อมูล `tenant_configs` เดิมในฐานข้อมูลก่อน ห้าม overwrite `plan` และ `expires_at` กลับเป็น `'standard'`
3. **คุ้มครอง Exclusion & Guardrails**:
   - ทุก Background Sync และ Restore loop ของ Kuma (`serverActivitySync`, `discoveryNotifyService`, `restoreTenantChannelsOnStartup`, scripts) ต้องกรอง `isExcludedGuild(guildId)` และเช็ค `require("../services/supabaseEnvGuard")` ในสคริปต์สแตนด์อโลนเสมอ

## 2. Discord Component V2 (`flags: 32768`) & Interaction Lifecycle
1. **ห้ามส่ง `MessageFlags.Ephemeral` (64) ใน `interaction.update()` หรือ `interaction.editReply()`**:
   - Discord API จะปฏิเสธทันทีด้วย error `50035: Invalid Form Body (flags)`. ใช้ Ephemeral ได้เฉพาะใน `interaction.reply()` และ `interaction.deferReply()` เท่านั้น
   - payload ที่ส่งเข้า `interaction.update()` หรือ `editReply()` ต้องล้าง `MessageFlags.Ephemeral` และลบ key `ephemeral` ออกเสมอ (เช่น `flags & ~MessageFlags.Ephemeral`)
2. **Component V2 Rules (`FLAG_V2 = 32768`)**:
   - ห้ามใช้ property `ephemeral: true` หรือ root `content` ร่วมกับข้อความที่เป็น Component V2 (หรือข้อความที่ `deferReply({ flags: 32768 })` ไปแล้ว)
   - การแก้ไข/ตอบกลับ Interaction ที่ใช้ Component V2 ต้องห่อใน `Container` (`type: 17`) + `TextDisplay` (`type: 10`) เสมอ
   - ปุ่มทั้งหมดภายในหนึ่งข้อความห้ามมี `custom_id` ซ้ำกัน แม้เป็นปุ่ม disabled หรือปุ่มแสดงผล (ต้องต่อ suffix เช่น index `${idx}`)
3. **Discord.js v14 Component Properties & Deferral**:
   - เมื่ออ่านข้อมูลจาก `interaction.message.components` ให้รองรับทั้ง camelCase (`c.customId`, `c.defaultValues`) ของ Discord.js v14 และ snake_case (`c.custom_id`, `c.default_values`)
   - Interaction ที่มีการ query DB, ดาวน์โหลดไฟล์/รูปภาพ หรือมอบยศ Discord (อาจเกิน 3 วินาที) ต้อง `deferReply` หรือ `deferUpdate` ทันทีตั้งแต่ต้น handler

## 3. Authorization & Guild Safety
1. **ตรวจสอบ `interaction.guild` และสิทธิ์แอดมินบน EVERY Component Handler**:
   - คำสั่งกิลด์ทั้งหมดต้องตั้ง `dm_permission: false` ใน `kumaSlashCommands.js` และเช็ค `if (!interaction.guild)` ใน handler
   - **ห้ามเชื่อ `default_member_permissions` เพียงอย่างเดียว**: ทุก Button, Select Menu และ Modal ที่แก้ไขข้อมูลเซิร์ฟเวอร์ (เช่น `/item`, `/setting-store`, `/setting-games`, `/set welc|goodbye`, `/setting-voice`, `/จัดการแต้ม`) ต้องตรวจสอบ `interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)` (หรือ `ManageChannels`) และตรวจสอบ `interaction.user.id === session.userId` (สำหรับ session wizard/edit) ทุกครั้งที่รับ event
2. **การมอบยศ (Role Validation)**:
   - ก่อนมอบยศหรือบันทึกยศรางวัลในร้านค้า ต้องตรวจสอบ `me = guild.members.me || await guild.members.fetchMe()`, สิทธิ์ `ManageRoles`, ปฏิเสธ `@everyone` (`role.id === guild.id`), ปฏิเสธ `role.managed` (ยศบอท/Integration), และตรวจสอบ `me.roles.highest.position > role.position`

## 4. Concurrency, Race Conditions & Bounded Memory
1. **Atomic Stock & Points Deduction**:
   - การหักสต็อกและการหักแต้มในระบบร้านค้า (`itemStoreEngine.js`, `storeEngine.js`) ต้องใช้ atomic conditional update พร้อม `.select().maybeSingle()` (เช่น `.gt("stock", 0)` และเช็ค `gte("points", cost)` / อัปเดตผลลัพธ์จริง) ก่อนมอบยศ Discord และต้อง Rollback คืนทั้ง stock และ points หากขั้นตอนถัดไปล้มเหลว
2. **Score Buffer & Cooldown Locks**:
   - ห้ามบวกซ้ำใน `flushAllTenantPoints` (ต้องส่ง delta `0, 0` เพราะค่าถูกเก็บใน buffer แล้ว)
   - การ flush แต้มต่อ `(guildId, userId)` ต้องมี mutex (`scoreFlushLocks`), ลบ entry ออกจาก buffer เฉพาะเมื่อ `pendingPoints === 0 && pendingWins === 0`, และล็อก user cooldown (`userWrongPenaltyLock`) + เช็ค `processingChannels.has(sessionKey)` เพื่อป้องกันการตอบซ้ำ/หักแต้มซ้ำ
3. **Bounded Caches & Timers**:
   - In-memory `Map` caches (เช่น TTS audio, setup/wizard/edit/cooldown maps) ต้องจำกัดขนาดสูงสุด (FIFO/LRU) หรือมี TTL sweep interval เสมอ และทำความสะอาด session DB (`tenant_minigame_active_sessions`) เมื่อลบช่อง

## 5. Supabase Schema, RPC & RLS Security
1. **RPC Security (`SECURITY DEFINER`)**:
   - ฟังก์ชัน RPC ที่แก้แต้ม/สถานะ (เช่น `increment_tenant_score`) ต้องตั้ง `SET search_path = public, pg_temp`, ใช้ `GREATEST(0, ...)` ป้องกันค่าติดลบ, และ `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`
2. **RLS & Public Exposure**:
   - ตารางที่มีคำตอบสด, ประวัติธุรกรรม, ตั้งค่าร้านค้า, welcome config, หรือ broadcast deliveries (`tenant_minigame_active_sessions`, `tenant_store_*`, `tenant_welcome_configs`, `kuma_news_deliveries`, `kuma_minigame_questions`) ต้องเปิด RLS และห้ามเปิด `SELECT TO public USING (true)` ให้ `anon`
   - VIEW ทุกตัวต้องใช้ `WITH (security_invoker = true)`
   - Policies ฝั่งเว็บสำหรับ `anon` insert (เช่น `kuma_discovery_events`) ต้องจำกัด `event_type` ที่อนุญาต (`server_join_click`), บังคับ `processed_at IS NULL` และตรวจสอบว่า `server_id` เป็นเซิร์ฟเวอร์ที่ `status = 'approved'`

## 6. Cross-Module Consistency & Single Source of Truth
- เมื่อเพิ่ม/แก้ Slash Command ของ Kuma Bot ต้องซิงก์ให้ครบ 4 จุดพร้อมกัน:
  1. Command Definition & Handler (`src/akari/commands/*.js` / `src/akari/services/*.js`)
  2. Registry (`src/commands/kumaSlashCommands.js`)
  3. Interaction Router (`index-kuma.js`)
  4. คู่มือผู้ใช้ (`/help` ใน `src/akari/commands/helpCommands.js`)
- เมื่อเพิ่มคอลัมน์หรือตารางใหม่ในโค้ด ต้องสร้าง SQL Migration แบบ `IF NOT EXISTS` (Idempotent) ใน `sql/kuma_bot/` คู่กันทันที
