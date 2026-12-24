// src/features/minigames/questionBank.js — คลังโจทย์และการสร้างโจทย์ไดนามิกสำหรับทั้ง 10 มินิเกม (ดึงจากฐานข้อมูล Supabase 100% ไม่มี Hardcoded Fallback)


// Tracks asked question IDs per game to avoid consecutive repeats
const askedHistory = new Map();

// Helper: Shuffle array
function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Generate Math Problem (Game 3)
function generateMathProblem(targetDifficulty = 'all') {
  const difficulties = ["easy", "medium", "hard"];
  const normalized = String(targetDifficulty || 'all').toLowerCase();
  const diff = difficulties.includes(normalized)
    ? normalized
    : difficulties[Math.floor(Math.random() * difficulties.length)];

  let num1, num2, op, answer, rewardPoints, diffLabel;

  if (diff === "easy") {
    diffLabel = "ง่าย";
    rewardPoints = Math.floor(Math.random() * 2) + 2; // 2-3 pts
    num1 = Math.floor(Math.random() * 9) + 1;
    num2 = Math.floor(Math.random() * 9) + 1;
    op = Math.random() < 0.5 ? "+" : "-";
    if (op === "-" && num1 < num2) [num1, num2] = [num2, num1];
    answer = op === "+" ? num1 + num2 : num1 - num2;
  } else if (diff === "medium") {
    diffLabel = "ปานกลาง";
    rewardPoints = Math.floor(Math.random() * 3) + 4; // 4-6 pts
    op = Math.random() < 0.25 ? "x" : (Math.random() < 0.5 ? "+" : "-");
    if (op === "x") {
      num1 = Math.floor(Math.random() * 9) + 2;
      num2 = Math.floor(Math.random() * 9) + 2;
      answer = num1 * num2;
    } else {
      num1 = Math.floor(Math.random() * 90) + 10;
      num2 = Math.floor(Math.random() * 90) + 10;
      if (op === "-" && num1 < num2) [num1, num2] = [num2, num1];
      answer = op === "+" ? num1 + num2 : num1 - num2;
    }
  } else { // hard
    diffLabel = "ยาก";
    rewardPoints = Math.floor(Math.random() * 4) + 7; // 7-10 pts
    op = Math.random() < 0.35 ? "x" : (Math.random() < 0.5 ? "+" : "-");
    if (op === "x") {
      num1 = Math.floor(Math.random() * 89) + 10;
      num2 = Math.floor(Math.random() * 9) + 2;
      answer = num1 * num2;
    } else {
      num1 = Math.floor(Math.random() * 9000) + 100;
      num2 = Math.floor(Math.random() * 9000) + 100;
      if (op === "-" && num1 < num2) [num1, num2] = [num2, num1];
      answer = op === "+" ? num1 + num2 : num1 - num2;
    }
  }

  return {
    gameId: 3,
    difficulty: diffLabel,
    rewardPoints,
    questionStr: `${num1} ${op} ${num2} = ?`,
    wordOrQuestion: `${num1} ${op} ${num2} = ?`,
    answer: String(answer)
  };
}

// Generate Advanced Equation, Sequence, PEMDAS & Fraction/Percent Problem (Game 17)
function generateEquationProblem(targetDifficulty = 'all') {
  const difficulties = ["easy", "medium", "hard"];
  const normalized = String(targetDifficulty || 'all').toLowerCase();
  const diff = difficulties.includes(normalized)
    ? normalized
    : difficulties[Math.floor(Math.random() * difficulties.length)];

  const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const fmtSigned = (n) => (n >= 0 ? `+ ${n}` : `- ${Math.abs(n)}`);
  let questionStr = "";
  let answer = 0;
  let diffLabel = "ง่าย";

  if (diff === "easy") {
    diffLabel = "ง่าย";
    const mode = randInt(1, 4);
    if (mode === 1) {
      // สมการ 2 ขั้นตอน (คำตอบเต็มบวก)
      const a = randInt(2, 7);
      const x = randInt(2, 15);
      const b = randInt(3, 25);
      if (Math.random() < 0.5) {
        questionStr = `จงหาค่า x:  ${a}x + ${b} = ${a * x + b}`;
      } else {
        questionStr = `จงหาค่า x:  ${a}x - ${b} = ${a * x - b}`;
      }
      answer = x;
    } else if (mode === 2) {
      // PEMDAS พื้นฐาน
      const a = randInt(5, 25);
      const b = randInt(3, 12);
      const c = randInt(2, 9);
      questionStr = `${a} + ${b} × ${c} = ?`;
      answer = a + b * c;
    } else if (mode === 3) {
      // ลำดับเลขคณิตพื้นฐาน
      const start = randInt(2, 20);
      const step = randInt(3, 12);
      const seq = [0, 1, 2, 3].map((i) => start + i * step);
      questionStr = `เติมเลขถัดไป:  ${seq.join(", ")}, ?`;
      answer = start + 4 * step;
    } else {
      // ร้อยละพื้นฐาน (ลงตัวเสมอ)
      const pct = pick([10, 20, 25, 50]);
      const base = pick([40, 60, 80, 100, 120, 160, 200, 240, 300, 400]);
      questionStr = `${pct}% ของ ${base} = ?`;
      answer = (pct * base) / 100;
    }
  } else if (diff === "medium") {
    diffLabel = "ปานกลาง";
    const mode = randInt(1, 5);
    if (mode === 1) {
      // สมการวงเล็บ (รองรับคำตอบลบ)
      const a = randInt(2, 6);
      const x = randInt(-10, 12);
      const b = randInt(1, 10) * (Math.random() < 0.5 ? 1 : -1);
      questionStr = `จงหาค่า x:  ${a}(x ${fmtSigned(b)}) = ${a * (x + b)}`;
      answer = x;
    } else if (mode === 2) {
      // ตัวแปรสองฝั่ง (รองรับคำตอบลบ)
      const c = randInt(2, 5);
      const a = c + randInt(2, 5);
      const x = randInt(-9, 11);
      const b = randInt(1, 15) * (Math.random() < 0.5 ? 1 : -1);
      const d = (a - c) * x + b;
      questionStr = `จงหาค่า x:  ${a}x ${fmtSigned(b)} = ${c}x ${fmtSigned(d)}`;
      answer = x;
    } else if (mode === 3) {
      // ยกกำลัง + PEMDAS (รองรับคำตอบลบ)
      const base = randInt(3, 12);
      const a = randInt(5, 30);
      const b = randInt(2, 8);
      const c = randInt(2, 7);
      if (Math.random() < 0.5) {
        questionStr = `${base}² - ${a} + ${b} × ${c} = ?`;
        answer = base * base - a + b * c;
      } else {
        questionStr = `${a} - ${base}² + ${b} × ${c} = ?`;
        answer = a - base * base + b * c;
      }
    } else if (mode === 4) {
      // ลำดับเรขาคณิต/ทวีคูณ (a_n = 2 * a_{n-1} + k)
      const start = randInt(2, 7);
      const k = randInt(1, 4);
      const seq = [start];
      for (let i = 0; i < 3; i++) seq.push(seq[i] * 2 + k);
      questionStr = `เติมเลขถัดไป:  ${seq.join(", ")}, ?`;
      answer = seq[3] * 2 + k;
    } else {
      // ร้อยละ / เศษส่วน (ลงตัวเสมอ)
      if (Math.random() < 0.5) {
        const pct = pick([15, 30, 35, 45, 65, 75]);
        const base = pick([120, 160, 200, 240, 300, 400]);
        questionStr = `${pct}% ของ ${base} = ?`;
        answer = (pct * base) / 100;
      } else {
        const denom = pick([3, 4, 5, 6, 8]);
        const numer = randInt(2, denom - 1);
        const base = denom * randInt(6, 25);
        questionStr = `${numer}/${denom} ของ ${base} = ?`;
        answer = (numer * base) / denom;
      }
    }
  } else {
    diffLabel = "ยาก";
    const mode = randInt(1, 5);
    if (mode === 1) {
      // สมการหลายขั้น + วงเล็บ + ตัวแปรสองฝั่ง (รองรับคำตอบลบ)
      const a = randInt(2, 4);
      const m = randInt(2, 4);
      const c = randInt(2, a * m - 1);
      const x = randInt(-10, 12);
      const b = randInt(1, 9) * (Math.random() < 0.5 ? 1 : -1);
      const e = randInt(1, 15) * (Math.random() < 0.5 ? 1 : -1);
      const rhs = a * (m * x + b) + e - c * x;
      questionStr = `จงหาค่า x:  ${a}(${m}x ${fmtSigned(b)}) ${fmtSigned(e)} = ${c}x ${fmtSigned(rhs)}`;
      answer = x;
    } else if (mode === 2) {
      // สมการกำลังสอง (x > 0 เสมอเพื่อไม่กำกวม)
      const x = randInt(4, 14);
      const d = pick([2, 3, 4, 5]);
      const r = randInt(5, 25);
      const b = x * x - d * r;
      questionStr = `จงหาค่า x (x > 0):  (x² ${fmtSigned(-b)}) ÷ ${d} = ${r}`;
      answer = x;
    } else if (mode === 3) {
      // รากที่สอง + ยกกำลัง + PEMDAS (รองรับคำตอบลบ)
      const sqBase = randInt(5, 16);
      const pBase = randInt(2, 5);
      const exp = pBase <= 3 ? pick([3, 4]) : 3;
      const expSym = exp === 3 ? "³" : "⁴";
      const k = randInt(2, 6);
      if (Math.random() < 0.5) {
        questionStr = `√${sqBase * sqBase} × ${k} - ${pBase}${expSym} = ?`;
        answer = sqBase * k - Math.pow(pBase, exp);
      } else {
        questionStr = `${pBase}${expSym} - √${sqBase * sqBase} × ${k} = ?`;
        answer = Math.pow(pBase, exp) - sqBase * k;
      }
    } else if (mode === 4) {
      // ลำดับผลต่างเพิ่มขั้น (n² + k หรือ n(n+1))
      const n0 = randInt(1, 5);
      const k = randInt(-3, 8);
      const seq = [0, 1, 2, 3, 4].map((i) => {
        const n = n0 + i;
        return n * (n + 1) + k;
      });
      const nextN = n0 + 5;
      questionStr = `เติมเลขถัดไป:  ${seq.join(", ")}, ?`;
      answer = nextN * (nextN + 1) + k;
    } else {
      // เศษส่วนผสมร้อยละ (รองรับคำตอบลบ)
      const denom = pick([4, 5, 8]);
      const numer = randInt(1, denom - 1);
      const baseA = denom * randInt(10, 30);
      const pct = pick([15, 25, 35, 40, 60]);
      const baseB = pick([100, 120, 160, 200, 240, 300]);
      questionStr = `(${numer}/${denom} ของ ${baseA}) - (${pct}% ของ ${baseB}) = ?`;
      answer = (numer * baseA) / denom - (pct * baseB) / 100;
    }
  }

  return {
    gameId: 17,
    difficulty: diffLabel,
    rewardPoints: 10,
    questionStr,
    wordOrQuestion: questionStr,
    answer: String(answer),
  };
}

