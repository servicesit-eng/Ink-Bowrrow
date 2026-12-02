# ระบบยืม-คืนหมึก: GitHub Pages + Supabase

แพ็กเกจนี้แยกหน้าเว็บแบบ static ออกจาก Google Apps Script แล้ว หน้าเว็บเรียก Supabase Edge Function `ink-api`; กุญแจลับอยู่ฝั่ง Supabase เท่านั้น

## ไฟล์

- `docs/index.html`, `docs/styles.css`, `docs/app.js`, `docs/config.js` — หน้าเว็บและการตั้งค่าฝั่ง browser
- `supabase/functions/ink-api/index.ts` — API สำหรับข้อมูลสาธารณะและ Admin
- `supabase/migrations/` — SQL ที่ต้องรันตามลำดับ
- `supabase/config.toml` — ตั้งค่าให้ Edge Function ตรวจสิทธิ์ในโค้ดด้วย Supabase Auth และ `admin_profiles`
- `GAS-LEGACY.md` — ขอบเขตฟังก์ชันที่ยังคงใช้จาก Google Apps Script เดิม

## ตั้งค่า Supabase

1. ตรวจว่าตารางมีโครงสร้างตาม `supabase/reference/initial-schema.sql` (ไฟล์นี้เป็นตัวอย่างโครงสร้างเดิม **ห้ามรันซ้ำ** หากสร้างตารางไว้แล้ว) จากนั้นเปิด SQL Editor ของโปรเจกต์ `tpofcwtigzalxppdalzk` แล้วรันไฟล์ใน `supabase/migrations/` ตามลำดับเลขชื่อไฟล์ `202612020001` แล้ว `202612020002`
2. ใน Storage สร้าง bucket ชื่อ `ink-images` และตั้งเป็น Public เพื่อให้ browser แสดงรูปได้ การอัปโหลดผ่าน API จำกัดชนิดเป็น PNG/JPG/WEBP/GIF และไม่เกิน 5 MB
3. ติดตั้ง Supabase CLI แล้วเปิด PowerShell ในโฟลเดอร์นี้ จากนั้นเชื่อมโครงการและ deploy function:

   ```powershell
   supabase link --project-ref tpofcwtigzalxppdalzk
   supabase functions deploy ink-api
   ```

   ไฟล์ `supabase/config.toml` ระบุ `verify_jwt = false` เพราะ function ตรวจ token ผ่าน Supabase Auth เอง แล้วตรวจ `admin_profiles.is_active` และ role ก่อนทุกคำสั่ง Admin
4. ตรวจ `docs/config.js` ให้เป็น **Publishable key** (หรือ anon key แบบเดิม) จาก Supabase Project Settings → API Keys ค่านี้เป็น public สำหรับ browser ได้ ห้ามใส่ Secret key หรือ `service_role` key ในไฟล์เว็บ
5. ตั้งค่า Auth URL Configuration ให้ `Site URL` และ `Redirect URLs` ครอบคลุม URL GitHub Pages ของ repository เช่น `https://ชื่อบัญชี.github.io/ชื่อ-repo/`.

## เผยแพร่ GitHub Pages

1. สร้างหรือเปิด repository ส่วนตัว/สาธารณะตามนโยบายข้อมูลของหน่วยงาน
2. วางโฟลเดอร์และไฟล์ทั้งหมดในแพ็กเกจนี้ไว้ที่ราก repository โดยคงโฟลเดอร์ `docs/` และ `supabase/` ไว้
3. ใน GitHub ไปที่ Settings → Pages แล้วเลือก deploy จาก branch หลักและโฟลเดอร์ `/docs` จากนั้นเปิด URL ที่ GitHub แสดง
4. ทดสอบบนมือถือและ PC หลังตั้งค่า key, function และ migrations ครบแล้ว

