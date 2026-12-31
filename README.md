# 🎉 เกมคำต้องห้าม — ปาร์ตี้ปีใหม่ (Forbidden Words · Web & LAN Party)

เกมปาร์ตี้ **“คำต้องห้าม”** สไตล์รายการเทพลีลา ที่รองรับ **2 โหมดอัตโนมัติในโค้ดชุดเดียว**:
1. **🌐 Firebase Web Mode (Spark Plan ฟรี 100%):** Deploy ขึ้น Firebase Hosting + Realtime Database ของ `lumei-celestia` เล่นออนไลน์ข้ามเน็ต 4G/5G ได้ทันที สร้างห้องด้วยรหัส 4 ตัวอักษร + QR Code
2. **📡 Local LAN Mode (100% Offline):** รัน Local Server บนคอมพิวเตอร์/โน้ตบุ๊ก เล่นผ่าน Wi-Fi หรือ Personal Hotspot แม้ไม่มีอินเทอร์เน็ต

---

## ✨ ฟีเจอร์หลัก (MVP)

- **สแกน QR Code เข้าเล่นทันที (ไม่ต้องลงแอป):** เปิดผ่าน Safari / Chrome บนมือถือได้เลย
- **2 โหมดการเล่นบนมือถือ:**
  - **🙈 โหมดซ่อนคำตัวเอง เห็นคำเพื่อน (แนะนำ):** มือถือแต่ละคนโชว์คำต้องห้ามของเพื่อนทุกคน แต่คำของตัวเองถูกปิดเป็น `???` (ทั้งใน LAN Server และ Firebase Security Rules จะไม่ส่ง/ไม่อนุญาตให้อ่านคำของตัวเองจนกว่าจะตกรอบหรือเฉลย)
  - **📱 โหมดแปะหน้าผาก (Classic):** มีหน้าจอบังคำก่อน พอยกทาบหน้าผากแล้วแตะ คำจะขึ้นตัวใหญ่เต็มจอพร้อม Screen Wake Lock
- **โหมดจอทีวี (Spoiler-Free Host):** จอใหญ่ซ่อนคำของผู้เล่นที่ยังรอดอยู่โดยอัตโนมัติ พร้อมเสียงเอฟเฟกต์ Web Audio และพลุกระดาษฉลองจบรอบ
- **คลังคำภาษาไทย 200+ คำ + แอบหย่อนคำลับ:** 4 หมวด (`ทั่วไป`, `ปีใหม่ & เคาท์ดาวน์`, `วงเพื่อน & ปาร์ตี้`, `ออฟฟิศ & ชีวิตทำงาน`) และทุกคนแอบพิมพ์คำเฉพาะกลุ่มลงกองกลางได้จากมือถือ
- **ระบบคุมเกมครบวงจร:** นับเวลา Sync ทุกเครื่อง, บันทึก Kill (+2) + **Undo**, ช่วงทายคำท้ายรอบ (+2) + รอดชีวิต (+1), กดปรับ ถูก/ผิด ยืดหยุ่นตามภาษาพูดจริง และตารางคะแนน

---

## 🌐 วิธี Deploy ขึ้น Firebase ของ Lumei (`lumei-celestia`) — ฟรี 100% (Spark Plan)

โปรเจกต์นี้ตั้งค่า [`.firebaserc`](.firebaserc) และ [`firebase.json`](firebase.json) ให้ deploy ไปยัง **Hosting Site แยกใหม่ (`lumei-forbidden-words`)** จึง **ไม่ทับเว็บหลัก `lumei-celestia.web.app`** ของ `lumei-cloud-ai-os`

