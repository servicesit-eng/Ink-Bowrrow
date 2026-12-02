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
- Branch สำหรับชุดร่างเดิม: `codex/ink-pages-draft` — พบ branch นี้ใน repository; แพ็กเกจนี้เตรียมรวมขึ้น branch หลักหลังตรวจสอบ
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
| `supabase/reference/initial-schema.sql` | ตัวอย่าง schema อ้างอิง ไม่ควรรันซ้ำบนฐานที่มีตารางอยู่แล้ว |
| `supabase/config.toml` | การตั้งค่า Edge Function |
| `README.md` | วิธีตั้งค่าและเผยแพร่ฉบับเต็ม |
| `.gitignore` | รายการไฟล์ที่ไม่ควรส่งเข้า Git |

## ความสามารถที่มีในชุดไฟล์

- User ดูรายการหมึก เครื่องพิมพ์ และจำนวนคงเหลือ
- บันทึกการยืม/คืน โดยใช้ SQL RPC เพื่อรวมการตรวจสอบและปรับ stock เป็นชุดเดียว
- Admin เข้าระบบผ่าน Supabase Auth และตรวจ role/สถานะจาก `admin_profiles`
- จัดการชนิดหมึก เครื่องพิมพ์ การจับคู่หมึก รูปภาพ Logo และข้อมูลประกอบ
- ดูประวัติและ Audit Log รวมถึงเครื่องมือแก้ไขหรือยกเลิกรายการตามสิทธิ์ Admin

## สถานะการตั้งค่าที่ยังต้องตรวจ

- `docs/config.js` ใส่ URL และ Publishable key ของโปรเจกต์เป้าหมายแล้ว; ห้ามแทนด้วย Secret/service-role key
- ใน README กำหนดให้รัน migrations ตามลำดับ แต่สถานะการ deploy ล่าสุดของ migrations และ Edge Function ยังไม่มีหลักฐานยืนยันในชุดไฟล์นี้
- มี Storage bucket `ink-images` แล้ว; การอัปโหลดให้ Edge Function ใช้ service key และการอ่านใช้ public object URL
- ต้องตั้งค่า Supabase Auth Site URL และ Redirect URLs ให้ตรงกับ URL จริงของ GitHub Pages
- ต้องตรวจบัญชี Admin ใน Auth และ `admin_profiles` ว่าผูก user ID และเปิดใช้งานถูกต้อง
- Edge Function และ migration ผ่านการ deploy/ตรวจสอบบนโปรเจกต์เป้าหมายแล้ว; เหลือรวม branch เข้า `main` และตั้ง GitHub Pages เป็น `/docs`

## รูปภาพและ Asset

แพ็กเกจล่าสุดมีไฟล์ Source 12 ไฟล์ และไม่มีไฟล์ภาพ/ฟอนต์แบบแยกอยู่ในโฟลเดอร์ รูป Logo และรูปเครื่องพิมพ์ออกแบบให้บันทึกเป็น URL/ไฟล์ใน Supabase Storage bucket `ink-images` แล้วหน้าเว็บโหลดมาแสดง จึงไม่สามารถแนบไฟล์ภาพจริงที่อยู่ใน Storage มารวมกับแพ็กเกจนี้ได้จากหลักฐานที่มีในเครื่อง

ไม่พบ QR Code หรือไฟล์ภาพอื่นที่ต้องคัดลอกเป็น Static Asset ในแพ็กเกจนี้

## ข้อควรระวัง

- ห้ามใส่ Supabase Secret key หรือ `service_role` key ลงใน `docs/config.js` หรือไฟล์ที่เผยแพร่บน GitHub Pages
- ใช้ได้เฉพาะ Publishable key ฝั่ง browser ส่วนการทำงานที่มีสิทธิ์สูงต้องอยู่ฝั่ง Edge Function
- ก่อนใช้กับข้อมูลจริง ควรตรวจ schema ปัจจุบัน สำรองข้อมูล และทดสอบกรณีสิทธิ์/จำนวนคงเหลือ/การคืนหมึก
- ไฟล์นี้เป็นชุดเตรียมย้ายระบบ ไม่ใช่หลักฐานว่าระบบได้ Deploy หรือผ่านการทดสอบบน Production แล้ว

