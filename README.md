# Web-Frontend-GitHub — โฟลเดอร์จัดกลุ่มไฟล์ Frontend (Deploy ขึ้น GitHub)

> โฟลเดอร์นี้คือ**ที่อยู่จริงของไฟล์ frontend ทั้งหมด** — ไฟล์เหล่านี้คือชุด push ขึ้น GitHub repo `btcbrhr-rgb/HRBTC` (branch `main`)
> Vercel auto-deploy + GAS ดึงไฟล์จาก GitHub raw เพื่อเสิร์ฟหน้าเว็บ

## ไฟล์ทั้งหมดในโฟลเดอร์นี้ (กลุ่ม GitHub / Vercel)

| ลำดับ | ไฟล์ | บทบาท | ถูก GAS fetch? |
|---|---|---|---|
| 1 | `index.html` | SPA หลัก (พนักงาน + Admin ~38.7K บรรทัด) | ✅ `main/index.html` |
| 2 | `config.js` | Config กลาง (GAS URL / Supabase / บริษัท) — ถูก `index.html` โหลดแบบ relative | ✅ (โหลดโดย index.html) |
| 3 | `design-tokens.css` | Design Tokens ต้นฉบับ (ถูก inline ใน index.html แล้ว) | ❌ (source-only) |
| 4 | `leave_template.html` | ใบคำขอลา (รับ `__LEAVE_DATA__` inject) | ✅ `main/leave_template.html` |
| 5 | `Print_QRCard.html` | บัตรพนักงาน CR80 + QR (2-phase load) | ✅ `main/Print_QRCard.html` |
| 6 | `Print_Invoice.html` | ใบตั้งเบิกค่าแรง | ❌ แบบ standalone |
| 7 | `Print_LeaveCycle.html` | รายงานสรุปการลารอบบัญชี A4 | ❌ แบบ standalone |
| 8 | `api/gas-proxy.ts` | Vercel serverless (เลี่ยง CORS — คั่นหน้า GAS) | — |
| 9 | `manifest.webmanifest` | PWA manifest สำหรับชื่อ/ไอคอน/start URL/theme | ❌ |
| 10 | `sw.js` | Service Worker cache app shell แบบ network-first | ❌ |
| 11 | `icons/icon-192.png`, `icons/icon-512.png` | ไอคอนติดตั้ง PWA 192px และ 512px | ❌ |

## PWA Mode และ Push Setup

