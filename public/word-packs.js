(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WordPacks = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Curated Thai word packs for Forbidden Words (คำต้องห้าม).
   * Shared by both Local LAN Server (Node.js) and Firebase Serverless Host (Browser).
   */
  const WORD_PACKS = {
    general: {
      id: 'general',
      name: 'ทั่วไป (สไตล์เทพลีลา)',
      badge: 'คลาสสิก',
      description: 'คำสามัญในชีวิตประจำวัน พูดบ่อยจนเผลอหลุดง่ายสุด ๆ',
      words: [
        'จริง', 'ไม่รู้', 'ทำไม', 'อะไร', 'ร้อน', 'หนาว', 'เล่น', 'อีก',
        'กิน', 'นอน', 'ไป', 'มา', 'ใช่', 'ไม่ใช่', 'เดี๋ยว', 'แล้ว',
        'แบบ', 'คือ', 'มาก', 'น้อย', 'ดี', 'แย่', 'สวย', 'หล่อ',
        'แพง', 'ถูก', 'เร็ว', 'ช้า', 'ใหญ่', 'เล็ก', 'เยอะ', 'หมด',
        'ยัง', 'เคย', 'ไม่เคย', 'จำไม่ได้', 'ลืม', 'คิด', 'ชอบ', 'เบื่อ',
        'เหนื่อย', 'ง่วง', 'หิว', 'อิ่ม', 'อร่อย', 'เผ็ด', 'หวาน', 'เค็ม',
        'น้ำ', 'ข้าว', 'บ้าน', 'รถ', 'เงิน', 'เวลา', 'เพื่อน', 'คน',
        'วัน', 'คืน', 'พรุ่งนี้', 'เมื่อวาน', 'วันนี้', 'ตอนนี้', 'แป๊บ', 'จริงจัง',
        'สุดยอด', 'โคตร', 'ปกติ', 'แปลก', 'ยาก', 'ง่าย', 'ลอง', 'ดู',
        'ฟัง', 'พูด', 'ถาม', 'ตอบ', 'รู้', 'เข้าใจ', 'โอเค', 'ได้',
        'ไม่ได้', 'เอา', 'ไม่เอา', 'อยู่',
      ],
    },

    newyear: {
      id: 'newyear',
      name: 'ปีใหม่ & เคาท์ดาวน์',
      badge: 'พิเศษปีใหม่',
      description: 'คำฮิตประจำค่ำคืนข้ามปี ของขวัญ จับฉลาก และแพลนปีหน้า',
      words: [
        'ปีใหม่', 'เคาท์ดาวน์', 'ของขวัญ', 'จับฉลาก', 'พลุ', 'เที่ยงคืน', 'อวยพร', 'สุขภาพ',
        'รวย', 'โบนัส', 'หยุดยาว', 'เที่ยว', 'เดินทาง', 'รถติด', 'ปีหน้า', 'ปีเก่า',
        'เริ่มต้น', 'ตั้งใจ', 'ลดน้ำหนัก', 'ออกกำลังกาย', 'เก็บเงิน', 'แฟน', 'โสด', 'ดวง',
        'ทำบุญ', 'ข้ามปี', 'หมูกระทะ', 'ชาบู', 'ปิ้งย่าง', 'บุฟเฟต์', 'หนาว', 'เขาใหญ่',
        'เชียงใหม่', 'ทะเล', 'กลับบ้าน', 'ครอบครัว', 'ถ่ายรูป', 'สตอรี่', 'แฮปปี้', 'โชคดี',
        'สมหวัง', 'เปย์', 'แจก', 'ซานต้า', 'คริสต์มาส',
      ],
    },

    party: {
      id: 'party',
      name: 'วงเพื่อน & ปาร์ตี้',
      badge: 'สายฮา',
      description: 'เหมาะกับวงสังสรรค์ ปาร์ตี้บ้านเพื่อน หลอกล่อกันมันส์หยด',
      words: [
        'แก้ว', 'ชน', 'น้ำแข็ง', 'เมา', 'ไม่เมา', 'ไหว', 'ไม่ไหว', 'เพลง',
        'ร้อง', 'เต้น', 'ไมค์', 'คาราโอเกะ', 'แฟนเก่า', 'คนคุย', 'จีบ', 'อกหัก',
        'เหงา', 'ขี้โม้', 'โกหก', 'หลุด', 'แพ้', 'ชนะ', 'เลี้ยง', 'หาร',
        'โอน', 'พร้อมเพย์', 'สายเปย์', 'กลับก่อน', 'โต้รุ่ง', 'เช้า', 'แฮงค์', 'กาแฟ',
        'ส้มตำ', 'ลาบ', 'กับแกล้ม', 'เปิด', 'เท', 'หมดแก้ว', 'เต็มที่', 'เบา',
        'ดัง', 'ขำ', 'ตลก', 'เขิน', 'โป๊ะ',
      ],
    },

    office: {
      id: 'office',
      name: 'ออฟฟิศ & ชีวิตทำงาน',
      badge: 'สายทำงาน',
      description: 'คำติดปากชาวออฟฟิศ ประชุม เดดไลน์ เงินเดือน และลาพักร้อน',
      words: [
        'งาน', 'ประชุม', 'หัวหน้า', 'เจ้านาย', 'เงินเดือน', 'ลาออก', 'พักร้อน', 'ลาป่วย',
        'โอที', 'เดดไลน์', 'ด่วน', 'แก้', 'ส่ง', 'เมล', 'ไลน์', 'ลูกค้า',
        'บรีฟ', 'โปรเจกต์', 'เลื่อน', 'ปั่น', 'ตื่นสาย', 'เข้างาน', 'เลิกงาน', 'วันจันทร์',
        'วันศุกร์', 'เสาร์อาทิตย์', 'กาแฟ', 'ชานม', 'กลางวัน', 'ออฟฟิศ', 'เวิร์กฟรอมโฮม', 'แอร์',
        'คอม', 'พัง', 'พัก',
      ],
    },
  };

  const AVATARS = [
    '🦊', '🐻', '🐼', '🐯', '🦁', '🐸', '🐙', '🦄',
    '🐶', '🐱', '🐰', '🦉', '🦖', '🐲', '🦩', '🐝',
  ];

  function getPackSummaries() {
    return Object.values(WORD_PACKS).map((pack) => ({
      id: pack.id,
      name: pack.name,
      badge: pack.badge,
      description: pack.description,
      count: pack.words.length,
    }));
  }

  function buildWordPool(selectedPackIds = ['general'], customWords = []) {
    const unique = new Set();
    for (const id of selectedPackIds) {
      const pack = WORD_PACKS[id];
      if (pack) {
        for (const word of pack.words) {
          const cleaned = word.trim();
          if (cleaned) unique.add(cleaned);
        }
      }
    }
    for (const item of customWords) {
      const text = typeof item === 'string' ? item : item && item.text;
      const cleaned = String(text || '').trim();
      if (cleaned) unique.add(cleaned);
    }
    return Array.from(unique);
  }

  function normalizeThaiGuess(text) {
    return String(text || '')
      .trim()
      .replace(/\s+/g, '')
      .toLowerCase();
  }

  function shuffleArray(items, rng = Math.random) {
    const arr = items.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function generateRoomCode(rng = Math.random) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 4; i++) {
      out += chars[Math.floor(rng() * chars.length)];
    }
    return out;
  }

  return {
    WORD_PACKS,
    AVATARS,
    getPackSummaries,
    buildWordPool,
    normalizeThaiGuess,
    shuffleArray,
    generateRoomCode,
  };
});
