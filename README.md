# Web-Frontend-GitHub — โฟลเดอร์จัดกลุ่มไฟล์ Frontend (Deploy ขึ้น GitHub)

> โฟลเดอร์นี้คือ**ที่อยู่จริงของไฟล์ frontend ทั้งหมด** — ไฟล์เหล่านี้คือชุด push ขึ้น GitHub repo `btcbrhr-rgb/HRBTC` (branch `main`)
> Vercel auto-deploy + GAS ดึงไฟล์จาก GitHub raw เพื่อเสิร์ฟหน้าเว็บ

## ไฟล์ที่ใช้งานในโฟลเดอร์นี้ (กลุ่ม GitHub / Vercel)

| ลำดับ | ไฟล์ | บทบาท | ถูก GAS fetch? |
|---|---|---|---|
| 1 | `index.html` | SPA หลัก (พนักงาน + Admin; 45,870 บรรทัด) | ✅ `main/index.html` |
| 2 | `admin.html` | Entry point ตั้งโหมด Admin แล้วเปิดแอปหลัก | ❌ |
| 3 | `employee.html` | Entry point ตั้งโหมด Employee แล้วเปิดแอปหลัก | ❌ |
| 4 | `config.js` | Config กลาง (GAS URL / Supabase / บริษัท) — โหลดแบบ relative จาก `index.html` | ✅ (โหลดโดย index.html) |
| 5 | `design-tokens.css` | Design tokens (มี inline copy ใน index.html) | ❌ (source-only) |
| 6 | `leave_template.html` | ใบคำขอลา (รับ `__LEAVE_DATA__` inject) | ✅ `main/leave_template.html` |
| 7 | `Print_QRCard.html` | บัตรพนักงาน CR80 + QR | ✅ `main/Print_QRCard.html` |
| 8 | `Print_Invoice.html` | ใบตั้งเบิกค่าแรง | ❌ แบบ standalone |
| 9 | `Print_LeaveCycle.html` | รายงานสรุปการลารอบบัญชี A4 | ❌ แบบ standalone |
| 10 | `api/gas-proxy.ts` | Vercel serverless proxy สำหรับ GAS | — |
| 11 | `manifest.webmanifest` | PWA manifest | ❌ |
| 12 | `sw.js` | Service Worker สำหรับ navigation/cache | ❌ |
| 13 | `icons/icon-192.png`, `icons/icon-512.png` | ไอคอนติดตั้ง PWA | ❌ |
| 14 | `supabase/config.toml` | Supabase Edge Function configuration | — |
| 15 | `supabase/functions/push-send/index.ts` | Source ของ Push dispatch Edge Function | — |

## PWA Mode และ Push Setup

