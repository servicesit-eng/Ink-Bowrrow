# สรุปโปรเจกต์ระบบยืม-คืนหมึก

อัปเดตเอกสาร: 2 ธันวาคม 2026

## เป้าหมายและโครงสร้าง

แยกหน้าเว็บออกจาก Google Apps Script เพื่อให้หน้าเว็บเป็น Static Site บน GitHub Pages และใช้ Supabase เป็นบริการด้านฐานข้อมูล การยืนยันตัวตน API และจัดเก็บรูปภาพ

```text
ผู้ใช้ / Admin
      │
      ├── GitHub Pages: หน้าเว็บในโฟลเดอร์ docs/
      │
      └── Supabase Edge Function: ink-api
                ├── Supabase Auth สำหรับ Admin
                ├── PostgreSQL สำหรับข้อมูลและประวัติ
                └── Storage bucket ink-images สำหรับรูป
```

## ที่เก็บโปรเจกต์

- Supabase Project: https://tpofcwtigzalxppdalzk.supabase.co
- GitHub repository: https://github.com/servicesit-eng/Ink-Bowrrow
- GitHub Pages: https://servicesit-eng.github.io/Ink-Bowrrow/
- สาขาที่ส่งมอบ: `main` โดยตั้ง Source เป็น `/docs`
- โฟลเดอร์แพ็กเกจล่าสุดในเครื่อง: `outputs/ink-github-pages-delivery-2026-12-02-gas-latest/`

## ไฟล์ในแพ็กเกจ

| ไฟล์/โฟลเดอร์ | หน้าที่ |
|---|---|
| `docs/index.html` | โครงหน้าเว็บ User, Login และ Admin |
| `docs/styles.css` | รูปแบบและ Responsive layout |
| `docs/app.js` | การทำงานฝั่งหน้าเว็บและเรียก API |
| `docs/config.js` | URL และ Publishable key สำหรับ browser |
| `docs/.nojekyll` | ป้องกัน GitHub Pages ประมวลผลไฟล์ด้วย Jekyll |
| `supabase/functions/ink-api/index.ts` | API สำหรับอ่าน/บันทึกข้อมูลและตรวจสิทธิ์ Admin |
| `supabase/migrations/202612020001_submit_printer_transaction.sql` | RPC สำหรับบันทึกรายการยืม-คืนและปรับ stock |
| `supabase/migrations/202612020002_admin_transaction_actions.sql` | RPC สำหรับการแก้ไข/ยกเลิกรายการโดย Admin |
| `supabase/migrations/202612020003_ink_images_mapping_security.sql` | mapping เครื่องพิมพ์-หมึก, Storage bucket และการปิดสิทธิ์ฟังก์ชัน legacy |
| `supabase/migrations/20261202090000_gas_style_public_transaction.sql` | รองรับรายการ User แบบ GAS เดิม โดยไม่บังคับเลือกเครื่องพิมพ์ และตรวจเงื่อนไขรับ-คืนหมึก |
| `supabase/reference/initial-schema.sql` | ตัวอย่าง schema อ้างอิง ไม่ควรรันซ้ำบนฐานที่มีตารางอยู่แล้ว |
| `supabase/config.toml` | การตั้งค่า Edge Function |
| `README.md` | วิธีตั้งค่าและเผยแพร่ฉบับเต็ม |
| `.gitignore` | รายการไฟล์ที่ไม่ควรส่งเข้า Git |

## ความสามารถที่มีในชุดไฟล์

- User ดูหมึก active และจำนวนคงเหลือเป็นการ์ดแบบ GAS เดิม พร้อมรูปและสถานะ stock
- User กรอกชื่อ/หน่วยงานโดยไม่ Login, เลือกรับหมึกใหม่และคืนหมึกเก่าได้ในฟอร์มเดียว โดยไม่ต้องเลือกเครื่องพิมพ์
- บันทึกการยืม/คืน โดยใช้ SQL RPC เพื่อรวมการตรวจสอบและปรับ stock เป็นชุดเดียว
- Admin เข้าระบบผ่าน Supabase Auth และตรวจ role/สถานะจาก `admin_profiles`
- จัดการชนิดหมึก เครื่องพิมพ์ การจับคู่หมึก รูปภาพ Logo และข้อมูลประกอบ
- ดูประวัติและ Audit Log รวมถึงเครื่องมือแก้ไขหรือยกเลิกรายการตามสิทธิ์ Admin

