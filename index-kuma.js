// ===================================================
// index-kuma.js — จุดเริ่มต้นสำหรับ Kuma Bot (Public Multi-Tenant Engine)
// เชื่อมต่อตรงกับ Main Supabase Database (ลด Egress, ใช้คลังโจทย์ร่วมกับบอทหลัก)
// ===================================================

require("dotenv").config();
require("./src/services/supabaseEnvGuard");

const http = require("http");
const { Client, GatewayIntentBits, ActivityType, MessageFlags } = require("discord.js");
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
  setupKumaAnalytics,
  flushKumaAnalytics,
  trackCommand,
  trackError,
} = require("./src/akari/services/kumaAnalyticsService");
const {
  handleSetupGamesV2,
  handleSetupV2Interaction,
  handleSettingGamesV2,
  handleSettingV2Interaction,
  handleSettingV2PointsModal,
  handleSettingV2SkipModal,
  handleRevealQuickInstall,
} = require("./src/akari/commands/kumaMinigameFlowsV2");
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
  handleSetWelcCommand,
  handleSetGoodbyeCommand,
  handleWelcomeInteraction,
  setupMemberWelcomeListener,
} = require("./src/akari/services/memberWelcomeService");
const {
  setupDiscoveryNotifyListener,
} = require("./src/akari/services/discoveryNotifyService");
const {
  setupKumaActivityReward,
  flushActivityRewards,
} = require("./src/akari/services/kumaActivityRewardService");
const {
  setupEventReminderService,
} = require("./src/akari/services/eventReminderService");
const {
  handlePremiumMissionCommand,
} = require("./src/akari/commands/premiumMissionCommands");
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

// 7. Centralized Interaction Router (O(1) Command Map + Declarative Matchers)
const autocompleteRoutes = new Map([
  ["ไอเทม", (i) => handleItemAutocomplete(i, kumaSupabase)],
  ["item", (i) => handleItemAutocomplete(i, kumaSupabase)],
]);

const { handleKumaAnnounceCommand, handleKumaAnnounceButton } = require("./src/akari/commands/kumaAnnounceCommand");
const slashCommandRoutes = new Map([
  ["ติดตั้งเกม", (i) => handleSetupGamesV2(i, kumaSupabase)],
  ["setup-games", (i) => handleSetupGamesV2(i, kumaSupabase)],
  ["ตั้งค่าเกม", (i) => handleSettingGamesV2(i, kumaSupabase)],
  ["setting-games", (i) => handleSettingGamesV2(i, kumaSupabase)],
  ["ล้างหมวดหมู่", (i) => handleClearCategory(i, kumaSupabase)],
  ["clear", (i) => handleClearCategory(i, kumaSupabase)],
  ["แต้มของฉัน", (i) => handlePointsCommand(i, kumaSupabase)],
  ["points", (i) => handlePointsCommand(i, kumaSupabase)],
  ["จัดการแต้ม", (i) => handleManagePointsCommand(i, kumaSupabase)],
  ["อันดับ", (i) => handleLeaderboardCommand(i, kumaSupabase)],
  ["leaderboard", (i) => handleLeaderboardCommand(i, kumaSupabase)],
  ["ดูเฉลย", (i) => handleRevealAnswer(i, kumaSupabase)],
  ["reveal-answer", (i) => handleRevealAnswer(i, kumaSupabase)],
  ["เปิด", (i) => {
    const sub = i.options.getSubcommand(false);
    if (sub === "ร้านค้า" || sub === "market") return handleOpenMarketCommand(i, kumaSupabase);
  }],
  ["open", (i) => {
    const sub = i.options.getSubcommand(false);
    if (sub === "ร้านค้า" || sub === "market") return handleOpenMarketCommand(i, kumaSupabase);
  }],
  ["รีเฟรช", (i) => {
    const sub = i.options.getSubcommand(false);
    if (sub === "ร้านค้า" || sub === "market") return handleReloadMarketCommand(i, kumaSupabase);
  }],
  ["reload", (i) => {
    const sub = i.options.getSubcommand(false);
    if (sub === "ร้านค้า" || sub === "market") return handleReloadMarketCommand(i, kumaSupabase);
  }],
  ["คู่มือ", (i) => handleHelpCommand(i, client)],
  ["help", (i) => handleHelpCommand(i, client)],
  ["ดูตัวอย่างเกม", (i) => handlePreviewCommand(i, kumaSupabase)],
  ["preview", (i) => handlePreviewCommand(i, kumaSupabase)],
  ["kuma-admin", (i) => handleKumaAdmin(i, kumaSupabase, client)],
  ["ประกาศอัปเดต", (i) => handleKumaAnnounceCommand(i, kumaSupabase, client)],
  ["ตั้งค่า", (i) => {
    const sub = i.options.getSubcommand(false);
    if (sub === "ต้อนรับ" || sub === "welc") return handleSetWelcCommand(i, kumaSupabase);
    if (sub === "อำลา" || sub === "goodbye") return handleSetGoodbyeCommand(i, kumaSupabase);
  }],
  ["set", (i) => {
    const sub = i.options.getSubcommand(false);
    if (sub === "ต้อนรับ" || sub === "welc") return handleSetWelcCommand(i, kumaSupabase);
    if (sub === "อำลา" || sub === "goodbye") return handleSetGoodbyeCommand(i, kumaSupabase);
  }],
  ["ขอกำลังใจ", (i) => handleKumaHealingCommand(i, kumaSupabase, client)],
  ["ไอเทม", (i) => handleItemCommand(i, kumaSupabase)],
  ["item", (i) => handleItemCommand(i, kumaSupabase)],
  // Temporarily disabled: /calendar & /ภารกิจพรีเมียม
  // ["ภารกิจพรีเมียม", (i) => handlePremiumMissionCommand(i, kumaSupabase)],
]);

