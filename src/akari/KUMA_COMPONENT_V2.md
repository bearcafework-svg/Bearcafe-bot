# 🐻 Kuma Bot — Master Design System & Discord Component V2 Guide

> **Single Source of Truth สำหรับดีไซน์ UI, Typography, Emojis และ Component V2 ของ Kuma Bot**  
> **รวบรวมจากโค้ดจริงใน:** `index-kuma.js`, `src/akari/**`, `scripts/broadcast-payload.json`  
> **โมดูลกลางสำหรับเรียกใช้ร่วมกัน:** [kumaDesignSystem.js](file:///d:/bearcafe-bot/src/akari/config/kumaDesignSystem.js)  
> **อัปเดตล่าสุด:** พฤศจิกายน 2026 *(ตรวจสอบจากไฟล์จริงทั้งหมด ไม่มีการเดาหรือคิดค่าเอง)*

---

## 1. กฎโครงสร้าง Discord Component V2 (Zero-Exception Rules)

Discord API จะปฏิเสธข้อความ (`400 Bad Request` / `50035`) ทันทีหากละเมิดกฎต่อไปนี้:

1. **Root Payload ใช้ `flags: 32768` (`FLAG_V2`) และห้ามมี Root `content`**:
   - ข้อความทั้งหมดต้องอยู่ใน **TextDisplay (`type: 10`)** ภายใน **Container (`type: 17`)** เท่านั้น
2. **Ephemeral ใช้ได้เฉพาะ `reply()` / `deferReply()`**:
   - **ห้าม** ส่ง `MessageFlags.Ephemeral` (`64`) หรือ key `ephemeral: true` เข้า `interaction.update()` หรือ `interaction.editReply()` เด็ดขาด (Discord API จะพังด้วย `50035: Invalid Form Body`)
   - เมื่อ `deferReply({ flags: 32768 })` ไปแล้ว ห้ามส่ง `{ content: "..." }` กลับใน `editReply` ต้องส่งเป็น Container `type: 17` เท่านั้น
3. **ห้ามปิดท้าย Container (`type: 17`) ด้วย Separator (`type: 14`)**:
   - Component สุดท้ายใน Container ต้องเป็น `type: 10`, `type: 9`, `type: 12`, หรือ `type: 1` (ActionRow) เท่านั้น (ใช้ `buildKumaCard(...)` ใน `kumaDesignSystem.js` เพื่อตัดให้อัตโนมัติ)
4. **ข้อจำกัดความยาว & จำนวนต่อ Component**:
   - `ActionRow` (`type: 1`) บรรจุ Button (`type: 2`) ได้สูงสุด **5 ปุ่ม/แถว** และ Button Label ยาวไม่เกิน **80 ตัวอักษร**
   - `custom_id` ห้ามซ้ำกันในข้อความเดียวกัน (ต้องต่อ suffix index เช่น `kuma_prev_opt_${idx}` แม้จะเป็นปุ่ม disabled)
   - `Section` (`type: 9`) ใส่ `accessory` ได้ 1 ชิ้นเท่านั้น (`type: 11` Thumbnail หรือ `type: 2` Button)
   - TextDisplay `content` รวมไม่ควรเกิน 4,000 ตัวอักษร (Market แบ่ง chunk ที่ ~3,500 ตัวอักษร หรือสูงสุด 25 ไอเทม/การ์ด)
5. **Type ID Dictionary**:
   - `1`: `ActionRow` · `2`: `Button` (`1=Primary, 2=Secondary, 3=Success, 4=Danger, 5=Link`) · `3`: `StringSelect` · `6`: `RoleSelect` · `8`: `ChannelSelect` · `9`: `Section` · `10`: `TextDisplay` · `11`: `Thumbnail` · `12`: `MediaGallery` · `13`: `File` · `14`: `Separator` · `17`: `Container`

---

## 2. Typography & Formatting System (สไตล์หัวข้อและการจัดวางเฉพาะตัวของ Kuma)

จากการวิเคราะห์ข้อความจริงทั้งหมดของ Kuma Bot มีโครงสร้างข้อความที่เป็นเอกลักษณ์ชัดเจน 5 รูปแบบ:

### 2.1 หัวข้อหลัก (`H2`) และหัวข้อย่อยการ์ดเกม (`H3`)
ใช้ฟอนต์ **Mathematical Sans-Serif Unicode (Title Case)** + คั่นด้วย `︲` (U+FE32) + ขีดเส้นใต้โค้ด `__\` ... 𓂃 \`__` และคั่นสองภาษาด้วย `₊`:

- **หัวข้อหลัก (`##`)**:
  ```markdown
  ## <:emoji:id>︲__` 𝖤𝗇𝗀𝗅𝗂𝗌𝗁 𝖳𝗂𝗍𝗅𝖾 ₊ หัวข้อภาษาไทย 𓂃 `__
  ```
  ตัวอย่างจริงที่ใช้งานอยู่:
  - `## <:bee20000:1256669436350562355>︲__\` 𝖧𝖾𝗅𝗉 ₊ คู่มือและคำสั่งทั้งหมด 𓂃 \`__` (`helpCommands.js`)
  - `## <:bee20000:1256669436350562355>︲__\` 𝖧𝖾𝗒 𝖻𝗋𝗈 ₊ โย้วพวก ขอบคุณที่เชิญเรามานะ! 𓂃 \`__` (`welcomeService.js`)
  - `## <:bee20000:1256669436350562355>︲__\` 𝖪𝗎𝗆𝖺 𝖡𝗈𝗍 ₊ อัปเดตข่าวสารใหม่ล่าสุด 𓂃 \`__` (`broadcast-payload.json`)
  - `## <:bee20000:1256669436350562355>︲__\` 𝖲𝖾𝗍𝗍𝗂𝗇𝗀𝗌 ₊ จัดการมินิเกม 𓂃 \`__` (`minigamesCommands.js`)
  - `## <:bee20000:1256669436350562355>︲__\` 𝖴𝗌𝖾𝗋 𝗉𝗈𝗂𝗇𝗍𝗌 ₊ ข้อมูลคะแนนผู้เล่น 𓂃 \`__` (`pointsCommands.js`)
  - `## <:bee20000:1256669436350562355>︲__\` 𝖫𝖾𝖺𝖽𝖾𝗋𝖻𝗈𝖺𝗋𝖽 ₊ กระดานจัดอันดับมินิเกม 𓂃 \`__` (`pointsCommands.js`)
  - `## <:bee20000:1256669436350562355>︲__\` 𝖬𝖺𝗇𝖺𝗀𝖾 𝖯𝗈𝗂𝗇𝗍𝗌 ₊ จัดการแต้มสำเร็จ 𓂃 \`__` (`pointsCommands.js`)
  - `## <a:643900sevlev:1548947725133942824>︲__\` 𝖲𝗍𝗈𝗋𝖾 𝗌𝖾𝗍𝗍𝗂𝗇𝗀 ₊ จัดการร้านค้าแลกของรางวัล 𓂃 \`__` (`storePayloads.js`)
  - `## <a:shoppingcart:1567249451477901465>︲__\` 𝖬𝖺𝗋𝗄𝖾𝗍 𝖨𝗍𝖾𝗆 ₊ ร้านค้าไอเทม 𓂃 \`__` (`itemStorePayloads.js`)
  - `## <a:kumapencil:1573216098285912094>︲__\` 𝖠𝖽𝖽 𝗂𝗍𝖾𝗆 ₊ เพิ่มไอเทม 𓂃 \`__` (`itemStorePayloads.js`)
  - `## <a:kumapencil:1573216098285912094>︲__\` 𝖤𝖽𝗂𝗍 𝗂𝗍𝖾𝗆 ₊ แก้ไขไอเทม 𓂃 \`__` (`itemStorePayloads.js`)
  - `## <:lowwarning:1548772721679278180>︲__\` 𝖶𝖺𝗋𝗇𝗂𝗇𝗀 ₊ คุณไม่มีสิทธิ์ใช้คำสั่งนี้ 𓂃 \`__` (`minigamesCommands.js`, `voiceCommands.js`)
  - `## <:68440x:1358584606911369226>︲__\` Error ₊ เกิดข้อผิดพลาด 𓂃 \`__` (`pointsCommands.js`)
  - `## <:50121checkmark:1358584609087946867>︲__\` 𝖨𝗍𝖾𝗆 𝖺𝖽𝖽𝖾𝖽 𝗌𝗎𝖼𝖼𝖾𝗌𝗌𝖿𝗎𝗅𝗅𝗒 ₊ เพิ่มไอเทมเรียบร้อย 𓂃 \`__` (`itemStorePayloads.js`)
  - `## 🎙️︲__\` 𝖵𝗈𝗂𝖼𝖾 𝖲𝗒𝗇𝖼 ₊ ตั้งค่าหมวดหมู่ห้องเสียงขึ้นเว็บ 𓂃 \`__` (`voiceCommands.js`)

- **หัวข้อการ์ดมินิเกม (`###`)** (`minigamesEngine.js`):
  ```markdown
  ### <:bee20000:1256669436350562355>︲__` 𝖦𝖺𝗆𝖾 ₊ ชื่อมินิเกม 𓂃 `__
  ```

- **หัวข้อแบนเนอร์/ประกาศแบบ Compact Loading/Success** (`memberWelcomeService.js`):
  ```markdown
  # <a:pinkloading:1562052463878602802>⠀` กำลังบันทึกการตั้งค่า . . . `
  # <:50121checkmark:1358584609087946867>⠀` บันทึกข้อมูลสำเร็จ `
  ```

### 2.2 คำโปรยและ Footnote (`-#`)
วางใต้หัวข้อ `##` ทันที หรือปิดท้ายบล็อกรายละเอียด โดยลงท้ายด้วย `<:cuteplant:1152834055528783872>`:
```markdown
-# <ข้อความอธิบายสั้นๆ หรือแท็กผู้ใช้> <:cuteplant:1152834055528783872>
```
ตัวอย่างจากโค้ดจริง:
- `-# ${mentionText} บอทคุมะ บอทมินิเกมอัตโนมัติ ... <:cuteplant:1152834055528783872>` (`welcomeService.js`)
- `-# ถึงเจ้าของเซิร์ฟเวอร์ {owner} ทางทีมงานได้ทำการอัปเดต... <:cuteplant:1152834055528783872>` (`broadcast-payload.json`)
- `-# หลังจากนั้นใช้คำสั่ง /reload market เพื่อส่งข้อมูลไอเทมใหม่ขึ้นร้านค้าของเซิร์ฟเวอร์คุณ <:cuteplant:1152834055528783872>` (`itemStorePayloads.js`)

### 2.3 รายการหมวดหมู่แบบ Bullet Hero (`/help`, `welcomeService`, `broadcast`)
```markdown
- **` 🎮 ชื่อหมวดหมู่ `** *!*
  - `/command` : คำอธิบายคำสั่ง
```
*(สังเกตช่องว่าง 1 เคาะข้างใน backtick `` ` ... ` `` และตัวเอียง `*!*` ท้ายหัวข้อ — ใช้เหมือนกันเป๊ะทั้งใน `helpCommands.js`, `welcomeService.js`, และ `broadcast-payload.json`)*

### 2.4 การจัดวางข้อมูลรายการ (2 มาตรฐานหลัก)
- **แบบที่ A — Quote Block (`>`) สำหรับโปรไฟล์, คะแนน, คำเตือน, Store v1**:
  ใช้ `> <emoji>⠀**หัวข้อ:** ค่า` *(ใช้ Unicode Braille Blank `⠀` U+2800 หรือช่องว่าง 1 เคาะ)*
- **แบบที่ B — Field Badge สำหรับร้านค้า Market / Wizard (`itemStorePayloads.js`)**:
  ```markdown
  **`[🏷️]`**  ชื่อไอเทม : **ชื่อ**
  **`[💰]`**  ราคาไอเทม : <:strawberryv2:1548976664090779650> **150**
  **`[👑]`**  ยศที่จะได้รับ : <@&roleId>
  **`[📦]`**  ไอเทมคงเหลือ : ♾️ **ไม่จำกัด**
  **`[✅]`**  ชื่อไอเทม : **ผ่านการตั้งค่าใน Wizard**
  **`[❌]`**  ราคาไอเทม : (รอตั้งค่าใน Step ถัดไป)
  ```

### 2.5 Button Labels & Spacing
- ปุ่มที่มี Icon มักนำหน้า Label ด้วย `︲`: เช่น `"︲เข้าร่วมเซิร์ฟเวอร์บอท"`, `"︲กระดานจัดอันดับ"`, `"︲เรียงตามแต้ม"`, `"︲ตั้งค่าสกุลเงินแต้ม"`
- Divider 2 ระดับ:
  - **เส้นคั่นจริง**: `{ type: 14, spacing: 2 }` หรือ `{ type: 14, spacing: 2, divider: true }`
  - **ช่องว่างล่องหน (ไม่มีเส้น)**: `{ type: 14, spacing: 1, divider: false }` หรือ `{ type: 14, divider: false }`

---

## 3. ตาราง Custom Emojis ทั้งหมดของ Kuma Bot (ดึงจากโค้ดจริง 100%)

> เรียกใช้งานจากโค้ดผ่าน `const { KUMA_EMOJIS, KUMA_EMOJI_OBJECTS } = require("../config/kumaDesignSystem");`

### 3.1 อิโมจิแบรนด์, หัวข้อ, โหลด และตกแต่ง
| Key ใน `KUMA_EMOJIS` | Raw String | แหล่งที่พบในโค้ด | การใช้งานมาตรฐาน |
|---|---|---|---|
| `BEE_HEADER` | `<:bee20000:1256669436350562355>` | `welcomeService`, `helpCommands`, `pointsCommands`, `minigamesCommands`, `minigamesEngine`, `memberWelcomeService`, `broadcast-payload.json` | หัวข้อหลักระบบมินิเกม, คู่มือ, ต้อนรับ, โปรไฟล์, ข่าวสาร |
| `CUTE_PLANT` | `<:cuteplant:1152834055528783872>` | เกือบทุกไฟล์ (`welcome`, `help`, `healing`, `minigames`, `store`, `itemStore`, `memberWelcome`, `broadcast`) | ปิดท้ายบรรทัด `-#` Footnote และคำลงท้ายอบอุ่น |
| `CLOCK` | `<a:7596clock:1160230591892029510>` | `minigamesCommands`, `KUMA_COMPONENT_V2` | กำลังประมวลผล, นาฬิกานับถอยหลัง/คูลดาวน์ |
| `PINK_LOADING` | `<a:pinkloading:1562052463878602802>` | `healingCommands`, `minigamesCommands`, `memberWelcomeService` | การ์ดกำลังโหลด / กำลังบันทึก / กำลังสร้าง |
| `HEART` | `<a:28457gameoverheart:1372833851092504637>` | `healingCommands` | หัวข้อข้อความให้กำลังใจ `/ขอกำลังใจ` |
| `HI_SPEECH` | `<a:27073hispeechbubble:1518217054711189644>` | `healingCommands` | ไอคอนประกอบหมวดหมู่ข้อความกำลังใจ |
| `EXCLAMATION_BUBBLE` | `<a:3602exclamationmarkbubble:1372837492205555812>` | `minigamesCommands` | ไฮไลต์แจ้งเตือน/รายละเอียดพิเศษในการตั้งค่า |
| `DISCORD_CLYDE` | `<:discordclyde:1566469689188556821>` | `welcomeService`, `helpCommands`, `broadcast-payload.json` | ปุ่ม Link เข้าร่วมเซิร์ฟเวอร์บอท |
| `BEARCAFE_STAR` | `<:bearcafe_star:1212856675053346897>` | `minigamesCommands`, `minigamesEngine`, `KUMA_COMPONENT_V2` | ปุ่มติดต่อผู้พัฒนา / โปรโมท Premium |

### 3.2 อิโมจิสถานะและแจ้งเตือน
| Key ใน `KUMA_EMOJIS` | Raw String | แหล่งที่พบในโค้ด | การใช้งานมาตรฐาน |
|---|---|---|---|
| `CHECKMARK` | `<:50121checkmark:1358584609087946867>` | `healingCommands`, `minigamesCommands`, `storeCommands`, `voiceCommands`, `memberWelcomeService`, `itemStorePayloads` | ทำรายการสำเร็จ, บันทึกสำเร็จ, สร้าง/แก้/ลบไอเทมสำเร็จ |
| `LOW_WARNING` | `<:lowwarning:1548772721679278180>` | `minigamesCommands`, `minigamesEngine`, `storeCommands`, `storePayloads`, `voiceCommands` | คำเตือนหลัก (`Warning`), ไม่มีสิทธิ์, โควตาเต็ม, พักการส่งโจทย์ |
| `WARNING_ALT` | `<:warning_1:1562067612135981217>` | `minigamesCommands`, `memberWelcomeService`, `itemStorePayloads` | คำเตือนรอง (พบใช้คู่กับ `LOW_WARNING` ในโค้ดปัจจุบัน) |
| `ERROR_X` | `<:68440x:1358584606911369226>` | `minigamesCommands`, `minigamesEngine`, `pointsCommands`, `storeCommands` | ข้อผิดพลาด (`Error`), ตอบผิดหักแต้ม |
| `CONN_GOOD` | `<:goodconektion:1548760301762121801>` | `storePayloads`, `KUMA_COMPONENT_V2` | สถานะพร้อมใช้งาน / เปิดใช้งาน (เขียว) |
| `CONN_OKAY` | `<:conektionokay:1548760281675599964>` | `storePayloads`, `KUMA_COMPONENT_V2` | สถานะปิดชั่วคราว / ห้องหาย (เหลือง) |
| `CONN_BAD` | `<:conektionbad:1548760143192260689>` | `storePayloads`, `minigamesCommands`, `KUMA_COMPONENT_V2` | ยังไม่ได้ตั้งค่า / ปิดการใช้งาน (เทา-แดง) |

### 3.3 อิโมจิสกุลเงิน, อันดับ, ร้านค้า และพรีเมียม
| Key ใน `KUMA_EMOJIS` | Raw String | แหล่งที่พบในโค้ด | การใช้งานมาตรฐาน |
|---|---|---|---|
| `STRAWBERRY` | `<:strawberryv2:1548976664090779650>` | `pointsCommands`, `minigamesEngine`, `minigamesCommands`, `storeEngine`, `storePayloads`, `itemStorePayloads` | สกุลเงินแต้มเริ่มต้น (Default Currency) |
| `STRAWBERRY_LEGACY_FALLBACK` | `<:strawberryv2:1520439075100688614>` | `itemStorePayloads` (line 51 fallback object) | หมายเหตุ: ID เก่า ควรใช้ `STRAWBERRY` (`1548976664090779650`) เป็นหลัก |
| `DIAMOND` | `<:618492diamond:1521245223311769673>` | `minigamesCommands` | ไอคอนติดหน้าเกม/ฟีเจอร์ระดับ Premium |
| `GIFT` | `<:68492gift:1276130500410605609>` | `minigamesCommands`, `storePayloads` | หัวข้อร้านค้า v1 / ปุ่มเชิญบอท / ของรางวัล |
| `STORE_SEVLEV` | `<a:643900sevlev:1548947725133942824>` | `storeCommands`, `storePayloads` | หัวข้อจัดการร้านค้า (`/setting-store`) |
| `SHOPPING_CART` | `<a:shoppingcart:1567249451477901465>` | `itemStorePayloads` | หัวข้อหน้าร้านค้าไอเทม (`/open market`) |
| `KUMA_PENCIL` | `<a:kumapencil:1573216098285912094>` | `itemStorePayloads` | หัวข้อสร้าง/แก้ไขไอเทม (`/item create`, `/item edit`) |
| `SLOT_1` / `SLOT_2` / `SLOT_3` | `<:minecraft1yellow:1548948434982141993>` / `<:minecraft2yellow:1548948476182798416>` / `<:minecraft3yellow:1548948499846926346>` | `storeCommands`, `storePayloads` | เลขช่องไอเทม 1–3 ใน `/setting-store` |
| `TOP_1` / `TOP_2` / `TOP_3` | `<a:top_one:1150848398774247564>` / `<a:top_two:1150848396190568448>` / `<a:top_three:1150849072299769896>` | `pointsCommands` | อันดับ Top 1–3 ใน `/leaderboard` และ `/points` |

### 3.4 ไอคอนประจำมินิเกม (`KUMA_GAME_EMOJIS`) และเกมนับอีโมจิ #16 (`KUMA_COUNTING_EMOJIS`)
- **Minigame Menu Icons (`minigamesCommands.js`)**:
  - เกม 3: `<:game3:1566435114437705858>` · เกม 4: `<:game4:1566435284005159022>` · เกม 5: `<:game5:1566435307635609630>` · เกม 6: `<:game6:1566435330129793176>` · เกม 7: `<:game7:1566435348882530388>`
  - เกม 8: `<:game8:1566435368213938317>` · เกม 9: `<:game9:1566435385708511272>` · เกม 10: `<:game10:1566435414867320972>` · เกม 11: `<:game11:1566435436568641638>` · เกม 12: `<:game12:1566435456718078052>`
  - เกม 13: `<:game13:1566435476741685259>` · เกม 15 (`game14`): `<:game14:1566435496438145094>` · เกม 16 (`game15`): `<:game15:1566435515790528552>`
- **Counting Game Icons (`previewCommands.js`)**:
  - `game_chestnut` (`1564989988712620113`), `game_squirrel` (`1564990016885620827`), `game_pine` (`1564990058375815189`), `game_pumpkin` (`1564990088465883146`), `game_applebasket` (`1564990119084163204`), `game_latte` (`1564990179129692180`), `game_pie` (`1564990207877587065`), `game_leaf` (`1564990233152585800`), `game_snail` (`1564990257412440124`), `game_mushroom` (`1564990282133409902`)

---

## 4. สถาปัตยกรรม Layout มาตรฐาน (5 Archetypes จากโค้ดจริง)

### Archetype 1: Hero Banner Card (`guildCreate` Welcome / `/help` / News Broadcast)
1. *(Optional)* `type: 12` MediaGallery Banner (`MainbannerKuma.png` สำหรับต้อนรับ / `tohelp.png` สำหรับ `/help`)
2. `type: 10` TextDisplay: `## BEE_HEADER` + `-#` คำโปรยปิดท้ายด้วย `CUTE_PLANT`
3. `type: 14` Divider (`spacing: 2, divider: true`)
4. `type: 10` TextDisplay: หมวดหมู่แบบ `- **` icon Title `** *!*` + sub-bullets
5. `type: 14` Spacer (`spacing: 1, divider: false`)
6. `type: 1` ActionRow: ปุ่มลิงก์ `style: 5` (`︲เข้าร่วมเซิร์ฟเวอร์บอท` พร้อม `DISCORD_CLYDE`)

### Archetype 2: Section Profile / Dashboard Card (`/points`, `/leaderboard`, `/จัดการแต้ม`, `/setting-games`, `/ขอกำลังใจ`)
1. `type: 9` Section (ด้านซ้ายเป็น `type: 10` หัวข้อ + Quote `>` / ด้านขวาเป็น `type: 11` Thumbnail รูปสมาชิกหรือไอคอนเซิร์ฟเวอร์)
2. `type: 14` Spacer หรือ Divider
3. *(ถ้ามี)* `type: 10` เนื้อหารายการ (Leaderboard list)
4. `type: 14` Divider (`spacing: 2`)
5. `type: 1` ActionRow(s): ปุ่มควบคุมหรือ Select Menu (`max 5 buttons/row`)

### Archetype 3: Interactive Wizard & Item Management (`/item`, `/open market`)
1. `type: 12` *(Optional Banner เฉพาะ `/open market` Chunk 0 สำหรับ Premium)* + `type: 14`
2. `type: 10` Header (`SHOPPING_CART` / `KUMA_PENCIL` / `CHECKMARK`) + `-#`
3. `type: 14` (`spacing: 2`)
4. `type: 10` ข้อมูลไอเทมด้วย `**\`[badge]\`**`
5. `type: 14` (`divider: false`)
6. `type: 1` ปุ่ม Step หรือ Dropdown `item_store_select_redeem`

### Archetype 4: Live Preview Configurator (`/set welc`, `/set goodbye`)
- Container แรกเป็น **Live Preview Card** (`type: 17` รองรับ `accent_color` Hex หรือ `{random_color}`, ข้างในเป็น `type: 9` + `type: 11` Thumbnail + `type: 12` Banner)
- Container/Rows ด้านล่างเป็นแผงปุ่ม (`แก้ไขข้อความ`, `แก้ไขรูปภาพ / สี`, `ดูตัวแปร`), `ChannelSelectMenu` (`type: 8`), และปุ่มเปิด/ปิดระบบ

### Archetype 5: Minigame Question Card (`minigamesEngine.js`)
1. *(เฉพาะเกม 6, 7, 13, 15)* `type: 12` / `type: 13` รูปโจทย์ Canvas V2 หรือธงชาติ + Spacer `divider: false`
2. `type: 9` Section: `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ... 𓂃 \`__` + Accessory Button (`ข้ามข้อ` / `คำใบ้` / `ฟังเสียง`)
3. *(ถ้าเป็นเกมเลือกตอบ)* `type: 14` Divider -> `type: 1` Choice Buttons (`style` สลับสี `1, 4, 3, 2`, เกม 12 ใช้เขียว `3` / แดง `4`) + `🏆 ตารางคะแนน`

---

## 5. สีมาตรฐาน (Canvas V2 Themes & Embed Hex)

- **Canvas V2 Palettes** (`src/akari/minigames/canvasV2Generator.js`):
  - `default` (Midnight Slate/Indigo): bg `#0f172a → #1e1b4b`, border/title `#38bdf8`, accent `#818cf8`, text `#f8fafc`
  - `cyber` (Cyber Neon): bg `#09090b → #18181b`, border `#f43f5e`, title `#fb7185`, accent `#38bdf8`, text `#ffffff`
  - `pastel` (Pastel Purple): bg `#2e1065 → #3b0764`, border `#c084fc`, title `#e879f9`, accent `#f472b6`, text `#fdf4ff`
  - `minimal` (Minimalist Zinc): bg `#18181b → #27272a`, border `#a1a1aa`, title `#e4e4e7`, text `#ffffff`
  - `dark_neon` (Matrix Neon): bg `#050505 → #121212`, border `#22c55e`, title `#4ade80`, accent `#10b981`, text `#f0fdf4`
- **Embed Colors** (`src/akari/services/discoveryNotifyService.js`):
  - Warm Bear Café `#c88a4b` (`0xc88a4b`) · Approved `#22c55e` (`0x22c55e`) · Join `#3b82f6` (`0x3b82f6`) · Review `#f59e0b` (`0xf59e0b`)

---

## 6. จุดที่ยังไม่ตรงกันในโค้ดปัจจุบัน (Audit สำหรับปรับให้ตรงกันในอนาคต)

จากการสำรวจทุกไฟล์ใน `src/akari/` พบจุดที่ดีไซน์เริ่มคลาดเคลื่อนและควรทยอยปรับให้ใช้ `kumaDesignSystem.js` ร่วมกัน:

1. **อิโมจิแจ้งเตือน/ปิดท้ายปะปน 3 แบบ**:
   - บางไฟล์ใช้ `<:lowwarning:1548772721679278180>`, บางจุดใช้ `<:warning_1:1562067612135981217>`, และบางจุดใน `itemCommands.js` / `itemStorePayloads.js` / `voiceCommands.js` ใช้ Unicode ดิบ (`❌`, `⚠️`, `🎉`, `📦`) ในหัวข้อ `##` แทน `<:68440x:...>`, `<:lowwarning:...>`, `<:50121checkmark:...>`
2. **Strawberry Fallback ID เก่าค้างอยู่ 1 จุด**:
   - [itemStorePayloads.js](file:///d:/bearcafe-bot/src/akari/store/itemStorePayloads.js#L50-L54) มี fallback id `1520439075100688614` ขณะที่ทั้งโปรเจกต์ใช้ `1548976664090779650`
3. **Typography หัวข้อและตัวสะกดไม่สม่ำเสมอ**:
   - `memberWelcomeService.js` line 486 ลืม `𓂃` และไม่ใช้ Math Sans-Serif (`__\` ตัวแปรสำหรับปรับแต่งข้อความ \`__`)
   - `itemStorePayloads.js` line 624 สลับเอาไทยขึ้นก่อนอังกฤษ (`บันทึกการแลกของรางวัล ₊ 𝖪𝗎𝗆𝖺 𝖲𝗍𝗈𝗋𝖾`) และ line 177 มีคำสะกด `"ยินดีต้อนร้อน"`, `"เลิอกซื้อ"`
   - `healingCommands.js` line 173 มีคำสะกด `𝖬𝖾𝗌𝗌𝖺𝖿𝖾 𝟦 𝗎` (แทน `𝖬𝖾𝗌𝗌𝖺𝗀𝖾 𝟦 𝗎`) และปิดท้าย `-#` ด้วย `<:cuteplant:...>` แต่ไม่ตรงรูปแบบ `> ...` มาตรฐานใน Errorบางจุด
4. **คำสรรพนามลงท้ายสลับกันระหว่างไฟล์**:
   - ระบบเก่าบางไฟล์ลงท้าย `"ครับ"` (`storePayloads`, `itemStorePayloads`, `voiceCommands`, `welcomeService`) ขณะที่ระบบใหม่ลงท้าย `"ค่ะ"` / `"นะคะ"` (`pointsCommands` `/จัดการแต้ม`, `minigamesCommands`, `broadcast-payload.json`) — ควรเลือกโทนเดียวทั้งบอทคุมะ
5. **Hardcoded Custom Emojis & Links กระจายหลายไฟล์**:
   - `BEE_HEADER_EMOJI`, `DEFAULT_CURRENCY_EMOJI`, `CUTE_PLANT_EMOJI`, URL เชิญบอท/ดิสคอร์ดถูกประกาศซ้ำแยกไฟล์ — ในอนาคตควร `require("../config/kumaDesignSystem")` จุดเดียวทั้งหมดครับ