## สถานะการ Deploy ที่ตรวจแล้ว

- `docs/config.js` ใช้ URL และ Publishable key ของโปรเจกต์เป้าหมายแล้ว; ไม่มี Secret/service-role key ใน browser
- migrations ที่อยู่บน Supabase Primary: `20261202073900`, `20261202073908`, `20261202074107` และ `20261202082750` (`gas_style_public_transaction`); source migration ล่าสุดอยู่ใน `supabase/migrations/20261202090000_gas_style_public_transaction.sql`
- Edge Function `ink-api` สถานะ `ACTIVE`, ตรวจ JWT ภายใน function เพื่อรองรับ User แบบไม่ Login และ Admin แบบ Supabase Auth
- มี Storage bucket `ink-images` แบบ Public แล้ว
- `printer_inks` มีเฉพาะ mapping ที่ยืนยันได้จากข้อมูลเดิม: HP Laserjet P1102 → CE285A
- Edge Function รุ่นล่าสุดรองรับ transaction payload แบบไม่ระบุ `printerId` สำหรับหน้า User และใช้ fallback Logo จาก GAS เดิม
- GitHub Pages เดิมตั้งเป็น `main` + `/docs`; ชุดส่งมอบนี้เตรียมอัปโหลด UI/UX รุ่นล่าสุดเข้า `main`
- ตรวจหน้าเว็บ User ในเครื่องแล้ว: ฟอร์มรับ-คืนด้านซ้าย, stock card grid ด้านขวา, รูป และกติกาคืนหมึกสอดคล้องกับ GAS

## การตรวจความปลอดภัยที่ยังเหลือ

- Supabase Advisor เหลือคำเตือน `Leaked Password Protection Disabled`; ควรเปิดที่ [Supabase Auth Password Security](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)
- Happy path ของ Admin Login ต้องให้เจ้าของระบบกรอกข้อมูล Auth จริง จึงไม่ได้ส่งรหัสผ่านผ่านการตรวจนี้

## รูปภาพและ Asset

แพ็กเกจล่าสุดมีไฟล์ Source 12 ไฟล์ และไม่มีไฟล์ภาพ/ฟอนต์แบบแยกอยู่ในโฟลเดอร์ รูป Logo และรูปเครื่องพิมพ์ออกแบบให้บันทึกเป็น URL/ไฟล์ใน Supabase Storage bucket `ink-images` แล้วหน้าเว็บโหลดมาแสดง จึงไม่สามารถแนบไฟล์ภาพจริงที่อยู่ใน Storage มารวมกับแพ็กเกจนี้ได้จากหลักฐานที่มีในเครื่อง

ไม่พบ QR Code หรือไฟล์ภาพอื่นที่ต้องคัดลอกเป็น Static Asset ในแพ็กเกจนี้

## ข้อควรระวัง

- ห้ามใส่ Supabase Secret key หรือ `service_role` key ลงใน `docs/config.js` หรือไฟล์ที่เผยแพร่บน GitHub Pages
- ใช้ได้เฉพาะ Publishable key ฝั่ง browser ส่วนการทำงานที่มีสิทธิ์สูงต้องอยู่ฝั่ง Edge Function
- ก่อนใช้กับข้อมูลจริง ควรตรวจ schema ปัจจุบัน สำรองข้อมูล และทดสอบกรณีสิทธิ์/จำนวนคงเหลือ/การคืนหมึก
- การตรวจ syntax ในเครื่องไม่ใช่หลักฐาน Production; หลักฐาน live ที่ยืนยันแล้วคือ Supabase API/Database และ Edge Function ส่วนการตรวจ GitHub Pages รุ่น UI นี้ต้องรอหลัง commit/deploy รอบสุดท้าย

