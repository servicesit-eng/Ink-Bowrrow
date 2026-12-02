# ขอบเขต Google Apps Script เดิม

ชุด GitHub Pages นี้ใช้ Supabase เป็นแหล่งข้อมูลหลักและไม่เขียน Google Sheets ในการทำงานปกติ

ฟังก์ชันต่อไปนี้ยังคงอยู่ใน GAS เดิม เพราะผูกกับ Google Sheets, Google Drive หรือ Trigger ของ Apps Script:

- `setupDailyBackupTrigger`
- `removeDailyBackupTrigger`
- `runScheduledBackup`
- `createBackupNow`
- `previewInkV2Migration`
- `migrateInkV2Data`
- `setupDailyNotificationTrigger`
- `unlockAdminLogin`
- `forceUnlockLogin`
- `forceUnlockAllLogins`

อย่านำค่า `DEFAULT_ADMIN_PASSWORD` หรือรหัสผ่านจาก `AdminUsers` ไปใส่ใน GitHub Pages, Git repository, URL, log หรือไฟล์ config ฝั่ง browser ระบบใหม่ใช้ Supabase Auth และตรวจสิทธิ์จาก `admin_profiles` แทน

หากต้องใช้เครื่องมือ legacy ให้เปิดหน้า GAS เดิมโดยตรง และตรวจสอบว่าได้สำรองข้อมูลก่อนการ migration หรือการแก้ไขข้อมูลจำนวนมากแล้ว
