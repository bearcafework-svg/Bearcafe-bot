// src/features/coinGacha/coinGachaConfig.js
// การตั้งค่าและ Constants ทั้งหมดของระบบหมีโยนเหรียญ (Coin Gacha)

module.exports = {
  // Webhook ส่ง Log แบบ Real-time (โหลดจาก .env เพื่อความปลอดภัย)
  WEBHOOK_URL: process.env.COIN_GACHA_WEBHOOK_URL || "",

  // ช่องทางต่างๆ
  CHANNELS: {
    FIRST_TIME_CLAIM: "1524124172580814979", // ห้องรับรางวัลครั้งแรก
    STAFF_CLAIM: "1524124116053917747",      // ห้องติดต่อรับรางวัลกับทีมงาน
    COIN_DROP_ALERT: "1569377817131487374",  // ห้องแจ้งเตือนดรอปเหรียญ
  },

  // Role IDs ที่มีสิทธิ์ใช้คำสั่ง /รับแต้มครั้งแรก
  ALLOWED_CLAIM_ROLES: [
    "1144676811838599188",
    "1168088416437665903",
    "1205512963058962482"
  ],

  // Role ID ที่มีสิทธิ์กดปุ่มแก้ไขหน้าตู้สุ่ม
  EDIT_PANEL_ROLE_ID: "1144676811838599188",

  // สื่อและรูปภาพประจำระดับ (Media URLs ตรงตามเอกสาร 100%)
  MEDIA: {
    // แบนเนอร์หน้าตู้หลัก
    MAIN_PANEL_IMAGE: "https://cdn.discordapp.com/attachments/1565840974737973428/1579844367403712642/a5a4874ad9945d3f.png?ex=6b195039&is=6b17feb9&hm=78210afe7ed19aa30e1e3a8c77fc402ab374da18493053617f510fb48a1f66ca&",
    SPONSOR_BANNER_1: "https://media.discordapp.net/attachments/1281271016131133551/1576188458265743380/Popup_Gas_Topup.png?ex=6b193264&is=6b17e0e4&hm=e1a3215a01a2cdc15c0c27c13da7f378244a1be60ecb3e0caecef9940f3c1fc9&format=webp&quality=lossless",
    SPONSOR_BANNER_2: "https://media.discordapp.net/attachments/1567164733201580042/1567882202908336158/Dis_QZADD.gif?ex=6afe4657&is=6afcf4d7&hm=e5ba431ec7c5446dad258eced6aad2f6462925c1c3257fa4fb0e1daaa6eef1fd",

    // แอนิเมชันตอนโยนเหรียญ
    ROLLING_GIF: "https://cdn.discordapp.com/attachments/1565856976552988804/1572480703755714672/e6d42f9e6f60a678.gif",

    // สื่อประจำระดับของรางวัล
    TIERS: {
      common: "https://cdn.discordapp.com/attachments/1565856976552988804/1572480703755714672/e6d42f9e6f60a678.gif",
      rare: "https://cdn.discordapp.com/attachments/1565856976552988804/1572480703298408600/1.gif",
      epic: "https://cdn.discordapp.com/attachments/1565856976552988804/1572480702719463496/2.gif",
      god: "https://cdn.discordapp.com/attachments/1565856976552988804/1572480702337786037/3.gif",
    },

    // รูปแบนเนอร์ด้านล่างสำหรับผู้ใช้ที่ยังไม่เคยรับแต้มครั้งแรก
    FIRST_TIME_BANNER: "https://media.discordapp.net/attachments/1565840974737973428/1572484043075887114/1552e4e858635584.png?ex=6afe8963&is=6afd37e3&hm=db429e40488b2d1d0796cacbebd5c8de3de53563bf4205cb7717c1ab1fd8c862&format=webp&quality=lossless&width=550&height=220"
  },

  // Custom IDs สำหรับปุ่มกด
  CUSTOM_IDS: {
    ROLL: "coin_gacha_roll",
    ROLL_1: "coin_gacha_roll_1",
    ROLL_5: "coin_gacha_roll_5",
    ROLL_AGAIN: "coin_gacha_roll_again",
    ROLL_AGAIN_1: "coin_gacha_roll_again_1",
    ROLL_AGAIN_5: "coin_gacha_roll_again_5",
    HISTORY_PREFIX: "coin_gacha_history_",
    CHECK: "coin_gacha_check",
    EDIT_PANEL: "coin_gacha_edit_panel",
    EDIT_PANEL_MODAL: "coin_gacha_edit_panel_modal",
  },

  // คูลดาวน์การกดปุ่มโยนเหรียญ (มิลลิวินาที สอดคล้องกับแอนิเมชัน 5 วินาที)
  ROLL_COOLDOWN_MS: 5000,

  // อัตราการแปลงแต้มชดเชยกรณีได้รางวัลยศซ้ำ (Points Fallback)
  ROLE_DUPLICATE_POINTS: 300,

  // Message Flags สำหรับ Component V2
  FLAG_V2_PUBLIC: 32768,     // ส่งบอร์ดสาธารณะในห้อง (MessageFlags.IsComponentsV2)
  FLAG_V2_EPHEMERAL: 32832   // ตอบกลับแบบซ่อนเฉพาะเจ้าของ ehp (32768 | 64)
};
