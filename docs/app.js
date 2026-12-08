(function () {
  'use strict';

  /*
   * Client application
   * ------------------------------------------------------------
   * โค้ดส่วนนี้ตั้งใจให้เป็น JavaScript ชั้นเดียวหลังถูกฝังใน Index.html
   * ไม่มีการเขียนทับทั้งเอกสาร และไม่มี inline event handler เพื่อให้ทำงานได้
   * เหมือนกันใน Test deployment (/dev), Web app (/exec) และมือถือ
   */
  var body = document.body;
  var pageQuery = new URLSearchParams(window.location.search);
  var initialInkId = (body ? String(body.getAttribute('data-initial-ink-id') || '') : '') || pageQuery.get('inkId') || '';
  var initialPage = body && body.getAttribute('data-initial-page') === 'admin' || pageQuery.get('page') === 'admin' ? 'admin' : 'form';
  var DEFAULT_COLOR = '#0f9f8f';
  var ADMIN_SESSION_KEY = 'INK_ADMIN_SESSION_V1';
  var PUBLIC_SNAPSHOT_KEY = 'INK_PUBLIC_SNAPSHOT_V1';
  var PUBLIC_SNAPSHOT_MAX_AGE_MS = 120000;
  var SERVER_CALL_TIMEOUT_MS = 30000;
  var loadingDepth = 0;
  var toastTimer = null;
  var transactionSuccessTimer = null;
  var supabaseConfig = window.INK_SUPABASE_CONFIG || {};
  var supabaseClient = null;
  try {
    if (window.supabase && typeof window.supabase.createClient === 'function' &&
        supabaseConfig.url && supabaseConfig.publishableKey) {
      supabaseClient = window.supabase.createClient(supabaseConfig.url, supabaseConfig.publishableKey);
    }
  } catch (error) {
    // Public user actions use fetch directly; only Admin Auth needs this client.
    supabaseClient = null;
  }

  var state = {
    page: initialPage,
    adminTab: 'overview',
    inks: [],
    printers: [],
    printerMappings: [],
    selectedPrinterId: '',
    pendingPrinterImage: null,
    pendingTransactionPayload: null,
    selectedInkId: initialInkId,
    logo: null,
    adminToken: '',
    adminVerified: false,
    adminLoading: false,
    adminData: null,
    transactionById: {},
    transactionItemById: {}
  };

  function $(id) { return document.getElementById(id); }

  function text(id, value) {
    var node = $(id);
    if (node) node.textContent = value === null || value === undefined ? '' : String(value);
  }

  function addClass(id, className, enabled) {
    var node = $(id);
    if (node) node.classList.toggle(className, Boolean(enabled));
  }

  function safeStorageGet(storage, key) {
    if (!storage) return null;
    try { return storage.getItem(key); } catch (error) { return null; }
  }

  function safeStorageSet(storage, key, value) {
    if (!storage) return;
    try { storage.setItem(key, value); } catch (error) {}
  }

  function safeStorageRemove(storage, key) {
    if (!storage) return;
    try { storage.removeItem(key); } catch (error) {}
  }

  function getLocalStorage() {
    try { return window.localStorage; } catch (error) { return null; }
  }

  function normalizeError(error) {
    if (error && error.message) return new Error(String(error.message));
    if (typeof error === 'string') return new Error(error);
    return new Error('ไม่สามารถติดต่อ Server ได้');
  }

  function showToast(message, type) {
    var toast = $('toast');
    if (!toast) return;
    toast.textContent = String(message || '');
    toast.className = 'toast show' + (type ? ' ' + type : '');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { toast.classList.remove('show'); }, 4200);
  }

  function showTransactionSuccess() {
    var modal = $('transactionSuccessModal');
    if (!modal) { showToast('บันทึกรายการสำเร็จ', 'success'); return; }
    var toast = $('toast');
    if (toast) toast.classList.remove('show');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = null;
    addClass('transactionSuccessModal', 'show', true);
    if (transactionSuccessTimer) window.clearTimeout(transactionSuccessTimer);
    var closeButton = $('closeTransactionSuccessBtn');
    if (closeButton) closeButton.focus();
    transactionSuccessTimer = window.setTimeout(closeTransactionSuccess, 3000);
  }

  function closeTransactionSuccess() { closeTransactionReview();
    addClass('transactionSuccessModal', 'show', false);
    if (transactionSuccessTimer) window.clearTimeout(transactionSuccessTimer);
    transactionSuccessTimer = null; switchPage('form'); window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function setLoading(loading) {
    loadingDepth = loading ? loadingDepth + 1 : Math.max(0, loadingDepth - 1);
    addClass('loading', 'show', loadingDepth > 0);
  }

  function callServer(functionName, args) {
    var callArgs = Array.isArray(args) ? args.slice() : [];
    var publicActions = { getPublicData: true, submitPrinterTransaction: true };
    var legacyGasActions = {
      createBackupNow: true,
      setupDailyBackupTrigger: true,
      setupDailyNotificationTrigger: true,
      previewInkV2Migration: true,
      migrateInkV2Data: true,
      unlockAdminLogin: true,
      forceUnlockLogin: true,
      forceUnlockAllLogins: true
    };
    if (legacyGasActions[functionName]) {
      return Promise.reject(new Error('ฟังก์ชันนี้ยังอยู่ใน Google Apps Script เดิม ไม่ได้เรียกจาก GitHub Pages'));
    }
    if (!publicActions[functionName] && callArgs.length && callArgs[0] === state.adminToken) callArgs.shift();
    if (!supabaseConfig.url || !supabaseConfig.publishableKey) return Promise.reject(new Error('กรุณาตั้งค่า URL และ Publishable key ใน config.js'));

    function sendRequest(session) {
      var headers = { 'Content-Type': 'application/json', apikey: supabaseConfig.publishableKey };
      if (session && session.access_token) headers.Authorization = 'Bearer ' + session.access_token;
      var controller = new AbortController();
      var timer = window.setTimeout(function () { controller.abort(); }, SERVER_CALL_TIMEOUT_MS);
      return window.fetch(supabaseConfig.url.replace(/\/+$/, '') + '/functions/v1/ink-api', {
        method: 'POST', headers: headers, signal: controller.signal,
        body: JSON.stringify({ action: functionName, args: callArgs })
      }).then(function (response) {
        return response.json().catch(function () { throw new Error('API ตอบกลับข้อมูลไม่ถูกต้อง'); }).then(function (result) {
          if (!response.ok || result.ok === false) throw new Error(result.error || 'เรียก API ไม่สำเร็จ');
          return result;
        });
      }).catch(function (error) {
        if (error && error.name === 'AbortError') throw new Error('Server ใช้เวลานานเกินไป กรุณาลองใหม่อีกครั้ง');
        throw error;
      }).finally(function () { window.clearTimeout(timer); });
    }

    // User actions do not require a Supabase Auth session. Avoid waiting on
    // the Auth client for the public page; only Admin actions need a token.
    if (publicActions[functionName]) return sendRequest(null);
    if (!supabaseClient) return Promise.reject(new Error('โหลด Supabase SDK ไม่สำเร็จ'));
    return supabaseClient.auth.getSession().then(function (authResult) {
      if (authResult.error) throw authResult.error;
      return sendRequest(authResult.data && authResult.data.session);
    });
  }

  function switchPage(page) {
    var isAdmin = page === 'admin';
    state.page = isAdmin ? 'admin' : 'form';
    addClass('formPage', 'hidden', isAdmin);
    addClass('adminPage', 'hidden', !isAdmin);
    addClass('navForm', 'active', !isAdmin);
    addClass('navAdmin', 'active', isAdmin);
    if (isAdmin) {
      renderAdminAuthState();
      if (state.adminToken && state.adminVerified && !state.adminData && !state.adminLoading) loadAdminData({ silent: true });
    }
  }

  function switchAdminTab(tab) {
    var allowed = { overview: true, inks: true, printers: true, history: true, settings: true };
    state.adminTab = allowed[tab] ? tab : 'overview';
    var mobileSelect = $('mobileAdminTabSelect');
    if (mobileSelect) mobileSelect.value = state.adminTab;
    var buttons = document.querySelectorAll('.admin-tab-btn');
    var panels = document.querySelectorAll('.admin-tab-panel');
    Array.prototype.forEach.call(buttons, function (button) {
      var active = button.getAttribute('data-tab') === state.adminTab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Array.prototype.forEach.call(panels, function (panel) {
      panel.classList.toggle('hidden', panel.getAttribute('data-tab-panel') !== state.adminTab);
    });
    if (state.adminTab === 'overview') window.setTimeout(drawStockChart, 0);
  }

  function bindNavigation() {
    var navForm = $('navForm');
    var navAdmin = $('navAdmin');
    if (navForm) navForm.addEventListener('click', function () { switchPage('form'); });
    if (navAdmin) navAdmin.addEventListener('click', function () { switchPage('admin'); });
    bindChange('mobileAdminTabSelect', function () { switchAdminTab(this.value); });
    document.addEventListener('click', function (event) {
      var tab = event.target.closest ? event.target.closest('.admin-tab-btn') : null;
      if (tab) switchAdminTab(tab.getAttribute('data-tab'));
    });
  }

  function bindForms() {
    var transactionForm = $('transactionForm');
    var adminLoginForm = $('adminLoginForm');
    var addInkForm = $('addInkForm');
    var addInkSetForm = $('addInkSetForm');
    var siteLogoForm = $('siteLogoForm');
    var changePasswordForm = $('changePasswordForm');
    var notificationEmailForm = $('notificationEmailForm');
    var correctTxForm = $('correctTxForm');
    var cancelTxForm = $('cancelTxForm');
    var printerForm = $('printerForm');
    if (transactionForm) transactionForm.addEventListener('submit', submitTransaction);
    if (adminLoginForm) adminLoginForm.addEventListener('submit', loginAdmin);
    if (addInkForm) addInkForm.addEventListener('submit', addInk);
    if (addInkSetForm) addInkSetForm.addEventListener('submit', addInkSet);
    if (siteLogoForm) siteLogoForm.addEventListener('submit', saveSiteLogo);
    if (changePasswordForm) changePasswordForm.addEventListener('submit', changePassword);
    if (notificationEmailForm) notificationEmailForm.addEventListener('submit', addNotificationEmail);
    if (correctTxForm) correctTxForm.addEventListener('submit', submitCorrectTx);
    if (cancelTxForm) cancelTxForm.addEventListener('submit', submitCancelTx);
    if (printerForm) printerForm.addEventListener('submit', savePrinterForm);
    bindInput('borrowerName', validateLettersOnlyField);
    bindInput('department', clearDepartmentValidation);
    bindInput('printerSearch', renderUserPrinters);
    bindInput('inkSearch', filterUserInkOptions);
    bindChange('newInkCategory', function () { if ($('newInkUnit')) $('newInkUnit').value = this.value === 'REFILL_INK' ? 'ขวด' : 'ตลับ'; });
    bindInput('newInkImageUrl', previewNewInkImage);
    bindChange('newInkImageFile', previewNewInkImage);
    bindInput('newInkImageUrl', previewNewInkImage);
    bindChange('newInkImageFile', previewNewInkImage);
    bindChange('printerMappingTarget', renderPrinterInkChecklist);
    bindChange('printerImageFile', preparePrinterImage);
    bindClick('savePrinterMappingsBtn', savePrinterMappings);
    bindClick('addPrinterShortcutBtn', addPrinterShortcut);
    bindClick('userCustomShortcuts', handleUserShortcutClick);
    bindClick('printerShortcutList', handleRemovePrinterShortcutClick);
    bindClick('clearPrinterFormBtn', clearPrinterForm);
    bindClick('selectAllUserInksBtn', selectAllUserInks);
    bindClick('clearUserInksBtn', clearUserInkSelection);
    bindClick('cancelTransactionReviewBtn', closeTransactionReview);
    bindClick('confirmTransactionBtn', confirmTransactionSubmit);
    bindClick('closeTransactionSuccessBtn', closeTransactionSuccess);
    bindChange('borrowerName', rememberRecentUserProfile);
    bindChange('department', rememberRecentUserProfile);
    bindInput('historyBorrowerFilter', filterHistoryTransactions);
    bindChange('historyPrinterFilter', filterHistoryTransactions);
    bindChange('historyInkFilter', filterHistoryTransactions);
    bindChange('historyDateFrom', filterHistoryTransactions);
    bindChange('historyDateTo', filterHistoryTransactions);
    bindClick('borrowInkId', updateSelectedInkInfo);
    bindClick('returnInkId', updateSelectedInkInfo);
    bindInput('borrowQty', updateSelectedInkInfo);
    bindInput('returnQty', updateSelectedInkInfo);
    bindClick('saveAllInksBtn', saveAllInks);
    bindChange('inkTypeFilter', filterInkTableRows);
    bindClick('enableAllInksBtn', function () { setAllInksActive(true); });
    bindClick('disableAllInksBtn', function () { setAllInksActive(false); });
    bindClick('logoutBtn', logoutAdmin);
    bindClick('openLegacyBackupBtn', function () { openLegacyGasPage('backup'); });
    bindClick('openLegacyNotificationBtn', function () { openLegacyGasPage('notification'); });
    bindClick('clearSiteLogoImageBtn', clearSiteLogoImage);
    bindClick('cancelCorrectTxBtn', closeCorrectTxModal);
    bindClick('cancelCancelTxBtn', closeCancelTxModal);
    bindClick('siteLogoImageUrl', previewSiteLogoImageUrl);
    bindInput('siteLogoImageUrl', previewSiteLogoImageUrl);
    bindChange('siteLogoImageFile', uploadSiteLogoImage);
    bindInput('newInkColor', function () { syncNewPrinterColorWithInk(); updateNewColorPreview('ink'); });
    bindInput('newPrinterColor', function () { syncNewInkColorWithPrinter(); updateNewColorPreview('printer'); });
    document.addEventListener('click', handleDelegatedClick);
    document.addEventListener('input', handleDelegatedInput);
    document.addEventListener('change', handleDelegatedChange);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { closeCorrectTxModal(); closeCancelTxModal(); closeTransactionSuccess(); closeImagePopup(); }
    });
    window.addEventListener('resize', function () { if (state.adminTab === 'overview') { drawStockChart(); drawMonthlyUsageChart(); } });
  }

  function bindClick(id, handler) { var node = $(id); if (node) node.addEventListener('click', handler); }
  function bindInput(id, handler) { var node = $(id); if (node) node.addEventListener('input', handler); }
  function bindChange(id, handler) { var node = $(id); if (node) node.addEventListener('change', handler); }

  function validateLettersOnlyField(event) {
    var field = event && event.target ? event.target : this;
    if (!field || !field.hasAttribute('data-letters-only')) return true;
    var value = String(field.value || '');
    var valid = /^[A-Za-z\u0E01-\u0E2E\u0E30-\u0E3A\u0E40-\u0E4E\s]*$/u.test(value);
    field.setCustomValidity(valid ? '' : 'กรุณากรอกเฉพาะตัวอักษรไทยหรืออังกฤษและเว้นวรรคเท่านั้น');
    return valid;
  }

  function clearDepartmentValidation(event) {
    var field = event && event.target ? event.target : this;
    if (field && typeof field.setCustomValidity === 'function') field.setCustomValidity('');
  }

  function validateTransactionIdentity() {
    var borrowerField = $('borrowerName');
    var departmentField = $('department');
    if (!borrowerField || !departmentField) return null;

    validateLettersOnlyField({ target: borrowerField });
    var borrowerName = String(borrowerField.value || '').trim();
    if (!borrowerName) {
      borrowerField.setCustomValidity('กรุณากรอกชื่อผู้ทำรายการ');
      borrowerField.reportValidity();
      return null;
    }
    if (!borrowerField.checkValidity()) {
      borrowerField.reportValidity();
      showToast('กรุณากรอกชื่อผู้ทำรายการให้ถูกต้อง', 'error');
      return null;
    }

    departmentField.setCustomValidity('');
    var typedDepartment = String(departmentField.value || '').trim();
    if (!typedDepartment) {
      departmentField.setCustomValidity('กรุณากรอกหน่วยงาน');
      departmentField.reportValidity();
      return null;
    }

    var department = findSystemDepartment(typedDepartment);
    if (!department) {
      departmentField.setCustomValidity('กรุณาเลือกหน่วยงานจากรายการในระบบให้ครบถ้วน');
      departmentField.reportValidity();
      showToast('กรุณาเลือกหน่วยงานจากรายการในระบบ', 'error');
      return null;
    }

    departmentField.value = department;
    return { borrowerName: borrowerName, department: department };
  }

  var IMAGE_POPUP_SELECTOR = '.gas-stock-card .stock-product-photo img, .stock-card .stock-product-photo img, .stock-printer-card .stock-printer-image, .user-printer-card img, .user-ink-image, .selected-ink-visual img, .ink-image-preview img, .printer-admin-card > img, .printer-image-preview img, .site-logo-preview-img'; var imagePopupReturnFocus = null; function getImagePopupTarget(node) { return node && node.closest ? node.closest(IMAGE_POPUP_SELECTOR) : null; } function openImagePopup(image) { var modal = $('imagePopupModal'), preview = $('imagePopupImage'); if (!modal || !preview || !image || !image.src) return; imagePopupReturnFocus = image; preview.src = image.currentSrc || image.src; preview.alt = image.alt || 'รูปภาพขนาดใหญ่'; text('imagePopupCaption', image.alt || ''); modal.classList.add('show'); document.body.classList.add('image-popup-open'); var close = $('closeImagePopupBtn'); if (close) close.focus(); } function closeImagePopup() { var modal = $('imagePopupModal'); if (!modal) return; modal.classList.remove('show'); document.body.classList.remove('image-popup-open'); var restore = imagePopupReturnFocus; imagePopupReturnFocus = null; if (restore && typeof restore.focus === 'function') restore.focus(); } function handleDelegatedClick(event) {
    var popupImage = getImagePopupTarget(event.target); if (popupImage) { openImagePopup(popupImage); return; }    var printerCard = event.target.closest ? event.target.closest('[data-user-printer]') : null;
    if (printerCard) { selectUserPrinter(printerCard.getAttribute('data-user-printer')); return; }
    var stepper = event.target.closest ? event.target.closest('[data-step-qty]') : null;
    if (stepper) { stepUserQuantity(stepper); return; }
    var popupClose = event.target.closest ? event.target.closest('#closeImagePopupBtn') : null; if (popupClose || event.target.id === 'imagePopupModal') { closeImagePopup(); return; }    var target = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) return;
    var action = target.getAttribute('data-action');
    var inkId = target.getAttribute('data-ink-id') || '';
    if (action === 'save-ink') saveInk(inkId);
    else if (action === 'toggle-ink') toggleInk(inkId, target.getAttribute('data-next-active') === 'true');
    else if (action === 'correct-tx') openCorrectTxModal(target.getAttribute('data-tx-id'));
    else if (action === 'cancel-tx') openCancelTxModal(target.getAttribute('data-tx-id'));
    else if (action === 'remove-notification-email') removeNotificationEmail(target.getAttribute('data-email') || '');
    else if (action === 'edit-printer') editPrinter(target.getAttribute('data-printer-id'));
    else if (action === 'select-mapping-printer') { $('printerMappingTarget').value = target.getAttribute('data-printer-id'); renderPrinterInkChecklist(); }
    else if (action === 'correct-item') openCorrectItemModal(target.getAttribute('data-item-id'));
    else if (action === 'use-legacy-printer-image') useLegacyPrinterImage(target);
  }

  function handleDelegatedInput(event) {
    var target = event.target;
    if (target && target.id === 'printerSearch') renderUserPrinters();
    if (target && target.matches && target.matches('[data-user-return-qty]')) target.dataset.touched = 'true';
    if (target && target.matches && target.matches('[data-user-borrow-qty]')) {
      var row = target.closest('[data-user-ink-row]'), toggle = row && row.querySelector('[data-user-return-toggle]'), returned = row && row.querySelector('[data-user-return-qty]');
      if (toggle && toggle.checked && returned && !returned.dataset.touched) returned.value = target.value;
    }
    if (target && target.matches && target.matches('[data-user-ink-check], [data-user-return-toggle], [data-user-borrow-qty], [data-user-return-qty]')) updateUserTransactionSummary();
    if (target && target.getAttribute && target.getAttribute('data-action') === 'ink-color') syncInkColorWithPrinter(target.getAttribute('data-ink-id'), target.value);
    if (target && target.matches && target.matches('[data-field="imageUrl"]')) { var imageRow = target.closest('[data-ink-row]'); renderInkImagePreview(imageRow && imageRow.querySelector('[data-ink-image-preview]'), target.value, 'รูปหมึก'); }
  }

  function handleDelegatedChange(event) {
    var target = event.target;
    if (!target) return;
    if (target.matches && target.matches('[data-ink-image-file]')) uploadInkRowImage(target);
    if (target.matches && target.matches('[data-user-ink-check]')) {
      var row = target.closest('[data-user-ink-row]'), toggle = row && row.querySelector('[data-user-return-toggle]'), borrow = row && row.querySelector('[data-user-borrow-qty]'), returned = row && row.querySelector('[data-user-return-qty]');
      var selectedInk = findInk(target.getAttribute('data-ink-id'));
      if (toggle && !toggle.dataset.touched) { toggle.checked = Boolean(target.checked && selectedInk && selectedInk.returnRequired !== false); if (toggle.checked && returned && borrow) returned.value = borrow.value || 1; }
      updateUserInkLine(target.getAttribute('data-ink-id'));
    }
    if (target.matches && target.matches('[data-user-return-toggle]')) {
      var returnRow = target.closest('[data-user-ink-row]'), borrowInput = returnRow && returnRow.querySelector('[data-user-borrow-qty]'), returnInput = returnRow && returnRow.querySelector('[data-user-return-qty]');
      if (target.checked && returnInput && borrowInput && !returnInput.dataset.touched) returnInput.value = borrowInput.value || 1;
      target.dataset.touched = 'true'; updateUserInkLine(target.getAttribute('data-ink-id'));
    }
    if (target.id === 'printerMappingTarget') renderPrinterInkChecklist();
    updateUserTransactionSummary();
  }

  /* ---------------- Public page ---------------- */
  function loadPublicData(options) {
    var loadOptions = options || {};
    setLoading(true);
    return callServer('getPublicData', [state.selectedInkId || initialInkId])
      .then(function (data) {
        if (!data || data.ok === false) throw new Error('ไม่พบข้อมูลหมึก');
        applyPublicData(data);
        savePublicSnapshot(data);
        return data;
      })
      .catch(function (error) {
        var message = normalizeError(error).message;
        if (!loadOptions.preserveExistingData) setPublicLoadError(message);
        if (!loadOptions.silent) showToast(message, 'error');
        throw error;
      })
      .then(function (result) { setLoading(false); return result; }, function (error) { setLoading(false); throw error; });
  }

  function setPublicLoadError(message) {
    var borrow = $('borrowInkId');
    var returning = $('returnInkId');
    if (borrow) borrow.innerHTML = '<option value="">โหลดข้อมูลไม่สำเร็จ</option>';
    if (returning) returning.innerHTML = '<option value="">โหลดข้อมูลไม่สำเร็จ</option>';
    var stock = $('stockList');
    if (stock) stock.innerHTML = '<p class="muted">ไม่สามารถโหลดข้อมูลได้ กรุณากด Refresh หน้าเว็บ</p>';
    text('serverTime', message);
  }

  function applyPublicData(data) {
    state.inks = Array.isArray(data.inks) ? data.inks : [];
    state.printers = Array.isArray(data.printers) ? data.printers : [];
    state.printerMappings = Array.isArray(data.printerMappings) ? data.printerMappings : [];
    var recentPrinter = safeStorageGet(getLocalStorage(), 'INK_RECENT_PRINTER_V1') || '';
    if (!state.printers.some(function (printer) { return printer.printerId === state.selectedPrinterId; })) {
      state.selectedPrinterId = state.printers.some(function (printer) { return printer.printerId === recentPrinter; }) ? recentPrinter : '';
    }
    state.selectedInkId = String(data.selectedInkId || state.selectedInkId || '');
    state.logo = data.logo || state.logo || {};
    renderInkOptions();
    renderStockList();
    renderUserPrinters();
    renderUserInkOptions();
    updateSelectedInkInfo();
    text('serverTime', data.serverTime || '');
    applyLogoSettings(state.logo);
    restoreRecentUserProfile();
  }

  function savePublicSnapshot(data) {
    safeStorageSet(getLocalStorage(), PUBLIC_SNAPSHOT_KEY, JSON.stringify({ savedAt: Date.now(), data: data }));
  }

  function hydratePublicSnapshot() {
    var raw = safeStorageGet(getLocalStorage(), PUBLIC_SNAPSHOT_KEY);
    if (!raw) return false;
    try {
      var snapshot = JSON.parse(raw);
      if (!snapshot || Date.now() - Number(snapshot.savedAt || 0) > PUBLIC_SNAPSHOT_MAX_AGE_MS || !snapshot.data) return false;
      applyPublicData(snapshot.data);
      return true;
    } catch (error) {
      safeStorageRemove(getLocalStorage(), PUBLIC_SNAPSHOT_KEY);
      return false;
    }
  }

  function renderInkOptions() {
    renderUserInkOptions();
  }

  function renderStockList() {
    var container = $('stockList');
    if (!container) return;
    if (!state.printers.length) { container.innerHTML = '<p class="muted">Admin ยังไม่ได้เพิ่มเครื่องพิมพ์</p>'; return; }
    var mappedPrinterIds = new Set(state.printerMappings.map(function (mapping) { return mapping.inkId; }));
    var inks = state.inks.filter(function (ink) { return mappedPrinterIds.has(ink.inkId); });
    if (!inks.length) { container.innerHTML = '<p class="muted small">ยังไม่มีหมึกที่จับคู่กับเครื่องพิมพ์</p>'; return; }
    container.innerHTML = inks.map(function (ink) {
      var compatible = state.printerMappings.filter(function (mapping) { return mapping.inkId === ink.inkId; })
        .sort(function (a, b) { return a.sortOrder - b.sortOrder; })
        .map(function (mapping) { return state.printers.filter(function (printer) { return printer.printerId === mapping.printerId; })[0]; })
        .filter(Boolean);
      var printer = compatible[0];
      var low = numberValue(ink.stockQty) <= numberValue(ink.minQty);
      var empty = numberValue(ink.stockQty) < 1;
      var printerNames = compatible.map(function (item) { return [item.printerName, item.model].filter(Boolean).join(' · '); });
      var image = printer && printer.imageUrl
        ? '<img class="stock-printer-image" src="' + escapeAttr(printer.imageUrl) + '" alt="เครื่องพิมพ์ ' + escapeAttr(printer.printerName) + '" loading="lazy">'
        : '<div class="stock-printer-image stock-printer-image-empty" role="img" aria-label="ยังไม่มีรูปเครื่องพิมพ์">รูปเครื่องพิมพ์</div>';
      return '<article class="stock-printer-card' + (low ? ' low' : '') + (empty ? ' empty' : '') + '" data-stock-ink-id="' + escapeAttr(ink.inkId) + '">' +
        '<header><div><span class="section-kicker">หมึกสำรอง · ' + escapeHtml(ink.category === 'REFILL_INK' ? 'หมึกเติม' : 'Toner') + '</span><strong title="' + escapeAttr(ink.inkName) + '">' + escapeHtml(ink.inkName) + '</strong><small>' + escapeHtml(printerNames.join(' / ') || 'ยังไม่ระบุเครื่องพิมพ์') + '</small></div><span class="stock-status ' + (empty ? 'empty' : low ? 'low' : 'ready') + '">' + (empty ? 'หมด' : low ? 'ใกล้หมด' : 'พร้อมใช้งาน') + '</span></header>' +
        '<div class="stock-printer-summary">' + image + '<div class="stock-printer-metric"><small>คงเหลือ / ขั้นต่ำ</small><strong>' + numberValue(ink.stockQty) + '<i>/</i>' + numberValue(ink.minQty) + '</strong><small>' + (empty || low ? 'ตรวจสอบและเติมสต๊อก' : 'เพียงพอสำหรับใช้งาน') + '</small></div></div>' +
        (compatible.length > 1 ? '<footer class="stock-compatible-count">ใช้ร่วมกัน ' + compatible.length + ' เครื่อง · สต๊อกชุดเดียวกัน</footer>' : '') +
        '</article>';
    }).join('');
  }

  function updateSelectedInkInfo() {
    updateUserTransactionSummary();
  }

  function renderUserPrinters() {
    var container = $('userPrinterList');
    if (!container) return;
    var query = String($('printerSearch') ? $('printerSearch').value : '').trim().toLowerCase();
    var printers = state.printers.filter(function (printer) {
      return [printer.printerName, printer.model, printer.location].join(' ').toLowerCase().indexOf(query) >= 0;
    }).sort(function (a, b) {
      var recent = safeStorageGet(getLocalStorage(), 'INK_RECENT_PRINTER_V1') || '';
      if (!query && a.printerId === recent) return -1;
      if (!query && b.printerId === recent) return 1;
      return numberValue(a.sortOrder) - numberValue(b.sortOrder);
    });
    if (!printers.length) { container.innerHTML = '<p class="muted small">ไม่พบเครื่องพิมพ์ที่ตรงกับคำค้น</p>'; return; }
    container.innerHTML = printers.map(function (printer) {
      var selected = printer.printerId === state.selectedPrinterId;
      var count = state.printerMappings.filter(function (mapping) { return mapping.printerId === printer.printerId; }).length;
      return '<button type="button" class="user-printer-card' + (selected ? ' selected' : '') + '" data-user-printer="' + escapeAttr(printer.printerId) + '" aria-pressed="' + selected + '">' +
        (printer.imageUrl ? '<img src="' + escapeAttr(printer.imageUrl) + '" alt="" loading="lazy">' : '<span class="printer-placeholder" aria-hidden="true">▣</span>') +
        '<span class="user-printer-copy"><b>' + escapeHtml(printer.printerName) + '</b><small>' + escapeHtml([printer.model, printer.location].filter(Boolean).join(' · ') || 'ไม่ระบุรุ่น/สถานที่') + '</small><small>' + count + ' ชนิดหมึกที่กำหนด</small></span>' +
        '<span class="printer-select-mark" aria-hidden="true">' + (selected ? '✓' : '›') + '</span></button>';
    }).join('');
  }

  function selectUserPrinter(printerId) {
    if (!state.printers.some(function (printer) { return printer.printerId === printerId; })) return;
    state.selectedPrinterId = printerId;
    safeStorageSet(getLocalStorage(), 'INK_RECENT_PRINTER_V1', printerId);
    renderUserPrinters();
    renderUserInkOptions();
    updateUserTransactionSummary();
  }

  function renderUserInkOptions() {
    var container = $('userInkOptions');
    if (!container) return;
    var shortcuts = document.querySelector('.user-ink-shortcuts');
    var customShortcuts = $('userCustomShortcuts');
    if (shortcuts) shortcuts.hidden = true;
    if (customShortcuts) { customShortcuts.innerHTML = ''; customShortcuts.classList.add('hidden'); }
    if (!state.selectedPrinterId) { container.innerHTML = '<p class="muted small">เลือกเครื่องพิมพ์ก่อน เพื่อแสดงรายการหมึกที่ตรงกัน</p>'; updateUserTransactionSummary(); return; }
    var mappings = state.printerMappings.filter(function (mapping) { return mapping.printerId === state.selectedPrinterId; }).sort(function (a,b) { return a.sortOrder-b.sortOrder; });
    var inks = mappings.map(function (mapping) { return findInk(mapping.inkId); }).filter(Boolean);
    if (!inks.length) { container.innerHTML = '<div class="inline-help warning-help">เครื่องนี้ยังไม่ได้ตั้งค่าชนิดหมึก กรุณาติดต่อ Admin</div>'; updateUserTransactionSummary(); return; }
    var refill = inks.some(function (ink) { return ink.category === 'REFILL_INK'; });
    var colorMode = refill || (inks.length > 1 && inks.some(function (ink) { return Boolean(ink.colorCode); }));
    var autoId = !colorMode && inks.length === 1 ? inks[0].inkId : '';
    container.classList.toggle('refill-ink-list', colorMode);
    var selectedPrinter = state.printers.filter(function (printer) { return printer.printerId === state.selectedPrinterId; })[0];
    var printerShortcuts = selectedPrinter && Array.isArray(selectedPrinter.shortcuts) ? selectedPrinter.shortcuts : [];
    if (shortcuts) shortcuts.hidden = !colorMode && !printerShortcuts.length;
    if (customShortcuts && printerShortcuts.length) {
      customShortcuts.innerHTML = printerShortcuts.map(function (preset, index) {
        return '<button type="button" class="btn-ghost" data-user-ink-preset="' + index + '">' + escapeHtml(preset.name) + '</button>';
      }).join('');
      customShortcuts.classList.remove('hidden');
    }
    container.innerHTML = inks.map(function (ink) {
      var low = numberValue(ink.stockQty) <= numberValue(ink.minQty);
      var auto = ink.inkId === autoId;
      var returnRequired = ink.returnRequired !== false;
      var empty = numberValue(ink.stockQty) < 1;
      return '<article class="user-ink-option' + (low ? ' low' : '') + (colorMode ? ' refill-ink' : '') + '" data-user-ink-row="' + escapeAttr(ink.inkId) + '">' +
        '<label class="user-ink-choice"><input type="checkbox" data-user-ink-check data-ink-id="' + escapeAttr(ink.inkId) + '" ' + (auto ? 'checked' : '') + ' ' + (empty ? 'disabled' : '') + '>' + (ink.imageUrl ? '<img class="user-ink-image" src="' + escapeAttr(ink.imageUrl) + '" alt="รูป ' + escapeAttr(ink.inkName) + '" loading="lazy">' : '<span class="user-ink-image-empty" aria-hidden="true">รูปหมึก</span>') + '<span><b>' + escapeHtml(ink.inkName) + '</b><small>' + escapeHtml(ink.description || (ink.category === 'REFILL_INK' ? 'หมึกเติม' : 'Toner')) + '</small></span></label>' +
        '<div class="user-stock-available"><b>' + (empty ? 'หมด' : numberValue(ink.stockQty)) + '</b><small>' + (empty ? 'ไม่มีของ' : 'คงเหลือ') + ' · ขั้นต่ำ ' + numberValue(ink.minQty) + ' ' + escapeHtml(ink.unit || 'ชิ้น') + (low && !empty ? '<em>ใกล้หมด</em>' : '') + '</small></div>' +
        '<div class="user-qty-block"><label>ยืม</label><div class="user-stepper"><button type="button" data-step-qty data-field="borrow" data-ink-id="' + escapeAttr(ink.inkId) + '" data-delta="-1" aria-label="ลดจำนวนยืม">−</button><input type="number" min="1" max="' + Math.max(1, numberValue(ink.stockQty)) + '" step="1" value="1" data-user-borrow-qty data-ink-id="' + escapeAttr(ink.inkId) + '" ' + (!auto ? 'disabled' : '') + '><button type="button" data-step-qty data-field="borrow" data-ink-id="' + escapeAttr(ink.inkId) + '" data-delta="1" aria-label="เพิ่มจำนวนยืม" ' + (numberValue(ink.stockQty) < 1 ? 'disabled' : '') + '>+</button></div></div>' +
        '<div class="user-return-block"><label><input type="checkbox" data-user-return-toggle data-ink-id="' + escapeAttr(ink.inkId) + '" ' + (auto || returnRequired ? 'checked' : '') + ' ' + (!auto ? 'disabled' : '') + ' ' + (returnRequired ? 'data-return-required="true"' : '') + '> ' + (returnRequired ? 'ต้องคืน' : 'คืนเก่า (ไม่บังคับ)') + '</label><input type="number" min="' + (returnRequired ? '1' : '0') + '" step="1" value="1" data-user-return-qty data-ink-id="' + escapeAttr(ink.inkId) + '" ' + (!auto ? 'disabled' : '') + '></div></article>';
    }).join('');
    if (autoId) updateUserInkLine(autoId);
    filterUserInkOptions();
    updateUserTransactionSummary();
  }

  function filterUserInkOptions() {
    var query = String($('inkSearch') ? $('inkSearch').value : '').trim().toLowerCase();
    Array.prototype.forEach.call(document.querySelectorAll('[data-user-ink-row]'), function (row) {
      row.hidden = query && row.textContent.toLowerCase().indexOf(query) < 0;
    });
  }

  function selectAllUserInks() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-user-ink-check]'), function (checkbox) {
      if (checkbox.disabled) return;
      checkbox.checked = true;
      var row = checkbox.closest('[data-user-ink-row]'), toggle = row && row.querySelector('[data-user-return-toggle]'), borrow = row && row.querySelector('[data-user-borrow-qty]'), returned = row && row.querySelector('[data-user-return-qty]');
      var selectedInk = findInk(checkbox.getAttribute('data-ink-id'));
      if (toggle) toggle.checked = Boolean(selectedInk && selectedInk.returnRequired !== false);
      if (borrow && returned && !returned.dataset.touched) returned.value = borrow.value || 1;
      updateUserInkLine(checkbox.getAttribute('data-ink-id'));
    });
  }

  function clearUserInkSelection() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-user-ink-check]'), function (checkbox) {
      checkbox.checked = false;
      updateUserInkLine(checkbox.getAttribute('data-ink-id'));
    });
  }

  function handleUserShortcutClick(event) {
    var button = event.target.closest('[data-user-ink-preset]');
    if (!button) return;
    var printer = state.printers.filter(function (item) { return item.printerId === state.selectedPrinterId; })[0];
    var preset = printer && printer.shortcuts && printer.shortcuts[Number(button.getAttribute('data-user-ink-preset'))];
    if (!preset) return;
    var wanted = new Set(preset.inkIds || []);
    var skipped = 0;
    Array.prototype.forEach.call(document.querySelectorAll('[data-user-ink-row]'), function (row) {
      var checkbox = row.querySelector('[data-user-ink-check]');
      if (!checkbox) return;
      var include = wanted.has(checkbox.getAttribute('data-ink-id')) && !checkbox.disabled;
      if (wanted.has(checkbox.getAttribute('data-ink-id')) && checkbox.disabled) skipped += 1;
      checkbox.checked = include;
      var returnToggle = row.querySelector('[data-user-return-toggle]');
      var presetInk = findInk(checkbox.getAttribute('data-ink-id'));
      if (returnToggle) returnToggle.checked = Boolean(include && presetInk && presetInk.returnRequired !== false);
      updateUserInkLine(checkbox.getAttribute('data-ink-id'));
    });
    showToast(skipped ? 'เลือกปุ่มลัดแล้ว แต่มีหมึกหมด ' + skipped + ' ชนิด' : 'เลือกชุดหมึก “' + preset.name + '” แล้ว', skipped ? 'info' : 'success');
  }

  function updateUserInkLine(inkId) {
    var row = document.querySelector('[data-user-ink-row="' + String(inkId).replace(/"/g, '\\"') + '"]');
    if (!row) return;
    var selected = row.querySelector('[data-user-ink-check]');
    var borrow = row.querySelector('[data-user-borrow-qty]');
    var returnToggle = row.querySelector('[data-user-return-toggle]');
    var returnQty = row.querySelector('[data-user-return-qty]');
    if (borrow) borrow.disabled = !selected || !selected.checked;
    var returnRequired = Boolean(returnToggle && returnToggle.getAttribute('data-return-required') === 'true');
    if (returnToggle) { if (returnRequired && selected && selected.checked) returnToggle.checked = true; returnToggle.disabled = !selected || !selected.checked || returnRequired; }
    if (returnQty) returnQty.disabled = !selected || !selected.checked || (!returnRequired && (!returnToggle || !returnToggle.checked));
    if (selected && selected.checked && returnToggle && returnToggle.checked && returnQty && borrow && !returnQty.dataset.touched) returnQty.value = borrow.value || 1;
    updateUserTransactionSummary();
  }

  function stepUserQuantity(button) {
    var id = button.getAttribute('data-ink-id');
    var field = button.getAttribute('data-field');
    var query = field === 'borrow' ? '[data-user-borrow-qty]' : '[data-user-return-qty]';
    var input = document.querySelector(query + '[data-ink-id="' + id + '"]');
    if (!input || input.disabled) return;
    var delta = Number(button.getAttribute('data-delta') || 0);
    var min = Number(input.min || 0), max = Number(input.max || 9999);
    input.value = Math.max(min, Math.min(max, numberValue(input.value) + delta));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function collectUserItems() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-user-ink-row]')).reduce(function (items, row) {
      var selected = row.querySelector('[data-user-ink-check]');
      if (!selected || !selected.checked) return items;
      var id = selected.getAttribute('data-ink-id');
      var borrow = row.querySelector('[data-user-borrow-qty]');
      var returnToggle = row.querySelector('[data-user-return-toggle]');
      var returned = row.querySelector('[data-user-return-qty]');
      items.push({ inkId: id, borrowQty: borrow ? borrow.value : '', returnQty: returnToggle && returnToggle.checked && returned ? returned.value : 0 });
      return items;
    }, []);
  }

  function updateUserTransactionSummary() {
    var items = collectUserItems();
    var total = items.reduce(function (sum, item) { return sum + numberValue(item.borrowQty); }, 0);
    text('userTransactionSummary', items.length ? items.length + ' ชนิด · ยืมรวม ' + total + ' ชิ้น' : 'ยังไม่ได้เลือกหมึก');
  }

  function submitTransaction(event) {
    event.preventDefault();
    var identity = validateTransactionIdentity();
    if (!identity) return;
    var items = collectUserItems();
    if (!state.selectedPrinterId) { showToast('กรุณาเลือกเครื่องพิมพ์ก่อน', 'error'); return; }
    if (!items.length) { showToast('กรุณาเลือกหมึกอย่างน้อย 1 ชนิด', 'error'); return; }
    var invalid = items.find(function (item) {
      var ink = findInk(item.inkId), qty = Number(item.borrowQty);
      return !Number.isInteger(qty) || qty < 1 || !ink || qty > numberValue(ink.stockQty) || (ink.returnRequired !== false && (!Number.isInteger(Number(item.returnQty)) || Number(item.returnQty) < 1));
    });
    if (invalid) { var invalidInk = findInk(invalid.inkId); showToast(invalidInk && invalidInk.returnRequired !== false && Number(invalid.returnQty) < 1 ? 'หมึก ' + invalidInk.inkName + ' ต้องคืนอย่างน้อย 1 ชิ้น' : 'ตรวจสอบจำนวน ' + (invalidInk ? invalidInk.inkName : 'หมึก') + ' ต้องไม่เกินคงเหลือ ' + (invalidInk ? invalidInk.stockQty : 0), 'error'); return; }
    state.pendingTransactionPayload = {
      printerId: state.selectedPrinterId, borrowerName: identity.borrowerName, department: identity.department,
      items: items, note: $('note') ? $('note').value : '',
    };
    renderTransactionReview(state.pendingTransactionPayload);
    addClass('transactionReviewModal', 'show', true);
  }

  function renderTransactionReview(payload) {
    var printer = state.printers.filter(function (item) { return item.printerId === payload.printerId; })[0];
    var lines = payload.items.map(function (item) {
      var ink = findInk(item.inkId);
      return '<div class="review-line"><span><b>' + escapeHtml(ink ? ink.inkName : item.inkId) + '</b><small>ยืม ' + numberValue(item.borrowQty) + ' ' + escapeHtml(ink ? ink.unit : '') + (numberValue(item.returnQty) ? ' · คืน ' + numberValue(item.returnQty) + ' ' + escapeHtml(ink ? ink.unit : '') : ' · ไม่คืนของเก่า') + '</small></span><strong>' + numberValue(item.borrowQty) + '</strong></div>';
    }).join('');
    var total = payload.items.reduce(function (sum, item) { return sum + numberValue(item.borrowQty); }, 0);
    $('transactionReviewContent').innerHTML = '<div class="review-person"><b>' + escapeHtml(printer ? printer.printerName : 'เครื่องพิมพ์') + '</b><small>' + escapeHtml([printer && printer.model, printer && printer.location].filter(Boolean).join(' · ')) + '</small><span>ผู้ยืม: ' + escapeHtml(payload.borrowerName) + ' · ' + escapeHtml(payload.department) + '</span></div>' + lines + '<div class="review-total">รวม ' + payload.items.length + ' ชนิด · ยืม ' + total + ' ชิ้น</div>' + (payload.note ? '<p class="review-note">หมายเหตุ: ' + escapeHtml(payload.note) + '</p>' : '');
  }

  function closeTransactionReview() {
    addClass('transactionReviewModal', 'show', false);
    state.pendingTransactionPayload = null;
  }

  function confirmTransactionSubmit() {
    if (!state.pendingTransactionPayload) return;
    var button = $('confirmTransactionBtn');
    if (button) button.disabled = true;
    setLoading(true);
    callServer('submitPrinterTransaction', [state.pendingTransactionPayload]).then(function () {
      closeTransactionReview();
      rememberRecentUserProfile();
      if ($('note')) $('note').value = '';
      clearUserInkSelection();
      showTransactionSuccess();
      return loadPublicData().catch(function (error) {
        showToast('บันทึกแล้ว แต่โหลดข้อมูลล่าสุดไม่สำเร็จ: ' + normalizeError(error).message, 'error');
      });
    }).then(function () { return state.adminVerified && state.page === 'admin' ? loadAdminData({ silent: true }) : null; })
      .catch(function (error) { showToast(normalizeError(error).message, 'error'); })
      .then(function () { if (button) button.disabled = false; setLoading(false); });
  }

  function restoreRecentUserProfile() {
    var saved = safeStorageGet(getLocalStorage(), 'INK_RECENT_USER_PROFILE_V1');
    if (!saved) return;
    try {
      var profile = JSON.parse(saved);
      if ($('borrowerName') && !$('borrowerName').value) $('borrowerName').value = profile.lastName || '';
      var savedDepartment = findSystemDepartment(profile.lastDepartment || '');
      if ($('department') && !$('department').value && savedDepartment) $('department').value = savedDepartment;
    } catch (error) { safeStorageRemove(getLocalStorage(), 'INK_RECENT_USER_PROFILE_V1'); }
  }

  function rememberRecentUserProfile(event) {
    var changedField = event && event.currentTarget ? event.currentTarget.id : '';
    var name = String($('borrowerName') && $('borrowerName').value || '').trim();
    var department = findSystemDepartment($('department') && $('department').value || '');
    var profile = {};
    try { profile = JSON.parse(safeStorageGet(getLocalStorage(), 'INK_RECENT_USER_PROFILE_V1') || '{}'); } catch (error) {}
    if (name) profile.names = [name].concat(profile.names || []).filter(function (value, index, all) { return value && all.indexOf(value) === index; }).slice(0, 8);
    if (department) profile.departments = [department].concat(profile.departments || []).filter(function (value, index, all) { return value && all.indexOf(value) === index; }).slice(0, 8);
    if (name || changedField === 'borrowerName') profile.lastName = name;
    if (department || changedField === 'department') profile.lastDepartment = department;
    safeStorageSet(getLocalStorage(), 'INK_RECENT_USER_PROFILE_V1', JSON.stringify(profile));
    renderGasSuggestions();
    restoreRecentUserProfile();
  }

  /* ---------------- Admin session/auth ---------------- */
  function saveAdminSession(token, expiresInSeconds) {
    var ttl = Number(expiresInSeconds || 21600);
    safeStorageSet(getLocalStorage(), ADMIN_SESSION_KEY, JSON.stringify({ token: String(token || ''), expiresAt: Date.now() + ttl * 1000 }));
  }

  function clearStoredAdminToken() { safeStorageRemove(getLocalStorage(), ADMIN_SESSION_KEY); }

  function restoreAdminSession() {
    if (!supabaseClient) return;
    supabaseClient.auth.getSession().then(function (authResult) {
      var session = authResult.data && authResult.data.session;
      if (authResult.error || !session || !session.access_token) { clearStoredAdminToken(); return; }
      state.adminToken = String(session.access_token);
      state.adminVerified = true;
      renderAdminAuthState();
      return loadAdminData({ silent: true }).catch(function () {});
    }).catch(function () { clearStoredAdminToken(); });
  }

  function renderAdminAuthState() {
    var loggedIn = Boolean(state.adminToken && state.adminVerified);
    addClass('adminLoginCard', 'hidden', loggedIn);
    addClass('adminPanel', 'hidden', !loggedIn);
    var panel = $('adminPanel');
    if (panel) panel.setAttribute('aria-hidden', loggedIn ? 'false' : 'true');
    setAdminControlsEnabled(loggedIn);
  }

  function setAdminControlsEnabled(enabled) {
    var panel = $('adminPanel');
    if (!panel) return;
    var controls = panel.querySelectorAll('input, select, textarea, button');
    Array.prototype.forEach.call(controls, function (control) { control.disabled = !enabled; });
  }

  function lockAdminPanel() {
    state.adminToken = '';
    state.adminVerified = false;
    state.adminLoading = false;
    state.adminData = null;
    clearStoredAdminToken();
    renderAdminAuthState();
    if (supabaseClient) supabaseClient.auth.signOut().catch(function () {});
  }

  function loginAdmin(event) {
    event.preventDefault();
    var email = $('adminEmail') ? $('adminEmail').value.trim() : '';
    var password = $('adminPassword') ? $('adminPassword').value : '';
    if (!email || !password) { showToast('กรุณากรอกอีเมลและรหัสผ่าน', 'error'); return; }
    if (!supabaseClient) {
      showToast('ยังไม่ได้ตั้งค่า Supabase หรือโหลดตัวเชื่อมไม่สำเร็จ', 'error');
      return;
    }
    setLoading(true);
    supabaseClient.auth.signInWithPassword({ email: email, password: password })
      .then(function (authResult) {
        if (authResult.error) throw new Error('เข้าสู่ระบบ Supabase ไม่สำเร็จ กรุณาตรวจสอบอีเมลและรหัสผ่าน');
        var accessToken = authResult.data && authResult.data.session && authResult.data.session.access_token;
        if (!accessToken) throw new Error('Supabase ไม่ได้ส่ง Session กลับมา กรุณาลองใหม่');
        state.adminToken = String(accessToken);
        state.adminVerified = true;
        if ($('adminPassword')) $('adminPassword').value = '';
        renderAdminAuthState();
        showToast('เข้าสู่ระบบแล้ว กำลังตรวจสิทธิ์ Admin', 'success');
        return loadAdminData({ silent: true });
      })
      .catch(function (error) {
        if (supabaseClient) supabaseClient.auth.signOut().catch(function () {});
        lockAdminPanel();
        showToast(normalizeError(error).message, 'error');
      })
      .then(function () { setLoading(false); });
  }

  function logoutAdmin() {
    setLoading(true);
    var signOut = supabaseClient ? supabaseClient.auth.signOut() : Promise.resolve({ error: null });
    signOut.catch(function () { return null; }).then(function () {
      lockAdminPanel();
      showToast('Logout แล้ว', 'success');
      setLoading(false);
    });
  }

  function requireAdminLogin() {
    if (!state.adminToken || !state.adminVerified) { switchPage('admin'); showToast('กรุณา Login Admin ก่อน', 'error'); return false; }
    return true;
  }

  function isAuthError(error) {
    var message = normalizeError(error).message;
    return message.indexOf('Session') >= 0 || message.indexOf('Login Admin') >= 0 || message.indexOf('ยังไม่ได้ Login') >= 0 || message.indexOf('หมดอายุ') >= 0 || message.indexOf('สิทธิ์') >= 0;
  }

  function handleAdminError(error) {
    var normalized = normalizeError(error);
    if (isAuthError(normalized)) lockAdminPanel();
    showToast(normalized.message, 'error');
  }

  /* ---------------- Admin dashboard ---------------- */
  function loadAdminData(options) {
    var config = options || {};
    if (!state.adminToken || !state.adminVerified) {
      renderAdminAuthState();
      if (!config.silent) showToast('กรุณา Login Admin ก่อน', 'error');
      return Promise.resolve(null);
    }
    if (state.adminLoading) return Promise.resolve(state.adminData);
    state.adminLoading = true;
    setLoading(true);
    return callServer('getAdminData', [state.adminToken])
      .then(function (data) {
        if (!data || !data.ok) throw new Error('Session ไม่ถูกต้อง กรุณา Login ใหม่');
        state.adminData = data;
        state.adminVerified = true;
        renderAdminAuthState();
        renderAdminDashboard(data);
        return data;
      })
      .catch(function (error) {
        if (isAuthError(error)) lockAdminPanel();
        if (!config.silent) showToast(normalizeError(error).message, 'error');
        throw error;
      })
      .then(function (data) { state.adminLoading = false; setLoading(false); return data; }, function (error) { state.adminLoading = false; setLoading(false); throw error; });
  }

  function renderAdminDashboard(data) {
    var stats = data.stats || {};
    text('statTotalTypes', numberValue(stats.totalTypes));
    text('statActiveTypes', numberValue(stats.activeTypes));
    text('statTotalStock', numberValue(stats.totalStock));
    text('statLowStock', numberValue(stats.lowStockCount));
    text('statTransactionCount', numberValue(stats.transactionCount));
    text('statReturnedQtyTotal', numberValue(stats.returnedQtyTotal));
    var admin = data.currentAdmin || {};
    text('adminCurrentUser', 'Admin: ' + (admin.displayName || admin.username || '-') + ' (' + (admin.role || 'admin') + ')');
    state.transactionById = {};
    state.transactionItemById = {};
    (data.recentTransactions || []).forEach(function (tx) { state.transactionById[tx.txId] = tx; });
    (data.transactionItems || []).forEach(function (item) { state.transactionItemById[item.itemId] = item; });
    state.adminData = data;
    applyLogoSettings(data.logo || {});
    renderSiteLogoForm(data.logo || {});
    renderInkTable(data.inks || []);
    renderPrinterAdmin(data);
    renderHistoryFilterOptions(data);
    renderRecentTransactions(data.recentTransactions || []);
    renderRecentReturns(data.recentReturns || []);
    renderAuditLog(data.recentAuditLogs || []);
    renderNotificationEmails(data.notificationEmails || []);
    renderDashboardSummary(data.dashboard || {});
    switchAdminTab(state.adminTab);
    window.setTimeout(drawStockChart, 0);
    window.setTimeout(drawMonthlyUsageChart, 0);
  }

  function renderPrinterAdmin(data) {
    var list = $('printerAdminList'), select = $('printerMappingTarget');
    var printers = data.printers || [], mappings = data.printerMappings || [];
    if (list) list.innerHTML = printers.length ? printers.map(function (printer) {
      var count = mappings.filter(function (mapping) { return mapping.printerId === printer.printerId && mapping.isActive; }).length;
      return '<article class="printer-admin-card">' + (printer.imageUrl ? '<img src="' + escapeAttr(printer.imageUrl) + '" alt="" loading="lazy">' : '<span class="printer-placeholder">▣</span>') +
        '<div class="printer-admin-copy"><b>' + escapeHtml(printer.printerName) + '</b><small>' + escapeHtml([printer.model, printer.location].filter(Boolean).join(' · ') || 'ไม่ระบุรุ่น/สถานที่') + '</small><small>' + count + ' ชนิดหมึก · ' + (printer.isActive ? 'เปิดใช้งาน' : 'ปิดใช้งาน') + '</small></div>' +
        '<div class="printer-admin-actions"><button type="button" class="btn-ghost btn-sm" data-action="edit-printer" data-printer-id="' + escapeAttr(printer.printerId) + '">แก้ไข</button><button type="button" class="btn-ghost btn-sm" data-action="select-mapping-printer" data-printer-id="' + escapeAttr(printer.printerId) + '">จับคู่หมึก</button></div></article>';
    }).join('') : '<p class="muted small">ยังไม่มีเครื่องพิมพ์</p>';
    if (select) {
      var selected = select.value;
      select.innerHTML = '<option value="">เลือกเครื่องพิมพ์</option>' + printers.map(function (printer) { return '<option value="' + escapeAttr(printer.printerId) + '">' + escapeHtml(printer.printerName + (printer.model ? ' · ' + printer.model : '')) + (printer.isActive ? '' : ' (ปิดใช้งาน)') + '</option>'; }).join('');
      if (printers.some(function (printer) { return printer.printerId === selected; })) select.value = selected;
    }
    var legacyBox = $('legacyPrinterImageList');
    var legacyImages = data.legacyPrinterImages || [];
    if (legacyBox) legacyBox.innerHTML = legacyImages.length ? legacyImages.map(function (image) {
      return '<article class="printer-admin-card"><img src="' + escapeAttr(image.imageUrl) + '" alt="รูปเดิมของ ' + escapeAttr(image.inkName) + '" loading="lazy"><div class="printer-admin-copy"><b>' + escapeHtml(image.inkName) + '</b><small>' + escapeHtml(image.imageFileName || 'รูปจากข้อมูลชนิดหมึกเดิม') + '</small></div><button type="button" class="btn-ghost btn-sm" data-action="use-legacy-printer-image" data-image-url="' + escapeAttr(image.imageUrl) + '" data-image-file-id="' + escapeAttr(image.imageFileId) + '" data-image-file-name="' + escapeAttr(image.imageFileName) + '">ใช้รูปนี้</button></article>';
    }).join('') : '<p class="muted small">ไม่มีรูปเก่าค้างให้ย้าย</p>';
    renderPrinterInkChecklist();
    var warnings = data.configurationWarnings || {};
    var alertNode = $('printerConfigWarnings');
    if (alertNode) {
      var messages = [];
      if ((warnings.printersWithoutInks || []).length) messages.push('เครื่องยังไม่จับคู่หมึก: ' + warnings.printersWithoutInks.join(', '));
      if ((warnings.inksWithoutPrinters || []).length) messages.push('หมึกยังไม่ผูกกับเครื่อง: ' + warnings.inksWithoutPrinters.join(', '));
      alertNode.innerHTML = messages.length ? '<div class="inline-help warning-help">' + messages.map(escapeHtml).join('<br>') + '</div>' : '';
    }
  }

  function renderPrinterInkChecklist() {
    var box = $('printerInkChecklist'), target = $('printerMappingTarget');
    if (!box || !target) return;
    var printerId = target.value;
    var manager = $('printerShortcutManager');
    if (!printerId || !state.adminData) {
      box.innerHTML = '<p class="muted small">เลือกเครื่องพิมพ์ก่อน</p>';
      if (manager) manager.classList.add('hidden');
      return;
    }
    var selected = new Set((state.adminData.printerMappings || []).filter(function (mapping) { return mapping.printerId === printerId && mapping.isActive; }).map(function (mapping) { return mapping.inkId; }));
    var inks = state.adminData.inks || [];
    box.innerHTML = inks.length ? inks.map(function (ink, index) {
      var disabled = !ink.isActive;
      var currentMapping = (state.adminData.printerMappings || []).filter(function (mapping) { return mapping.printerId === printerId && mapping.inkId === ink.inkId; })[0];
      return '<div class="printer-ink-check' + (disabled ? ' disabled' : '') + '"><label><input type="checkbox" data-printer-ink-id="' + escapeAttr(ink.inkId) + '" ' + (selected.has(ink.inkId) ? 'checked' : '') + ' ' + (disabled ? 'disabled' : '') + '><span><b>' + escapeHtml(ink.inkName) + '</b><small>' + escapeHtml(ink.colorCode || ink.category || 'หมึก') + ' · คงเหลือ ' + numberValue(ink.stockQty) + ' ' + escapeHtml(ink.unit || '') + '</small></span></label><input aria-label="ลำดับ ' + escapeAttr(ink.inkName) + '" data-printer-sort-order="' + escapeAttr(ink.inkId) + '" type="number" min="1" step="1" value="' + (currentMapping ? numberValue(currentMapping.sortOrder) : index + 1) + '" ' + (disabled ? 'disabled' : '') + '></div>';
    }).join('') : '<p class="muted small">เพิ่มชนิดหมึกก่อน</p>';
    var printer = (state.adminData.printers || []).filter(function (item) { return item.printerId === printerId; })[0];
    var shortcuts = printer && Array.isArray(printer.shortcuts) ? printer.shortcuts : [];
    var list = $('printerShortcutList'), options = $('printerShortcutInkOptions');
    if (manager) manager.classList.remove('hidden');
    if (list) list.innerHTML = shortcuts.length ? shortcuts.map(function (shortcut, index) {
      return '<div class="printer-shortcut-chip"><span><b>' + escapeHtml(shortcut.name) + '</b><small>' + shortcut.inkIds.length + ' ชนิดหมึก</small></span><button type="button" class="btn-ghost btn-sm" data-remove-printer-shortcut="' + index + '" aria-label="ลบปุ่มลัด ' + escapeAttr(shortcut.name) + '">ลบ</button></div>';
    }).join('') : '<p class="muted small">ยังไม่มีปุ่มลัด</p>';
    if (options) options.innerHTML = inks.filter(function (ink) { return ink.isActive && selected.has(ink.inkId); }).map(function (ink) {
      return '<label class="checkbox-line"><input type="checkbox" data-printer-shortcut-ink-id="' + escapeAttr(ink.inkId) + '"><span>' + escapeHtml(ink.inkName) + (ink.colorCode ? ' · ' + escapeHtml(ink.colorCode) : '') + '</span></label>';
    }).join('') || '<p class="muted small">บันทึกการจับคู่หมึกก่อน จึงจะสร้างปุ่มลัดได้</p>';
  }

  function persistPrinterShortcuts(shortcuts) {
    if (!requireAdminLogin()) return;
    var printerId = $('printerMappingTarget').value;
    if (!printerId) { showToast('เลือกเครื่องพิมพ์ก่อน', 'error'); return; }
    setLoading(true);
    callServer('savePrinterShortcuts', [state.adminToken, { printerId: printerId, shortcuts: shortcuts }])
      .then(function (result) { if ($('printerShortcutName')) $('printerShortcutName').value = ''; showToast(result.message || 'บันทึกปุ่มลัดแล้ว', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError).then(function () { setLoading(false); });
  }

  function addPrinterShortcut() {
    var name = String($('printerShortcutName').value || '').trim();
    var inkIds = Array.prototype.slice.call(document.querySelectorAll('[data-printer-shortcut-ink-id]:checked')).map(function (input) { return input.getAttribute('data-printer-shortcut-ink-id'); });
    if (!name || !inkIds.length) { showToast('กรอกชื่อและเลือกหมึกอย่างน้อย 1 ชนิด', 'error'); return; }
    var printerId = $('printerMappingTarget').value;
    var printer = (state.adminData.printers || []).filter(function (item) { return item.printerId === printerId; })[0];
    var shortcuts = printer && Array.isArray(printer.shortcuts) ? printer.shortcuts.slice() : [];
    shortcuts.push({ name: name, inkIds: inkIds });
    persistPrinterShortcuts(shortcuts);
  }

  function handleRemovePrinterShortcutClick(event) {
    var button = event.target.closest('[data-remove-printer-shortcut]');
    if (!button) return;
    var printerId = $('printerMappingTarget').value;
    var printer = (state.adminData.printers || []).filter(function (item) { return item.printerId === printerId; })[0];
    var shortcuts = printer && Array.isArray(printer.shortcuts) ? printer.shortcuts.slice() : [];
    shortcuts.splice(Number(button.getAttribute('data-remove-printer-shortcut')), 1);
    persistPrinterShortcuts(shortcuts);
  }

  function clearPrinterForm() {
    var form = $('printerForm'); if (form) form.reset();
    $('printerId').value = ''; $('printerIsActive').checked = true; $('printerSortOrder').value = 0;
    $('printerImageUrl').value = ''; $('printerImageFileId').value = ''; $('printerImageFileName').value = '';
    $('printerImagePreview').textContent = 'ยังไม่มีรูป'; state.pendingPrinterImage = null;
  }

  function editPrinter(printerId) {
    var printer = (state.adminData && state.adminData.printers || []).filter(function (item) { return item.printerId === printerId; })[0];
    if (!printer) return;
    $('printerId').value = printer.printerId; $('printerName').value = printer.printerName;
    $('printerModel').value = printer.model; $('printerLocation').value = printer.location;
    $('printerSortOrder').value = numberValue(printer.sortOrder); $('printerIsActive').checked = printer.isActive;
    $('printerImageUrl').value = printer.imageUrl || ''; $('printerImageFileId').value = printer.imageFileId || ''; $('printerImageFileName').value = printer.imageFileName || '';
    state.pendingPrinterImage = null;
    $('printerImagePreview').innerHTML = printer.imageUrl ? '<img src="' + escapeAttr(printer.imageUrl) + '" alt="รูป ' + escapeAttr(printer.printerName) + '">' : 'ยังไม่มีรูป';
    $('printerForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function useLegacyPrinterImage(button) {
    $('printerImageUrl').value = button.getAttribute('data-image-url') || '';
    $('printerImageFileId').value = button.getAttribute('data-image-file-id') || '';
    $('printerImageFileName').value = button.getAttribute('data-image-file-name') || '';
    state.pendingPrinterImage = null;
    $('printerImagePreview').innerHTML = $('printerImageUrl').value ? '<img src="' + escapeAttr($('printerImageUrl').value) + '" alt="ตัวอย่างรูปเดิม">' : 'ยังไม่มีรูป';
    $('printerForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    showToast('เลือกรูปเดิมแล้ว ให้แก้ไขเครื่องพิมพ์เป้าหมายและบันทึก', 'info');
  }

  function renderInkImagePreview(node, url, altText) {
    if (!node) return;
    var value = String(url || '').trim();
    node.innerHTML = value ? '<img src="' + escapeAttr(value) + '" alt="' + escapeAttr(altText || 'รูปหมึก') + '" loading="lazy">' : 'ไม่มีรูป';
  }

  function previewNewInkImage(event) {
    var fileInput = $('newInkImageFile'), file = fileInput && fileInput.files && fileInput.files[0];
    if (file) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
        showToast('เลือกรูป PNG, JPG, WEBP หรือ GIF ขนาดไม่เกิน 5 MB', 'error'); fileInput.value = ''; renderInkImagePreview($('newInkImagePreview'), '', 'รูปหมึก'); return;
      }
      readFileAsDataUrl(file).then(function (dataUrl) { if (fileInput.files && fileInput.files[0] === file) renderInkImagePreview($('newInkImagePreview'), dataUrl, 'ตัวอย่างรูปหมึก'); });
      return;
    }
    renderInkImagePreview($('newInkImagePreview'), String($('newInkImageUrl') && $('newInkImageUrl').value || '').trim(), 'ตัวอย่างรูปหมึก');
  }

  function uploadInkRowImage(input) {
    if (!requireAdminLogin()) { input.value = ''; return; }
    var file = input.files && input.files[0], row = input.closest('[data-ink-row]');
    if (!file || !row) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      showToast('เลือกรูป PNG, JPG, WEBP หรือ GIF ขนาดไม่เกิน 5 MB', 'error'); input.value = ''; return;
    }
    setLoading(true);
    readFileAsDataUrl(file)
      .then(function (dataUrl) { return callServer('uploadInkImage', [state.adminToken, { inkId: row.getAttribute('data-ink-row'), fileName: file.name, mimeType: file.type, dataUrl: dataUrl }]); })
      .then(function (result) {
        var urlInput = row.querySelector('[data-field="imageUrl"]'), nameInput = row.querySelector('[data-field="imageFileName"]');
        if (urlInput) urlInput.value = result.imageUrl || '';
        if (nameInput) nameInput.value = result.imageFileName || file.name;
        renderInkImagePreview(row.querySelector('[data-ink-image-preview]'), result.imageUrl, 'ตัวอย่างรูปหมึก');
        showToast('อัปโหลดรูปแล้ว กดบันทึกแถวหรือบันทึกทั้งหมดเพื่อผูกกับชนิดหมึก', 'success');
      })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function preparePrinterImage(event) {
    var file = event.target.files && event.target.files[0];
    if (!file) { state.pendingPrinterImage = null; return; }
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      showToast('เลือกรูป PNG, JPG หรือ WEBP ขนาดไม่เกิน 5 MB', 'error'); event.target.value = ''; return;
    }
    var image = new Image(), objectUrl = URL.createObjectURL(file);
    image.onload = function () {
      var scale = Math.min(1, 900 / Math.max(image.width, image.height));
      var canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      var dataUrl = canvas.toDataURL('image/jpeg', 0.84);
      state.pendingPrinterImage = { dataUrl: dataUrl, mimeType: 'image/jpeg', fileName: file.name };
      $('printerImagePreview').innerHTML = '<img src="' + dataUrl + '" alt="ตัวอย่างรูปเครื่องพิมพ์">';
      URL.revokeObjectURL(objectUrl);
    };
    image.onerror = function () { URL.revokeObjectURL(objectUrl); showToast('เปิดไฟล์รูปนี้ไม่ได้', 'error'); };
    image.src = objectUrl;
  }

  function savePrinterForm(event) {
    event.preventDefault(); if (!requireAdminLogin()) return;
    var payload = { printerId: $('printerId').value, printerName: $('printerName').value,
      model: $('printerModel').value, location: $('printerLocation').value,
      sortOrder: $('printerSortOrder').value, isActive: $('printerIsActive').checked,
      imageUrl: $('printerImageUrl').value, imageFileId: $('printerImageFileId').value, imageFileName: $('printerImageFileName').value };
    setLoading(true);
    var upload = state.pendingPrinterImage ? callServer('uploadPrinterImage', [state.adminToken, state.pendingPrinterImage]) : Promise.resolve(null);
    upload.then(function (image) {
      if (image) { payload.imageUrl = image.imageUrl; payload.imageFileId = image.imageFileId; payload.imageFileName = image.imageFileName; }
      return callServer('savePrinter', [state.adminToken, payload]);
    }).then(function (result) { showToast(result.message || 'บันทึกเครื่องพิมพ์แล้ว', 'success'); clearPrinterForm(); return refreshAdminAndPublic(); })
      .catch(handleAdminError).then(function () { setLoading(false); });
  }

  function savePrinterMappings() {
    if (!requireAdminLogin()) return;
    var printerId = $('printerMappingTarget').value;
    if (!printerId) { showToast('เลือกเครื่องพิมพ์ก่อน', 'error'); return; }
    var inkIds = Array.prototype.slice.call(document.querySelectorAll('[data-printer-ink-id]:checked')).map(function (input) {
      var id = input.getAttribute('data-printer-ink-id');
      var order = document.querySelector('[data-printer-sort-order="' + id + '"]');
      return { id: id, order: Math.max(1, numberValue(order && order.value) || 9999) };
    }).sort(function (a, b) { return a.order - b.order; }).map(function (entry) { return entry.id; });
    setLoading(true);
    callServer('savePrinterMappings', [state.adminToken, { printerId: printerId, inkIds: inkIds }])
      .then(function (result) { showToast(result.message || 'บันทึกการจับคู่แล้ว', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError).then(function () { setLoading(false); });
  }

  function renderNotificationEmails(emails) {
    var node = $('notificationEmailList');
    if (!node) return;
    node.innerHTML = emails.length ? emails.map(function (email) { return '<div class="email-row"><span>' + escapeHtml(email) + '</span><button type="button" class="btn-danger btn-sm" data-action="remove-notification-email" data-email="' + escapeAttr(email) + '">ลบ</button></div>'; }).join('') : '<p class="muted small">ยังไม่มีอีเมลแจ้งเตือน</p>';
  }

  function addNotificationEmail(event) {
    event.preventDefault();
    if (!requireAdminLogin()) return;
    var email = $('notificationEmail').value.trim();
    setLoading(true);
    callServer('addNotificationEmail', [state.adminToken, email]).then(function (result) { $('notificationEmailForm').reset(); renderNotificationEmails(result.emails || []); showToast(result.message || 'เพิ่มอีเมลสำเร็จ', 'success'); }).catch(handleAdminError).then(function () { setLoading(false); });
  }

  function removeNotificationEmail(email) {
    if (!requireAdminLogin()) return;
    if (!window.confirm('ต้องการลบอีเมล ' + email + ' หรือไม่')) return;
    setLoading(true);
    callServer('removeNotificationEmail', [state.adminToken, email]).then(function (result) { renderNotificationEmails(result.emails || []); showToast(result.message || 'ลบอีเมลสำเร็จ', 'success'); }).catch(handleAdminError).then(function () { setLoading(false); });
  }

  function renderDashboardSummary(dashboard) {
    var latest = $('dashboardLatestList');
    if (latest) {
      var latestItems = dashboard.latestIncoming || [];
      latest.innerHTML = latestItems.length ? latestItems.map(function (tx) { return '<div class="dashboard-list-item"><div><strong>' + escapeHtml(tx.borrowInkName || '-') + '</strong><span>' + escapeHtml(tx.borrowerName || '-') + '</span></div><b>' + numberValue(tx.borrowQty) + ' ชิ้น</b></div>'; }).join('') : '<p class="muted small">ยังไม่มีรายการ</p>';
    }
    var today = dashboard.today || {};
    text('dashboardTodayDate', today.date ? 'วันที่ ' + today.date : '-');
    var todaySummary = $('dashboardTodaySummary');
    if (todaySummary) todaySummary.innerHTML = '<div class="today-chip"><span>รายการ</span><b>' + numberValue(today.transactionCount) + '</b></div><div class="today-chip"><span>เบิก</span><b>' + numberValue(today.borrowQty) + '</b></div><div class="today-chip"><span>คืน</span><b>' + numberValue(today.returnQty) + '</b></div>';
    var todayList = $('dashboardTodayList');
    if (todayList) { var txs = today.transactions || []; todayList.innerHTML = txs.length ? txs.slice(0, 5).map(function (tx) { return '<div class="dashboard-list-item"><div><strong>' + escapeHtml(tx.borrowInkName || '-') + '</strong><span>' + escapeHtml(tx.txDate || '-') + '</span></div><b>' + numberValue(tx.borrowQty) + '</b></div>'; }).join('') : '<p class="muted small">ยังไม่มีรายการวันนี้</p>'; }
    var low = $('dashboardLowStockList');
    if (low) { var lowItems = dashboard.lowStockItems || []; low.innerHTML = lowItems.length ? lowItems.slice(0, 8).map(function (ink) { return '<div class="dashboard-list-item warning"><div><strong>' + escapeHtml(ink.inkName || '-') + '</strong><span>ขั้นต่ำ ' + numberValue(ink.minQty) + '</span></div><b>' + numberValue(ink.stockQty) + '</b></div>'; }).join('') : '<p class="muted small">ไม่มีรายการแจ้งเตือน</p>'; }
    var alerts = $('dashboardAlertsList');
    if (alerts) { var negative = (dashboard.alerts && dashboard.alerts.negativeStockItems) || []; var incomplete = (dashboard.alerts && dashboard.alerts.incompleteReturnItems) || []; var messages = []; if (negative.length) messages.push('<div class="alert-item danger"><b>พบสต๊อกติดลบ ' + negative.length + ' รายการ</b><span>กรุณาตรวจสอบข้อมูลหมึก</span></div>'); if (incomplete.length) messages.push('<div class="alert-item warning"><b>รายการไม่ได้คืนหมึกเก่า ' + incomplete.length + ' รายการ</b><span>ตรวจสอบประวัติรายการเพิ่มเติม</span></div>'); alerts.innerHTML = messages.length ? messages.join('') : '<p class="muted small">ระบบปกติ</p>'; }
  }

  function drawStockChart() {
    var canvas = $('stockChart');
    if (!canvas) return;
    var inks = state.adminData && Array.isArray(state.adminData.inks) ? state.adminData.inks : [];
    var summary = $('stockChartSummary');
    if (summary) summary.textContent = 'แสดง ' + inks.length + ' ชนิดหมึก';
    var width = Math.max(520, canvas.clientWidth || 520);
    var height = 270;
    var ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = '12px Segoe UI, Noto Sans Thai, sans-serif';
    ctx.textBaseline = 'middle';
    if (!inks.length) { ctx.fillStyle = '#64748b'; ctx.textAlign = 'center'; ctx.fillText('ยังไม่มีข้อมูลสต๊อกสำหรับแสดงกราฟ', width / 2, height / 2); return; }
    var graphColors = ['#2563eb', '#f97316', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4', '#eab308'];
    var items = inks.map(function (ink, index) { return { name: String(ink.inkName || '-'), stock: Math.max(0, numberValue(ink.stockQty)), minimum: Math.max(0, numberValue(ink.minQty)), color: graphColors[index % graphColors.length], active: Boolean(ink.isActive) }; });
    var max = 1;
    items.forEach(function (item) { max = Math.max(max, item.stock, item.minimum); });
    max *= 1.15;
    var pad = { top: 18, right: 20, bottom: 58, left: 42 };
    var plotWidth = width - pad.left - pad.right;
    var plotHeight = height - pad.top - pad.bottom;
    function y(value) { return pad.top + plotHeight - value / max * plotHeight; }
    ctx.strokeStyle = '#e2e8f0';
    ctx.fillStyle = '#64748b';
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    for (var step = 0; step <= 4; step += 1) {
      var value = max / 4 * step;
      var lineY = y(value);
      ctx.beginPath(); ctx.moveTo(pad.left, lineY); ctx.lineTo(width - pad.right, lineY); ctx.stroke();
      ctx.fillText(String(Math.round(value)), pad.left - 8, lineY);
    }
    var slot = plotWidth / items.length;
    var barWidth = Math.min(46, Math.max(18, slot * 0.56));
    items.forEach(function (item, index) {
      var center = pad.left + slot * index + slot / 2;
      var top = y(item.stock);
      var barHeight = Math.max(0, pad.top + plotHeight - top);
      ctx.fillStyle = item.active ? item.color : '#9aaba7';
      ctx.globalAlpha = item.stock <= item.minimum ? 0.72 : 0.9;
      ctx.fillRect(center - barWidth / 2, top, barWidth, barHeight);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#f59e0b';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(center - barWidth / 2 - 2, y(item.minimum)); ctx.lineTo(center + barWidth / 2 + 2, y(item.minimum)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#172033';
      ctx.fillText(String(item.stock), center, Math.max(pad.top + 8, top - 10));
      ctx.fillStyle = '#64748b';
      ctx.fillText(item.name.length > 12 ? item.name.slice(0, 12) + '…' : item.name, center, height - 32);
    });
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f59e0b'; ctx.fillRect(pad.left, height - 14, 16, 2);
    ctx.fillStyle = '#64748b'; ctx.fillText('เส้นประ = จำนวนขั้นต่ำ', pad.left + 22, height - 13);
  }

  function drawMonthlyUsageChart() {
    var canvas = $('monthlyUsageChart');
    if (!canvas) return;
    var items = state.adminData && state.adminData.dashboard && Array.isArray(state.adminData.dashboard.monthlyUsage) ? state.adminData.dashboard.monthlyUsage : [];
    var width = Math.max(320, canvas.clientWidth || 520), height = 190;
    var ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    canvas.style.height = height + 'px';
    var ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
    if (!items.length) { ctx.fillStyle = '#64748b'; ctx.textAlign = 'center'; ctx.font = '12px Segoe UI, Noto Sans Thai, sans-serif'; ctx.fillText('ยังไม่มีข้อมูลการใช้งานรายเดือน', width / 2, height / 2); return; }
    var max = Math.max.apply(null, items.map(function (item) { return numberValue(item.qty); }).concat([1]));
    var pad = { top: 16, right: 16, bottom: 34, left: 36 }, plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
    ctx.strokeStyle = '#e2e8f0'; ctx.fillStyle = '#64748b'; ctx.font = '11px Segoe UI, Noto Sans Thai, sans-serif'; ctx.textAlign = 'right';
    for (var step = 0; step <= 3; step += 1) { var value = Math.round(max / 3 * step); var yy = pad.top + plotH - (value / max * plotH); ctx.beginPath(); ctx.moveTo(pad.left, yy); ctx.lineTo(width - pad.right, yy); ctx.stroke(); ctx.fillText(String(value), pad.left - 6, yy); }
    var slot = plotW / items.length, barW = Math.min(54, Math.max(18, slot * 0.58));
    items.forEach(function (item, index) { var x = pad.left + slot * index + slot / 2, qty = numberValue(item.qty), barH = qty / max * plotH, y = pad.top + plotH - barH; var gradient = ctx.createLinearGradient(0, y, 0, pad.top + plotH); gradient.addColorStop(0, '#2563eb'); gradient.addColorStop(1, '#06b6d4'); ctx.fillStyle = gradient; ctx.fillRect(x - barW / 2, y, barW, barH); ctx.fillStyle = '#172033'; ctx.textAlign = 'center'; ctx.fillText(String(qty), x, Math.max(10, y - 8)); ctx.fillStyle = '#64748b'; ctx.fillText(String(item.month || '').slice(5), x, height - 14); });
  }

  function renderInkTable(inks) {
    var bodyNode = $('inkTableBody');
    if (!bodyNode) return;
    if (!inks.length) { bodyNode.innerHTML = '<tr><td colspan="11">ยังไม่มีชนิดหมึก</td></tr>'; return; }
    var html = '';
    inks.forEach(function (ink) {
      var id = escapeAttr(ink.inkId);
      var active = Boolean(ink.isActive);
      html += '<tr data-ink-row="' + id + '" data-ink-category="' + escapeAttr(ink.category || 'TONER') + '" data-category-unspecified="' + Boolean(ink.categoryUnspecified) + '" class="' + (active ? '' : 'muted-row') + '">';
      html += '<td data-label="ชื่อหมึก"><input class="ink-name-input" data-field="inkName" value="' + escapeAttr(ink.inkName) + '"></td>';
      html += '<td data-label="ประเภท"><select data-field="category"><option value="TONER" ' + (ink.category !== 'REFILL_INK' ? 'selected' : '') + '>Toner</option><option value="REFILL_INK" ' + (ink.category === 'REFILL_INK' ? 'selected' : '') + '>หมึกเติม</option></select></td>';
      html += '<td data-label="รหัสสี"><select data-field="colorCode"><option value="" ' + (!ink.colorCode ? 'selected' : '') + '>—</option>' + ['K','C','M','Y'].map(function(code){ return '<option value="' + code + '" ' + (ink.colorCode === code ? 'selected' : '') + '>' + code + '</option>'; }).join('') + '</select></td>';
      html += '<td data-label="หน่วย"><input data-field="unit" maxlength="20" value="' + escapeAttr(ink.unit || 'ชิ้น') + '"></td>';
      html += '<td data-label="คำอธิบาย"><input data-field="description" maxlength="240" placeholder="รายละเอียดเพิ่มเติม" value="' + escapeAttr(ink.description || '') + '"></td>';
      html += '<td data-label="นโยบายคืน"><label class="checkbox-line"><input type="checkbox" data-field="returnRequired" ' + (ink.returnRequired !== false ? 'checked' : '') + '> บังคับคืน</label><label class="checkbox-line"><input type="checkbox" data-field="returnSameType" ' + (ink.returnSameType ? 'checked' : '') + '> คืนชนิดเดิม</label></td>';
      html += '<td data-label="รูปหมึก"><div class="ink-image-admin"><div class="ink-image-preview" data-ink-image-preview>' + (ink.imageUrl ? '<img src="' + escapeAttr(ink.imageUrl) + '" alt="รูปหมึก" loading="lazy">' : 'ไม่มีรูป') + '</div><input type="url" data-field="imageUrl" aria-label="ลิงก์รูปหมึก" placeholder="วางลิงก์รูป" value="' + escapeAttr(ink.imageUrl || '') + '"><input type="hidden" data-field="imageFileName" value="' + escapeAttr(ink.imageFileName || '') + '"><input type="file" data-ink-image-file data-ink-id="' + id + '" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="แนบรูปหมึก"></div></td>';
      html += '<td data-label="คงเหลือ"><input class="ink-number-input" data-field="stockQty" type="number" min="0" step="1" value="' + numberValue(ink.stockQty) + '"></td>';
      html += '<td data-label="ขั้นต่ำ"><input class="ink-number-input" data-field="minQty" type="number" min="0" step="1" value="' + numberValue(ink.minQty) + '"></td>';
      html += '<td class="ink-status-cell" data-label="สถานะ"><strong>' + (active ? 'เปิดใช้งาน' : 'ปิดใช้งาน') + '</strong></td>';
      html += '<td data-label="จัดการ"><div class="row-actions"><button type="button" class="btn-primary" data-action="save-ink" data-ink-id="' + id + '">บันทึก</button><button type="button" class="' + (active ? 'btn-danger' : 'btn-success') + '" data-action="toggle-ink" data-ink-id="' + id + '" data-next-active="' + (!active) + '">' + (active ? 'ปิดใช้งาน' : 'เปิดใช้งาน') + '</button></div></td></tr>';
    });
    bodyNode.innerHTML = html;
    filterInkTableRows();
  }

  function filterInkTableRows() {
    var filter = String($('inkTypeFilter') && $('inkTypeFilter').value || 'ALL');
    Array.prototype.forEach.call(document.querySelectorAll('[data-ink-row]'), function (row) {
      row.hidden = filter === 'UNSET' ? row.getAttribute('data-category-unspecified') !== 'true' : (filter !== 'ALL' && row.getAttribute('data-ink-category') !== filter);
    });
  }

  function renderAdminColorEditor() { return ''; }

  function findInk(inkId) {
    var id = String(inkId || '');
    for (var i = 0; i < state.inks.length; i += 1) if (String(state.inks[i].inkId) === id) return state.inks[i];
    if (state.adminData && Array.isArray(state.adminData.inks)) for (var j = 0; j < state.adminData.inks.length; j += 1) if (String(state.adminData.inks[j].inkId) === id) return state.adminData.inks[j];
    return null;
  }

  function findInkRow(inkId) {
    var rows = document.querySelectorAll('[data-ink-row]');
    var id = String(inkId || '');
    for (var i = 0; i < rows.length; i += 1) if (rows[i].getAttribute('data-ink-row') === id) return rows[i];
    return null;
  }

  function getEditableInkPayload(inkId, overrides) {
    if (!requireAdminLogin()) return null;
    var row = findInkRow(inkId);
    var current = findInk(inkId);
    if (!row || !current) return null;
    var values = {};
    var fields = row.querySelectorAll('[data-field]');
    Array.prototype.forEach.call(fields, function (field) { values[field.getAttribute('data-field')] = field.type === 'checkbox' ? field.checked : field.value; });
    var payload = { inkId: String(inkId), inkName: values.inkName || current.inkName, stockQty: values.stockQty, minQty: values.minQty, isActive: current.isActive, inkColor: current.inkColor, printerColor: current.printerColor, imageUrl: values.imageUrl || '', imageFileName: values.imageFileName || '', description: values.description || '', category: values.category || current.category || 'TONER', colorCode: values.colorCode || '', unit: values.unit || current.unit || 'ชิ้น', returnRequired: values.returnRequired, returnSameType: values.returnSameType };
    var extra = overrides || {};
    Object.keys(extra).forEach(function (key) { payload[key] = extra[key]; });
    return payload;
  }

  function saveInk(inkId) {
    var payload = getEditableInkPayload(inkId);
    if (!payload) return;
    setLoading(true);
    callServer('updateInk', [state.adminToken, payload])
      .then(function (result) { showToast(result.message || 'บันทึกข้อมูลหมึกสำเร็จ', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function toggleInk(inkId, active) {
    var payload = getEditableInkPayload(inkId, { isActive: Boolean(active) });
    if (!payload) return;
    setLoading(true);
    callServer('updateInk', [state.adminToken, payload])
      .then(function (result) { showToast(result.message || 'เปลี่ยนสถานะหมึกสำเร็จ', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function saveAllInks() {
    if (!requireAdminLogin()) return;
    var rows = document.querySelectorAll('[data-ink-row]');
    var payloads = [];
    Array.prototype.forEach.call(rows, function (row) { var payload = getEditableInkPayload(row.getAttribute('data-ink-row')); if (payload) payloads.push(payload); });
    if (!payloads.length) return;
    setLoading(true);
    callServer('updateInks', [state.adminToken, payloads])
      .then(function (result) { showToast(result.message || 'บันทึกข้อมูลหมึกทั้งหมดสำเร็จ', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function setAllInksActive(active) {
    if (!requireAdminLogin()) return;
    var rows = document.querySelectorAll('[data-ink-row]');
    var payloads = [];
    Array.prototype.forEach.call(rows, function (row) {
      var payload = getEditableInkPayload(row.getAttribute('data-ink-row'), { isActive: Boolean(active) });
      if (payload) payloads.push(payload);
    });
    if (!payloads.length) { showToast('ยังไม่มีรายการชนิดหมึก', 'error'); return; }
    var actionText = active ? 'เปิดใช้งาน' : 'ปิดใช้งาน';
    if (!window.confirm('ต้องการ' + actionText + 'หมึกทั้งหมด ' + payloads.length + ' รายการหรือไม่')) return;
    setLoading(true);
    callServer('updateInks', [state.adminToken, payloads])
      .then(function (result) { showToast(result.message || actionText + 'หมึกทั้งหมดสำเร็จ', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function addInk(event) {
    event.preventDefault();
    if (!requireAdminLogin()) return;
    var category = $('newInkCategory').value;
    var payload = { inkName: $('newInkName').value, stockQty: $('newStockQty').value, minQty: $('newMinQty').value, inkColor: $('newInkColor').value, printerColor: $('newPrinterColor').value, imageUrl: $('newInkImageUrl').value.trim(), imageFileName: $('newInkImageFileName').value, description: $('newInkDescription').value.trim(), category: category, colorCode: $('newInkColorCode').value, unit: $('newInkUnit').value, returnRequired: true, returnSameType: category === 'TONER' };
    var file = $('newInkImageFile').files && $('newInkImageFile').files[0];
    setLoading(true);
    var imageUpload = file ? readFileAsDataUrl(file).then(function (dataUrl) { return callServer('uploadInkImage', [state.adminToken, { inkId: 'new', fileName: file.name, mimeType: file.type, dataUrl: dataUrl }]); }).then(function (result) { payload.imageUrl = result.imageUrl || ''; payload.imageFileName = result.imageFileName || file.name; }) : Promise.resolve();
    imageUpload.then(function () { return callServer('addInk', [state.adminToken, payload]); })
      .then(function (result) { showToast(result.message || 'เพิ่มชนิดหมึกสำเร็จ', 'success'); $('addInkForm').reset(); $('newStockQty').value = 0; $('newMinQty').value = 0; $('newInkUnit').value = $('newInkCategory').value === 'REFILL_INK' ? 'ขวด' : 'ตลับ'; renderInkImagePreview($('newInkImagePreview'), '', 'รูปหมึก'); resetNewColorFields(); return refreshAdminAndPublic(); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function addInkSet(event) {
    event.preventDefault(); if (!requireAdminLogin()) return;
    var payload = { baseName: $('inkSetBaseName').value, stockQty: $('inkSetStock').value, minQty: $('inkSetMinimum').value, unit: $('inkSetUnit').value };
    setLoading(true);
    callServer('addInkRefillSet', [state.adminToken, payload]).then(function (result) {
      showToast(result.message || 'สร้างหมึกเติมครบ 4 สีแล้ว', 'success'); $('addInkSetForm').reset(); $('inkSetUnit').value = 'ขวด'; return refreshAdminAndPublic();
    }).catch(handleAdminError).then(function () { setLoading(false); });
  }

  function renderHistoryFilterOptions(data) {
    var printer = $('historyPrinterFilter'), ink = $('historyInkFilter');
    if (printer) { var oldPrinter = printer.value; printer.innerHTML = '<option value="">ทุกเครื่อง</option>' + (data.printers || []).map(function (p) { return '<option value="' + escapeAttr(p.printerId) + '">' + escapeHtml(p.printerName) + '</option>'; }).join(''); printer.value = oldPrinter; }
    if (ink) { var oldInk = ink.value; ink.innerHTML = '<option value="">ทุกชนิด</option>' + (data.inks || []).map(function (i) { return '<option value="' + escapeAttr(i.inkId) + '">' + escapeHtml(i.inkName) + '</option>'; }).join(''); ink.value = oldInk; }
  }

  function filterHistoryTransactions() {
    var data = state.adminData || {};
    renderRecentTransactions(data.recentTransactions || []);
  }

  function refreshAdminAndPublic() { return loadAdminData({ silent: true }).then(function () { return loadPublicData(); }); }

  function actionLabel(action) {
    var labels = { EXCHANGE: 'รับ-คืนพร้อมกัน', ADJUST: 'ปรับสต๊อก', CANCELLED: 'ยกเลิกรายการ' };
    return labels[action] || action || '-';
  }

  function formatHistoryDate(value) {
    var raw = String(value || '').trim();
    if (!raw) return '-';
    var date = new Date(raw);
    if (!isFinite(date.getTime())) return raw.slice(0, 10);
    try { return date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' }); }
    catch (error) { return raw.slice(0, 10); }
  }

  function getHistoryPrintersForInk(inkId) {
    var data = state.adminData || {};
    var printers = data.printers || [];
    return (data.printerMappings || []).filter(function (mapping) {
      return mapping.inkId === inkId && mapping.isActive;
    }).sort(function (a, b) {
      return numberValue(a.sortOrder) - numberValue(b.sortOrder);
    }).map(function (mapping) {
      return printers.filter(function (printer) {
        return printer.printerId === mapping.printerId && printer.isActive;
      })[0];
    }).filter(Boolean).map(function (printer) {
      return [printer.printerName, printer.model].filter(Boolean).join(' · ');
    }).filter(function (name, index, all) { return name && all.indexOf(name) === index; });
  }

  function renderRecentTransactions(items) {
    var node = $('recentTxBody');
    if (!node) return;
    var from = String($('historyDateFrom') && $('historyDateFrom').value || ''), to = String($('historyDateTo') && $('historyDateTo').value || '');
    var printerFilter = String($('historyPrinterFilter') && $('historyPrinterFilter').value || ''), inkFilter = String($('historyInkFilter') && $('historyInkFilter').value || '');
    var borrowerFilter = String($('historyBorrowerFilter') && $('historyBorrowerFilter').value || '').trim().toLowerCase();
    items = items.filter(function (tx) {
      var day = formatHistoryDate(tx.txDate);
      var matchesDateRange = !from && !to || day !== '-' && (!from || day >= from) && (!to || day <= to);
      var hasInk = (tx.items || []).some(function (item) { return item.inkId === inkFilter; }) || tx.borrowInkId === inkFilter;
      return matchesDateRange && (!printerFilter || tx.printerId === printerFilter) && (!inkFilter || hasInk) && (!borrowerFilter || (String(tx.borrowerName || '') + ' ' + String(tx.department || '')).toLowerCase().indexOf(borrowerFilter) >= 0);
    });
    if (!items.length) { node.innerHTML = '<tr><td colspan="5">ยังไม่มีรายการ</td></tr>'; return; }
    var html = '';
    items.forEach(function (tx) {
      state.transactionById[tx.txId] = tx;
      var action = tx.isCancelled ? 'ยกเลิกรายการ' : actionLabel(tx.action);
      var detailItems = (tx.items || []).length ? tx.items : (tx.borrowInkId ? [{ itemId: '', inkId: tx.borrowInkId, inkName: tx.borrowInkName, borrowQty: tx.borrowQty, returnInkId: tx.returnInkId, returnInkName: tx.returnInkName, returnQty: tx.returnQty, remainAfter: tx.remainAfter }] : []);
      var details = detailItems.map(function (item) {
        var edit = !tx.isCancelled && item.itemId ? '<button type="button" class="btn-ghost btn-sm" data-action="correct-item" data-item-id="' + escapeAttr(item.itemId) + '">แก้ไขจำนวน</button>' : '';
        var compatiblePrinters = getHistoryPrintersForInk(item.inkId || '');
        var printerInfo = compatiblePrinters.length
          ? '<small class="tx-item-printers">เครื่องที่รองรับปัจจุบัน: ' + escapeHtml(compatiblePrinters.join(', ')) + '</small>'
          : '<small class="tx-item-printers">ยังไม่มีข้อมูลจับคู่เครื่องพิมพ์</small>';
        var returnPrinterInfo = '';
        if (item.returnQty && item.returnInkId && item.returnInkId !== item.inkId) {
          var returnCompatiblePrinters = getHistoryPrintersForInk(item.returnInkId);
          returnPrinterInfo = returnCompatiblePrinters.length
            ? '<small class="tx-item-printers">หมึกคืน ' + escapeHtml(item.returnInkName || 'คนละชนิด') + ' · เครื่องที่รองรับปัจจุบัน: ' + escapeHtml(returnCompatiblePrinters.join(', ')) + '</small>'
            : '<small class="tx-item-printers">หมึกคืน ' + escapeHtml(item.returnInkName || 'คนละชนิด') + ' · ยังไม่มีข้อมูลจับคู่เครื่องพิมพ์</small>';
        }
        return '<div class="tx-item-detail"><span><b>' + escapeHtml(item.inkName || '-') + '</b><small>ยืม ' + numberValue(item.borrowQty) + (item.returnQty ? ' · คืน ' + escapeHtml(item.returnInkName || item.inkName || '') + ' ' + numberValue(item.returnQty) : ' · ไม่มีคืน') + ' · คงเหลือ ' + numberValue(item.remainAfter) + '</small>' + printerInfo + returnPrinterInfo + '</span>' + edit + '</div>';
      }).join('');
      var manage = tx.isCancelled ? '<span class="history-status history-status-cancelled">ยกเลิกแล้ว</span>' :
        '<div class="history-row-actions">' + (!tx.items.length ? '<button type="button" class="btn-warning btn-sm" data-action="correct-tx" data-tx-id="' + escapeAttr(tx.txId) + '">แก้ไข</button>' : '') +
        (tx.action === 'EXCHANGE' ? '<button type="button" class="btn-danger btn-sm" data-action="cancel-tx" data-tx-id="' + escapeAttr(tx.txId) + '">ยกเลิก</button>' : '') + '</div>';
      var itemLabel = detailItems.length ? '<details class="tx-items-details" open><summary>หมึก ' + detailItems.length + ' ชนิด · ยืมรวม ' + numberValue(tx.totalBorrowQty || tx.borrowQty) + '</summary>' + details + '</details>' : escapeHtml(action);
      var personCell = '<span class="history-person"><b>' + escapeHtml(tx.borrowerName || '-') + '</b><small>หน่วยงาน: ' + escapeHtml(tx.department || 'ไม่ระบุ') + '</small></span>';
      var note = String(tx.note || '').trim();
      html += '<tr><td data-label="วันที่บันทึก">' + escapeHtml(formatHistoryDate(tx.txDate)) + '</td><td data-label="ผู้ทำรายการ">' + personCell + '</td><td data-label="รายการหมึก / เครื่องที่รองรับ">' + itemLabel + renderCorrectedBadge(tx) + (tx.isCancelled ? '<small class="history-status-cancelled">' + escapeHtml(action) + '</small>' : '') + '</td><td data-label="หมายเหตุ">' + (note ? escapeHtml(note) : '<span class="history-empty-note">—</span>') + '</td><td data-label="จัดการ">' + manage + '</td></tr>';
    });
    node.innerHTML = html;
  }

  function renderCorrectedBadge(tx) {
    if (!tx.isCorrected) return '';
    var tip = 'แก้ไขโดย ' + (tx.correctedBy || '-') + ' เมื่อ ' + (tx.correctedAt || '-') + ' เหตุผล: ' + (tx.correctionReason || '-') + ' จำนวนเดิม: ' + (tx.originalBorrowQty === null ? '-' : tx.originalBorrowQty);
    return ' <span class="corrected-badge" title="' + escapeAttr(tip) + '">แก้แล้ว</span>';
  }

  function openCorrectTxModal(txId) {
    if (!requireAdminLogin()) return;
    var tx = state.transactionById[String(txId || '')];
    if (!tx) { showToast('ไม่พบข้อมูลรายการที่ต้องการแก้ไข', 'error'); return; }
    $('correctTxId').value = tx.txId;
    $('correctItemId').value = '';
    $('correctBorrowQty').value = numberValue(tx.borrowQty);
    $('correctReason').value = '';
    var hasReturn = Boolean(tx.returnInkId);
    addClass('correctReturnQtyBox', 'hidden', !hasReturn);
    $('correctReturnQty').value = hasReturn ? numberValue(tx.returnQty) : '';
    var summary = 'รายการ: รับ "' + tx.borrowInkName + '" จำนวน ' + tx.borrowQty + ' โดย ' + (tx.borrowerName || '-') + ' (' + (tx.txDate || '-') + ')';
    if (hasReturn) summary += ' · คืน: "' + tx.returnInkName + '" จำนวน ' + tx.returnQty;
    if (tx.isCorrected) summary += ' · เคยแก้ไขโดย ' + (tx.correctedBy || '-') + ' จำนวนที่กรอกครั้งแรก: ' + (tx.originalBorrowQty === null ? '-' : tx.originalBorrowQty);
    text('correctTxSummary', summary);
    addClass('correctTxModal', 'show', true);
    window.setTimeout(function () { $('correctBorrowQty').focus(); }, 50);
  }

  function openCorrectItemModal(itemId) {
    if (!requireAdminLogin()) return;
    var item = state.transactionItemById[String(itemId || '')];
    if (!item) { showToast('ไม่พบรายการหมึกที่ต้องการแก้ไข', 'error'); return; }
    $('correctTxId').value = item.txId; $('correctItemId').value = item.itemId;
    $('correctBorrowQty').value = numberValue(item.borrowQty); $('correctReturnQty').value = numberValue(item.returnQty);
    $('correctReason').value = ''; addClass('correctReturnQtyBox', 'hidden', false);
    text('correctTxSummary', item.inkName + ' · ยืม ' + item.borrowQty + ' · คืน ' + (item.returnInkName || item.inkName || '-') + ' ' + item.returnQty + (item.isCorrected ? ' · เคยแก้ไขแล้ว' : ''));
    addClass('correctTxModal', 'show', true); window.setTimeout(function () { $('correctBorrowQty').focus(); }, 50);
  }

  function closeCorrectTxModal() { addClass('correctTxModal', 'show', false); var form = $('correctTxForm'); if (form) form.reset(); }

  function submitCorrectTx(event) {
    event.preventDefault();
    if (!requireAdminLogin()) return;
    var reason = $('correctReason').value.trim();
    if (reason.length < 5) { showToast('กรุณาระบุเหตุผลในการแก้ไขอย่างน้อย 5 ตัวอักษร', 'error'); return; }
    var hasReturn = !$('correctReturnQtyBox').classList.contains('hidden');
    setLoading(true);
    var itemId = $('correctItemId').value;
    var request = itemId
      ? callServer('correctPrinterTransactionItem', [state.adminToken, { itemId: itemId, newBorrowQty: $('correctBorrowQty').value, newReturnQty: hasReturn ? $('correctReturnQty').value : 0, reason: reason }])
      : callServer('correctTransaction', [state.adminToken, { txId: $('correctTxId').value, newBorrowQty: $('correctBorrowQty').value, newReturnQty: hasReturn ? $('correctReturnQty').value : '', reason: reason }]);
    request
      .then(function (result) { closeCorrectTxModal(); showToast(result.message || 'แก้ไขรายการสำเร็จ', 'success'); return loadAdminData({ silent: true }); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function openCancelTxModal(txId) {
    if (!requireAdminLogin()) return;
    var tx = state.transactionById[String(txId || '')];
    if (!tx || tx.action !== 'EXCHANGE' || tx.isCancelled) { showToast('รายการนี้ไม่สามารถยกเลิกได้', 'error'); return; }
    $('cancelTxId').value = tx.txId;
    $('cancelReason').value = '';
    text('cancelTxSummary', 'รายการ: รับ "' + tx.borrowInkName + '" จำนวน ' + tx.borrowQty + ' โดย ' + (tx.borrowerName || '-') + ' (' + (tx.txDate || '-') + ') — Stock จะถูกคืนกลับ ' + tx.borrowQty + ' รายการ');
    addClass('cancelTxModal', 'show', true);
    window.setTimeout(function () { $('cancelReason').focus(); }, 50);
  }

  function closeCancelTxModal() { addClass('cancelTxModal', 'show', false); var form = $('cancelTxForm'); if (form) form.reset(); }

  function submitCancelTx(event) {
    event.preventDefault();
    if (!requireAdminLogin()) return;
    var reason = $('cancelReason').value.trim();
    if (reason.length < 5) { showToast('กรุณาระบุเหตุผลในการยกเลิกอย่างน้อย 5 ตัวอักษร', 'error'); return; }
    setLoading(true);
    var tx = state.transactionById[$('cancelTxId').value];
    var request = tx && tx.items && tx.items.length
      ? callServer('cancelPrinterTransaction', [state.adminToken, { txId: $('cancelTxId').value, reason: reason }])
      : callServer('cancelTransaction', [state.adminToken, { txId: $('cancelTxId').value, reason: reason }]);
    request
      .then(function (result) { closeCancelTxModal(); showToast(result.message || 'ยกเลิกรายการสำเร็จ', 'success'); return refreshAdminAndPublic(); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function renderRecentReturns(items) {
    var node = $('recentReturnBody');
    if (!node) return;
    if (!items.length) { node.innerHTML = '<tr><td colspan="6">ยังไม่มีรายการคืนหมึกเก่า</td></tr>'; return; }
    node.innerHTML = items.map(function (item) { return '<tr><td>' + escapeHtml(item.returnDate) + '</td><td>' + escapeHtml(item.inkName) + '</td><td>' + numberValue(item.qty) + '</td><td>' + escapeHtml(item.borrowerName) + '</td><td>' + escapeHtml(item.department || '') + '</td><td>' + escapeHtml(item.note || '') + '</td></tr>'; }).join('');
  }

  function renderAuditLog(items) {
    var node = $('recentAuditBody');
    if (!node) return;
    if (!items.length) { node.innerHTML = '<tr><td colspan="5">ยังไม่มีบันทึก</td></tr>'; return; }
    node.innerHTML = items.map(function (item) { return '<tr><td data-label="เวลา">' + escapeHtml(item.timestamp) + '</td><td data-label="ผู้ใช้งาน">' + escapeHtml(item.username) + '</td><td data-label="การกระทำ">' + escapeHtml(item.action) + '</td><td data-label="เป้าหมาย">' + escapeHtml(item.target) + '</td><td data-label="รายละเอียด">' + escapeHtml(item.details) + '</td></tr>'; }).join('');
  }

  /* ---------------- Settings/utility actions ---------------- */
  function changePassword(event) {
    event.preventDefault();
    if (!requireAdminLogin()) return;
    if (!supabaseClient) { showToast('ไม่พบการเชื่อมต่อ Supabase Auth', 'error'); return; }
    var oldPassword = $('oldPassword').value;
    var newPassword = $('newPassword').value;
    if (!oldPassword || !newPassword) { showToast('กรุณากรอกรหัสผ่านเดิมและรหัสผ่านใหม่', 'error'); return; }
    setLoading(true);
    supabaseClient.auth.getUser()
      .then(function (userResult) {
        if (userResult.error || !userResult.data || !userResult.data.user || !userResult.data.user.email) {
          throw new Error('ไม่พบผู้ใช้ Supabase ที่เข้าสู่ระบบ');
        }
        return supabaseClient.auth.signInWithPassword({ email: userResult.data.user.email, password: oldPassword });
      })
      .then(function (authResult) {
        if (authResult.error) throw new Error('รหัสผ่านเดิมไม่ถูกต้อง');
        return supabaseClient.auth.updateUser({ password: newPassword });
      })
      .then(function (updateResult) {
        if (updateResult.error) throw new Error(updateResult.error.message || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
        return callServer('recordAdminPasswordChange', [state.adminToken]);
      })
      .then(function (result) { showToast(result.message || 'เปลี่ยนรหัสผ่านสำเร็จ', 'success'); $('changePasswordForm').reset(); return logoutAdmin(); })
      .catch(function (error) { showToast(normalizeError(error).message, 'error'); })
      .then(function () { setLoading(false); });
  }

  function applyLogoSettings(logo) {
    var config = logo || {};
    var mark = $('brandLogoMark');
    var logoText = $('brandLogoText');
    var image = $('brandLogoImage');
    var loginImage = $('loginBrandImage');
    var loginText = $('loginBrandText');
    var imageUrl = String(config.imageUrl || '').trim();
    if (logoText) {
      logoText.textContent = String(config.logoText || 'INK').trim() || 'INK';
      logoText.classList.toggle('hidden', Boolean(imageUrl));
    }
    if (loginText) {
      loginText.textContent = String(config.logoText || 'INK').trim() || 'INK';
      loginText.classList.toggle('hidden', Boolean(imageUrl));
    }
    if (image && imageUrl) { image.src = imageUrl; image.classList.remove('hidden'); if (mark) mark.classList.add('has-image'); }
    else { if (image) { image.removeAttribute('src'); image.classList.add('hidden'); } if (mark) mark.classList.remove('has-image'); if (logoText) logoText.classList.remove('hidden'); }
    if (loginImage && imageUrl) { loginImage.src = imageUrl; loginImage.classList.remove('hidden'); }
    else if (loginImage) { loginImage.removeAttribute('src'); loginImage.classList.add('hidden'); }
  }

  function renderSiteLogoForm(logo) {
    var config = logo || {};
    if ($('siteLogoText')) $('siteLogoText').value = config.logoText || 'INK';
    if ($('siteLogoImageUrl')) $('siteLogoImageUrl').value = config.imageUrl || '';
    if ($('siteLogoImageFileId')) $('siteLogoImageFileId').value = config.imageFileId || '';
    if ($('siteLogoImageFileName')) $('siteLogoImageFileName').value = config.imageFileName || '';
    setPreviewImage(config.imageUrl || '');
  }

  function saveSiteLogo(event) {
    event.preventDefault();
    if (!requireAdminLogin()) return;
    var payload = { logoText: $('siteLogoText').value, imageUrl: $('siteLogoImageUrl').value, imageFileId: $('siteLogoImageFileId').value, imageFileName: $('siteLogoImageFileName').value };
    setLoading(true);
    callServer('updateSiteLogo', [state.adminToken, payload])
      .then(function (result) { var logo = result.logo || payload; applyLogoSettings(logo); renderSiteLogoForm(logo); showToast(result.message || 'บันทึก Logo สำเร็จ', 'success'); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function previewSiteLogoImageUrl() { setPreviewImage($('siteLogoImageUrl') ? $('siteLogoImageUrl').value.trim() : ''); }

  function setPreviewImage(url) {
    var box = $('siteLogoPreview');
    var image = $('siteLogoPreviewImg');
    if (!box || !image) return;
    if (!url) { box.classList.add('hidden'); image.removeAttribute('src'); return; }
    image.src = normalizeDriveUrl(url);
    box.classList.remove('hidden');
  }

  function clearSiteLogoImage() {
    if ($('siteLogoImageUrl')) $('siteLogoImageUrl').value = '';
    if ($('siteLogoImageFileId')) $('siteLogoImageFileId').value = '';
    if ($('siteLogoImageFileName')) $('siteLogoImageFileName').value = '';
    if ($('siteLogoImageFile')) $('siteLogoImageFile').value = '';
    setPreviewImage('');
  }

  function uploadSiteLogoImage() {
    if (!requireAdminLogin()) return;
    var input = $('siteLogoImageFile');
    var file = input && input.files && input.files[0];
    if (!file) return;
    setLoading(true);
    readFileAsDataUrl(file)
      .then(function (dataUrl) { return callServer('uploadInkImage', [state.adminToken, { inkId: 'SITE-LOGO', fileName: file.name, mimeType: file.type, dataUrl: dataUrl }]); })
      .then(function (result) { $('siteLogoImageUrl').value = result.imageUrl || ''; $('siteLogoImageFileId').value = result.imageFileId || ''; $('siteLogoImageFileName').value = result.imageFileName || ''; setPreviewImage(result.imageUrl || ''); showToast('อัปโหลดรูป Logo สำเร็จ กรุณากดบันทึก Logo', 'success'); })
      .catch(handleAdminError)
      .then(function () { setLoading(false); });
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(new Error('อ่านไฟล์รูปภาพไม่สำเร็จ')); };
      reader.readAsDataURL(file);
    });
  }

  function normalizeDriveUrl(url) {
    var raw = String(url || '').trim();
    if (!raw) return '';
    var match = raw.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/);
    if (match) return 'https://drive.google.com/thumbnail?id=' + match[1] + '&sz=w600';
    return raw;
  }

  function syncNewPrinterColorWithInk() { var ink = $('newInkColor'); var printer = $('newPrinterColor'); if (ink && printer) printer.value = normalizeColor(ink.value); }
  function syncNewInkColorWithPrinter() { var ink = $('newInkColor'); var printer = $('newPrinterColor'); if (ink && printer) ink.value = normalizeColor(printer.value); }

  function updateNewColorPreview(kind) {
    var input = kind === 'printer' ? $('newPrinterColor') : $('newInkColor');
    var preview = kind === 'printer' ? $('newPrinterColorPreview') : $('newInkColorPreview');
    if (input && preview) preview.textContent = normalizeColor(input.value);
  }

  function resetNewColorFields() {
    if ($('newInkColor')) $('newInkColor').value = DEFAULT_COLOR;
    if ($('newPrinterColor')) $('newPrinterColor').value = DEFAULT_COLOR;
    updateNewColorPreview('ink'); updateNewColorPreview('printer');
  }

  function syncInkColorWithPrinter(inkId, value) {
    var row = findInkRow(inkId);
    var color = normalizeColor(value);
    if (!row) return;
    var preview = row.querySelector('[data-color-preview]');
    if (preview) preview.textContent = color;
  }

  function numberValue(value) { var number = Number(value); return isFinite(number) ? number : 0; }
  function normalizeColor(value) { var color = String(value || '').trim(); return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : DEFAULT_COLOR; }
  function escapeHtml(value) { return String(value === null || value === undefined ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;'); }
  function escapeAttr(value) { return escapeHtml(value); }

  function openLegacyGasPage(section) {
    var url = String(supabaseConfig.legacyGasUrl || '').trim();
    if (!url) { showToast('ยังไม่ได้ตั้งค่าลิงก์ GAS เดิม', 'error'); return; }
    var target = window.open(url, '_blank', 'noopener,noreferrer');
    if (!target) showToast('เบราว์เซอร์บล็อกหน้าต่างใหม่ กรุณาอนุญาต Pop-up สำหรับเว็บไซต์นี้', 'error');
    else showToast(section === 'backup' ? 'เปิดหน้าสำรองข้อมูล GAS แล้ว' : 'เปิดหน้าตั้งค่าแจ้งเตือน GAS แล้ว', 'success');
  }

  /* ---------------- GAS-style public page ----------------
   * The live GAS form is the source of truth for the User flow: one new ink,
   * one optional/required old-ink return, and no printer selection. The
   * printer-aware functions above remain available for Admin maintenance and
   * backwards compatibility, but are intentionally not used by this form.
   */
  function renderGasSuggestions() {
    var names = uniqueSuggestionValues((state.employees || []).map(function (row) { return row.fullName || row.name || ''; }));
    var departments = uniqueSuggestionValues((state.departments || []).map(function (row) { return row.departmentName || row.name || ''; }));
    var nameField = $('borrowerName');
    var departmentField = $('department');
    if (nameField) nameField.searchOptions = names;
    if (departmentField) departmentField.searchOptions = departments;
    if (nameField && nameField.getAttribute('aria-expanded') === 'true') renderSearchableOptions(nameField);
    if (departmentField && departmentField.getAttribute('aria-expanded') === 'true') renderSearchableOptions(departmentField);
  }

  function uniqueSuggestionValues(values) {
    var seen = Object.create(null);
    return (values || []).map(function (value) { return String(value || '').trim(); }).filter(function (value) {
      if (!value || seen[value]) return false;
      seen[value] = true;
      return true;
    });
  }

  function normalizeSuggestionQuery(value) {
    return String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  }

  function findSystemDepartment(value) {
    var query = normalizeSuggestionQuery(value);
    if (!query) return '';
    var departments = uniqueSuggestionValues((state.departments || []).map(function (row) {
      return row.departmentName || row.department_name || row.name || '';
    }));
    return departments.filter(function (department) {
      return normalizeSuggestionQuery(department) === query;
    })[0] || '';
  }

  function renderSearchableOptions(field, queryValue) {
    var menu = $(field.getAttribute('aria-controls'));
    if (!menu) return;
    var query = normalizeSuggestionQuery(arguments.length > 1 ? queryValue : field.value);
    var matches = (field.searchOptions || []).filter(function (value) {
      return !query || normalizeSuggestionQuery(value).indexOf(query) >= 0;
    });
    var visible = matches.slice(0, 40);
    menu.innerHTML = visible.map(function (value, index) {
      return '<button type="button" class="searchable-option" role="option" id="' + escapeAttr(field.id) + '-option-' + index + '" aria-selected="false" data-search-value="' + escapeAttr(value) + '">' + escapeHtml(value) + '</button>';
    }).join('');
    if (!matches.length) {
      var isDepartmentField = field.id === 'department';
      var emptyMessage = isDepartmentField
        ? (query ? 'ไม่พบหน่วยงานนี้ในระบบ · เลือกจากรายการที่มีเท่านั้น' : 'ยังไม่มีหน่วยงานในระบบ · กรุณาติดต่อผู้ดูแล')
        : (query ? 'ไม่พบรายการที่ตรงกัน · พิมพ์ชื่อเองได้' : 'ยังไม่มีรายการให้เลือก · พิมพ์ข้อมูลได้เลย');
      menu.innerHTML = '<div class="searchable-empty" role="presentation">' + emptyMessage + '</div>';
    } else if (matches.length > visible.length) {
      menu.innerHTML += '<div class="searchable-more" role="presentation">แสดง 40 รายการแรก · พิมพ์เพิ่มเพื่อค้นหา</div>';
    }
    menu.hidden = false;
    field.setAttribute('aria-expanded', 'true');
    field.removeAttribute('aria-activedescendant');
    field._activeSearchOption = -1;
    var wrapper = field.closest('[data-searchable-field]');
    var toggle = wrapper && wrapper.querySelector('[data-searchable-toggle]');
    if (toggle) toggle.setAttribute('aria-expanded', 'true');
  }

  function closeSearchableOptions(field) {
    var menu = $(field.getAttribute('aria-controls'));
    if (menu) menu.hidden = true;
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
    field._activeSearchOption = -1;
    var wrapper = field.closest('[data-searchable-field]');
    var toggle = wrapper && wrapper.querySelector('[data-searchable-toggle]');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  }

  function setActiveSearchOption(field, index) {
    var menu = $(field.getAttribute('aria-controls'));
    var options = menu ? menu.querySelectorAll('[data-search-value]') : [];
    if (!options.length) return;
    var active = Math.max(0, Math.min(index, options.length - 1));
    Array.prototype.forEach.call(options, function (option, optionIndex) {
      option.setAttribute('aria-selected', optionIndex === active ? 'true' : 'false');
    });
    field._activeSearchOption = active;
    field.setAttribute('aria-activedescendant', options[active].id);
    if (options[active].scrollIntoView) options[active].scrollIntoView({ block: 'nearest' });
  }

  function selectSearchableOption(field, value) {
    field.value = value;
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    closeSearchableOptions(field);
  }

  function wireSearchableDropdown(fieldId) {
    var field = $(fieldId);
    if (!field || field.dataset.searchDropdownBound) return;
    var wrapper = field.closest('[data-searchable-field]');
    var menu = $(field.getAttribute('aria-controls'));
    var toggle = wrapper && wrapper.querySelector('[data-searchable-toggle]');
    if (!wrapper || !menu || !toggle) return;
    field.dataset.searchDropdownBound = '1';
    field.searchOptions = [];
    field._activeSearchOption = -1;
    var pendingOptionPointer = null;
    field.addEventListener('focus', function () { renderSearchableOptions(field); });
    field.addEventListener('input', function () { renderSearchableOptions(field); });
    field.addEventListener('keydown', function (event) {
      var isOpen = field.getAttribute('aria-expanded') === 'true';
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!isOpen) renderSearchableOptions(field);
        var options = menu.querySelectorAll('[data-search-value]');
        if (!options.length) return;
        event.preventDefault();
        var next = field._activeSearchOption;
        if (event.key === 'ArrowDown') next = next < 0 ? 0 : next + 1;
        else next = next < 0 ? options.length - 1 : next - 1;
        setActiveSearchOption(field, next);
      } else if (event.key === 'Enter' && isOpen && field._activeSearchOption >= 0) {
        var activeOption = menu.querySelectorAll('[data-search-value]')[field._activeSearchOption];
        if (activeOption) { event.preventDefault(); selectSearchableOption(field, activeOption.getAttribute('data-search-value')); }
      } else if (event.key === 'Escape' && isOpen) {
        event.preventDefault();
        closeSearchableOptions(field);
      }
    });
    wrapper.addEventListener('focusout', function () {
      window.setTimeout(function () {
        if (!wrapper.contains(document.activeElement)) closeSearchableOptions(field);
      }, 0);
    });
    menu.addEventListener('pointerdown', function (event) {
      var option = event.target.closest ? event.target.closest('[data-search-value]') : null;
      if (!option) return;
      pendingOptionPointer = { option: option, pointerId: event.pointerId };
    });
    menu.addEventListener('pointerup', function (event) {
      var pending = pendingOptionPointer;
      pendingOptionPointer = null;
      var option = event.target.closest ? event.target.closest('[data-search-value]') : null;
      if (pending && pending.pointerId === event.pointerId && option === pending.option) {
        selectSearchableOption(field, option.getAttribute('data-search-value'));
      }
    });
    menu.addEventListener('pointercancel', function () { pendingOptionPointer = null; });
    menu.addEventListener('click', function (event) {
      var option = event.target.closest ? event.target.closest('[data-search-value]') : null;
      if (!option) return;
      var value = option.getAttribute('data-search-value');
      if (field.value === value && field.getAttribute('aria-expanded') === 'false') return;
      selectSearchableOption(field, value);
    });
    toggle.addEventListener('click', function () {
      if (field.getAttribute('aria-expanded') === 'true') closeSearchableOptions(field);
      else { field.focus(); renderSearchableOptions(field, ''); }
    });
    document.addEventListener('pointerdown', function (event) {
      if (!wrapper.contains(event.target)) closeSearchableOptions(field);
    });
  }

  function setPublicLoadError(message) {
    var borrow = $('borrowInkId');
    var returning = $('returnInkId');
    if (borrow) borrow.innerHTML = '<option value="">โหลดข้อมูลไม่สำเร็จ</option>';
    if (returning) returning.innerHTML = '<option value="">โหลดข้อมูลไม่สำเร็จ</option>';
    var stock = $('stockList');
    if (stock) stock.innerHTML = '<p class="muted">ไม่สามารถโหลดข้อมูลได้ กรุณากด Refresh หน้าเว็บ</p>';
    text('serverTime', message);
  }

  function applyPublicData(data) {
    state.inks = Array.isArray(data.inks) ? data.inks : [];
    state.employees = Array.isArray(data.employees) ? data.employees : [];
    state.departments = Array.isArray(data.departments) ? data.departments : [];
    state.printers = Array.isArray(data.printers) ? data.printers : [];
    state.printerMappings = Array.isArray(data.printerMappings) ? data.printerMappings : [];
    state.selectedInkId = String(data.selectedInkId || state.selectedInkId || '');
    state.logo = data.logo || state.logo || {};
    renderInkOptions();
    renderStockList();
    renderGasSuggestions();
    restoreRecentUserProfile();
    renderGasSuggestions();
    updateSelectedInkInfo();
    syncReturnPolicy(true);
    text('serverTime', data.serverTime || '');
    applyLogoSettings(state.logo);
  }

  function renderInkOptions() {
    var borrow = $('borrowInkId');
    var returning = $('returnInkId');
    if (!borrow || !returning) return;
    var active = state.inks.filter(function (ink) { return ink.isActive !== false; });
    var selected = state.selectedInkId || borrow.value || '';
    var options = '<option value="">-- เลือกชนิดหมึก --</option>' + active.map(function (ink) {
      return '<option value="' + escapeAttr(ink.inkId) + '">' + escapeHtml(ink.inkName) + '</option>';
    }).join('');
    var oldValue = returning.value;
    borrow.innerHTML = options;
    returning.innerHTML = options;
    if (active.some(function (ink) { return ink.inkId === selected; })) borrow.value = selected;
    if (active.some(function (ink) { return ink.inkId === oldValue; })) returning.value = oldValue;
  }

  function renderStockList() {
    var container = $('stockList');
    if (!container) return;
    var inks = state.inks.filter(function (ink) { return ink.isActive !== false; });
    if (!inks.length) { container.innerHTML = '<p class="muted small">ยังไม่มีชนิดหมึกที่เปิดใช้งาน</p>'; return; }
    container.innerHTML = inks.map(function (ink) {
      var stock = numberValue(ink.stockQty);
      var minimum = numberValue(ink.minQty);
      var empty = stock <= 0;
      var low = !empty && stock <= minimum;
      var status = empty ? 'หมด' : (low ? 'ใกล้หมด' : 'พร้อมใช้');
      var statusClass = empty ? 'empty' : (low ? 'low' : 'ready');
      var imageUrl = ink.imageUrl || ink.printerImageUrl || '';
      var photo = imageUrl
        ? '<img src="' + escapeAttr(imageUrl) + '" alt="รูปหมึก ' + escapeAttr(ink.inkName) + '" loading="lazy">'
        : '<span class="stock-product-photo-empty">ยังไม่มีรูปเครื่องพิมพ์</span>';
      return '<article class="stock-card gas-stock-card ' + statusClass + '" data-stock-ink-id="' + escapeAttr(ink.inkId) + '">' +
        '<div class="stock-card-head"><div class="stock-card-name"><span class="stock-card-kicker">ชนิดหมึก</span><strong>' + escapeHtml(ink.inkName || '-') + '</strong></div><span class="stock-status-pill ' + statusClass + '">' + status + '</span></div>' +
        '<div class="stock-card-main"><div class="stock-product-photo">' + photo + '</div><div class="stock-quantity"><span>คงเหลือ</span><strong>' + stock + '<small>' + escapeHtml(ink.unit || 'ชิ้น') + '</small></strong><span class="stock-minimum">ขั้นต่ำ ' + minimum + ' ' + escapeHtml(ink.unit || 'ชิ้น') + '</span></div></div>' +
        '</article>';
    }).join('');
  }

  function updateSelectedInkInfo() {
    var borrow = $('borrowInkId');
    var box = $('selectedInkInfo');
    var ink = borrow ? findInk(borrow.value) : null;
    state.selectedInkId = ink ? ink.inkId : '';
    if (!box) return;
    if (!ink) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    var photo = ink.imageUrl ? '<img src="' + escapeAttr(ink.imageUrl) + '" alt="">' : '<span>ไม่มีรูป</span>';
    box.innerHTML = '<span class="selected-ink-visual">' + photo + '</span><span class="selected-ink-copy"><strong>' + escapeHtml(ink.inkName) + '</strong><span>คงเหลือปัจจุบัน ' + numberValue(ink.stockQty) + ' ' + escapeHtml(ink.unit || 'ชิ้น') + '</span></span>';
    box.classList.remove('hidden');
  }

  function syncReturnQtyWithBorrowQty() {
    var borrowQty = $('borrowQty');
    var returnQty = $('returnQty');
    var enabled = $('returnEnabled');
    var ink = findInk($('borrowInkId') ? $('borrowInkId').value : '');
    if (borrowQty && returnQty && enabled && enabled.checked && ink && ink.returnRequired !== false) {
      returnQty.value = numberValue(borrowQty.value) || 1;
    }
    updateUserTransactionSummary();
  }

  function syncReturnPolicy(resetOptional) {
    var borrow = $('borrowInkId');
    var enabled = $('returnEnabled');
    var returning = $('returnInkId');
    var ink = findInk(borrow ? borrow.value : '');
    if (!enabled) return;
    var required = Boolean(ink && ink.returnRequired !== false);
    if (required || resetOptional) enabled.checked = required;
    if (required && returning && borrow && borrow.value && ink.returnSameType) returning.value = borrow.value;
    toggleReturnBox();
  }

  function toggleReturnBox() {
    var enabled = $('returnEnabled');
    var box = $('returnBox');
    var returning = $('returnInkId');
    var qty = $('returnQty');
    var borrow = $('borrowInkId');
    var ink = findInk(borrow ? borrow.value : '');
    var required = Boolean(ink && ink.returnRequired !== false);
    var sameType = Boolean(ink && ink.returnSameType);
    if (enabled) {
      enabled.disabled = required;
      if (required) enabled.checked = true;
    }
    var active = Boolean(enabled && enabled.checked);
    if (box) box.classList.toggle('hidden', !active);
    if (returning) {
      returning.disabled = !active || sameType;
      returning.required = active;
      if (active && sameType && borrow && borrow.value) returning.value = borrow.value;
    }
    if (qty) { qty.disabled = !active; qty.required = active; }
    var hint = $('returnPolicyHint');
    if (hint) hint.textContent = !ink ? 'เลือกชนิดหมึกเพื่อดูเงื่อนไขการคืน' : required ? (sameType ? 'หมึกชนิดนี้ต้องคืนชนิดเดียวกัน และจำนวนต้องเท่ากับที่รับใหม่' : 'หมึกชนิดนี้ต้องคืน และจำนวนต้องเท่ากับที่รับใหม่') : 'หมึกชนิดนี้ไม่บังคับคืน หากมีหมึกเก่าจึงเลือกคืนได้';
    updateUserTransactionSummary();
  }

  function collectUserItems() {
    var borrowId = $('borrowInkId') ? $('borrowInkId').value : '';
    if (!borrowId) return [];
    var enabled = Boolean($('returnEnabled') && $('returnEnabled').checked);
    return [{
      inkId: borrowId,
      borrowQty: $('borrowQty') ? $('borrowQty').value : '',
      returnInkId: enabled && $('returnInkId') ? $('returnInkId').value : '',
      returnQty: enabled && $('returnQty') ? $('returnQty').value : 0
    }];
  }

  function updateUserTransactionSummary() {
    var items = collectUserItems();
    if (!items.length) { text('userTransactionSummary', 'กรุณาเลือกชนิดหมึก'); return; }
    var item = items[0];
    var ink = findInk(item.inkId);
    var message = 'รับ ' + numberValue(item.borrowQty) + ' ' + (ink && ink.unit || 'ชิ้น');
    if (numberValue(item.returnQty) > 0) message += ' · คืน ' + numberValue(item.returnQty) + ' ' + (findInk(item.returnInkId) ? findInk(item.returnInkId).unit || 'ชิ้น' : 'ชิ้น');
    text('userTransactionSummary', message);
  }

  function renderTransactionReview(payload) {
    var lines = payload.items.map(function (item) {
      var ink = findInk(item.inkId);
      var returning = findInk(item.returnInkId);
      var returnText = numberValue(item.returnQty) ? ' · คืน ' + numberValue(item.returnQty) + ' ' + (returning ? returning.unit || 'ชิ้น' : 'ชิ้น') + ' (' + (returning ? returning.inkName : '') + ')' : ' · ไม่คืนของเก่า';
      return '<div class="review-line"><span><b>' + escapeHtml(ink ? ink.inkName : item.inkId) + '</b><small>รับ ' + numberValue(item.borrowQty) + ' ' + escapeHtml(ink ? ink.unit || 'ชิ้น' : 'ชิ้น') + escapeHtml(returnText) + '</small></span><strong>' + numberValue(item.borrowQty) + '</strong></div>';
    }).join('');
    var total = payload.items.reduce(function (sum, item) { return sum + numberValue(item.borrowQty); }, 0);
    $('transactionReviewContent').innerHTML = '<div class="review-person"><b>ผู้ทำรายการ</b><span>' + escapeHtml(payload.borrowerName) + ' · ' + escapeHtml(payload.department) + '</span></div>' + lines + '<div class="review-total">รวมรับ ' + total + ' ชิ้น</div>' + (payload.note ? '<p class="review-note">หมายเหตุ: ' + escapeHtml(payload.note) + '</p>' : '');
  }

  function submitTransaction(event) {
    event.preventDefault();
    var identity = validateTransactionIdentity();
    if (!identity) return;
    var items = collectUserItems();
    if (!items.length) { showToast('กรุณาเลือกชนิดหมึกที่รับใหม่', 'error'); return; }
    var item = items[0];
    var ink = findInk(item.inkId);
    var borrowQty = Number(item.borrowQty);
    var returnQty = Number(item.returnQty || 0);
    var returnInk = findInk(item.returnInkId);
    if (!ink || !Number.isInteger(borrowQty) || borrowQty < 1 || borrowQty > numberValue(ink.stockQty)) { showToast('จำนวนรับใหม่ต้องไม่เกินคงเหลือ ' + numberValue(ink && ink.stockQty) + ' ' + (ink && ink.unit || 'ชิ้น'), 'error'); return; }
    if (ink.returnRequired !== false && (!item.returnInkId || returnQty !== borrowQty)) { showToast('หมึกชนิดนี้ต้องคืนชนิดเดียวกันหรือจำนวนเท่ากับที่รับใหม่', 'error'); return; }
    if ($('returnEnabled') && $('returnEnabled').checked && (!returnInk || !Number.isInteger(returnQty) || returnQty < 1)) { showToast('กรุณาเลือกชนิดหมึกเก่าและจำนวนที่คืน', 'error'); return; }
    if (ink.returnSameType && item.returnInkId !== item.inkId) { showToast('หมึกชนิดนี้ต้องคืนชนิดเดียวกับที่รับใหม่', 'error'); return; }
    state.pendingTransactionPayload = { printerId: '', borrowerName: identity.borrowerName, department: identity.department, items: items, note: $('note') ? $('note').value.trim() : '' };
    renderTransactionReview(state.pendingTransactionPayload);
    addClass('transactionReviewModal', 'show', true);
  }

  function resetGasTransactionForm() {
    if ($('borrowInkId')) $('borrowInkId').value = '';
    if ($('returnInkId')) $('returnInkId').value = '';
    if ($('borrowQty')) $('borrowQty').value = '1';
    if ($('returnQty')) $('returnQty').value = '1';
    if ($('returnEnabled')) $('returnEnabled').checked = false;
    if ($('note')) $('note').value = '';
    state.selectedInkId = '';
    renderInkOptions();
    updateSelectedInkInfo();
    toggleReturnBox();
  }

  function refreshPublicDataAfterTransaction() {
    var options = { silent: true, preserveExistingData: true };
    return loadPublicData(options).catch(function () {
      return new Promise(function (resolve) { window.setTimeout(resolve, 800); })
        .then(function () { return loadPublicData(options); })
        .catch(function (error) {
          console.warn('Transaction saved, but refreshing public stock failed:', normalizeError(error).message);
          text('serverTime', 'บันทึกแล้ว แต่ยังโหลดสต็อกล่าสุดไม่ได้');
          return null;
        });
    });
  }

  function confirmTransactionSubmit() {
    if (!state.pendingTransactionPayload) return;
    var button = $('confirmTransactionBtn');
    if (button) button.disabled = true;
    setLoading(true);
    callServer('submitPrinterTransaction', [state.pendingTransactionPayload]).then(function (result) {
      var summary = (result.items || []).map(function (item) { return item.inkName + ' ' + item.borrowQty + (item.returnQty ? ' / คืน ' + item.returnQty : ''); }).join(', ');
      closeTransactionReview(); switchPage('form'); showTransactionSuccess();
      rememberRecentUserProfile();
      resetGasTransactionForm();
      return refreshPublicDataAfterTransaction();
    }).then(function () { return state.adminVerified && state.page === 'admin' ? loadAdminData({ silent: true }) : null; })
      .catch(function (error) { showToast(normalizeError(error).message, 'error'); })
      .then(function () { if (button) button.disabled = false; setLoading(false); });
  }

  function wireGasUserFields() {
    wireSearchableDropdown('borrowerName');
    wireSearchableDropdown('department');
    var borrow = $('borrowInkId');
    var returnToggle = $('returnEnabled');
    var returnInk = $('returnInkId');
    var borrowQty = $('borrowQty');
    var returnQty = $('returnQty');
    if (borrow && !borrow.dataset.gasBound) { borrow.dataset.gasBound = '1'; borrow.addEventListener('change', function () { updateSelectedInkInfo(); syncReturnPolicy(true); }); }
    if (returnToggle && !returnToggle.dataset.gasBound) { returnToggle.dataset.gasBound = '1'; returnToggle.addEventListener('change', toggleReturnBox); }
    if (returnInk && !returnInk.dataset.gasBound) { returnInk.dataset.gasBound = '1'; returnInk.addEventListener('change', updateUserTransactionSummary); }
    if (borrowQty && !borrowQty.dataset.gasBound) { borrowQty.dataset.gasBound = '1'; borrowQty.addEventListener('input', syncReturnQtyWithBorrowQty); }
    if (returnQty && !returnQty.dataset.gasBound) { returnQty.dataset.gasBound = '1'; returnQty.addEventListener('input', updateUserTransactionSummary); }
    toggleReturnBox();
  }

  function init() {
    // Keep the public page usable even if an optional Admin-only widget fails
    // during startup. The user-facing data load must always be attempted.
    try { bindNavigation(); } catch (error) { console.error('Navigation init failed', error); }
    try { bindForms(); wireGasUserFields(); } catch (error) { console.error('Form init failed', error); }
    try { switchPage(initialPage); } catch (error) { console.error('Page init failed', error); }
    try { switchAdminTab('overview'); } catch (error) { console.error('Admin tab init failed', error); }
    try { hydratePublicSnapshot(); } catch (error) { console.error('Snapshot init failed', error); }
    try { restoreAdminSession(); } catch (error) { console.error('Admin session init failed', error); }
    try { loadPublicData().catch(function () {}); } catch (error) { setPublicLoadError(normalizeError(error).message); }
  }

  window.switchPage = switchPage;
  window.loadPublicData = loadPublicData;
  window.loadAdminData = loadAdminData;
  window.loginAdmin = loginAdmin;
  window.logoutAdmin = logoutAdmin;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}());
