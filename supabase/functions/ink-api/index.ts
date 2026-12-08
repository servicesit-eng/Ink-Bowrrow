const PROJECT_URL = Deno.env.get('SUPABASE_URL') || 'https://tpofcwtigzalxppdalzk.supabase.co';
function readDefaultKey(name: string) {
  try { return String(JSON.parse(Deno.env.get(name) || '{}').default || ''); }
  catch { return ''; }
}
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || readDefaultKey('SUPABASE_SECRET_KEYS');
const PUBLIC_API_KEY = Deno.env.get('SUPABASE_ANON_KEY') || readDefaultKey('SUPABASE_PUBLISHABLE_KEYS') || '';
const AUTH_API_KEY = PUBLIC_API_KEY || SERVICE_KEY;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' } });
}

function camelKey(key: string) { return key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()); }
function camel(value: any): any {
  if (Array.isArray(value)) return value.map(camel);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [camelKey(key), camel(item)]));
}
function snakeKey(key: string) { return key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()); }
function snake(value: Record<string, any>) { return Object.fromEntries(Object.entries(value).map(([key, item]) => [snakeKey(key), item])); }
function safeImageUrl(value: unknown) {
  const url = String(value || '').trim();
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error();
    return parsed.toString();
  } catch { throw new Error('ลิงก์รูปต้องเป็น URL แบบ http หรือ https'); }
}
function validateBorrowerText(value: unknown, label: string) {
  const text = String(value || '').trim();
  if (!text) throw new Error(`กรุณากรอก${label}`);
  if (!/^[A-Za-z\u0E01-\u0E2E\u0E30-\u0E3A\u0E40-\u0E4E\s]+$/u.test(text)) {
    throw new Error(`${label}ให้ใช้เฉพาะตัวอักษรไทย/อังกฤษและเว้นวรรค`);
  }
  return text;
}
function normalizeDepartmentName(value: unknown) {
  return String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}
async function validateSystemDepartment(value: unknown) {
  const requested = String(value || '').trim();
  if (!requested) throw new Error('กรุณากรอกหน่วยงาน');
  const departments = await getRows('departments', 'select=department_name&order=department_name.asc&limit=5000');
  const match = departments.find((row: any) => normalizeDepartmentName(row.department_name) === normalizeDepartmentName(requested));
  if (!match) throw new Error('กรุณาเลือกหน่วยงานจากรายการในระบบให้ครบถ้วน');
  return String(match.department_name || '').trim();
}
function normalizePrinter(row: any) {
  const printer = camel(row);
  let shortcuts = printer.shortcutsJson;
  if (typeof shortcuts === 'string') { try { shortcuts = JSON.parse(shortcuts); } catch { shortcuts = []; } }
  return { ...printer, shortcuts: Array.isArray(shortcuts) ? shortcuts : [] };
}
function newId(prefix: string) { return `${prefix}-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`; }