หน้า static และไฟล์ `config.js` จะถูกดาวน์โหลดได้โดยผู้เข้าชม จึงต้องมีเฉพาะ Publishable key เท่านั้น ห้ามใช้ Secret/service-role key ใน browser ความปลอดภัยของข้อมูลเขียนขึ้นกับการตรวจ Auth/role ใน Edge Function และ SQL permissions ซึ่งแพ็กเกจนี้ตั้งให้ RPC ที่แก้ธุรกรรมเรียกได้เฉพาะ `service_role`

## ส่วนที่ย้ายแล้วในแพ็กเกจนี้

- อ่านสต๊อก, เครื่องพิมพ์, การจับคู่หมึก, รายชื่อพนักงานและแผนก
- บันทึกการยืม-คืนแบบ atomic และปรับสต๊อกใน transaction เดียว
- Admin login ด้วย Supabase Auth, อ่านข้อมูล Admin, แก้ไขชนิดหมึก/เครื่องพิมพ์/การจับคู่, รูปภาพ, Logo และรายชื่อผู้รับแจ้งเตือน
- ประวัติ Audit, แก้ไขรายการ และยกเลิกรายการ พร้อมคืนสต๊อกผ่าน SQL RPC

## ฟังก์ชันที่ยังอยู่ใน GAS เดิม

- Backup Google Sheets ไป Google Drive และ Trigger ที่เกี่ยวข้อง
- Preview/Migrate ข้อมูล legacy ของ Google Sheets
- ตั้ง Trigger แจ้งเตือนรายวันของ GAS
- ปลดล็อกบัญชี Login ของระบบ GAS เดิม

หน้า GitHub Pages จะไม่เรียกฟังก์ชันเหล่านี้ และจะไม่เขียน Google Sheets เพื่อป้องกันข้อมูลสองแหล่งไม่ตรงกัน

## ยังต้องตั้งค่า/ย้ายเพิ่ม

- ระบบส่งอีเมลอัตโนมัติยังไม่ถูกเชื่อมกับผู้ให้บริการอีเมล รายชื่อที่บันทึกในหน้านี้จึงยังไม่ทำให้มีการส่งจริง
- ระบบอีเมลอัตโนมัติจริงยังต้องเชื่อมผู้ให้บริการอีเมลหรือระบบ Trigger ที่เหมาะสม
- ต้องตรวจข้อมูลจริงในตาราง Supabase และยืนยันว่า `admin_profiles` เชื่อมกับ Auth user ของ `service.dontum@gmail.com` และ `is_active=true`
- ไฟล์นี้ยังไม่ได้ deploy ไปยัง GitHub หรือ Supabase โดยอัตโนมัติ และยังไม่ได้ทดสอบกับฐานข้อมูลจริง

## ตรวจสอบก่อนใช้งานจริง

- ล็อกอินผิด/บัญชีที่ไม่ใช่ Admin ต้องเข้าถึงคำสั่ง Admin ไม่ได้
- ผู้ใช้ทั่วไปบันทึกรายการได้เฉพาะหมึกที่ active และจับคู่กับเครื่องพิมพ์นั้น; stock ติดลบไม่ได้
- `return_required=true` ต้องคืนอย่างน้อยหนึ่งชิ้น; `return_same_type=true` ต้องเป็นชนิดเดียวกับที่ยืม
- Admin แก้จำนวน/ยกเลิกรายการแล้วต้องเห็น stock, ประวัติ และ Audit Log เปลี่ยนตาม
- ใช้ข้อมูลทดสอบก่อนเปิดใช้งานกับข้อมูลจริง และเปิด backup ของฐานข้อมูลก่อนการตัดระบบเดิม

## ตรวจ syntax ในเครื่อง

จากโฟลเดอร์รากของแพ็กเกจ ให้รัน:

```powershell
node --check docs/app.js
node --check docs/config.js
```

การตรวจดังกล่าวเป็นการตรวจไฟล์ในเครื่องเท่านั้น ไม่ใช่หลักฐานว่า Edge Function ถูก deploy หรือว่าการเชื่อมต่อฐานข้อมูล Production ใช้งานได้แล้ว