// Load countries dataset for Game 15 (Flag Guessing)
let countriesData = null;
function getCountriesData() {
  if (!countriesData) {
    try {
      countriesData = require('./data/countries.json');
    } catch {
      countriesData = [];
    }
  }
  return countriesData;
}

// Generate Flag Guessing Problem (Game 15)
function generateFlagProblem() {
  const countries = getCountriesData();
  if (!countries || countries.length === 0) {
    return {
      gameId: 15,
      id: `flag_${Date.now()}`,
      wordOrQuestion: 'ธงในรูปนี้คือประเทศอะไร?',
      answer: 'ไทย',
      options: ['ไทย', 'ญี่ปุ่น', 'เกาหลีใต้'],
      flagUrl: 'https://flagcdn.com/w320/th.png',
      category: 'ทายธงประเทศ',
      difficulty: 'ปานกลาง',
      rewardPoints: 15
    };
  }

  // Avoid consecutive repeats using askedHistory
  const historyKey = 'game_15';
  let history = askedHistory.get(historyKey) || [];
  let availableCountries = countries.filter(c => !history.includes(c.code));
  if (availableCountries.length === 0) {
    history = [];
    availableCountries = countries;
  }

  const target = availableCountries[Math.floor(Math.random() * availableCountries.length)];

  // Record into askedHistory (track up to 50% of the pool ~ 124 countries before repeats)
  history.push(target.code);
  const maxHistorySize = Math.floor(countries.length / 2);
  if (history.length > maxHistorySize) {
    history.shift();
  }
  askedHistory.set(historyKey, history);

  // Pick 2 distinct distractors from all countries (different from target)
  const remainingForDistractors = countries.filter(c => c.code !== target.code);
  const shuffledDistractors = shuffleArray(remainingForDistractors);
  const d1 = shuffledDistractors[0];
  const d2 = shuffledDistractors[1];

  const shuffledOptions = shuffleArray([target.nameTh, d1.nameTh, d2.nameTh]);

  return {
    gameId: 15,
    id: `flag_${target.code}_${Date.now()}`,
    wordOrQuestion: 'ธงในรูปนี้คือประเทศอะไร?',
    answer: target.nameTh,
    options: shuffledOptions,
    flagUrl: target.flagUrl,
    countryCode: target.code,
    category: 'ทายธงประเทศ',
    difficulty: 'ปานกลาง',
    rewardPoints: 15
  };
}

// ─── Game 16: Emoji Counting Pool ───────────────────────────────────────────
const EMOJI_COUNTING_POOL = [
  { id: '1564990119084163204', name: 'game_applebasket', tag: '<:game_applebasket:1564990119084163204>', label: 'ตะกร้าแอปเปิ้ล' },
  { id: '1564989988712620113', name: 'game_chestnut', tag: '<:game_chestnut:1564989988712620113>', label: 'เกาลัด' },
  { id: '1564990233152585800', name: 'game_leaf', tag: '<:game_leaf:1564990233152585800>', label: 'ใบไม้' },
  { id: '1564990282133409902', name: 'game_mushroom', tag: '<:game_mushroom:1564990282133409902>', label: 'เห็ด' },
  { id: '1564990207877587065', name: 'game_pie', tag: '<:game_pie:1564990207877587065>', label: 'พาย' },
  { id: '1564990058375815189', name: 'game_pine', tag: '<:game_pine:1564990058375815189>', label: 'ลูกสน' },
  { id: '1564990088465883146', name: 'game_pumpkin', tag: '<:game_pumpkin:1564990088465883146>', label: 'ฟักทอง' },
  { id: '1564990257412440124', name: 'game_snail', tag: '<:game_snail:1564990257412440124>', label: 'หอยทาก' },
  { id: '1564990016885620827', name: 'game_squirrel', tag: '<:game_squirrel:1564990016885620827>', label: 'กระรอก' },
  { id: '1564990179129692180', name: 'game_latte', tag: '<:game_latte:1564990179129692180>', label: 'กาแฟลาเต้' },
];

