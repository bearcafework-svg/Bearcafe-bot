// ===================================================
// index-kuma.js — จุดเริ่มต้นสำหรับ Kuma Bot (Public Multi-Tenant Engine)
// เชื่อมต่อตรงกับ Main Supabase Database (ลด Egress, ใช้คลังโจทย์ร่วมกับบอทหลัก)
// ===================================================

require("dotenv").config();
require("./src/services/supabaseEnvGuard");

const { Client, GatewayIntentBits, ActivityType, MessageFlags } = require("discord.js");
const { createClient } = require("@supabase/supabase-js");
const ws = require("ws");

// Polyfill WebSocket สำหรับ Node.js < 22 เพื่อให้ @supabase/realtime-js ทำงานได้
if (!globalThis.WebSocket) {
  globalThis.WebSocket = ws;
}

const { setupKumaGuildFilter } = require("./src/akari/filters/guildIgnoreFilter");
const { setupKumaMinigames, flushAllTenantPoints } = require("./src/akari/minigames/minigamesEngine");
const { setupServerActivitySync } = require("./src/akari/services/serverActivitySync");
const { setupWelcomeService } = require("./src/akari/services/welcomeService");
const { setupTenantSync } = require("./src/akari/services/tenantSyncService");
const { setupKumaPresence } = require("./src/akari/services/kumaPresenceService");
const {
  registerKumaCommands,
  handleSetupGames,
  handleSettingGames,
  handleSettingPageSwitch,
  handleSettingPromoButton,
  handleSettingToggle,
  handleSettingReset,
  handleSettingPointsSelect,
  handleSettingPointsModalSubmit,
  handleSettingBindChannel,
  buildBindChannelPayload,
  buildSettingGamesPayload,
  buildPremiumUpsellPayload,
  handleClearCategory,
  handleSetGame,
  handleRemoveGame,
  handleRemoveGameAutocomplete,
  handleKumaAdmin,
  handleRevealAnswer,
  handleSettingStore,
  handleOpenStore,
  handleStoreButtonInteraction,
  handleStoreModalSubmit,
  handleStoreSelectMenus,
  handleSettingCurrencyButton,
  handleSettingCurrencyModalSubmit,
  handleSettingCooldownButton,
  handleSettingCooldownModalSubmit,
  handlePointsCommand,
  handleLeaderboardCommand,
  handlePointsButtonInteraction,
  handleHelpCommand,
  handlePreviewCommand,
  handlePreviewButtonInteraction,
  handleSetupGamesButton,
  handleSetupGamesSelect,
} = require("./src/akari/commands/minigamesCommands");
const {
  handleManagePointsCommand,
} = require("./src/akari/commands/pointsCommands");
const {
  handleSettingVoiceCommand,
  handleVoiceCategorySelect,
  handleVoiceCategoryClear,
} = require("./src/akari/commands/voiceCommands");
const {
  handleSetWelcCommand,
  handleSetGoodbyeCommand,
  handleWelcomeInteraction,
  setupMemberWelcomeListener,
} = require("./src/akari/services/memberWelcomeService");
const {
  handleNotifyCommand,
  setupDiscoveryNotifyListener,
} = require("./src/akari/services/discoveryNotifyService");
const {
  handleKumaHealingCommand,
  handleKumaHealingButton,
  handleKumaHealingModalSubmit,
} = require("./src/akari/commands/healingCommands");
const {
  handleItemCommand,
  handleOpenMarketCommand,
  handleReloadMarketCommand,
  handleItemAutocomplete,
  handleItemModalSubmit,
  handleItemInteraction,
} = require("./src/akari/commands/itemCommands");

const botToken = process.env.KUMA_BOT_TOKEN || process.env.AKARI_BOT_TOKEN;

if (!botToken) {
  console.error("❌ [KumaBot] KUMA_BOT_TOKEN (หรือ AKARI_BOT_TOKEN) is missing in .env. Refusing to start Kuma Bot.");
  process.exit(1);
}