const buttonRoutes = [
  { match: (id) => id.startsWith("kuma_setupv2_"), run: (i) => handleSetupV2Interaction(i, kumaSupabase, client) },
  { match: (id) => id.startsWith("kuma_ann_"), run: (i) => handleKumaAnnounceButton(i, kumaSupabase, client) },
  { match: (id) => id.startsWith("kuma_setv2_"), run: (i) => handleSettingV2Interaction(i, kumaSupabase, client) },
  {
    match: (id) =>
      id === "p_364041959792185353" ||
      id === "kuma_setup_games_confirm_reset" ||
      id === "p_364036843668246533" ||
      id === "kuma_setup_games_confirm_install" ||
      id === "kuma_setup_games_btn_create_category",
    run: (i) => handleSetupGamesButton(i, kumaSupabase, client),
  },
  { match: (id) => id === "kuma_healing_open_modal", run: (i) => handleKumaHealingButton(i, kumaSupabase) },
  {
    match: (id) =>
      id === "kuma_view_leaderboard" ||
      id === "akari_view_leaderboard" ||
      id.startsWith("kuma_lb_") ||
      id.startsWith("akari_lb_"),
    run: (i) => handlePointsButtonInteraction(i, kumaSupabase),
  },
  {
    match: (id) =>
      id === "kuma_setting_currency_btn" ||
      id === "akari_setting_currency_btn" ||
      id === "p_363679947237101577",
    run: (i) => handleSettingCurrencyButton(i, kumaSupabase),
  },
  {
    match: (id) =>
      id === "akari_setting_cooldown_btn" ||
      id === "kuma_setting_cooldown_btn" ||
      id === "p_365507190817034241",
    run: (i) => handleSettingCooldownButton(i, kumaSupabase),
  },
  {
    match: (id) =>
      id === "kuma_setting_page_1" ||
      id === "akari_setting_page_1" ||
      id === "p_363685698273808409",
    run: (i) => handleSettingPageSwitch(i, kumaSupabase, 1),
  },
  {
    match: (id) =>
      id === "kuma_setting_page_2" ||
      id === "akari_setting_page_2" ||
      id === "p_363681020102316052",
    run: (i) => handleSettingPageSwitch(i, kumaSupabase, 2),
  },
  {
    match: (id) =>
      id === "akari_setting_promo_59" ||
      id === "kuma_setting_promo_59" ||
      id === "p_364041142276194304" ||
      id === "p_363685459928289303" ||
      id === "p_363685276989526038",
    run: (i) => handleSettingPromoButton(i),
  },
  {
    match: (id) => id.startsWith("kuma_preview_btn") || id.startsWith("akari_preview_btn"),
    run: (i) => handlePreviewButtonInteraction(i),
  },
  {
    match: (id) => id.startsWith("kuma_store_") || id.startsWith("akari_store_") || id.startsWith("store_"),
    run: (i) => handleStoreButtonInteraction(i, kumaSupabase, client),
  },
  { match: (id) => id.startsWith("item_"), run: (i) => handleItemInteraction(i, kumaSupabase, client) },
];