### ขั้นตอนครั้งเดียวใน Firebase Console (`lumei-celestia`)
1. **สร้าง Hosting Site แยก:** ไปที่ **Hosting → Add another site** → ตั้งชื่อ `lumei-forbidden-words` (ถ้าชื่อนี้ไม่ว่าง ให้ใช้ชื่ออื่นแล้วแก้ใน `.firebaserc`)
2. **เปิด Anonymous Auth:** ไปที่ **Authentication → Sign-in method → Anonymous → Enable**
3. **เปิด Realtime Database:** ไปที่ **Realtime Database → Create Database** (เลือก Region `asia-southeast1` สิงคโปร์ เพื่อความไวในไทย)
4. **ตรวจ Web App / Database URL:**
   - เมื่อ deploy บน Firebase Hosting เว็บจะโหลด `/__/firebase/init.json` ให้อัตโนมัติ
   - *หมายเหตุสำคัญสำหรับ Region สิงคโปร์:* ถ้า URL ของ RTDB เป็น `https://lumei-celestia-default-rtdb.asia-southeast1.firebasedatabase.app` ให้คัดลอก `firebaseConfig` จาก **Project Settings → Your apps (Web)** มาใส่ไว้ใน `public/firebase-config.js` ก่อน deploy เพื่อให้ชี้ถูก region แน่นอน

### คำสั่ง Deploy จากเครื่องของคุณ
```bash
npm install -g firebase-tools
firebase login
npm run deploy:firebase
```
หลัง deploy เสร็จ เปิดเล่นได้เลยที่:
- **จอ Host:** `https://lumei-forbidden-words.web.app/host` (ระบบจะสุ่มรหัสห้อง 4 ตัว + สร้าง QR Code ให้เพื่อนสแกนเข้าเล่นทันที!)
- **จอมือถือผู้เล่น:** `https://lumei-forbidden-words.web.app/play` (หรือสแกน QR Code จากจอ Host)

---

## 📡 วิธีเปิดเล่นแบบ Local LAN (ไม่ต้องใช้เน็ต)

ต้องมี [Node.js](https://nodejs.org/) (เวอร์ชัน 18 ขึ้นไป)

```bash
git clone https://github.com/rujirawanich-visarut/forbidden-words-party.git
cd forbidden-words-party
npm install
npm start
```
*(หรือดับเบิลคลิก `start.command` บน macOS / `start.bat` บน Windows)*

จากนั้นเปิด `http://localhost:3000/host` แล้วให้เพื่อนใน Wi-Fi / Mobile Hotspot วงเดียวกันสแกน QR Code เข้าเล่นได้เลย

---

## 🧪 รันชุดทดสอบ (Automated Tests)

```bash
npm test
```

---

## 📁 โครงสร้างโปรเจกต์

```text
forbidden-words-party/
├── .firebaserc             # ชี้ไปที่โปรเจกต์ lumei-celestia (target แยก: lumei-forbidden-words)
├── firebase.json           # Hosting rewrites + RTDB rules config
├── database.rules.json     # Security Rules ซ่อนคำต้องห้าม + กันแก้คะแนนบน Spark Plan
├── server/
│   ├── index.js            # Local LAN HTTP + WebSocket Server
│   ├── gameEngine.js       # LAN Game State Machine
│   └── wordPacks.js        # Re-export จาก public/word-packs.js
├── public/
│   ├── index.html          # หน้าแรกเลือก Host / Player
│   ├── host.html / host.js # หน้าจอ Host (รองรับทั้ง Firebase Web & LAN)
│   ├── play.html / play.js # หน้าจอมือถือผู้เล่น (Secret + Forehead Mode)
│   ├── transport.js        # Dual-Mode Adapter (Auto-detect LAN vs Firebase RTDB)
│   ├── firebase-config.js  # Firebase Web Config (รองรับ /__/firebase/init.json อัตโนมัติ)
│   ├── word-packs.js       # คลังคำภาษาไทย 200+ คำ (ใช้ร่วมกันทั้ง Web & LAN)
│   ├── vendor/qrcode-gen.js# ตัวสร้าง QR Code SVG ฝั่ง Browser
│   └── styles.css          # ธีมปาร์ตี้ปีใหม่
└── tests/
    ├── gameEngine.test.js
    └── firebaseConfig.test.js
```