// 1. สร้าง Supabase Client เชื่อมต่อตรงกับ Main Supabase (พร้อมเกราะป้องกัน Log Ingestion)
const { createProtectedSupabaseClient } = require("./src/services/supabaseTrafficGuard");
const supabaseUrl = process.env.KUMA_SUPABASE_URL || process.env.SUPABASE_URL || process.env.AKARI_SUPABASE_URL;
const supabaseKey = process.env.KUMA_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.AKARI_SUPABASE_SERVICE_ROLE_KEY;

const isDev =
  process.env.NODE_ENV === "development" ||
  Boolean(process.env.npm_lifecycle_event && process.env.npm_lifecycle_event.includes("dev")) ||
  process.argv.includes("--dev");

if (isDev) {
  console.log("⚡ [KumaBot] โหมดพัฒนา (Dev Mode): ปิด Background Sync, Presence DB Query และสแกนช่องข้ามเซิร์ฟเวอร์ เพื่อความเร็วสูงสุด 🚀");
}

let kumaSupabase = null;
if (supabaseUrl && supabaseKey) {
  kumaSupabase = createProtectedSupabaseClient(
    supabaseUrl,
    supabaseKey,
    {},
    "kuma"
  );
  console.log("⚡ [KumaBot] เชื่อมต่อ Main Supabase Database สำเร็จแล้ว! (Log Ingestion Guard เปิดใช้งาน 🛡️)");
} else {
  console.warn("⚠️ [KumaBot] SUPABASE_URL หรือ SUPABASE_SERVICE_ROLE_KEY ยังไม่ได้กรอก (ทำงานแบบ RAM Fallback Mode)");
}

// 2. สร้าง Discord Client สำหรับ Kuma Bot
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  sweepers: {
    messages: {
      interval: 1800, // กวาดแคชทุก 30 นาที
      lifetime: 900,  // ลบข้อความที่เก่ากว่า 15 นาทีออกจาก RAM
    },
  },
});
client.setMaxListeners(50);

// 3. ติดตั้ง Guild Ignore Filter (ปฏิเสธการตอบสนองทุกชนิดต่อ Bear Cafe Main Guild ID)
setupKumaGuildFilter(client);

// 4. ติดตั้งระบบมินิเกม Multi-Tenant
setupKumaMinigames(client, kumaSupabase, { isDev });

// 5. ติดตั้งระบบต้อนรับเมื่อบอทเข้าสู่เซิร์ฟเวอร์ใหม่ (guildCreate)
setupWelcomeService(client);

// 6. ติดตั้งและลงทะเบียน Slash Commands สำหรับ Kuma Bot
registerKumaCommands(client, { isDev });