const modalRoutes = [
  { match: (id) => id === "kuma_healing_modal_submit", run: (i) => handleKumaHealingModalSubmit(i, kumaSupabase) },
  {
    match: (id) => id.startsWith("kuma_currency_modal_submit") || id.startsWith("akari_currency_modal_submit"),
    run: (i) => handleSettingCurrencyModalSubmit(i, kumaSupabase),
  },
  {
    match: (id) => id.startsWith("kuma_points_modal_submit:") || id.startsWith("akari_points_modal_submit:"),
    run: (i) => handleSettingPointsModalSubmit(i, kumaSupabase),
  },
  {
    match: (id) => id.startsWith("akari_cooldown_modal_submit:") || id.startsWith("kuma_cooldown_modal_submit:"),
    run: (i) => handleSettingCooldownModalSubmit(i, kumaSupabase),
  },
  {
    match: (id) => id.startsWith("kuma_store_") || id.startsWith("akari_store_") || id.startsWith("store_"),
    run: (i) => handleStoreModalSubmit(i, kumaSupabase),
  },
  { match: (id) => id.startsWith("kuma_setv2_points_modal:"), run: (i) => handleSettingV2PointsModal(i, kumaSupabase) },
  { match: (id) => id.startsWith("kuma_setv2_skip_modal:"), run: (i) => handleSettingV2SkipModal(i, kumaSupabase) },
  { match: (id) => id.startsWith("item_"), run: (i) => handleItemModalSubmit(i, kumaSupabase) },
];

const selectMenuRoutes = [
  { match: (id) => id.startsWith("kuma_setupv2_"), run: (i) => handleSetupV2Interaction(i, kumaSupabase, client) },
  { match: (id) => id.startsWith("kuma_setv2_"), run: (i) => handleSettingV2Interaction(i, kumaSupabase, client) },
  { match: (id) => id === "kuma_reveal_quick_install", run: (i) => handleRevealQuickInstall(i, kumaSupabase, client) },
  {
    match: (id) =>
      id === "p_364022146659258369" ||
      id === "kuma_setup_games_select_game" ||
      id === "p_364035091917180932" ||
      id === "kuma_setup_games_select_category",
    run: (i) => handleSetupGamesSelect(i, kumaSupabase, client),
  },
  {
    match: (id) => id.startsWith("kuma_setting_bind_channel:") || id.startsWith("akari_setting_bind_channel:"),
    run: (i) => handleSettingBindChannel(i, kumaSupabase, client),
  },
  {
    match: (id) => id.startsWith("item_") || id === "p_370842049311674369",
    run: (i) => handleItemInteraction(i, kumaSupabase, client),
  },
  {
    match: (id) =>
      id.startsWith("kuma_store_") ||
      id.startsWith("akari_store_") ||
      id.startsWith("store_") ||
      id === "p_361750733613174785",
    run: (i) => handleStoreSelectMenus(i, kumaSupabase),
  },
  {
    match: (id) =>
      id === "kuma_setting_toggle_menu" ||
      id === "akari_setting_toggle_menu" ||
      id === "kuma_setting_toggle_premium_menu" ||
      id === "akari_setting_toggle_premium_menu" ||
      id === "p_363685568665620504",
    run: (i) => handleSettingToggle(i, kumaSupabase),
  },
  {
    match: (id) => id === "kuma_setting_reset_menu" || id === "akari_setting_reset_menu",
    run: (i) => handleSettingReset(i, kumaSupabase, client),
  },
  {
    match: (id) =>
      id === "kuma_setting_points_menu" ||
      id === "akari_setting_points_menu" ||
      id === "p_363683368786726927",
    run: (i) => handleSettingPointsSelect(i, kumaSupabase),
  },
];

