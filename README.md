# ระบบยืม-คืนหมึก: GitHub Pages + Supabase

แพ็กเกจนี้แยกหน้าเว็บแบบ static ออกจาก Google Apps Script แล้ว หน้าเว็บเรียก Supabase Edge Function `ink-api`; กุญแจลับอยู่ฝั่ง Supabase เท่านั้น

## เผยแพร่ GitHub Pages

1. Repository ที่ส่งมอบคือ `https://github.com/servicesit-eng/Ink-Bowrrow`
2. สาขา `main` มีโฟลเดอร์ `docs/` และ `supabase/` ครบแล้ว
3. GitHub Pages ตั้งเป็น branch `main` และโฟลเดอร์ `/docs` แล้ว: `https://servicesit-eng.github.io/Ink-Bowrrow/`
4. หากนำแพ็กเกจไปใช้กับ repository อื่น ให้ตั้ง Pages เป็น branch หลัก + `/docs` เช่นเดียวกัน