// 7. ดักฟัง Slash Commands และ Interactions
client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === "ถอดห้องเกม" || interaction.commandName === "remove-game") {
        return await handleRemoveGameAutocomplete(interaction, kumaSupabase);
      }
      if (interaction.commandName === "ไอเทม" || interaction.commandName === "item") {
        return await handleItemAutocomplete(interaction, kumaSupabase);
      }
      return;
    }

    if (interaction.isChatInputCommand()) {
      const cmd = interaction.commandName;
      if (cmd === "ติดตั้งเกม" || cmd === "setup-games") {
        return await handleSetupGames(interaction, kumaSupabase, client);
      }
      if (cmd === "ตั้งค่าเกม" || cmd === "setting-games") {
        return await handleSettingGames(interaction, kumaSupabase);
      }
      if (cmd === "ล้างหมวดหมู่" || cmd === "clear") {
        return await handleClearCategory(interaction, kumaSupabase);
      }
      if (cmd === "ผูกห้องเกม" || cmd === "set-game") {
        return await handleSetGame(interaction, kumaSupabase, client);
      }
      if (cmd === "ถอดห้องเกม" || cmd === "remove-game") {
        return await handleRemoveGame(interaction, kumaSupabase);
      }
      if (cmd === "แต้มของฉัน" || cmd === "points") {
        return await handlePointsCommand(interaction, kumaSupabase);
      }
      if (cmd === "จัดการแต้ม") {
        return await handleManagePointsCommand(interaction, kumaSupabase);
      }
      if (cmd === "อันดับ" || cmd === "leaderboard") {
        return await handleLeaderboardCommand(interaction, kumaSupabase);
      }
      if (cmd === "ดูเฉลย" || cmd === "reveal-answer") {
        return await handleRevealAnswer(interaction, kumaSupabase);
      }
      if (cmd === "เปิด" || cmd === "open") {
        const sub = interaction.options.getSubcommand(false);
        if (sub === "ร้านค้า" || sub === "market") {
          return await handleOpenMarketCommand(interaction, kumaSupabase);
        }
      }
      if (cmd === "รีเฟรช" || cmd === "reload") {
        const sub = interaction.options.getSubcommand(false);
        if (sub === "ร้านค้า" || sub === "market") {
          return await handleReloadMarketCommand(interaction, kumaSupabase);
        }
      }
      if (cmd === "คู่มือ" || cmd === "help") {
        return await handleHelpCommand(interaction, client);
      }
      if (cmd === "ดูตัวอย่างเกม" || cmd === "preview") {
        return await handlePreviewCommand(interaction, kumaSupabase);
      }
      if (cmd === "kuma-admin") {
        return await handleKumaAdmin(interaction, kumaSupabase, client);
      }
      if (cmd === "ตั้งค่าห้องเสียง" || cmd === "setting-voice") {
        return await handleSettingVoiceCommand(interaction, kumaSupabase);
      }
      if (cmd === "ตั้งค่า" || cmd === "set") {
        const sub = interaction.options.getSubcommand(false);
        if (sub === "ต้อนรับ" || sub === "welc") {
          return await handleSetWelcCommand(interaction, kumaSupabase);
        }
        if (sub === "อำลา" || sub === "goodbye") {
          return await handleSetGoodbyeCommand(interaction, kumaSupabase);
        }
      }
      if (cmd === "แจ้งเตือน" || cmd === "notify") {
        return await handleNotifyCommand(interaction, kumaSupabase);
      }
      if (cmd === "ขอกำลังใจ") {
        return await handleKumaHealingCommand(interaction, kumaSupabase, client);
      }
      if (cmd === "ไอเทม" || cmd === "item") {
        return await handleItemCommand(interaction, kumaSupabase);
      }
    }

    // Welcome System Interactions (Buttons, Modals, Select Menus)
    const handledWelc = await handleWelcomeInteraction(interaction, kumaSupabase);
    if (handledWelc) return;

    // Button Interactions
    if (interaction.isButton()) {
      if (
        interaction.customId === "p_364041959792185353" ||
        interaction.customId === "kuma_setup_games_confirm_reset" ||
        interaction.customId === "p_364036843668246533" ||
        interaction.customId === "kuma_setup_games_confirm_install" ||
        interaction.customId === "kuma_setup_games_btn_create_category"
      ) {
        return await handleSetupGamesButton(interaction, kumaSupabase, client);
      }
      if (interaction.customId === "kuma_healing_open_modal") {
        return await handleKumaHealingButton(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_view_leaderboard" ||
        interaction.customId === "akari_view_leaderboard" ||
        interaction.customId.startsWith("kuma_lb_") ||
        interaction.customId.startsWith("akari_lb_")
      ) {
        return await handlePointsButtonInteraction(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_setting_currency_btn" ||
        interaction.customId === "akari_setting_currency_btn" ||
        interaction.customId === "p_363679947237101577"
      ) {
        return await handleSettingCurrencyButton(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "akari_setting_cooldown_btn" ||
        interaction.customId === "kuma_setting_cooldown_btn" ||
        interaction.customId === "p_365507190817034241"
      ) {
        return await handleSettingCooldownButton(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_setting_page_1" ||
        interaction.customId === "akari_setting_page_1" ||
        interaction.customId === "p_363685698273808409"
      ) {
        return await handleSettingPageSwitch(interaction, kumaSupabase, 1);
      }
      if (
        interaction.customId === "kuma_setting_page_2" ||
        interaction.customId === "akari_setting_page_2" ||
        interaction.customId === "p_363681020102316052"
      ) {
        return await handleSettingPageSwitch(interaction, kumaSupabase, 2);
      }
      if (
        interaction.customId === "akari_setting_promo_59" ||
        interaction.customId === "kuma_setting_promo_59" ||
        interaction.customId === "p_364041142276194304" ||
        interaction.customId === "p_363685459928289303" ||
        interaction.customId === "p_363685276989526038"
      ) {
        return await handleSettingPromoButton(interaction);
      }
      if (
        interaction.customId.startsWith("kuma_preview_btn") ||
        interaction.customId.startsWith("akari_preview_btn")
      ) {
        return await handlePreviewButtonInteraction(interaction);
      }
      if (
        interaction.customId.startsWith("kuma_store_") ||
        interaction.customId.startsWith("akari_store_") ||
        interaction.customId.startsWith("store_")
      ) {
        return await handleStoreButtonInteraction(interaction, kumaSupabase, client);
      }
      if (interaction.customId.startsWith("item_")) {
        return await handleItemInteraction(interaction, kumaSupabase, client);
      }
      if (interaction.customId === "kuma_voice_category_clear") {
        return await handleVoiceCategoryClear(interaction, kumaSupabase);
      }
    }

    // Modal Submissions
    if (interaction.isModalSubmit()) {
      if (interaction.customId === "kuma_healing_modal_submit") {
        return await handleKumaHealingModalSubmit(interaction, kumaSupabase);
      }
      if (
        interaction.customId.startsWith("kuma_currency_modal_submit") ||
        interaction.customId.startsWith("akari_currency_modal_submit")
      ) {
        return await handleSettingCurrencyModalSubmit(interaction, kumaSupabase);
      }
      if (
        interaction.customId.startsWith("kuma_points_modal_submit:") ||
        interaction.customId.startsWith("akari_points_modal_submit:")
      ) {
        return await handleSettingPointsModalSubmit(interaction, kumaSupabase);
      }
      if (
        interaction.customId.startsWith("akari_cooldown_modal_submit:") ||
        interaction.customId.startsWith("kuma_cooldown_modal_submit:")
      ) {
        return await handleSettingCooldownModalSubmit(interaction, kumaSupabase);
      }
      if (
        interaction.customId.startsWith("kuma_store_") ||
        interaction.customId.startsWith("akari_store_") ||
        interaction.customId.startsWith("store_")
      ) {
        return await handleStoreModalSubmit(interaction, kumaSupabase);
      }
      if (interaction.customId.startsWith("item_")) {
        return await handleItemModalSubmit(interaction, kumaSupabase);
      }
    }

    // Select Menus (String, Role, Channel)
    if (
      (typeof interaction.isAnySelectMenu === "function" && interaction.isAnySelectMenu()) ||
      Boolean(interaction.isChannelSelectMenu && interaction.isChannelSelectMenu())
    ) {
      if (
        interaction.customId === "p_364022146659258369" ||
        interaction.customId === "kuma_setup_games_select_game" ||
        interaction.customId === "p_364035091917180932" ||
        interaction.customId === "kuma_setup_games_select_category"
      ) {
        return await handleSetupGamesSelect(interaction, kumaSupabase, client);
      }
      if (
        interaction.customId.startsWith("kuma_setting_bind_channel:") ||
        interaction.customId.startsWith("akari_setting_bind_channel:")
      ) {
        return await handleSettingBindChannel(interaction, kumaSupabase, client);
      }
      if (interaction.customId === "kuma_voice_category_select") {
        return await handleVoiceCategorySelect(interaction, kumaSupabase);
      }
      if (
        interaction.customId.startsWith("item_") ||
        interaction.customId === "p_370842049311674369"
      ) {
        return await handleItemInteraction(interaction, kumaSupabase, client);
      }
      if (
        interaction.customId.startsWith("kuma_store_") ||
        interaction.customId.startsWith("akari_store_") ||
        interaction.customId.startsWith("store_") ||
        interaction.customId === "p_361750733613174785"
      ) {
        return await handleStoreSelectMenus(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_setting_toggle_menu" ||
        interaction.customId === "akari_setting_toggle_menu" ||
        interaction.customId === "kuma_setting_toggle_premium_menu" ||
        interaction.customId === "akari_setting_toggle_premium_menu" ||
        interaction.customId === "p_363685568665620504"
      ) {
        return await handleSettingToggle(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_setting_reset_menu" ||
        interaction.customId === "akari_setting_reset_menu"
      ) {
        return await handleSettingReset(interaction, kumaSupabase, client);
      }
      if (
        interaction.customId === "kuma_setting_points_menu" ||
        interaction.customId === "akari_setting_points_menu" ||
        interaction.customId === "p_363683368786726927"
      ) {
        return await handleSettingPointsSelect(interaction, kumaSupabase);
      }
    } else if (interaction.isStringSelectMenu()) {
      if (
        interaction.customId === "p_364022146659258369" ||
        interaction.customId === "kuma_setup_games_select_game" ||
        interaction.customId === "p_364035091917180932" ||
        interaction.customId === "kuma_setup_games_select_category"
      ) {
        return await handleSetupGamesSelect(interaction, kumaSupabase, client);
      }
      if (interaction.customId === "kuma_voice_category_select") {
        return await handleVoiceCategorySelect(interaction, kumaSupabase);
      }
      if (
        interaction.customId.startsWith("item_") ||
        interaction.customId === "p_370842049311674369"
      ) {
        return await handleItemInteraction(interaction, kumaSupabase, client);
      }
      if (
        interaction.customId.startsWith("kuma_store_") ||
        interaction.customId.startsWith("akari_store_") ||
        interaction.customId.startsWith("store_") ||
        interaction.customId === "p_361750733613174785"
      ) {
        return await handleStoreSelectMenus(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_setting_toggle_menu" ||
        interaction.customId === "akari_setting_toggle_menu" ||
        interaction.customId === "kuma_setting_toggle_premium_menu" ||
        interaction.customId === "akari_setting_toggle_premium_menu" ||
        interaction.customId === "p_363685568665620504"
      ) {
        return await handleSettingToggle(interaction, kumaSupabase);
      }
      if (
        interaction.customId === "kuma_setting_reset_menu" ||
        interaction.customId === "akari_setting_reset_menu"
      ) {
        return await handleSettingReset(interaction, kumaSupabase, client);
      }
      if (
        interaction.customId === "kuma_setting_points_menu" ||
        interaction.customId === "akari_setting_points_menu" ||
        interaction.customId === "p_363683368786726927"
      ) {
        return await handleSettingPointsSelect(interaction, kumaSupabase);
      }
    } else if (Boolean(interaction.isChannelSelectMenu && interaction.isChannelSelectMenu())) {
      if (
        interaction.customId === "p_364035091917180932" ||
        interaction.customId === "kuma_setup_games_select_category"
      ) {
        return await handleSetupGamesSelect(interaction, kumaSupabase, client);
      }
      if (
        interaction.customId.startsWith("kuma_setting_bind_channel:") ||
        interaction.customId.startsWith("akari_setting_bind_channel:")
      ) {
        return await handleSettingBindChannel(interaction, kumaSupabase, client);
      }
    }
  } catch (error) {
    if ([10008, 10062, 10003, 40060].includes(error?.code) || [10008, 10062, 10003, 40060].includes(error?.rawError?.code)) {
      return;
    }

    const isOversized =
      error?.message?.includes("Message size exceeds maximum allowed") ||
      error?.message?.includes("Oversized fields");

    if (isOversized) {
      console.error(
        `⚠️ [KumaBot] Interaction Payload Oversized for guild "${interaction.guild?.name || "Unknown"}" (${interaction.guildId || "DM"}):`,
        error.message
      );
    } else {
      console.error(
        `❌ [KumaBot] Interaction Handling Error (${interaction.commandName || interaction.customId || "unknown"}) in guild "${interaction.guild?.name || "Unknown"}" (${interaction.guildId || "DM"}):`,
        error.message
      );
    }

    const errText = isOversized
      ? "⚠️ **ไม่สามารถแสดงผลหน้าต่างตั้งค่าได้ชั่วคราว**\n> เนื่องจากข้อมูลในเซิร์ฟเวอร์ (เช่น หมวดหมู่หรือช่องแชท) มีจำนวนมากเกินขีดจำกัดที่ Discord กำหนด กรุณาลองใหม่อีกครั้ง หรือติดต่อผู้ดูแลระบบบอทครับ"
      : `❌ เกิดข้อผิดพลาดในการทำคำสั่ง: ${error.message}`;

    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply({
        flags: MessageFlags.IsComponentsV2 || 32768,
        components: [{ type: 17, components: [{ type: 10, content: errText }] }],
      }).catch(async () => {
        await interaction.editReply({ content: errText }).catch(() => {});
      });
    } else if (interaction.replied) {
      await interaction.followUp({ content: errText, flags: MessageFlags.Ephemeral }).catch(() => {});
    } else {
      await interaction.reply({ content: errText, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

// 7. clientReady Event & Custom User Status
client.once("clientReady", () => {
  console.log(`🐻 Kuma Public Bot "${client.user.tag}" พร้อมใช้งานแล้ว! (ID: ${client.user.id})`);

  // 7.0 เริ่มระบบหมุนเวียนสถานะ Presence อัตโนมัติ (ข้ามในโหมด Dev)
  if (!isDev) {
    setupKumaPresence(client, kumaSupabase, { isDev });
  } else {
    console.log("⚡ [KumaBot] Dev Mode: ข้ามการตั้งค่า Status / Presence ของบอท");
  }

  // 7.1 เริ่มการทำงานของ Server Activity Sync (ซิงค์ Live Voice & Joins ทุก 5 นาที)
  if (kumaSupabase && !isDev) {
    setupServerActivitySync(client, kumaSupabase);
    setupTenantSync(client, kumaSupabase);
  } else if (isDev) {
    console.log("⚡ [KumaBot] Dev Mode: ข้าม Server Activity Sync และ Tenant Sync เพื่อความเร็วสูงสุด");
  }

  // 7.2 เริ่มระบบส่งข้อความต้อนรับสมาชิกใหม่ (guildMemberAdd)
  setupMemberWelcomeListener(client, kumaSupabase);

  // 7.3 เริ่มระบบแจ้งเตือนจากเว็บไซต์ Bear Café (Approval DM, Join Click, Review)
  setupDiscoveryNotifyListener(client, kumaSupabase);
});

// 7.3 Client Error Handling & Process Resilience
client.on("error", (e) => console.error("❌ [KumaBot] Discord client error:", e));
process.on("unhandledRejection", (reason, promise) => {
  console.error("❌ [KumaBot] Unhandled Rejection at:", promise, "reason:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("❌ [KumaBot] Uncaught Exception:", err);
});

// 8. Login เข้า Discord Gateway
client.login(botToken).catch((err) => {
  console.error("❌ [KumaBot] Login failed:", err.message);
});

// 9. Graceful Shutdown (บันทึกคะแนนค้างท่อลง DB และตัด Gateway สวยงามเมื่อรีสตาร์ต)
let isShuttingDown = false;
async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n🛑 [KumaBot] ได้รับสัญญาณ ${signal} กำลังบันทึกข้อมูลและปิดระบบอย่างปลอดภัย...`);

  try {
    if (kumaSupabase) {
      console.log("💾 [KumaBot] กำลัง Flush คะแนนที่ค้างใน RAM ทั้งหมดลง Supabase...");
      await flushAllTenantPoints(kumaSupabase);
      console.log("✅ [KumaBot] Flush คะแนนสำเร็จเรียบร้อย");
    }
    console.log("🔌 [KumaBot] กำลังตัดการเชื่อมต่อ Discord Client...");
    await client.destroy();
    console.log("👋 [KumaBot] ปิดโปรเซสอย่างสมบูรณ์ ข้อมูลไม่สูญหาย");
  } catch (err) {
    console.error("❌ [KumaBot] Shutdown error:", err.message);
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