async function rest(path: string, options: RequestInit = {}) {
  if (!SERVICE_KEY) throw new Error('Edge Function ยังไม่มี Supabase service key ใน Secrets');
  const response = await fetch(`${PROJECT_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) throw new Error(data?.message || data?.hint || `Database request failed (${response.status})`);
  return data;
}

async function getRows(table: string, query: string) { return await rest(`${table}?${query}`) || []; }
async function writeRows(table: string, rows: any[], conflict?: string) {
  const suffix = conflict ? `?on_conflict=${encodeURIComponent(conflict)}` : '';
  return await rest(`${table}${suffix}`, {
    method: 'POST', body: JSON.stringify(rows),
    headers: { Prefer: `return=representation${conflict ? ',resolution=merge-duplicates' : ''}` },
  });
}
async function patchRows(table: string, query: string, body: any) {
  return await rest(`${table}?${query}`, { method: 'PATCH', body: JSON.stringify(body), headers: { Prefer: 'return=representation' } });
}

async function requireAdmin(request: Request) {
  const bearer = request.headers.get('Authorization') || '';
  const token = bearer.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw Object.assign(new Error('กรุณาเข้าสู่ระบบ Admin'), { status: 401 });
  if (!AUTH_API_KEY) throw Object.assign(new Error('Edge Function ยังไม่มี Supabase API key สำหรับตรวจสอบ Session'), { status: 500 });
  const response = await fetch(`${PROJECT_URL}/auth/v1/user`, {
    headers: { apikey: AUTH_API_KEY, Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw Object.assign(new Error('Session หมดอายุ กรุณาเข้าสู่ระบบใหม่'), { status: 401 });
  const user = await response.json();
  const profiles = await getRows('admin_profiles', `user_id=eq.${encodeURIComponent(user.id)}&select=user_id,username,display_name,role,is_active&limit=1`);
  const profile = profiles[0];
  if (!profile || profile.role !== 'admin' || profile.is_active !== true) {
    throw Object.assign(new Error('บัญชีนี้ไม่มีสิทธิ์ Admin หรือถูกปิดใช้งาน'), { status: 403 });
  }
  return camel({ ...profile, email: user.email });
}

async function getLogo() {
  const rows = await getRows('settings', 'select=key,value&key=in.(logoText,logoImageUrl,logoImageFileId,logoImageFileName)');
  const values = Object.fromEntries(rows.map((row: any) => [row.key, row.value]));
  return { logoText: values.logoText || 'INK', imageUrl: values.logoImageUrl || 'https://img2.pic.in.th/Dontum-Logo.png', imageFileId: values.logoImageFileId || '', imageFileName: values.logoImageFileName || '' };
}

async function publicData(selectedInkId: string) {
  const [inks, printers, mappings, employees, departments, logo] = await Promise.all([
    getRows('inks', 'select=*&is_active=eq.true&order=ink_name.asc'),
    getRows('printers', 'select=*&is_active=eq.true&order=sort_order.asc,printer_name.asc'),
    getRows('printer_inks', 'select=*&is_active=eq.true&order=sort_order.asc'),
    getRows('employees', 'select=employee_id,full_name&is_active=eq.true&order=full_name.asc'),
    getRows('departments', 'select=department_code,department_name&order=department_name.asc'),
    getLogo(),
  ]);
  const activePrinters = printers.map(normalizePrinter);
  const printerIds = new Set(activePrinters.map((row: any) => row.printerId));
  const activeMappings = mappings.filter((row: any) => printerIds.has(row.printer_id)).map(camel);
  const activeInks = inks.map(camel);
  return {
    ok: true, inks: activeInks, printers: activePrinters, printerMappings: activeMappings,
    employees: employees.map(camel), departments: departments.map(camel),
    selectedInkId: activeInks.some((row: any) => row.inkId === selectedInkId) ? selectedInkId : '',
    logo, serverTime: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' }),
  };
}

async function adminData(admin: any) {
  const [inks, printers, mappings, transactions, items, returns, audit, notifications, logo] = await Promise.all([
    getRows('inks', 'select=*&order=ink_name.asc&limit=2000'),
    getRows('printers', 'select=*&order=sort_order.asc&limit=1000'),
    getRows('printer_inks', 'select=*&order=sort_order.asc&limit=5000'),
    getRows('transactions', 'select=*&order=tx_date.desc&limit=2000'),
    getRows('transaction_items', 'select=*&limit=10000'),
    getRows('returned_inks', 'select=*&order=return_date.desc&limit=2000'),
    getRows('audit_log', 'select=*&order=timestamp.desc&limit=2000'),
    getRows('notification_settings', 'select=*&order=email.asc&limit=1000'),
    getLogo(),
  ]);
  const toUi = (rows: any[]) => rows.map(camel);
  const uiInks = toUi(inks), uiPrinters = printers.map(normalizePrinter), uiMappings = toUi(mappings);
  const uiTransactions = toUi(transactions), uiItems = toUi(items), uiReturns = toUi(returns), uiAudit = toUi(audit);
  const itemGroups = new Map<string, any[]>();
  for (const item of uiItems) itemGroups.set(item.txId, [...(itemGroups.get(item.txId) || []), item]);
  const recentTransactions = uiTransactions.slice(0, 100).map((tx: any) => {
    const txItems = itemGroups.get(tx.txId) || [];
    return {
      ...tx,
      printerName: tx.printerName || '—',
      isCancelled: Boolean(tx.cancelledAt),
      isCorrected: Boolean(tx.correctedAt),
      totalBorrowQty: tx.borrowQty || txItems.reduce((sum: number, item: any) => sum + Number(item.borrowQty || 0), 0),
      items: txItems.map((item: any) => ({ ...item, isCorrected: Boolean(item.correctedAt) })),
    };
  });
  const activeInks = uiInks.filter((ink: any) => ink.isActive);
  const inkById = new Map(uiInks.map((ink: any) => [ink.inkId, ink]));
  const incompleteReturnItems: any[] = [];
  for (const transaction of uiTransactions) {
    if (transaction.action !== 'EXCHANGE' || transaction.cancelledAt) continue;
    const transactionItems = itemGroups.get(transaction.txId) || [];
    const itemsToCheck = transactionItems.length ? transactionItems : [transaction];
    for (const item of itemsToCheck) {
      const inkId = item.inkId || transaction.borrowInkId;
      const ink = inkById.get(inkId);
      const borrowQty = Number(item.borrowQty || transaction.borrowQty || 0);
      const returnQty = Number(item.returnQty ?? transaction.returnQty ?? 0);
      if (borrowQty > 0 && ink?.returnRequired && returnQty < 1) {
        incompleteReturnItems.push({
          txId: transaction.txId,
          txDate: transaction.txDate,
          inkId,
          inkName: item.inkName || transaction.borrowInkName || ink.inkName,
          borrowerName: transaction.borrowerName,
          department: transaction.department,
          printerName: transaction.printerName,
        });
      }
    }
  }
  const lowStockItems = activeInks.filter((ink: any) => Number(ink.stockQty) <= Number(ink.minQty)).sort((a: any, b: any) => Number(a.stockQty) - Number(b.stockQty));
  const negativeStockItems = uiInks.filter((ink: any) => Number(ink.stockQty) < 0);
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  const todayRows = uiTransactions.filter((tx: any) => String(tx.txDate || '').slice(0, 10) === todayKey && !tx.cancelledAt);
  const usage: Record<string, number> = {};
  uiTransactions.filter((tx: any) => tx.action === 'EXCHANGE' && !tx.cancelledAt).forEach((tx: any) => {
    const month = String(tx.txDate || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(month)) usage[month] = (usage[month] || 0) + Number(tx.totalBorrowQty || tx.borrowQty || 0);
  });
  const printerIds = new Set(uiPrinters.filter((p: any) => p.isActive).map((p: any) => p.printerId));
  const mappedInks = new Set(uiMappings.filter((m: any) => m.isActive && printerIds.has(m.printerId)).map((m: any) => m.inkId));
  return {
    ok: true, currentAdmin: admin, logo,
    stats: {
      totalTypes: uiInks.length, activeTypes: activeInks.length,
      totalStock: activeInks.reduce((sum: number, ink: any) => sum + Number(ink.stockQty || 0), 0),
      lowStockCount: lowStockItems.length, transactionCount: uiTransactions.length,
      returnedCount: uiReturns.length, returnedQtyTotal: uiReturns.filter((r: any) => !r.isVoided).reduce((sum: number, r: any) => sum + Number(r.qty || 0), 0),
    },
    inks: uiInks, legacyPrinterImages: uiInks.filter((ink: any) => ink.printerImageUrl).map((ink: any) => ({ inkName: ink.inkName, imageUrl: ink.printerImageUrl, imageFileId: ink.printerImageFileId, imageFileName: ink.printerImageFileName })),
    printers: uiPrinters, printerMappings: uiMappings, transactionItems: uiItems,
    configurationWarnings: {
      printersWithoutInks: uiPrinters.filter((p: any) => p.isActive && !uiMappings.some((m: any) => m.printerId === p.printerId && m.isActive)).map((p: any) => p.printerName),
      inksWithoutPrinters: activeInks.filter((ink: any) => !mappedInks.has(ink.inkId)).map((ink: any) => ink.inkName),
    },
    recentTransactions, recentReturns: uiReturns.filter((r: any) => !r.isVoided).slice(0, 20), recentAuditLogs: uiAudit.slice(0, 30),
    notificationEmails: toUi(notifications).filter((r: any) => r.isActive).map((r: any) => r.email),
    dashboard: {
      latestIncoming: recentTransactions.slice(0, 8),
      today: { date: todayKey, transactionCount: todayRows.length, borrowQty: todayRows.reduce((s: number, tx: any) => s + Number(tx.totalBorrowQty || tx.borrowQty || 0), 0), returnQty: todayRows.reduce((s: number, tx: any) => s + Number(tx.returnQty || 0), 0), transactions: todayRows.slice(0, 20) },
      lowStockItems, alerts: { negativeStockItems, incompleteReturnItems },
      monthlyUsage: Object.keys(usage).sort().slice(-6).map(month => ({ month, qty: usage[month] })),
    },
  };
}

async function writeAudit(admin: any, action: string, target: string, details: string) {
  await writeRows('audit_log', [{ log_id: newId('LOG'), timestamp: new Date().toISOString(), username: admin.username, action, target, details }]);
}

async function uploadImage(payload: any, admin: any, type: 'ink' | 'printer') {
  const match = String(payload.dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('ข้อมูลรูปภาพไม่ถูกต้อง');
  const mime = match[1];
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) throw new Error('รองรับไฟล์ PNG, JPG, WEBP หรือ GIF');
  const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
  if (bytes.byteLength > 5 * 1024 * 1024) throw new Error('รูปภาพต้องมีขนาดไม่เกิน 5 MB');
  const ext = mime.split('/')[1].replace('jpeg', 'jpg');
  const path = `${type}/${encodeURIComponent(payload.inkId || payload.printerId || 'asset')}/${crypto.randomUUID()}.${ext}`;
  const response = await fetch(`${PROJECT_URL}/storage/v1/object/ink-images/${path}`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': mime, 'x-upsert': 'false' }, body: bytes,
  });
  if (!response.ok) throw new Error('อัปโหลดรูปไม่สำเร็จ กรุณาตรวจ Storage bucket ink-images');
  const imageUrl = `${PROJECT_URL}/storage/v1/object/public/ink-images/${path}`;
  await writeAudit(admin, type === 'printer' ? 'UPLOAD_PRINTER_IMAGE' : 'UPLOAD_INK_IMAGE', String(payload.inkId || payload.printerId || ''), String(payload.fileName || ''));
  return { ok: true, imageUrl, imageFileName: payload.fileName || '' };
}

async function handleAction(action: string, args: any[], request: Request) {
  if (action === 'getPublicData') return await publicData(String(args[0] || ''));
  if (action === 'submitPrinterTransaction') {
    const transaction = args[0] || {};
    transaction.borrowerName = validateBorrowerText(transaction.borrowerName, 'ชื่อผู้ทำรายการ');
    transaction.department = await validateSystemDepartment(transaction.department);
    const result = await rest('rpc/submit_printer_transaction', { method: 'POST', body: JSON.stringify({ p_payload: args[0] || {} }) });
    return result;
  }

  if (['createBackupNow', 'setupDailyBackupTrigger', 'setupDailyNotificationTrigger', 'previewInkV2Migration', 'migrateInkV2Data', 'unlockAdminLogin', 'forceUnlockLogin', 'forceUnlockAllLogins'].includes(action)) {
    throw Object.assign(new Error('ฟังก์ชันนี้ยังอยู่ใน Google Apps Script เดิม ไม่ได้ย้ายมาที่ Supabase'), { status: 410 });
  }

  const admin = await requireAdmin(request);
  const payload = args[0] || {};
  if (action === 'getAdminData') return await adminData(admin);
  if (action === 'cancelPrinterTransaction' || action === 'cancelTransaction') {
    return await rest(`rpc/${action === 'cancelTransaction' ? 'cancel_legacy_transaction' : 'cancel_printer_transaction'}`, {
      method: 'POST',
      body: JSON.stringify({ p_tx_id: String(payload.txId || ''), p_reason: String(payload.reason || ''), p_username: admin.username }),
    });
  }
  if (action === 'correctPrinterTransactionItem') {
    return await rest('rpc/correct_printer_transaction_item', {
      method: 'POST',
      body: JSON.stringify({
        p_item_id: String(payload.itemId || ''), p_new_borrow_qty: Number(payload.newBorrowQty),
        p_new_return_qty: Number(payload.newReturnQty || 0), p_reason: String(payload.reason || ''), p_username: admin.username,
      }),
    });
  }
  if (action === 'correctTransaction') {
    const hasReturnQty = payload.newReturnQty !== '' && payload.newReturnQty !== null && payload.newReturnQty !== undefined;
    return await rest('rpc/correct_legacy_transaction', {
      method: 'POST',
      body: JSON.stringify({
        p_tx_id: String(payload.txId || ''), p_new_borrow_qty: Number(payload.newBorrowQty),
        p_new_return_qty: hasReturnQty ? Number(payload.newReturnQty) : null,
        p_reason: String(payload.reason || ''), p_username: admin.username,
      }),
    });
  }
  if (action === 'addInk') {
    const row = snake({ ...payload, imageUrl: safeImageUrl(payload.imageUrl), inkId: payload.inkId || newId('INK'), isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    const rows = await writeRows('inks', [row]); await writeAudit(admin, 'ADD_INK', row.ink_id, `เพิ่มหมึก ${row.ink_name}`);
    return { ok: true, message: 'เพิ่มชนิดหมึกสำเร็จ', ink: camel(rows[0]) };
  }
  if (action === 'updateInk') {
    const row = snake({ ...payload, imageUrl: safeImageUrl(payload.imageUrl), updatedAt: new Date().toISOString() });
    await patchRows('inks', `ink_id=eq.${encodeURIComponent(payload.inkId)}`, row); await writeAudit(admin, 'UPDATE_INK', payload.inkId, `แก้ไข ${payload.inkName || ''}`);
    return { ok: true, message: 'บันทึกข้อมูลหมึกสำเร็จ' };
  }
  if (action === 'updateInks') {
    const rows = args[0]; if (!Array.isArray(rows) || !rows.length) throw new Error('ไม่มีรายการหมึกสำหรับบันทึก');
    return await rest('rpc/admin_update_inks_bulk', {
      method: 'POST',
      body: JSON.stringify({ p_rows: rows.map((row: any) => snake({ ...row, imageUrl: safeImageUrl(row.imageUrl) })), p_username: admin.username }),
    });
  }
  if (action === 'addInkRefillSet') {
    const colors = [{ code: 'K', color: '#252525' }, { code: 'C', color: '#06b6d4' }, { code: 'M', color: '#d9468f' }, { code: 'Y', color: '#eab308' }];
    const rows = colors.map(c => ({ ink_id: newId('INK'), ink_name: `${payload.baseName} ${c.code}`, stock_qty: Number(payload.stockQty || 0), min_qty: Number(payload.minQty || 0), is_active: true, category: 'REFILL_INK', color_code: c.code, unit: payload.unit || 'ขวด', ink_color: c.color, printer_color: c.color }));
    await writeRows('inks', rows); await writeAudit(admin, 'ADD_REFILL_INK_SET', '', `สร้างชุด ${payload.baseName}`);
    return { ok: true, message: 'สร้างชุดหมึกเติมสำเร็จ' };
  }
  if (action === 'savePrinter') {
    const row = snake({ ...payload, imageUrl: safeImageUrl(payload.imageUrl), printerId: payload.printerId || newId('PRN'), updatedAt: new Date().toISOString() });
    const rows = await writeRows('printers', [row], 'printer_id'); await writeAudit(admin, 'SAVE_PRINTER', row.printer_id, row.printer_name || '');
    return { ok: true, message: 'บันทึกเครื่องพิมพ์สำเร็จ', printer: camel(rows[0]) };
  }
  if (action === 'savePrinterMappings') {
    const printerId = payload.printerId; const ids = Array.isArray(payload.inkIds) ? payload.inkIds : [];
    await patchRows('printer_inks', `printer_id=eq.${encodeURIComponent(printerId)}`, { is_active: false, updated_at: new Date().toISOString() });
    if (ids.length) await writeRows('printer_inks', ids.map((inkId: string, index: number) => ({ printer_id: printerId, ink_id: inkId, sort_order: index + 1, is_active: true, updated_at: new Date().toISOString() })), 'printer_id,ink_id');
    await writeAudit(admin, 'UPDATE_PRINTER_INKS', printerId, `จับคู่หมึก ${ids.length} ชนิด`);
    return { ok: true, message: 'บันทึกการจับคู่แล้ว' };
  }
  if (action === 'savePrinterShortcuts') {
    await patchRows('printers', `printer_id=eq.${encodeURIComponent(payload.printerId)}`, { shortcuts_json: payload.shortcuts || [], updated_at: new Date().toISOString() });
    await writeAudit(admin, 'UPDATE_PRINTER_SHORTCUTS', payload.printerId, 'ปรับปุ่มลัด');
    return { ok: true, message: 'บันทึกปุ่มลัดแล้ว' };
  }
  if (action === 'updateSiteLogo') {
    const rows = [
      { key: 'logoText', value: payload.logoText || 'INK' }, { key: 'logoImageUrl', value: safeImageUrl(payload.imageUrl) },
      { key: 'logoImageFileId', value: payload.imageFileId || '' }, { key: 'logoImageFileName', value: payload.imageFileName || '' },
    ];
    await writeRows('settings', rows, 'key'); await writeAudit(admin, 'UPDATE_LOGO', '', `เปลี่ยน Logo ${payload.logoText || 'INK'}`);
    return { ok: true, message: 'บันทึก Logo สำเร็จ', logo: await getLogo() };
  }
  if (action === 'addNotificationEmail') {
    const email = String(args[0] || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
    await writeRows('notification_settings', [{ setting_id: newId('MAIL'), email, is_active: true, created_by: admin.username }]);
    await writeAudit(admin, 'ADD_NOTIFICATION_EMAIL', email, 'เพิ่มอีเมลแจ้งเตือน');
    return { ok: true, emails: (await getRows('notification_settings', 'select=email,is_active&is_active=eq.true')).map((r: any) => r.email) };
  }
  if (action === 'removeNotificationEmail') {
    const email = String(args[0] || '').trim().toLowerCase();
    await patchRows('notification_settings', `email=eq.${encodeURIComponent(email)}`, { is_active: false, updated_at: new Date().toISOString() });
    await writeAudit(admin, 'REMOVE_NOTIFICATION_EMAIL', email, 'ปิดอีเมลแจ้งเตือน');
    return { ok: true, emails: (await getRows('notification_settings', 'select=email,is_active&is_active=eq.true')).map((r: any) => r.email) };
  }
  if (action === 'uploadInkImage') return await uploadImage(payload, admin, 'ink');
  if (action === 'uploadPrinterImage') return await uploadImage(payload, admin, 'printer');
  if (action === 'recordAdminPasswordChange') {
    await writeAudit(admin, 'CHANGE_PASSWORD', admin.username, 'เปลี่ยนรหัสผ่านผ่าน Supabase Auth');
    return { ok: true, message: 'เปลี่ยนรหัสผ่าน Supabase สำเร็จ' };
  }
  throw Object.assign(new Error(`ยังไม่ได้ย้าย API: ${action}`), { status: 501 });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  try {
    const body = await request.json();
    const action = String(body.action || '');
    if (!action) return json({ ok: false, error: 'Missing action' }, 400);
    const result = await handleAction(action, Array.isArray(body.args) ? body.args : [], request);
    return json(result ?? { ok: true });
  } catch (error: any) {
    return json({ ok: false, error: String(error?.message || error) }, Number(error?.status || 400));
  }
});