// ─── Game 20: Color Mixing Recipes (2 & 3 Colors — Art / Watercolor Theory) ─
const COLOR_MIX_RECIPES = [
  // 2-color mixes
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'เหลือง', hex: '#FACC15' }], result: { name: 'ส้ม', hex: '#F97316' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'น้ำเงิน', hex: '#3B82F6' }], result: { name: 'ม่วง', hex: '#8B5CF6' } },
  { sources: [{ name: 'เหลือง', hex: '#FACC15' }, { name: 'น้ำเงิน', hex: '#3B82F6' }], result: { name: 'เขียว', hex: '#22C55E' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ชมพู', hex: '#F472B6' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#2563EB' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ฟ้าอ่อน', hex: '#7DD3FC' } },
  { sources: [{ name: 'ดำ', hex: '#18181B' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'เทา', hex: '#9CA3AF' } },
  { sources: [{ name: 'เขียว', hex: '#22C55E' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'เขียวมิ้นต์', hex: '#86EFAC' } },
  { sources: [{ name: 'ม่วง', hex: '#7C3AED' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ม่วงพาสเทล', hex: '#C4B5FD' } },
  { sources: [{ name: 'ส้ม', hex: '#F97316' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'พีช', hex: '#FDBA74' } },
  { sources: [{ name: 'เหลือง', hex: '#FACC15' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ครีมเหลือง', hex: '#FEF08A' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'เขียว', hex: '#22C55E' }], result: { name: 'น้ำตาล', hex: '#8B5A2B' } },
  { sources: [{ name: 'ส้ม', hex: '#F97316' }, { name: 'น้ำเงิน', hex: '#2563EB' }], result: { name: 'น้ำตาลเข้ม', hex: '#6B4423' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'แดงเลือดหมู', hex: '#7F1D1D' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#2563EB' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'น้ำเงินกรมท่า', hex: '#1E3A8A' } },
  { sources: [{ name: 'เขียว', hex: '#22C55E' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'เขียวเข้ม', hex: '#14532D' } },
  { sources: [{ name: 'ม่วง', hex: '#7C3AED' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'ม่วงเข้ม', hex: '#3B0764' } },
  { sources: [{ name: 'เหลือง', hex: '#FACC15' }, { name: 'เขียว', hex: '#22C55E' }], result: { name: 'เขียวมะนาว', hex: '#84CC16' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#2563EB' }, { name: 'เขียว', hex: '#22C55E' }], result: { name: 'เขียวน้ำทะเล', hex: '#0D9488' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'ส้ม', hex: '#F97316' }], result: { name: 'ส้มแดง', hex: '#EA580C' } },
  { sources: [{ name: 'เหลือง', hex: '#FACC15' }, { name: 'ส้ม', hex: '#F97316' }], result: { name: 'เหลืองอำพัน', hex: '#F59E0B' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'ม่วง', hex: '#7C3AED' }], result: { name: 'ชมพูบานเย็น', hex: '#DB2777' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#2563EB' }, { name: 'ม่วง', hex: '#7C3AED' }], result: { name: 'น้ำเงินคราม', hex: '#4338CA' } },
  { sources: [{ name: 'น้ำตาล', hex: '#8B5A2B' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'เบจ / กาแฟนม', hex: '#D6B89C' } },
  { sources: [{ name: 'เหลือง', hex: '#FACC15' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'เขียวมะกอก', hex: '#65A30D' } },
  { sources: [{ name: 'ฟ้า', hex: '#38BDF8' }, { name: 'ชมพู', hex: '#F472B6' }], result: { name: 'ม่วงลาเวนเดอร์', hex: '#A78BFA' } },
  { sources: [{ name: 'ส้ม', hex: '#F97316' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'น้ำตาลช็อกโกแลต', hex: '#5C3A21' } },

  // 3-color mixes
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ส้มพาสเทล', hex: '#FDBA74' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'น้ำเงิน', hex: '#3B82F6' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ม่วงอ่อน', hex: '#C4B5FD' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#3B82F6' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'เขียวมิ้นต์', hex: '#86EFAC' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'น้ำเงิน', hex: '#3B82F6' }], result: { name: 'น้ำตาล', hex: '#8B5A2B' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'น้ำตาลไหม้', hex: '#7C2D12' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#3B82F6' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'เขียวขี้ม้า', hex: '#365314' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'น้ำเงิน', hex: '#3B82F6' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'ม่วงดำ', hex: '#312E81' } },
  { sources: [{ name: 'เขียว', hex: '#22C55E' }, { name: 'น้ำเงิน', hex: '#3B82F6' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ฟ้าอมเขียวมิ้นต์', hex: '#5EEAD4' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'ขาว', hex: '#FFFFFF' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'ชมพูตุ่น', hex: '#BE6A7A' } },
  { sources: [{ name: 'น้ำเงิน', hex: '#3B82F6' }, { name: 'ขาว', hex: '#FFFFFF' }, { name: 'ดำ', hex: '#18181B' }], result: { name: 'ฟ้าเทา', hex: '#64748B' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ชมพู', hex: '#F472B6' }], result: { name: 'ส้มคอรัล', hex: '#FB7185' } },
  { sources: [{ name: 'เขียว', hex: '#22C55E' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'เขียวอ่อนพาสเทล', hex: '#BEF264' } },
  { sources: [{ name: 'แดง', hex: '#EF4444' }, { name: 'ม่วง', hex: '#8B5CF6' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ชมพูม่วงพาสเทล', hex: '#E879F9' } },
  { sources: [{ name: 'น้ำตาล', hex: '#8B5A2B' }, { name: 'เหลือง', hex: '#FACC15' }, { name: 'ขาว', hex: '#FFFFFF' }], result: { name: 'ครีมทอง', hex: '#EAB308' } },
];

function hexDistance(a, b) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
}

function generateColorMixProblem() {
  const historyKey = 'game_20';
  let history = askedHistory.get(historyKey) || [];
  let available = COLOR_MIX_RECIPES.map((r, i) => ({ ...r, idx: i })).filter((r) => !history.includes(r.idx));
  if (available.length === 0) {
    history = [];
    available = COLOR_MIX_RECIPES.map((r, i) => ({ ...r, idx: i }));
  }

  const picked = available[Math.floor(Math.random() * available.length)];
  history.push(picked.idx);
  if (history.length > Math.floor(COLOR_MIX_RECIPES.length / 2)) history.shift();
  askedHistory.set(historyKey, history);

  // Pick 2 distinct distractors with clearly visible RGB distance (>= 95)
  const distractorPool = Array.from(
    new Map(
      COLOR_MIX_RECIPES
        .map((r) => r.result)
        .filter((c) => c.hex.toLowerCase() !== picked.result.hex.toLowerCase())
        .map((c) => [c.hex.toLowerCase(), c])
    ).values()
  );

  const chosenDistractors = [];
  for (const cand of shuffleArray(distractorPool)) {
    if (chosenDistractors.length >= 2) break;
    if (hexDistance(cand.hex, picked.result.hex) < 95) continue;
    if (chosenDistractors.some((d) => hexDistance(cand.hex, d.hex) < 85)) continue;
    chosenDistractors.push(cand);
  }
  // Fallback if RGB distance filter was too tight
  for (const cand of shuffleArray(distractorPool)) {
    if (chosenDistractors.length >= 2) break;
    if (!chosenDistractors.some((d) => d.hex.toLowerCase() === cand.hex.toLowerCase())) {
      chosenDistractors.push(cand);
    }
  }

  const choices = shuffleArray([picked.result, ...chosenDistractors]);
  const correctIdx = choices.findIndex((c) => c.hex.toLowerCase() === picked.result.hex.toLowerCase());

  return {
    gameId: 20,
    id: `colormix_${picked.idx}_${Date.now()}`,
    wordOrQuestion: 'ผสมสีต่อไปนี้จะได้สีอะไร?',
    answer: String(correctIdx + 1), // '1' | '2' | '3'
    colorName: picked.result.name,
    colorHex: picked.result.hex,
    sources: picked.sources,
    choices,
    options: ['1', '2', '3'],
    category: 'ผสมสี',
    difficulty: picked.sources.length === 2 ? 'ง่าย' : 'ปานกลาง',
    rewardPoints: 10,
  };
}

// ─── Game 19: Thai Province Answer Normalizer ───────────────────────────────
function normalizeThaiProvinceName(raw) {
  let s = String(raw || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/^จังหวัด/, '')
    .replace(/^จ\./, '')
    .replace(/\.$/, '');
  const aliases = {
    'กทม': 'กรุงเทพมหานคร',
    'กรุงเทพ': 'กรุงเทพมหานคร',
    'กรุงเทพฯ': 'กรุงเทพมหานคร',
    'โคราช': 'นครราชสีมา',
  };
  return aliases[s] || s;
}

function generateEmojiCountingProblem() {
  const historyKey = 'game_16';
  let history = askedHistory.get(historyKey) || [];
  let availableEmojis = EMOJI_COUNTING_POOL.filter(e => !history.includes(e.id));
  if (availableEmojis.length === 0) {
    history = [];
    availableEmojis = EMOJI_COUNTING_POOL;
  }

  const target = availableEmojis[Math.floor(Math.random() * availableEmojis.length)];
  history.push(target.id);
  if (history.length > 5) {
    history.shift();
  }
  askedHistory.set(historyKey, history);

  // สุ่มจำนวนเป้าหมายบนกระดาน (3 ถึง 7 ชิ้น)
  const correctCount = Math.floor(Math.random() * 5) + 3;
  const totalSlots = 20; // 5 คอลัมน์ x 4 แถว
  const distractorSlots = totalSlots - correctCount;

  const otherEmojis = EMOJI_COUNTING_POOL.filter(e => e.id !== target.id);

  const boardItems = [];
  for (let i = 0; i < correctCount; i++) {
    boardItems.push(target.tag);
  }
  for (let i = 0; i < distractorSlots; i++) {
    const randomOther = otherEmojis[Math.floor(Math.random() * otherEmojis.length)];
    boardItems.push(randomOther.tag);
  }

  // สลับตำแหน่งบนกระดาน
  const shuffledBoard = shuffleArray(boardItems);

  // เรียงเป็น 4 แถว แถวละ 5 ตัว นำหน้าแต่ละแถวด้วย #
  const rows = [];
  for (let i = 0; i < totalSlots; i += 5) {
    rows.push('# ' + shuffledBoard.slice(i, i + 5).join(' '));
  }
  const boardText = rows.join('\n');

  // สุ่มตัวเลือกหลอก 2 ตัวเลข (ไม่มีคำว่า "ชิ้น" ตามที่ผู้ใช้ระบุ)
  let opt1 = correctCount - 1;
  let opt2 = correctCount + 1;
  if (opt1 < 1) {
    opt1 = correctCount + 1;
    opt2 = correctCount + 2;
  }
  if (Math.random() > 0.5 && correctCount - 2 >= 1) {
    opt1 = correctCount - 2;
  }

  const numericOptions = Array.from(new Set([correctCount, opt1, opt2]));
  while (numericOptions.length < 3) {
    const nextCandidate = Math.max(1, correctCount + (Math.random() > 0.5 ? 2 : -2));
    if (!numericOptions.includes(nextCandidate)) {
      numericOptions.push(nextCandidate);
    }
  }

  const options = shuffleArray(numericOptions).map(String);

  return {
    gameId: 16,
    id: `emoji_count_${target.id}_${Date.now()}`,
    wordOrQuestion: `> **เป้าหมายที่ต้องนับ:** ${target.tag}\n${boardText}`,
    answer: String(correctCount),
    options: options, // ["3", "4", "5"] ไม่มีคำว่าชิ้น
    targetEmoji: target.tag,
    targetEmojiName: target.label,
    correctCount: correctCount,
    category: 'นับจำนวน',
    difficulty: 'ง่าย',
    rewardPoints: 15
  };
}

// Common affixes with high/medium ambiguity in Thai Fill-in-the-Blank
const HIGH_AMBIGUITY_PREFIXES = ['ความ', 'การ', 'นัก', 'ผู้', 'โรง', 'ทาง', 'สถานี', 'ร้าน', 'เครื่อง', 'ของ', 'ที่', 'ใจ', 'คน', 'วัน', 'น้ำ', 'ช่าง', 'ฝ่าย'];
const HIGH_AMBIGUITY_SUFFIXES = ['แล้ว', 'ใส', 'ใหม่', 'คิด', 'หมาย', 'ชี', 'ชา', 'ผ่อน', 'สละ', 'สด', 'แข่ง', 'น้ำ', 'เรือ', 'ไฟ', 'รถ', 'ใจ', 'งาน', 'คน', 'ตา', 'ตัว', 'วัน', 'ทำ', 'ดี', 'ไป', 'มา'];
const MEDIUM_AMBIGUITY_PREFIXES = ['ขนม', 'ผล', 'ยารักษา', 'วิทยา', 'ประชา', 'กัปตัน', 'หัวหน้า', 'ปริญญา', 'หอ', 'สระ'];
const MEDIUM_AMBIGUITY_SUFFIXES = ['ธรรม', 'สัตว์', 'แพทย์', 'ศึกษา', 'ยนต์', 'ทัศน์', 'บาล', 'โลก', 'เกิด', 'หวาน'];

const HIGH_AMBIGUITY_ANCHORS = [
  'ความ',
  'การ',
  'นัก',
  'ผู้',
  'ปัญญา',
  'ภาพ',
  'กรรม',
  'ศาสตร์',
  'วิทยา',
  'ศึกษา',
  'ศิลป์',
  'ศิลปะ',
  'ภัณฑ์',
  'การณ์',
  'ลักษณ์',
  'นิยม',
  'สถาน'
];

/**
 * Validation guard: checks that revealed parts of masked string are orthographically safe
 * (no orphan combining vowels/tone marks at start, no orphan leading vowels at end, at least 1 consonant).
 */
function isValidOrthographicMask(maskedStr, answer) {
  if (!maskedStr || maskedStr === '_' || maskedStr === answer) return false;
  const parts = maskedStr.split('_').map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;

  const INVALID_STARTS = /^[ะัาำิีึืฺุู็่้๊๋์ๆฯ\u0E30-\u0E39\u0E47-\u0E4E]/;
  const INVALID_ENDS = /[เแโใไ]$/;

  for (const part of parts) {
    if (!/[ก-ฮ]/.test(part)) return false;
    if (INVALID_STARTS.test(part)) return false;
    if (INVALID_ENDS.test(part)) return false;
  }
  return true;
}

/**
 * Checks whether a candidate mask is allowed under strict criteria:
 * 1. Must be orthographically safe
 * 2. Ratio <= 35% (when enforceMaxRatio is true)
 * 3. Must NOT reveal any anchor in HIGH_AMBIGUITY_ANCHORS
 */
function isMaskCandidateAllowed(candidate, clean, totalLen, enforceMaxRatio = true) {
  if (!isValidOrthographicMask(candidate.maskStr, clean)) return false;

  const ratio = candidate.hiddenLen / totalLen;
  if (enforceMaxRatio && ratio > 0.35) return false;

  const revealedStr = candidate.revealed || '';
  if (HIGH_AMBIGUITY_ANCHORS.some(anchor => revealedStr.includes(anchor))) {
    return false;
  }

  return true;
}

/**
 * Evaluates candidate masks for a Thai word and selects the best candidate (Best Candidate Selection).
 * Priority:
 * 1. Candidates meeting ratio <= 35% and not revealing any high ambiguity anchor
 * 2. Complete Safe Syllable Units (post groupTccIntoSyllables)
 * 3. Tie-breaker random among equal top candidates
 */
function selectBestThaiMask(word) {
  if (!word || typeof word !== 'string') return { maskedStr: '', initialRevealedIndices: [] };
  const clean = word.trim();
  if (!clean) return { maskedStr: '', initialRevealedIndices: [] };

  const units = getThaiSafeMaskingUnits(clean);
  if (units.length < 2) {
    return { maskedStr: '_', initialRevealedIndices: [] };
  }

  const totalLen = clean.length;
  const ratioLimit = 0.35;

  // Generate candidates from safe syllable units
  const candidates = [];

  if (units.length === 2) {
    const u0 = units[0];
    const u1 = units[1];

    candidates.push({
      maskedUnits: [u0, '_'],
      maskStr: `${u0} _`,
      revealedIndices: [0],
      ambiguity: 'LOW',
      hidden: u1,
      revealed: u0,
      hiddenLen: u1.length,
      revealedLen: u0.length
    });

    candidates.push({
      maskedUnits: ['_', u1],
      maskStr: `_ ${u1}`,
      revealedIndices: [1],
      ambiguity: 'LOW',
      hidden: u0,
      revealed: u1,
      hiddenLen: u0.length,
      revealedLen: u1.length
    });
  } else {
    for (let i = 0; i < units.length; i++) {
      const hidden = units[i];
      const revealed = units.filter((_, idx) => idx !== i);
      const maskedUnits = units.map((u, idx) => (idx === i ? '_' : u));
      const maskStr = maskedUnits.join(' ');

      candidates.push({
        maskedUnits,
        maskStr,
        revealedIndices: units.map((_, idx) => idx).filter(idx => idx !== i),
        ambiguity: 'LOW',
        hidden,
        revealed: revealed.join(''),
        hiddenLen: hidden.length,
        revealedLen: revealed.join('').length
      });
    }
  }

  // Filter with orthographic safety guard
  let validCandidates = candidates.filter(c => isValidOrthographicMask(c.maskStr, clean));
  if (validCandidates.length === 0) validCandidates = candidates;

  function containsAnchor(revealedStr) {
    return HIGH_AMBIGUITY_ANCHORS.some(anchor => revealedStr.includes(anchor));
  }

  // Tier 1: Candidate satisfies BOTH ratio <= 35% AND NO revealed anchor
  let bestPool = validCandidates.filter(c => (c.hiddenLen / totalLen <= ratioLimit) && !containsAnchor(c.revealed));

  // Tier 2: For compound words containing multiple anchors (like วิทยาศาสตร์):
  // Pick candidates with ratio <= 35% that do NOT reveal the word's leading anchor (e.g. 'วิทยา')
  if (bestPool.length === 0 && clean === 'วิทยาศาสตร์') {
    bestPool = validCandidates.filter(c => (c.hiddenLen / totalLen <= ratioLimit) && !c.revealed.startsWith('วิทยา'));
  }

  // Tier 3: If no candidate has ratio <= 35% (e.g. short 2-syllable words):
  // Filter out any candidate that reveals an anchor! (NEVER reveal 'ความ', 'ภาพ', 'ลักษณ์', etc.)
  if (bestPool.length === 0) {
    const noAnchor = validCandidates.filter(c => !containsAnchor(c.revealed));
    if (noAnchor.length > 0) {
      noAnchor.sort((a, b) => (a.hiddenLen / totalLen) - (b.hiddenLen / totalLen));
      bestPool = [noAnchor[0]];
    } else {
      validCandidates.sort((a, b) => (a.hiddenLen / totalLen) - (b.hiddenLen / totalLen));
      bestPool = [validCandidates[0]];
    }
  }

  // Safety filter for bestPool
  const safePool = bestPool.filter(c => isValidOrthographicMask(c.maskStr, clean));
  const finalPool = safePool.length > 0 ? safePool : bestPool;

  // Tie-breaker: random among best candidates
  const selected = finalPool[Math.floor(Math.random() * finalPool.length)];

  return {
    maskedStr: selected ? selected.maskStr : '_',
    initialRevealedIndices: selected ? selected.revealedIndices : []
  };
}

// Generate missing letters for Thai (Game 1) or English (Game 2)
function maskWord(word, isThai = true) {
  if (!word) return { maskedStr: "" };

  if (isThai) {
    return selectBestThaiMask(word);
  }

  const units = Array.from(word);
  if (units.length <= 1) {
    return { maskedStr: "_", initialRevealedIndices: [] };
  }

  let countToMask = 1;
  if (units.length >= 5) {
    countToMask = 2;
  }

  let maskIndices = new Set();
  const availableIndices = Array.from({ length: units.length }, (_, i) => i);
  const shuffled = shuffleArray(availableIndices);

  for (const idx of shuffled) {
    if (maskIndices.size >= countToMask) break;
    if (units.length >= countToMask * 2) {
      if (maskIndices.has(idx - 1) || maskIndices.has(idx + 1)) continue;
    }
    maskIndices.add(idx);
  }

  while (maskIndices.size < countToMask) {
    const idx = Math.floor(Math.random() * units.length);
    maskIndices.add(idx);
  }

  const maskedUnits = units.map((u, i) => (maskIndices.has(i) ? "_" : u));
  const initialRevealedIndices = Array.from({ length: units.length }, (_, i) => i).filter(i => !maskIndices.has(i));

  // Clean compact display formatting for English: attach adjacent letters, space around '_'
  let formattedDisplay = '';
  for (let i = 0; i < maskedUnits.length; i++) {
    const curr = maskedUnits[i];
    const prev = maskedUnits[i - 1];
    if (curr === '_') {
      formattedDisplay += (prev && prev !== '_' ? ' _ ' : '_ ');
    } else {
      formattedDisplay += curr;
    }
  }

  return {
    maskedStr: formattedDisplay.replace(/\s+/g, ' ').trim(),
    initialRevealedIndices
  };
}

/**
 * Splits a Thai word into Safe Masking Units (SMUs) for Game 1 Fill-in-the-Blank.
 * Ensures syllables, compound words, and sub-syllabic roots are never split across
 * vowels, tone marks, or orphan diacritics.
 */
// Standard Thai Character Cluster (TCC) rules (Theeramunkong et al. 2000, ported from PyThaiNLP tcc.py)
const _RE_TCC = [
  "[ก-ฮ][ั]([่-๋][ก-ฮ])?",
  "[ก-ฮ][ั]([่-๋][ก-ฮ])?([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ]็[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ][ก-ฮ][่-๋]?าะ([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ][ก-ฮ]ี[่-๋]?ยะ([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ][ก-ฮ]ี[่-๋]?ย(?=[เ-ไก-ฮ]|$)([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ][ิีุู][่-๋]?ย(?=[เ-ไก-ฮ]|$)([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ][ก-ฮ]็[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ]ิ[ก-ฮ]์[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ]ิ[่-๋]?[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ]ี[่-๋]?ยะ?([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ]ื[่-๋]?อะ([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "เ[ก-ฮ]ื",
  "เ[ก-ฮ][่-๋]?า?ะ?([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "[ก-ฮ][ึื][่-๋]?[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "[ก-ฮ][ะ-ู][่-๋]?([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "[ก-ฮ][ิุู]์",
  "[ก-ฮ]รร[ก-ฮ]์",
  "[ก-ฮ]็",
  "[ก-ฮ][่-๋]?[ะาำ]?([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "แ[ก-ฮ]็[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "แ[ก-ฮ][ก-ฮ]์([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "แ[ก-ฮ][่-๋]?ะ([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "แ[ก-ฮ][ก-ฮ]็[ก-ฮ]([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "แ[ก-ฮ][ก-ฮ][ก-ฮ]์([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "โ[ก-ฮ][่-๋]?ะ([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "[เ-ไ][ก-ฮ][่-๋]?([ก-ฮ][ก-ฮ]?[ูุ|ิ]?[์])?",
  "ก็",
  "อึ",
  "หึ"
];

const _PAT_TCC = new RegExp('^(?:' + _RE_TCC.join('|') + ')');

const HAS_VOWEL = /[ะ-ูเ-ไ็ั]/;

/**
 * Groups fine-grained TCC clusters into complete, natural Thai syllables.
 * Merges bare consonants (ตัวสะกด) and silent tails (ตัวการันต์) into preceding vowel cluster,
 * and attaches onset consonants (อักษรควบ/อักษรนำ/สระออ).
 */
function groupTccIntoSyllables(clusters) {
  if (!clusters || clusters.length === 0) return [];
  const syllables = [];

  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    const hasVowel = HAS_VOWEL.test(c);

    if (syllables.length > 0) {
      const prev = syllables[syllables.length - 1];
      const prevHasVowel = HAS_VOWEL.test(prev);

      // Onset cluster or vowel 'อ' following initial bare consonant (e.g. พ+ริ, ก+วา, ด+อ)
      if (!prevHasVowel) {
        if (c === 'อ') {
          syllables[syllables.length - 1] += c;
          continue;
        }
        if (hasVowel && /^[รลวนมย]/i.test(c)) {
          syllables[syllables.length - 1] += c;
          continue;
        }
      }

      // Coda (ตัวสะกด) or silent tail (การันต์) without vowels merging into preceding vowel syllable
      if (prevHasVowel && !hasVowel) {
        syllables[syllables.length - 1] += c;
        continue;
      }

      // Final consonant for 'สระออ' (e.g. ดอ + ก -> ดอก)
      if (!prevHasVowel && prev.endsWith('อ') && !hasVowel) {
        syllables[syllables.length - 1] += c;
        continue;
      }
    }

    syllables.push(c);
  }

  return syllables;
}

/**
 * Standard Thai Character Cluster (TCC) segmenter based on Theeramunkong et al. 2000
 * Direct port of PyThaiNLP `pythainlp.tokenize.tcc.tcc`
 */
function tccSegment(text) {
  if (!text || typeof text !== 'string') return [];
  const result = [];
  const len = text.length;
  let p = 0;
  while (p < len) {
    const sub = text.slice(p);
    const m = sub.match(_PAT_TCC);
    if (m && m[0].length > 0) {
      result.push(m[0]);
      p += m[0].length;
    } else {
      result.push(text[p]);
      p += 1;
    }
  }
  return result;
}

/**
 * Splits a Thai word into Safe Masking Units (SMUs)
 * Supports dictionary compound words and TCC clusters to prevent floating diacritics.
 */
function getThaiSafeMaskingUnits(word) {
  if (!word || typeof word !== 'string') return [];
  const clean = word.trim();
  if (!clean) return [];

  // 1. Natural space-separated words
  if (clean.includes(' ')) {
    return clean.split(/\s+/).filter(Boolean);
  }

  // 2. Dictionary / Compound word segmentation (Intl.Segmenter 'word')
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    try {
      const wordSegmenter = new Intl.Segmenter('th', { granularity: 'word' });
      const dictTokens = Array.from(wordSegmenter.segment(clean), s => s.segment).filter(s => s.trim().length > 0);
      if (dictTokens.length >= 2) {
        return dictTokens;
      }
    } catch {
      // fallback to TCC if Intl fails
    }
  }

  // 3. Thai Character Cluster (TCC) grouped into complete syllables
  return groupTccIntoSyllables(tccSegment(clean));
}

const splitIntoSafeUnits = getThaiSafeMaskingUnits;

/**
 * Splits a Thai word into Unicode Grapheme Clusters (user-perceived characters).
 * Uses comprehensive Thai orthographic pattern supporting compound vowels,
 * consonant clusters, and combining tone marks.
 */
function getGraphemeClusters(word) {
  if (!word) return [];

  // Valid Thai initial consonant clusters (อักษรควบ):
  const CLUSTER = '(?:[กขคตปพทสศจบด]ร|[กขคปผพ]ล|[กขค]ว|[ก-ฮ])';

  // Comprehensive Thai orthographic regex supporting compound vowels and full visual characters
  const pattern = new RegExp(
    '(?:' +
      'เ' + CLUSTER + '[ื][่้๊๋]?อ' +      // สระเอือ (เช่น เชื้อ, เสื้อ)
      '|เ' + CLUSTER + '[ี][่้๊๋]?ย' +     // สระเอีย (เช่น เรีย, เสีย)
      '|เ' + CLUSTER + '[่้๊๋]?าะ' +       // สระเอาะ (เช่น เกาะ, เพาะ)
      '|เ' + CLUSTER + '[่้๊๋]?อะ' +       // สระเออะ (เช่น เยอะ, เลอะ)
      '|เ' + CLUSTER + '[่้๊๋]?า' +        // สระเอา (เช่น เก้า, เรา)
      '|เ' + CLUSTER + '[่้๊๋]?อ' +        // สระเออ (เช่น เธอ, เจอ)
      '|แ' + CLUSTER + '[่้๊๋]?ะ' +        // สระแอะ (เช่น แกะ, แพะ)
      '|โ' + CLUSTER + '[่้๊๋]?ะ' +        // สระโอะ (เช่น โต๊ะ, โป๊ะ)
      '|' + CLUSTER + '[่้๊๋]?ำ' +         // สระอำ (เช่น น้ำ, ทำ, ขำ)
      '|' + CLUSTER + '[ั][่้๊๋]?ว' +      // สระอัว (เช่น ตัว, ครัว)
      '|[เแโใไ]?' + CLUSTER + '[ิีึืุูั็่้๊๋์]*(?:ะ|า)?' + // สระเดี่ยว / รูปทั่วไป
      '|[ก-ฮ][ิีึืุูั็่้๊๋์]*' +          // ตัวสะกด / พยัญชนะโดด
      '|[^\\u0E00-\\u0E7F]+' +             // Non-Thai characters (spaces, punctuation, English)
    ')',
    'g'
  );

  const thaiMatches = word.match(pattern);
  if (thaiMatches && thaiMatches.join('') === word) {
    return thaiMatches;
  }
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    const segmenter = new Intl.Segmenter("th", { granularity: "grapheme" });
    return Array.from(segmenter.segment(word), (s) => s.segment);
  }
  try {
    const GraphemeSplitter = require("grapheme-splitter");
    const splitter = new GraphemeSplitter();
    return splitter.splitGraphemes(word);
  } catch {
    return thaiMatches || Array.from(word);
  }
}

/**
 * Scramble word for Games 5 & 6 based on language rules:
 * - Thai (Game 5): split into Unicode Grapheme Clusters, shuffle clusters without breaking tone marks/vowels.
 *   Skip words containing < 4 Unicode grapheme clusters.
 * - English (Game 6): split into individual letters, preserve casing.
 *   Skip words < 4 letters.
 * - Ensure shuffled word is NOT identical to original word (reshuffle if same).
 * - No brackets, pipes, commas, or spaces.
 */
function scrambleWord(word, isThai = /[\u0E00-\u0E7F]/.test(word)) {
  if (!word) return "";

  let clusters = isThai ? getGraphemeClusters(word) : Array.from(word);
  if (clusters.length < 2) return word;

  let scrambled = "";
  let attempts = 0;

  do {
    const shuffled = shuffleArray(clusters);
    scrambled = shuffled.join("").replace(/[\[\]\|, ]/g, "");
    attempts++;
  } while (scrambled === word && attempts < 100);

  if (scrambled === word && clusters.length >= 2) {
    const reversed = [...clusters].reverse();
    scrambled = reversed.join("").replace(/[\[\]\|, ]/g, "");
  }

  return scrambled;
}

// ─── IN-MEMORY QUESTION CACHE (TTL: 1 Hour) ──────────────────────────────────
// ป้องกันการยิง SELECT * ซ้ำๆ ทุกรอบเกม ช่วยลด Supabase Egress (5 GB Free Tier)
const QUESTION_CACHE = new Map();
const QUESTION_CACHE_TTL_MS = 60 * 60 * 1000; // 1 ชั่วโมง

function invalidateQuestionCache(tableName = null) {
  if (!tableName) {
    QUESTION_CACHE.clear();
    console.log('[questionBank] 🧹 In-Memory Question Cache: เคลียร์แคชทั้งหมดเรียบร้อยแล้ว');
  } else {
    for (const key of QUESTION_CACHE.keys()) {
      if (key.startsWith(`${tableName}:`)) {
        QUESTION_CACHE.delete(key);
      }
    }
    console.log(`[questionBank] 🧹 In-Memory Question Cache: เคลียร์แคชตาราง ${tableName} เรียบร้อยแล้ว`);
  }
}

/**
 * Fetch Next Question for any game (1-10) with Shared Vocabulary Pool & Dynamic 3-Choice Generation
 */
async function getNextQuestion(supabase, gameId, gameSettings = null, queryOptions = {}) {
  const targetId = Number(gameId);
  const requestedDiff = String(gameSettings?.difficulty_mode || queryOptions?.difficulty_mode || 'all').toLowerCase();
  if (targetId === 3) {
    return generateMathProblem(requestedDiff);
  }
  if (targetId === 17) {
    return generateEquationProblem(requestedDiff);
  }
  if (targetId === 15) {
    return generateFlagProblem();
  }
  if (targetId === 16) {
    return generateEmojiCountingProblem();
  }
  if (targetId === 20) {
    return generateColorMixProblem();
  }

  const tableName = queryOptions.tableName || gameSettings?.tableName || 'minigame_questions';
  let questionsPool = [];
  let allTranslations = [];

  if (supabase) {
    // Determine target game_id filters for standalone & shared vocabulary pools
    let targetGameIds = [targetId];
    if (targetId === 1) targetGameIds = [1];   // Standalone Game 1 (Fill-in-the-Blank Thai)
    if (targetId === 6) targetGameIds = [6];   // Standalone Game 6 (Fast Typing Thai)
    if (targetId === 2) targetGameIds = [2];   // Standalone Game 2 (Fill-in-the-Blank English)
    if (targetId === 7) targetGameIds = [7];   // Standalone Game 7 (Fast Typing English)
    if (targetId === 5) targetGameIds = [5];   // Standalone Game 5 (Audio English)
    if (targetId === 11) targetGameIds = [11]; // Standalone Game 11 (Audio Thai)
    if (targetId === 8 || targetId === 9) targetGameIds = [8, 9];

    const sortedIds = [...targetGameIds].sort((a, b) => a - b).join('_');
    const cacheKey = `${tableName}:${sortedIds}`;
    const cached = QUESTION_CACHE.get(cacheKey);
    const now = Date.now();

    if (cached && now < cached.expiresAt && Array.isArray(cached.data) && cached.data.length > 0) {
      questionsPool = cached.data;
    } else {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select("*")
          .in("game_id", targetGameIds)
          .eq("is_active", true);

        if (!error && data && data.length > 0) {
          questionsPool = data;
          QUESTION_CACHE.set(cacheKey, {
            data,
            expiresAt: now + QUESTION_CACHE_TTL_MS
          });
        } else if (tableName !== 'minigame_questions') {
          // Fallback: if custom table (e.g. kuma_minigame_questions) not found or empty, try minigame_questions
          const fallbackCacheKey = `minigame_questions:${sortedIds}`;
          const fallbackCached = QUESTION_CACHE.get(fallbackCacheKey);
          if (fallbackCached && now < fallbackCached.expiresAt && Array.isArray(fallbackCached.data) && fallbackCached.data.length > 0) {
            questionsPool = fallbackCached.data;
          } else {
            const fallbackRes = await supabase
              .from("minigame_questions")
              .select("*")
              .in("game_id", targetGameIds)
              .eq("is_active", true);
            if (!fallbackRes.error && fallbackRes.data && fallbackRes.data.length > 0) {
              questionsPool = fallbackRes.data;
              QUESTION_CACHE.set(fallbackCacheKey, {
                data: fallbackRes.data,
                expiresAt: now + QUESTION_CACHE_TTL_MS
              });
            }
          }
        }
      } catch (e) {
        console.warn(`[questionBank] Failed to fetch questions from ${tableName}:`, e.message);
      }
    }
  }

  if (questionsPool.length === 0) {
    console.warn(`[questionBank] No active questions found in ${tableName} for gameId ${gameId}`);
    return null;
  }

  // Filter candidates per game logic
  let candidates = [];
  if (targetId === 1) {
    // Game 1 (Thai Fill-in-the-Blank): runtime safety validation using selectBestThaiMask
    candidates = questionsPool.map(q => {
      let word = null;
      if (q.answer && !q.answer.includes('_') && /[\u0E00-\u0E7F]/.test(q.answer)) {
        word = q.answer;
      } else if (q.word_or_question && !q.word_or_question.includes('_') && /[\u0E00-\u0E7F]/.test(q.word_or_question)) {
        word = q.word_or_question;
      }
      if (!word) return null;

      const cleanW = word.replace(/\s+/g, '').trim();
      const preMask = q.pre_validated_mask && q.pre_validated_mask.includes('_') ? q.pre_validated_mask.trim() : null;
      if (!preMask) {
        const best = selectBestThaiMask(cleanW);
        if (!best || !best.maskedStr || !best.maskedStr.includes('_')) return null;
      }

      return {
        id: q.id,
        word_or_question: cleanW,
        answer: cleanW,
        category: q.category || 'คำทั่วไป',
        pre_validated_mask: preMask
      };
    }).filter(Boolean);
    if (candidates.length === 0) return null;
  } else if (targetId === 6) {
    // Game 6 (Fast Typing Thai)
    candidates = questionsPool.map(q => {
      let word = null;
      if (q.answer && !q.answer.includes('_') && /[\u0E00-\u0E7F]/.test(q.answer)) {
        word = q.answer;
      } else if (q.word_or_question && !q.word_or_question.includes('_') && /[\u0E00-\u0E7F]/.test(q.word_or_question)) {
        word = q.word_or_question;
      }
      if (!word) return null;

      const cleanW = word.replace(/\s+/g, '').trim();
      const len = cleanW.length;
      if (len < 3) return null;
      const dbDiff = String(q.difficulty || '').toLowerCase();
      const diffKey = ['easy', 'medium', 'hard'].includes(dbDiff)
        ? dbDiff
        : (len <= 15 ? 'easy' : len <= 20 ? 'medium' : 'hard');
      const diffLabel = diffKey === 'easy' ? 'ง่าย' : diffKey === 'medium' ? 'ปานกลาง' : 'ยาก';
      return { id: q.id, word_or_question: cleanW, answer: cleanW, category: q.category || 'คำทั่วไป', difficultyKey: diffKey, difficulty: diffLabel };
    }).filter(Boolean);
    if (['easy', 'medium', 'hard'].includes(requestedDiff)) {
      const filtered = candidates.filter((c) => c.difficultyKey === requestedDiff);
      if (filtered.length > 0) candidates = filtered;
    }
    if (candidates.length === 0) return null;
  } else if (targetId === 2) {
    // Game 2 (Fill-in-the-Blank English): extract single English words (length 4-10)
    candidates = questionsPool.map(q => {
      let word = null;
      if (q.answer && !q.answer.includes('_') && /[a-zA-Z]/.test(q.answer)) {
        word = q.answer;
      } else if (q.word_or_question && !q.word_or_question.includes('_') && /[a-zA-Z]/.test(q.word_or_question)) {
        word = q.word_or_question;
      }
      if (!word) return null;

      const cleanW = word.replace(/\s+/g, '').trim();
      const len = cleanW.length;
      if (len <= 3 || len > 10) return null;
      return { id: q.id, word_or_question: cleanW, answer: cleanW, category: q.category || 'General' };
    }).filter(Boolean);
    if (candidates.length === 0) return null;
  } else if (targetId === 7) {
    // Game 7 (Fast Typing English): extract English words/phrases (preserve spaces between words)
    candidates = questionsPool.map(q => {
      let word = null;
      if (q.answer && !q.answer.includes('_') && /[a-zA-Z]/.test(q.answer)) {
        word = q.answer;
      } else if (q.word_or_question && !q.word_or_question.includes('_') && /[a-zA-Z]/.test(q.word_or_question)) {
        word = q.word_or_question;
      }
      if (!word) return null;

      const cleanW = String(word).trim().replace(/_/g, '').replace(/\s+/g, ' ');
      if (cleanW.length < 3) return null;
      const dbDiff = String(q.difficulty || '').toLowerCase();
      const diffKey = ['easy', 'medium', 'hard'].includes(dbDiff)
        ? dbDiff
        : (cleanW.length <= 18 ? 'easy' : cleanW.length <= 27 ? 'medium' : 'hard');
      const diffLabel = diffKey === 'easy' ? 'ง่าย' : diffKey === 'medium' ? 'ปานกลาง' : 'ยาก';
      return { id: q.id, word_or_question: cleanW, answer: cleanW, category: q.category || 'General', difficultyKey: diffKey, difficulty: diffLabel };
    }).filter(Boolean);
    if (['easy', 'medium', 'hard'].includes(requestedDiff)) {
      const filtered = candidates.filter((c) => c.difficultyKey === requestedDiff);
      if (filtered.length > 0) candidates = filtered;
    }
    if (candidates.length === 0) return null;
  } else if (targetId === 5) {
    // Game 5 (Standalone English Audio)
    candidates = questionsPool.map(q => {
      const cleanW = String(q.answer || q.word_or_question || '').replace(/\s+/g, ' ').trim();
      if (!cleanW) return null;
      const dbDiff = String(q.difficulty || '').toLowerCase();
      const diffKey = ['easy', 'medium', 'hard'].includes(dbDiff)
        ? dbDiff
        : (cleanW.length <= 7 ? 'easy' : cleanW.length <= 10 ? 'medium' : 'hard');
      const diffLabel = diffKey === 'easy' ? 'ง่าย' : diffKey === 'medium' ? 'ปานกลาง' : 'ยาก';
      return { id: q.id, word_or_question: cleanW, answer: cleanW, category: q.category || 'General', difficultyKey: diffKey, difficulty: diffLabel };
    }).filter(Boolean);
    if (['easy', 'medium', 'hard'].includes(requestedDiff)) {
      const filtered = candidates.filter((c) => c.difficultyKey === requestedDiff);
      if (filtered.length > 0) candidates = filtered;
    }
    if (candidates.length === 0) return null;
  } else if (targetId === 11) {
    // Game 11 (Standalone Thai Audio)
    candidates = questionsPool.map(q => {
      const cleanW = String(q.answer || q.word_or_question || '').replace(/\s+/g, ' ').trim();
      if (!cleanW) return null;
      const dbDiff = String(q.difficulty || '').toLowerCase();
      const diffKey = ['easy', 'medium', 'hard'].includes(dbDiff)
        ? dbDiff
        : (cleanW.length <= 7 ? 'easy' : cleanW.length <= 10 ? 'medium' : 'hard');
      const diffLabel = diffKey === 'easy' ? 'ง่าย' : diffKey === 'medium' ? 'ปานกลาง' : 'ยาก';
      return { id: q.id, word_or_question: cleanW, answer: cleanW, category: q.category || 'คำทั่วไป', difficultyKey: diffKey, difficulty: diffLabel };
    }).filter(Boolean);
    if (['easy', 'medium', 'hard'].includes(requestedDiff)) {
      const filtered = candidates.filter((c) => c.difficultyKey === requestedDiff);
      if (filtered.length > 0) candidates = filtered;
    }
    if (candidates.length === 0) return null;
  } else if (targetId === 8 || targetId === 9) {
    // Translation pairs (English word <-> Thai translation)
    candidates = questionsPool.filter(q => /[a-zA-Z]/.test(q.word_or_question) && /[\u0E00-\u0E7F]/.test(q.answer));
    if (candidates.length === 0) return null;
    allTranslations = [...candidates];
    if (['easy', 'medium', 'hard'].includes(requestedDiff)) {
      const filtered = candidates.filter((c) => String(c.difficulty || 'medium').toLowerCase() === requestedDiff);
      if (filtered.length > 0) candidates = filtered;
    }
  } else {
    candidates = questionsPool;
    if ((targetId === 4 || targetId === 13) && ['easy', 'medium', 'hard'].includes(requestedDiff)) {
      const filtered = candidates.filter((c) => String(c.difficulty || 'medium').toLowerCase() === requestedDiff);
      if (filtered.length > 0) candidates = filtered;
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  // Avoid consecutive repeats
  const historyKey = `game_${gameId}`;
  let history = askedHistory.get(historyKey) || [];
  let validCandidates = candidates.filter(q => !history.includes(q.id || q.word_or_question));
  if (validCandidates.length === 0) {
    history = [];
    validCandidates = candidates;
  }

  const selected = validCandidates[Math.floor(Math.random() * validCandidates.length)];
  history.push(selected.id || selected.word_or_question);
  if (history.length > Math.floor(candidates.length / 2)) {
    history.shift();
  }
  askedHistory.set(historyKey, history);

  // Default rewards calculated dynamically from minigame_settings minPoints & maxPoints
  let minP = (gameSettings && typeof gameSettings.minPoints === 'number') ? gameSettings.minPoints : 3;
  let maxP = (gameSettings && typeof gameSettings.maxPoints === 'number') ? gameSettings.maxPoints : 6;
  if (minP > maxP) [minP, maxP] = [maxP, minP];
  let rewardPoints = Math.floor(Math.random() * (maxP - minP + 1)) + minP;
  let difficulty = null;
  let wordOrQuestion = selected.word_or_question;
  let answer = selected.answer;
  let options = [];
  let initialRevealedIndices = [];

  // Games 1 & 2: Fill-in-the-blank / Games 6 & 7: Fast Typing
  if (targetId === 1) {
    let clean = (selected.answer && !selected.answer.includes('_')) ? selected.answer : selected.word_or_question;
    clean = String(clean || '').replace(/_/g, '').replace(/\s+/g, '').trim();
    if (selected.pre_validated_mask) {
      wordOrQuestion = selected.pre_validated_mask;
      answer = clean;
    } else {
      const masked = selectBestThaiMask(clean);
      wordOrQuestion = masked?.maskedStr || maskWord(clean, true).maskedStr;
      answer = clean;
      initialRevealedIndices = masked?.initialRevealedIndices || [];
    }
  } else if (targetId === 2) {
    let clean = (selected.word_or_question && !selected.word_or_question.includes('_')) ? selected.word_or_question : selected.answer;
    clean = String(clean || '').replace(/_/g, '').replace(/\s+/g, '').trim();
    const masked = maskWord(clean, false);
    wordOrQuestion = masked.maskedStr;
    answer = clean;
    initialRevealedIndices = masked.initialRevealedIndices || [];
  } else if (targetId === 6) {
    let clean = (selected.answer && !selected.answer.includes('_')) ? selected.answer : selected.word_or_question;
    clean = String(clean || '').replace(/_/g, '').replace(/\s+/g, '').trim();
    wordOrQuestion = clean;
    answer = clean;
    difficulty = selected.difficulty || 'ปานกลาง';
  } else if (targetId === 7) {
    let clean = (selected.answer && !selected.answer.includes('_')) ? selected.answer : selected.word_or_question;
    clean = String(clean || '').replace(/_/g, '').replace(/\s+/g, ' ').trim();
    wordOrQuestion = clean;
    answer = clean;
    difficulty = selected.difficulty || 'ปานกลาง';
  }
  if (targetId === 4) {
    const diff = selected.difficulty || "medium";
    if (diff === "easy") {
      rewardPoints = Math.floor(Math.random() * 2) + 2; // 2-3 pts
      difficulty = "ง่าย";
    } else if (diff === "medium") {
      rewardPoints = Math.floor(Math.random() * 3) + 4; // 4-6 pts
      difficulty = "ปานกลาง";
    } else {
      rewardPoints = Math.floor(Math.random() * 4) + 7; // 7-10 pts
      difficulty = "ยาก";
    }
  } else if (targetId === 8 || targetId === 9 || targetId === 13) {
    const dbDiff = String(selected.difficulty || 'medium').toLowerCase();
    difficulty = dbDiff === 'easy' ? 'ง่าย' : dbDiff === 'hard' ? 'ยาก' : 'ปานกลาง';
  }

  // Games 8 & 9: Dynamic 3-Choice Generation for Translations, Game 10: Word Chain, Games 5 & 11: Audio, Game 12: True/False
  if (targetId === 8) {
    // Game 8: English word -> Thai choices (Guaranteed 3 unique choices)
    wordOrQuestion = selected.word_or_question; // English word
    answer = selected.answer;                   // Thai answer
    const uniqueWrongPool = Array.from(new Set(
      allTranslations
        .map(t => String(t.answer || '').trim())
        .filter(a => a && a !== answer)
    ));
    const shuffledWrong = shuffleArray(uniqueWrongPool);
    const choices = [answer];
    for (const w of shuffledWrong) {
      if (choices.length >= 3) break;
      if (!choices.includes(w)) choices.push(w);
    }
    const fallbacks = ['ส้ม', 'กล้วย', 'แอปเปิ้ล', 'แมว', 'สุนัข'];
    for (const fb of fallbacks) {
      if (choices.length >= 3) break;
      if (!choices.includes(fb)) choices.push(fb);
    }
    options = shuffleArray(choices);
  } else if (targetId === 9) {
    // Game 9: Thai word -> English choices (Guaranteed 3 unique choices)
    wordOrQuestion = selected.answer;           // Thai word
    answer = selected.word_or_question;         // English answer
    const uniqueWrongPool = Array.from(new Set(
      allTranslations
        .map(t => String(t.word_or_question || '').trim())
        .filter(w => w && w.toLowerCase() !== answer.toLowerCase())
    ));
    const shuffledWrong = shuffleArray(uniqueWrongPool);
    const choices = [answer];
    for (const w of shuffledWrong) {
      if (choices.length >= 3) break;
      if (!choices.some(c => c.toLowerCase() === w.toLowerCase())) choices.push(w);
    }
    const fallbacks = ['Orange', 'Banana', 'Apple', 'Cat', 'Dog'];
    for (const fb of fallbacks) {
      if (choices.length >= 3) break;
      if (!choices.some(c => c.toLowerCase() === fb.toLowerCase())) choices.push(fb);
    }
    options = shuffleArray(choices);
  } else if (targetId === 5 || targetId === 11) {
    // Game 5: ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ), Game 11: ฟังเสียงแล้วพิมพ์ตอบ (ไทย)
    wordOrQuestion = selected.word_or_question || selected.answer;
    answer = selected.answer || selected.word_or_question;
    options = [];
    difficulty = selected.difficulty || 'ปานกลาง';
  } else if (targetId === 10) {
    // Game 10: Word Chain (Dynamic Choice Generator excluding other valid continuations of wordOrQuestion)
    wordOrQuestion = selected.word_or_question;
    answer = selected.answer;

    if (selected.options && selected.options.length >= 3) {
      options = shuffleArray(selected.options);
    } else {
      // Find all answers that legitimately connect with this word in the pool
      const validAnswersForThisWord = new Set(
        candidates
          .filter(c => c.word_or_question === wordOrQuestion)
          .map(c => String(c.answer || '').trim())
          .filter(Boolean)
      );

      // Wrong pool must NEVER contain any word that forms a valid compound word with wordOrQuestion
      const wrongPool = Array.from(new Set(
        candidates
          .map(c => String(c.answer || '').trim())
          .filter(a => a && !validAnswersForThisWord.has(a))
      ));
      const shuffledWrong = shuffleArray(wrongPool);

      const choices = [answer];
      for (const w of shuffledWrong) {
        if (choices.length >= 3) break;
        if (!choices.includes(w)) choices.push(w);
      }

      // Fallback choices if pool has < 3 words (ensuring fallback is not in valid continuations)
      const fallbackWrongs = ['บิน', 'แดง', 'ใส', 'หวาน', 'นอน', 'หมุน'];
      for (const fw of fallbackWrongs) {
        if (choices.length >= 3) break;
        if (!choices.includes(fw) && !validAnswersForThisWord.has(fw)) {
          choices.push(fw);
        }
      }

      options = shuffleArray(choices);
    }
  } else if (targetId === 12) {
    // Game 12: จริงหรือเท็จ
    wordOrQuestion = selected.word_or_question;
    answer = selected.answer;
    options = ["จริง", "เท็จ"];
  } else if (targetId === 13) {
    // Game 13: เรียงประโยคภาษาอังกฤษ (Sentence Builder)
    wordOrQuestion = selected.word_or_question;
    const correctWords = String(selected.answer || "")
      .split(/[,|]/)
      .map(s => s.trim())
      .filter(Boolean);
    answer = correctWords.join(",");

    let allOptions = [];
    // กรณีที่ 1: ผู้ใช้ระบุตัวเลือกหลอกใน DB ไว้ครบถ้วน (มากกว่าหรือเท่ากับจำนวนคำตอบ + 2) ให้ใช้ตามที่ระบุ โดยรักษาคำซ้ำใน correctWords ไว้
    if (Array.isArray(selected.options) && selected.options.length >= correctWords.length + 2) {
      const extraDistractors = Array.from(new Set(
        selected.options
          .map(o => String(o || '').trim())
          .filter(o => o && !correctWords.some(cw => cw.toLowerCase() === o.toLowerCase()))
      ));
      const maxSlots = Math.max(correctWords.length, 10);
      allOptions = [...correctWords, ...extraDistractors].slice(0, maxSlots);
    } else {
      // กรณีที่ 2: ระบบสร้างตัวหลอกอัตโนมัติ (Auto-generate Distractors) เพื่อประหยัดเวลา ไม่ต้องกรอก options ใน DB
      // 2.1 ดึงคำศัพท์จากคำตอบของข้ออื่นๆ ใน Pool
      const poolDistractors = (candidates || [])
        .flatMap(q => String(q.answer || '').split(/[,|]/).map(s => s.trim()))
        .filter(w => w && !correctWords.some(cw => cw.toLowerCase() === w.toLowerCase()));

      // 2.2 คลังคำศัพท์ภาษาอังกฤษทั่วไปหลากหลายประเภท (คำนาม กริยา คุณศัพท์) สำหรับสุ่มเป็นตัวหลอก
      const COMMON_DISTRACTORS = [
        'make', 'time', 'take', 'good', 'life', 'day', 'work', 'world', 'hand', 'part',
        'place', 'week', 'room', 'money', 'story', 'night', 'mind', 'road', 'family',
        'come', 'think', 'look', 'want', 'give', 'tell', 'feel', 'leave', 'stay', 'find',
        'great', 'little', 'own', 'other', 'old', 'right', 'big', 'high', 'small', 'early',
        'happy', 'always', 'never', 'often', 'away', 'back', 'well', 'here', 'true', 'best',
        'water', 'house', 'friend', 'hope', 'change', 'light', 'sound', 'heart', 'voice', 'dream'
      ];

      // รวมคำหลอกทั้งหมด และตัดคำที่ตรงกับคำตอบจริงออก
      const uniqueWrongPool = Array.from(new Set([...poolDistractors, ...COMMON_DISTRACTORS]))
        .filter(w => !correctWords.some(cw => cw.toLowerCase() === w.toLowerCase()));

      const shuffledWrong = shuffleArray(uniqueWrongPool);

      // เป้าหมายจำนวนปุ่มทั้งหมด: 5 - 6 ปุ่ม (หรืออย่างน้อย correctWords.length + 2) สูงสุดไม่เกิน 10 ปุ่ม
      const targetButtonCount = Math.min(10, Math.max(5, correctWords.length + 2));
      const neededDistractors = Math.max(0, targetButtonCount - correctWords.length);
      const pickedDistractors = shuffledWrong.slice(0, neededDistractors);

      allOptions = [...correctWords, ...pickedDistractors];
    }
    options = shuffleArray(allOptions);
  } else if (targetId === 18) {
    // Game 18: ทายสำนวนไทย (1 correct meaning + 2 random distractors from pool)
    wordOrQuestion = String(selected.word_or_question || '').trim();
    answer = String(selected.answer || '').trim();
    const wrongMeanings = Array.from(new Set(
      candidates
        .map((c) => String(c.answer || '').trim())
        .filter((m) => m && m !== answer)
    ));
    const pickedWrong = shuffleArray(wrongMeanings).slice(0, 2);
    const choices = [answer, ...pickedWrong];
    const fallbackMeanings = [
      'ทำงานอย่างรีบร้อนจนเกิดความผิดพลาด',
      'ช่วยเหลือผู้อื่นโดยไม่หวังผลตอบแทน',
      'พูดจาอ้อมค้อมไม่ตรงประเด็น',
    ];
    for (const fb of fallbackMeanings) {
      if (choices.length >= 3) break;
      if (!choices.includes(fb)) choices.push(fb);
    }
    options = shuffleArray(choices);
  } else if (targetId === 19) {
    // Game 19: ทายจังหวัดไทย (pick 1 random hint from hints array)
    const hintsList = Array.isArray(selected.hints)
      ? selected.hints.map((h) => String(h || '').trim()).filter(Boolean)
      : (selected.hints ? [String(selected.hints).trim()] : []);
    const chosenHint = hintsList.length > 0
      ? hintsList[Math.floor(Math.random() * hintsList.length)]
      : String(selected.word_or_question || 'จังหวัดนี้คือจังหวัดอะไร?').trim();
    wordOrQuestion = chosenHint;
    answer = String(selected.answer || '').trim();
    options = [];
  } else if (targetId === 14) {
    // Game 14: เรียงประโยคภาษาไทย (Thai Sentence Builder)
    wordOrQuestion = selected.word_or_question; // English proverb / sentence prompt
    const correctWords = String(selected.answer || "")
      .split(/[,|]/)
      .map(s => s.trim())
      .filter(Boolean);
    answer = correctWords.join(",");

    let allOptions = [];
    if (Array.isArray(selected.options) && selected.options.length >= correctWords.length + 2) {
      const extraDistractors = Array.from(new Set(
        selected.options
          .map(o => String(o || '').trim())
          .filter(o => o && !correctWords.some(cw => cw.trim() === o))
      ));
      const maxSlots = Math.max(correctWords.length, 10);
      allOptions = [...correctWords, ...extraDistractors].slice(0, maxSlots);
    } else {
      // Auto-generate Thai Distractors
      const poolDistractors = (candidates || [])
        .flatMap(q => String(q.answer || '').split(/[,|]/).map(s => s.trim()))
        .filter(w => w && !correctWords.some(cw => cw.trim() === w.trim()));

      const COMMON_THAI_DISTRACTORS = [
        'น้ำ', 'คน', 'ใจ', 'เงิน', 'วัน', 'ทาง', 'งาน', 'คำ', 'นก', 'เสือ',
        'มือ', 'ปาก', 'ตา', 'เพื่อน', 'นัด', 'รัก', 'เรือ', 'ไม้', 'ม้า', 'ช้าง',
        'ทอง', 'ฟ้า', 'ดิน', 'ลม', 'ไฟ', 'หิน', 'เวลา', 'บ้าน', 'ดี', 'มาก',
        'หน้า', 'หลัง', 'รู้', 'คิด', 'ทำ', 'พูด', 'เดิน', 'เร็ว', 'ช้า', 'ใหม่'
      ];

      const uniqueWrongPool = Array.from(new Set([...poolDistractors, ...COMMON_THAI_DISTRACTORS]))
        .filter(w => !correctWords.some(cw => cw.trim() === w.trim()));

      const shuffledWrong = shuffleArray(uniqueWrongPool);
      const targetButtonCount = Math.min(10, Math.max(5, correctWords.length + 2));
      const neededDistractors = Math.max(0, targetButtonCount - correctWords.length);
      const pickedDistractors = shuffledWrong.slice(0, neededDistractors);

      allOptions = [...correctWords, ...pickedDistractors];
    }
    options = shuffleArray(allOptions);
  }

  return {
    gameId: targetId,
    id: selected.id,
    wordOrQuestion,
    answer,
    pre_validated_mask: selected.pre_validated_mask || null,
    englishTemplate: (targetId === 13) ? (Array.isArray(selected.hints) ? selected.hints[0] : selected.hints) : undefined,
    thaiTemplate: (targetId === 14) ? (Array.isArray(selected.hints) ? selected.hints[0] : selected.hints) : undefined,
    correctWords: ([13, 14].includes(targetId)) ? String(selected.answer || '').split(/[,|]/).map(s => s.trim()).filter(Boolean) : undefined,
    initialRevealedIndices,
    hints: selected.hints || [],
    options,
    difficulty,
    category: selected.category || ([13, 14].includes(targetId) ? 'สำนวนและประโยค' : 'คำทั่วไป'),
    rewardPoints
  };
}

/**
 * Dynamic Hint Generator for Games 1, 2, 5, 11
 */
function generateHint(gameId, questionData, hintLevel, previousHintData = null) {
  const gId = Number(gameId);
  const fullAnswer = String(questionData?.answer || '').trim();
  const isThaiGame1 = gId === 1;
  const isThai = isThaiGame1 || gId === 11;
  const units = isThaiGame1 
    ? getThaiSafeMaskingUnits(fullAnswer) 
    : (isThai ? getGraphemeClusters(fullAnswer) : Array.from(fullAnswer));
  const totalLength = units.length;

  if (gId === 1 || gId === 2 || gId === 5 || gId === 11) {
    // Fill-in-the-blank / Audio hint (เติมคำ / เสียง)
    // Extract current display state from question string
    const questionStr = (gId === 5 || gId === 11) ? '_'.repeat(totalLength) : String(questionData?.wordOrQuestion || '').trim();
    let currentUnits = [];
    if (isThaiGame1) {
      currentUnits = questionStr.includes(' ') ? questionStr.split(/\s+/) : getThaiSafeMaskingUnits(questionStr);
    } else if (gId === 2) {
      currentUnits = Array.from(questionStr.replace(/\s+/g, ''));
    } else {
      currentUnits = isThai ? getGraphemeClusters(questionStr) : Array.from(questionStr);
    }
    
    // Ensure unit array length matches full answer units length
    if (currentUnits.length !== totalLength) {
      const initRevealed = Array.isArray(questionData?.initialRevealedIndices) ? questionData.initialRevealedIndices : [];
      currentUnits = units.map((c, i) => ((previousHintData?.revealedIndices?.includes(i) || initRevealed.includes(i)) ? c : '_'));
    }

    let revealedIndices = new Set(previousHintData?.revealedIndices || []);
    
    // Track initial revealed indices from standard question string
    currentUnits.forEach((u, i) => {
      if (u !== '_') revealedIndices.add(i);
    });

    const unrevealedIndices = [];
    for (let i = 0; i < totalLength; i++) {
      if (!revealedIndices.has(i)) {
        unrevealedIndices.push(i);
      }
    }

    // Target maximum total revealed units allowed (Max 55% of total word length)
    const maxAllowedRevealed = Math.min(totalLength - 1, Math.max(1, Math.floor(totalLength * 0.55)));

    let countToReveal = 1;
    if (hintLevel === 2) {
      const maxMoreToReveal = Math.max(1, maxAllowedRevealed - revealedIndices.size);
      countToReveal = Math.min(unrevealedIndices.length, maxMoreToReveal);
    }

    const shuffledUnrevealed = shuffleArray([...unrevealedIndices]);
    const newlyRevealed = shuffledUnrevealed.slice(0, countToReveal);
    newlyRevealed.forEach(idx => revealedIndices.add(idx));

    const finalUnits = units.map((char, i) => (revealedIndices.has(i) ? char : '_'));
    
    let compactDisplay = '';
    if (isThaiGame1) {
      compactDisplay = finalUnits.join(' ');
    } else {
      for (let i = 0; i < finalUnits.length; i++) {
        const curr = finalUnits[i];
        const prev = finalUnits[i - 1];
        if (curr === '_') {
          compactDisplay += (prev && prev !== '_' ? ' _ ' : '_ ');
        } else {
          compactDisplay += curr;
        }
      }
    }

    const hintMsg = `\`${compactDisplay.replace(/\s+/g, ' ').trim()}\``;

    return {
      error: null,
      hintText: hintMsg,
      updatedHintData: { revealedIndices: Array.from(revealedIndices) }
    };
  }

  return { error: "เกมนี้ไม่รองรับระบบคำใบ้ค่ะ", hintText: null, updatedHintData: null };
}

module.exports = {
  getNextQuestion,
  generateMathProblem,
  generateEquationProblem,
  generateFlagProblem,
  generateEmojiCountingProblem,
  generateColorMixProblem,
  normalizeThaiProvinceName,
  maskWord,
  selectBestThaiMask,
  isMaskCandidateAllowed,
  HIGH_AMBIGUITY_ANCHORS,
  scrambleWord,
  getThaiSafeMaskingUnits,
  splitIntoSafeUnits,
  groupTccIntoSyllables,
  tccSegment,
  getGraphemeClusters,
  generateHint,
  invalidateQuestionCache,
  QUESTION_CACHE
};