- แสดงคู่มือติดตั้ง PWA สั้น ๆ 1 หน้า ("เปิดใน Safari/Chrome → เพิ่มลงในหน้าจอโฮม") ทุกครั้งที่พนักงานเข้าใช้ระบบบนมือถือจนกว่าจะติดตั้ง PWA (หากลบแอปออกจะตรวจพบและแสดงใหม่อัตโนมัติ ไม่มี lockout 30/365 วัน) และเมื่อเปิดจากแอปที่ติดตั้งแล้วจะถามเปิดรับแจ้งเตือน (`push-optin-modal`) จนกว่าจะอนุญาตสำเร็จ
- รองรับมือถือ Responsive เต็มจอ (`viewport-fit=cover`, `safe-area-inset-*`, `max-w-full md:max-w-md` บน `#app` และ `#bottom-nav`)
- Android ใช้ native install prompt เมื่อ browser รองรับ และตรวจสถานะติดตั้ง/ลบแอปผ่าน `navigator.getInstalledRelatedApps()` ร่วมกับ `related_applications` ใน `manifest.webmanifest`; iPhone/iPad แสดงคำแนะนำ Add to Home Screen ใน Safari เนื่องจากไม่มี auto-install API
- `/employee.html` และ `/admin.html` เป็น entrypoint แยกโหมด; การยืนยันสิทธิ์ Admin ยังคงตรวจใน frontend และต้องคง backend authorization เป็นหลัก
- รัน `supabase_rebuild_all.sql` ซ้ำได้เพื่อเพิ่ม/อัปเดต schema; สคริปต์ใช้ migration แบบ idempotent และไม่ reset/truncate ตาราง (มี cleanup เฉพาะแถวพนักงาน `emp_id='admin'` ที่ซ้ำ)
- Source ของ Supabase Edge Function `push-send` อยู่ใน `supabase/functions/push-send` ภายในโฟลเดอร์นี้; ให้อัปโหลดโฟลเดอร์นี้ขึ้น GitHub ทั้งหมด แล้ว deploy ด้วย `supabase functions deploy push-send --no-verify-jwt --project-ref uldeugqrkabplavusoci`. `supabase/config.toml` ตั้ง `verify_jwt = false` เพราะตัวเรียกจากฐานข้อมูลไม่มี user JWT; ฟังก์ชันยังตรวจ one-time token UUID ที่ฐานข้อมูลสร้างให้แต่ละคิวก่อนส่ง จึงไม่ต้องตั้ง shared secret เพิ่ม
- Trigger ใน `supabase_rebuild_all.sql` เรียก URL มาตรฐาน `https://uldeugqrkabplavusoci.supabase.co/functions/v1/push-send`; หลังแก้ URL ต้องรัน SQL ล่าสุดอีกครั้งเพื่อแทนที่ trigger function. คิวที่ค้างอยู่เดิมจะไม่ถูกส่งย้อนหลัง ให้ทดสอบด้วยคำขอใหม่หลังอัปเดต
- ก่อนเปิด Push ให้รัน `supabase_rebuild_all.sql` เวอร์ชันล่าสุดเพื่อปิด client access ของ `push_subscriptions` และ `push_dispatch_queue`; Frontend จัดการ subscription และคิวทดสอบผ่าน GAS ซึ่งตรวจ session แทนการใช้ anon key เข้าตารางโดยตรง
- ตั้งค่า Edge Function secrets: `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `SUPABASE_SERVICE_ROLE_KEY`; ไม่ต้องตั้ง `VAPID_PUBLIC_KEY` เป็น Secret เพราะ Edge Function อ่านจาก `system_settings`
- ไม่ต้องสร้าง `PUSH_DISPATCH_SECRET` หรือเพิ่ม secret ใน Supabase Vault; trigger สร้าง one-time token ให้แต่ละคิว และ Edge Function ตรวจ token ก่อนส่ง
- หลังอัปเดตโค้ด ให้รัน SQL ล่าสุดและ deploy `push-send`; การทดสอบใหม่จะสร้างคิวใหม่พร้อม token อัตโนมัติ คิวเก่าที่ค้างจะไม่ถูกส่งย้อนหลัง
- ตั้ง VAPID Public Key ใน Admin → ตั้งค่าระบบ → ฐานข้อมูล → Web Push Notification; ไม่ต้องแก้ `config.js`
- กด “สร้าง VAPID Key Pair” ในหน้านี้เพื่อสร้างคีย์โดยไม่ใช้ Terminal; คัดลอก Private Key ไปยัง Supabase Secret `VAPID_PRIVATE_KEY` ทันที
- ใช้ Public Key และ `VAPID_PRIVATE_KEY` จาก key pair เดียวกัน
- `push-send` ตรวจรูปแบบและตรวจจับคู่ Public/Private Key ที่ไม่ตรงกันก่อนส่ง โดยไม่บันทึกหรือแสดงค่า Private Key
- ใส่เฉพาะ Public Key ในหน้าเว็บ; เก็บ VAPID Private Key และ Service Role Key ใน Supabase Edge Function Secrets เท่านั้น
- พนักงานทุกบทบาท รวมถึงพนักงานที่มีสิทธิ Admin สมัครรับ Push ได้จากแอป HRBTC ที่ติดตั้งบนมือถือเท่านั้น; หน้าเว็บบนคอมยังใช้ศูนย์แจ้งเตือนในระบบตามปกติ และไม่มีปุ่มสมัคร Push
- Admin ใช้หน้าเว็บตั้งค่า VAPID และทดสอบส่งไปยังพนักงานที่เปิดรับ Push ในแอปมือถือ; ระบบยกเว้นเฉพาะบัญชี System Admin (`emp_id=admin`) ส่วนพนักงานที่มีสิทธิ Admin จะถูกรวมเป็นผู้รับหากสมัครไว้
- คิวทดสอบเลือกเฉพาะ subscription ที่ระบุ `client_type = mobile_pwa`; รัน `supabase_rebuild_all.sql` เพื่อเพิ่มคอลัมน์นี้ในฐานข้อมูลเดิมได้อย่างปลอดภัย โดย subscription มือถือเดิมจะถูกซิงก์อัตโนมัติเมื่อเจ้าของเปิดแอปที่อัปเดตแล้วและระบบกู้คืน session หรือล็อกอิน โดยไม่ต้องถอนติดตั้งหรือสมัคร Push ซ้ำ
- สถานะ Push ในศูนย์แจ้งเตือนยืนยันจากแถว `push_subscriptions` ใน Supabase และเทียบ endpoint ของอุปกรณ์นี้; subscription ในเบราว์เซอร์อย่างเดียวไม่ถือว่ายืนยันแล้ว; แสดงจำนวนอุปกรณ์อื่นแยกจากสถานะเครื่องนี้ และแจ้งข้อผิดพลาดเมื่ออ่าน/บันทึกฐานข้อมูลไม่ได้
- หลัง deploy Frontend ให้ปิด PWA จากหน้ารายการแอปล่าสุดแล้วเปิดใหม่เพื่อโหลดหน้าเว็บเวอร์ชันใหม่; ไม่ต้องถอนติดตั้ง
- ปุ่มทดสอบจะเพิ่มคิวเฉพาะพนักงานที่สมัครรับ Push แล้ว จากนั้นติดตามสถานะสูงสุดประมาณ 30 วินาที; หากส่งไม่สำเร็จจะแสดงสาเหตุจาก `error_code` ในคิว (`sent` หมายถึง Push service รับคำขอแล้ว ไม่ได้รับประกันว่า OS จะแสดงป๊อปอัป)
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
- **การทดสอบความถูกต้อง:** ตรวจสอบ JavaScript inline blocks ใน `index.html` ด้วย `node tools/check_inline_scripts.js` ก่อน Deploy เสมอ (จำนวน block ที่รายงานโดย checker เป็นค่าที่วัดจาก source ปัจจุบัน)

## ไฟล์ที่อยู่นอกโฟลเดอร์นี้ (ปลายทางอื่น)

| ไฟล์ | ปลายทาง |
|---|---|
| `supabase_rebuild_all.sql` | รันใน Supabase SQL Editor |
| `Agent/` (Python scan_agent.py) | ติดตั้งที่เครื่องหน้างาน |
| `tools/`, `CODE_MAP.md`, docs | เก็บไว้ใน GitHub (ไม่ใช่ส่วนของหน้าเว็บ) |