- แสดงคำเชิญติดตั้งหลัง login สำเร็จเฉพาะมือถือ; ปิดได้/ปิดเองใน 12 วินาที และซ่อน 30 วันหลังปิด
- Android ใช้ native install prompt เมื่อ browser รองรับ; iPhone/iPad แสดงคำแนะนำ Add to Home Screen เนื่องจาก Safari ไม่มี auto-install API
- `/employee.html` และ `/admin.html` เป็น entrypoint แยกโหมด; การยืนยันสิทธิ์ Admin ยังคงตรวจใน frontend และต้องคง backend authorization เป็นหลัก
- รัน `supabase_rebuild_all.sql` ซ้ำได้เพื่อเพิ่ม/อัปเดต schema; สคริปต์ใช้ migration แบบ idempotent และไม่ reset/truncate ตาราง (มี cleanup เฉพาะแถวพนักงาน `emp_id='admin'` ที่ซ้ำ)
- Source ของ Supabase Edge Function `push-send` อยู่ใน `supabase/functions/push-send` ภายในโฟลเดอร์นี้; ให้อัปโหลดโฟลเดอร์นี้ขึ้น GitHub ทั้งหมด แล้วเปิด Terminal ที่โฟลเดอร์นี้และ deploy ด้วย `supabase functions deploy push-send --no-verify-jwt --project-ref uldeugqrkabplavusoci` (ตัวฟังก์ชันตรวจ shared secret เอง)
- ก่อนเปิด Push ให้รัน `supabase_rebuild_all.sql` เวอร์ชันล่าสุดเพื่อปิด client access ของ `push_subscriptions` และ `push_dispatch_queue`; Frontend จัดการ subscription และคิวทดสอบผ่าน GAS ซึ่งตรวจ session แทนการใช้ anon key เข้าตารางโดยตรง
- ตั้งค่า Edge Function secrets: `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `SUPABASE_SERVICE_ROLE_KEY` และ `PUSH_DISPATCH_SECRET`; ไม่ต้องตั้ง `VAPID_PUBLIC_KEY` เป็น Secret เพราะ Edge Function อ่านจาก `system_settings`
- `PUSH_DISPATCH_SECRET` ให้สร้างเป็นค่าสุ่มแบบ hex 64 ตัว และตั้งค่าเดียวกันทั้ง Supabase Edge Function Secrets และ Supabase Vault (`hrbtc_push_dispatch_secret`) เพื่อให้ trigger เรียก Edge Function ได้; ตั้ง Edge Secret ด้วย `supabase secrets set PUSH_DISPATCH_SECRET=YOUR_64_HEX_SECRET --project-ref uldeugqrkabplavusoci` และเพิ่มค่าใน Vault ผ่าน SQL Editor ด้วย `select vault.create_secret('<64-hex-secret>', 'hrbtc_push_dispatch_secret', 'HRBTC push dispatch authentication');` โดยแทน placeholder ด้วยค่าจริงเดียวกัน ห้ามใส่ secret ใน source control
- Deploy GAS `GAS-Backend/Code.gs` พร้อม Frontend และ Edge Function; การทดสอบ end-to-end จะยังไม่ทำงานจนกว่าจะตั้ง Vault/Edge Function secret ให้ตรงกันและ deploy ทุกส่วน
- ตั้ง VAPID Public Key ใน Admin → ตั้งค่าระบบ → ฐานข้อมูล → Web Push Notification; ไม่ต้องแก้ `config.js`
- กด “สร้าง VAPID Key Pair” ในหน้านี้เพื่อสร้างคีย์โดยไม่ใช้ Terminal; คัดลอก Private Key ไปยัง Supabase Secret `VAPID_PRIVATE_KEY` ทันที
- ใช้ Public Key และ `VAPID_PRIVATE_KEY` จาก key pair เดียวกัน
- ใส่เฉพาะ Public Key ในหน้าเว็บ; เก็บ VAPID Private Key และ Service Role Key ใน Supabase Edge Function Secrets เท่านั้น
- พนักงานทุกบทบาท รวมถึงพนักงานที่มีสิทธิ Admin สมัครรับ Push ได้จากแอป HRBTC ที่ติดตั้งบนมือถือเท่านั้น; หน้าเว็บบนคอมยังใช้ศูนย์แจ้งเตือนในระบบตามปกติ และไม่มีปุ่มสมัคร Push
- Admin ใช้หน้าเว็บตั้งค่า VAPID และทดสอบส่งไปยังพนักงานที่เปิดรับ Push ในแอปมือถือ; ระบบยกเว้นเฉพาะบัญชี System Admin (`emp_id=admin`) ส่วนพนักงานที่มีสิทธิ Admin จะถูกรวมเป็นผู้รับหากสมัครไว้
- คิวทดสอบเลือกเฉพาะ subscription ที่ระบุ `client_type = mobile_pwa`; รัน `supabase_rebuild_all.sql` เพื่อเพิ่มคอลัมน์นี้ในฐานข้อมูลเดิมได้อย่างปลอดภัย โดย subscription มือถือเดิมจะถูกซิงก์อัตโนมัติเมื่อเจ้าของเปิดแอปที่อัปเดตแล้วและระบบกู้คืน session หรือล็อกอิน โดยไม่ต้องถอนติดตั้งหรือสมัคร Push ซ้ำ
- สถานะ Push ในศูนย์แจ้งเตือนยืนยันจากแถว `push_subscriptions` ใน Supabase และเทียบ endpoint ของอุปกรณ์นี้; subscription ในเบราว์เซอร์อย่างเดียวไม่ถือว่ายืนยันแล้ว; แสดงจำนวนอุปกรณ์อื่นแยกจากสถานะเครื่องนี้ และแจ้งข้อผิดพลาดเมื่ออ่าน/บันทึกฐานข้อมูลไม่ได้
- หลัง deploy Frontend ให้ปิด PWA จากหน้ารายการแอปล่าสุดแล้วเปิดใหม่เพื่อโหลดหน้าเว็บเวอร์ชันใหม่; ไม่ต้องถอนติดตั้ง
- ปุ่มทดสอบจะเพิ่มคิวเฉพาะพนักงานที่สมัครรับ Push แล้ว จากนั้นรอสถานะจาก Edge Function สูงสุด 6 วินาที; `sent` หมายถึง Push service รับคำขอแล้ว ไม่ได้รับประกันว่า OS จะแสดงป๊อปอัป ต้องตรวจอุปกรณ์ปลายทางด้วย
- Push ต้องทดสอบบน HTTPS เท่านั้น; iPhone/iPad ต้องติดตั้ง PWA ใน Standalone mode ก่อนสมัครรับ Notification

## หลักการ Deploy

1. Push ไฟล์ทั้งหมดในโฟลเดอร์นี้ขึ้น GitHub repo `btcbrhr-rgb/HRBTC` branch `main`
2. Vercel auto-deploy หน้าเว็บจาก repo นี้
3. `api/gas-proxy.ts` ต้องอยู่ในโฟลเดอร์ `api/` (Vercel detect serverless จากโฟลเดอร์นี้)

## หมายเหตุสำคัญ

- ⚠️ ไฟล์ frontend ทั้งหมดอยู่**ในโฟลเดอร์นี้จริง** ไม่มีไฟล์ซ้ำที่ root
- ไฟล์ที่ GAS fetch (index.html, leave_template.html, Print_QRCard.html, config.js) — path ที่อ้างใน `Code.gs` ต้องตรงกับที่ push ขึ้น GitHub
- แก้ `design-tokens.css` → ต้อง sync inline copy ใน `index.html` `<style>` ด้วย (2 ที่)
- **Matrix Timesheet (กฎหมายแรงงาน):** ระบบคำนวณค่าล่วงเวลาและค่าแรงตามประเภทการจ้างงาน โดยคำนวณฐานค่าจ้างรายชั่วโมงผ่านตัวหาร `wage_divisor` (30 สำหรับรายเดือน, 1 สำหรับรายวัน) พร้อมรองรับ `ot_rate` รายบุคคล (default 1.5 เท่า) และระบบป้องกัน Division-by-Zero
- **การทดสอบความถูกต้อง:** ตรวจสอบความถูกต้องของ JavaScript ทุก Script Block ใน `index.html` (21 บล็อก) ด้วย `node tools/check_inline_scripts.js` ก่อน Deploy เสมอ

## ไฟล์ที่อยู่นอกโฟลเดอร์นี้ (ปลายทางอื่น)

| ไฟล์ | ปลายทาง |
|---|---|
| `supabase_rebuild_all.sql` | รันใน Supabase SQL Editor |
| `Agent/` (Python scan_agent.py) | ติดตั้งที่เครื่องหน้างาน |
| `tools/`, `CODE_MAP.md`, docs | เก็บไว้ใน GitHub (ไม่ใช่ส่วนของหน้าเว็บ) |