client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      const handler = autocompleteRoutes.get(interaction.commandName);
      if (handler) return await handler(interaction);
      return;
    }

    if (interaction.isChatInputCommand()) {
      trackCommand(interaction.commandName, interaction.guild, interaction.user?.id);
      const handler = slashCommandRoutes.get(interaction.commandName);
      if (handler) return await handler(interaction);
      return;
    }

    // Welcome System Interactions (Buttons, Modals, Select Menus)
    const handledWelc = await handleWelcomeInteraction(interaction, kumaSupabase);
    if (handledWelc) return;

    const cid = interaction.customId || "";

    if (interaction.isButton()) {
      const route = buttonRoutes.find((r) => r.match(cid));
      if (route) return await route.run(interaction);
      return;
    }

    if (interaction.isModalSubmit()) {
      const route = modalRoutes.find((r) => r.match(cid));
      if (route) return await route.run(interaction);
      return;
    }

    const isSelect =
      (typeof interaction.isAnySelectMenu === "function" && interaction.isAnySelectMenu()) ||
      (typeof interaction.isStringSelectMenu === "function" && interaction.isStringSelectMenu()) ||
      (typeof interaction.isChannelSelectMenu === "function" && interaction.isChannelSelectMenu());

    if (isSelect) {
      const route = selectMenuRoutes.find((r) => r.match(cid));
      if (route) return await route.run(interaction);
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

    trackError("interaction_error");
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

  // 7.4 เริ่มระบบเก็บสถิติการใช้งาน Kuma Bot (RAM Buffer + Batch Flush 5 นาที)
  if (kumaSupabase) {
    setupKumaAnalytics(client, kumaSupabase);
    setupKumaActivityReward(client, kumaSupabase);
    // Temporarily disabled: /calendar Event Reminder Service (saves ~720 polls/day too)
    // if (!isDev) {
    //   setupEventReminderService(client, kumaSupabase);
    // }
  }
});

// 7.3 Client Error Handling & Process Resilience
client.on("error", (e) => console.error("❌ [KumaBot] Discord client error:", e));
process.on("unhandledRejection", (reason, promise) => {
  console.error("❌ [KumaBot] Unhandled Rejection at:", promise, "reason:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("❌ [KumaBot] Uncaught Exception:", err);
});

// 8. Lightweight Healthcheck Server สำหรับ Kuma Bot (พอร์ตแยกจากบอทหลัก)
const kumaHealthPort = Number(process.env.KUMA_HEALTH_PORT || 8002);
const kumaHealthServer = http.createServer((req, res) => {
  if (req.url === "/health") {
    const isReady = typeof client.isReady === "function" ? client.isReady() : Boolean(client.user);
    res.writeHead(isReady ? 200 : 503, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: isReady,
        bot: "kuma",
        guilds: client.guilds?.cache?.size || 0,
        ping: Math.round(client.ws?.ping ?? -1),
        dbConnected: Boolean(kumaSupabase),
        uptimeSec: Math.floor(process.uptime()),
      })
    );
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Kuma bot is running");
});

kumaHealthServer.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.warn(`[KumaBot:Health] Port ${kumaHealthPort} is already in use. Skipping health server.`);
  } else {
    console.error("[KumaBot:Health] Server error:", err.message);
  }
});

kumaHealthServer.listen(kumaHealthPort, "0.0.0.0", () => {
  console.log(`🩺 [KumaBot] Health server listening on port ${kumaHealthPort}`);
});

// 9. Login เข้า Discord Gateway
client.login(botToken).catch((err) => {
  console.error("❌ [KumaBot] Login failed:", err.message);
});

// 10. Graceful Shutdown (บันทึกคะแนนค้างท่อลง DB, คืนพอร์ต และตัด Gateway สวยงามเมื่อรีสตาร์ต)
let isShuttingDown = false;
async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n🛑 [KumaBot] ได้รับสัญญาณ ${signal} กำลังบันทึกข้อมูลและปิดระบบอย่างปลอดภัย...`);

  try {
    if (kumaHealthServer && kumaHealthServer.listening) {
      await new Promise((resolve) => kumaHealthServer.close(resolve));
    }
    if (kumaSupabase) {
      console.log("💾 [KumaBot] กำลัง Flush คะแนนและสถิติที่ค้างใน RAM ทั้งหมดลง Supabase...");
      await flushAllTenantPoints(kumaSupabase);
      await flushKumaAnalytics();
      await flushActivityRewards();
      console.log("✅ [KumaBot] Flush คะแนนและสถิติสำเร็จเรียบร้อย");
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
