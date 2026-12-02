-- Atomic Admin history actions used by the GitHub Pages frontend.
-- These RPCs are called only by the ink-api Edge Function after it verifies
-- the caller's Supabase Auth session and active admin_profiles row.

CREATE OR REPLACE FUNCTION public.cancel_printer_transaction(
  p_tx_id text, p_reason text, p_username text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions%ROWTYPE;
  v_item record;
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการยกเลิกอย่างน้อย 5 ตัวอักษร';
  END IF;
  SELECT * INTO v_tx FROM public.transactions WHERE tx_id = p_tx_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบรายการที่ต้องการยกเลิก'; END IF;
  IF v_tx.action <> 'EXCHANGE' OR v_tx.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'รายการนี้ไม่พร้อมสำหรับการยกเลิก';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.transaction_items WHERE tx_id = p_tx_id) THEN
    RAISE EXCEPTION 'รายการนี้ไม่มีรายการหมึกย่อย';
  END IF;

  FOR v_item IN
    SELECT ink_id, sum(borrow_qty)::integer AS qty
    FROM public.transaction_items WHERE tx_id = p_tx_id
    GROUP BY ink_id
  LOOP
    UPDATE public.inks
    SET stock_qty = stock_qty + v_item.qty, updated_at = now()
    WHERE ink_id = v_item.ink_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบชนิดหมึก จึงยกเลิกรายการอย่างปลอดภัยไม่ได้'; END IF;
  END LOOP;

  UPDATE public.returned_inks
  SET is_voided = true, correction_reason = left(btrim(p_reason), 1000),
      corrected_by = p_username, corrected_at = now()
  WHERE tx_id = p_tx_id AND is_voided = false;
  UPDATE public.transactions
  SET cancelled_by = p_username, cancelled_at = now(),
      cancellation_reason = left(btrim(p_reason), 1000)
  WHERE tx_id = p_tx_id;
  INSERT INTO public.audit_log (log_id, "timestamp", username, action, target, details)
  VALUES ('LOG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(),
          p_username, 'CANCEL_PRINTER_TRANSACTION', p_tx_id, left(btrim(p_reason), 1000));
  RETURN jsonb_build_object('ok', true, 'message', 'ยกเลิกรายการและคืนสต๊อกแล้ว');
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_legacy_transaction(
  p_tx_id text, p_reason text, p_username text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions%ROWTYPE;
  v_stock integer;
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการยกเลิกอย่างน้อย 5 ตัวอักษร';
  END IF;
  SELECT * INTO v_tx FROM public.transactions WHERE tx_id = p_tx_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบรายการที่ต้องการยกเลิก'; END IF;
  IF v_tx.action <> 'EXCHANGE' OR v_tx.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'รายการนี้ไม่พร้อมสำหรับการยกเลิก';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transaction_items WHERE tx_id = p_tx_id) THEN
    RAISE EXCEPTION 'รายการนี้มีรายการย่อย กรุณาใช้คำสั่งยกเลิกรายการหลายหมึก';
  END IF;
  UPDATE public.inks
  SET stock_qty = stock_qty + coalesce(v_tx.borrow_qty, 0), updated_at = now()
  WHERE ink_id = v_tx.borrow_ink_id RETURNING stock_qty INTO v_stock;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบชนิดหมึก จึงยกเลิกรายการอย่างปลอดภัยไม่ได้'; END IF;
  UPDATE public.returned_inks
  SET is_voided = true, correction_reason = left(btrim(p_reason), 1000),
      corrected_by = p_username, corrected_at = now()
  WHERE tx_id = p_tx_id AND is_voided = false;
  UPDATE public.transactions
  SET cancelled_by = p_username, cancelled_at = now(),
      cancellation_reason = left(btrim(p_reason), 1000), remain_after = v_stock
  WHERE tx_id = p_tx_id;
  INSERT INTO public.audit_log (log_id, "timestamp", username, action, target, details)
  VALUES ('LOG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(),
          p_username, 'CANCEL_TRANSACTION', p_tx_id, left(btrim(p_reason), 1000));
  RETURN jsonb_build_object('ok', true, 'message', 'ยกเลิกรายการและคืนสต๊อกแล้ว');
END;
$$;

CREATE OR REPLACE FUNCTION public.correct_printer_transaction_item(
  p_item_id text, p_new_borrow_qty integer, p_new_return_qty integer,
  p_reason text, p_username text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_item public.transaction_items%ROWTYPE;
  v_tx public.transactions%ROWTYPE;
  v_ink public.inks%ROWTYPE;
  v_return public.returned_inks%ROWTYPE;
  v_new_stock integer;
  v_total_borrow integer;
  v_total_return integer;
  v_return_ink_id text;
  v_return_ink_name text;
BEGIN
  IF p_new_borrow_qty IS NULL OR p_new_borrow_qty < 1 OR p_new_return_qty IS NULL OR p_new_return_qty < 0 THEN
    RAISE EXCEPTION 'จำนวนหมึกที่แก้ไขไม่ถูกต้อง';
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการแก้ไขอย่างน้อย 5 ตัวอักษร';
  END IF;
  SELECT * INTO v_item FROM public.transaction_items WHERE item_id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบรายการหมึกที่ต้องการแก้ไข'; END IF;
  SELECT * INTO v_tx FROM public.transactions WHERE tx_id = v_item.tx_id FOR UPDATE;
  IF NOT FOUND OR v_tx.cancelled_at IS NOT NULL OR v_tx.action <> 'EXCHANGE' THEN
    RAISE EXCEPTION 'รายการนี้ถูกยกเลิกหรือไม่พร้อมแก้ไข';
  END IF;
  SELECT * INTO v_ink FROM public.inks WHERE ink_id = v_item.ink_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบชนิดหมึกของรายการ'; END IF;
  IF v_ink.return_required AND p_new_return_qty < 1 THEN
    RAISE EXCEPTION 'หมึกชนิดนี้ต้องมีจำนวนคืนอย่างน้อย 1 ชิ้น';
  END IF;
  IF v_ink.return_same_type AND p_new_return_qty > 0
     AND coalesce(v_item.return_ink_id, v_item.ink_id) <> v_item.ink_id THEN
    RAISE EXCEPTION 'หมึกชนิดนี้ต้องคืนชนิดเดียวกับที่ยืม';
  END IF;
  v_new_stock := v_ink.stock_qty + coalesce(v_item.borrow_qty, 0) - p_new_borrow_qty;
  IF v_new_stock < 0 THEN RAISE EXCEPTION 'สต๊อกหมึกไม่พอสำหรับจำนวนที่แก้ไข'; END IF;
  UPDATE public.inks SET stock_qty = v_new_stock, updated_at = now() WHERE ink_id = v_ink.ink_id;
  UPDATE public.transaction_items
  SET borrow_qty = p_new_borrow_qty, return_qty = p_new_return_qty,
      remain_after = v_new_stock,
      original_borrow_qty = coalesce(original_borrow_qty, borrow_qty),
      original_return_qty = coalesce(original_return_qty, return_qty),
      correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username, corrected_at = now()
  WHERE item_id = p_item_id;

  SELECT * INTO v_return FROM public.returned_inks
  WHERE item_id = p_item_id AND is_voided = false
  ORDER BY return_date DESC LIMIT 1 FOR UPDATE;
  IF p_new_return_qty > 0 THEN
    IF FOUND THEN
      UPDATE public.returned_inks
      SET qty = p_new_return_qty, original_qty = coalesce(original_qty, qty),
          correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username,
          corrected_at = now(), is_voided = false
      WHERE return_id = v_return.return_id;
    ELSE
      INSERT INTO public.returned_inks
        (return_id, return_date, tx_id, ink_id, ink_name, qty, borrower_name, department, note, item_id,
         is_voided, correction_reason, corrected_by, corrected_at)
      VALUES ('RET-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(), v_tx.tx_id,
        coalesce(v_item.return_ink_id, v_item.ink_id), coalesce(v_item.return_ink_name, v_item.ink_name),
        p_new_return_qty, v_tx.borrower_name, v_tx.department, v_tx.note, p_item_id, false,
        left(btrim(p_reason), 1000), p_username, now());
    END IF;
  ELSIF FOUND THEN
    UPDATE public.returned_inks
    SET original_qty = coalesce(original_qty, qty), is_voided = true,
        correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username, corrected_at = now()
    WHERE return_id = v_return.return_id;
  END IF;

  SELECT coalesce(sum(borrow_qty), 0)::integer, coalesce(sum(return_qty), 0)::integer
  INTO v_total_borrow, v_total_return
  FROM public.transaction_items WHERE tx_id = v_tx.tx_id;
  SELECT return_ink_id, return_ink_name INTO v_return_ink_id, v_return_ink_name
  FROM public.transaction_items WHERE tx_id = v_tx.tx_id AND coalesce(return_qty, 0) > 0
  ORDER BY item_id LIMIT 1;
  UPDATE public.transactions
  SET borrow_qty = v_total_borrow, return_qty = v_total_return,
      return_ink_id = v_return_ink_id, return_ink_name = v_return_ink_name,
      remain_after = v_new_stock,
      original_borrow_qty = coalesce(original_borrow_qty, borrow_qty),
      original_return_qty = coalesce(original_return_qty, return_qty),
      correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username, corrected_at = now()
  WHERE tx_id = v_tx.tx_id;
  INSERT INTO public.audit_log (log_id, "timestamp", username, action, target, details)
  VALUES ('LOG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(),
    p_username, 'CORRECT_TRANSACTION_ITEM', p_item_id,
    v_item.ink_name || ': ยืม ' || coalesce(v_item.borrow_qty, 0) || ' เป็น ' || p_new_borrow_qty || '; ' || left(btrim(p_reason), 1000));
  RETURN jsonb_build_object('ok', true, 'message', 'แก้ไขรายการหมึกแล้ว');
END;
$$;

CREATE OR REPLACE FUNCTION public.correct_legacy_transaction(
  p_tx_id text, p_new_borrow_qty integer, p_new_return_qty integer,
  p_reason text, p_username text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions%ROWTYPE;
  v_ink public.inks%ROWTYPE;
  v_return public.returned_inks%ROWTYPE;
  v_new_stock integer;
  v_return_qty integer;
BEGIN
  IF p_new_borrow_qty IS NULL OR p_new_borrow_qty < 1 OR (p_new_return_qty IS NOT NULL AND p_new_return_qty < 0) THEN
    RAISE EXCEPTION 'จำนวนหมึกที่แก้ไขไม่ถูกต้อง';
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการแก้ไขอย่างน้อย 5 ตัวอักษร';
  END IF;
  SELECT * INTO v_tx FROM public.transactions WHERE tx_id = p_tx_id FOR UPDATE;
  IF NOT FOUND OR v_tx.cancelled_at IS NOT NULL OR v_tx.action <> 'EXCHANGE' THEN
    RAISE EXCEPTION 'รายการนี้ถูกยกเลิกหรือไม่พร้อมแก้ไข';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transaction_items WHERE tx_id = p_tx_id) THEN
    RAISE EXCEPTION 'รายการนี้มีรายการย่อย กรุณาแก้ไขจากรายการหมึกย่อย';
  END IF;
  SELECT * INTO v_ink FROM public.inks WHERE ink_id = v_tx.borrow_ink_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบชนิดหมึกของรายการ'; END IF;
  v_return_qty := coalesce(p_new_return_qty, v_tx.return_qty, 0);
  IF p_new_return_qty IS NOT NULL AND v_ink.return_required AND v_return_qty < 1 THEN
    RAISE EXCEPTION 'หมึกชนิดนี้ต้องมีจำนวนคืนอย่างน้อย 1 ชิ้น';
  END IF;
  IF p_new_return_qty IS NOT NULL AND v_ink.return_same_type AND v_return_qty > 0
     AND coalesce(v_tx.return_ink_id, v_tx.borrow_ink_id) <> v_tx.borrow_ink_id THEN
    RAISE EXCEPTION 'หมึกชนิดนี้ต้องคืนชนิดเดียวกับที่ยืม';
  END IF;
  v_new_stock := v_ink.stock_qty + coalesce(v_tx.borrow_qty, 0) - p_new_borrow_qty;
  IF v_new_stock < 0 THEN RAISE EXCEPTION 'สต๊อกหมึกไม่พอสำหรับจำนวนที่แก้ไข'; END IF;
  UPDATE public.inks SET stock_qty = v_new_stock, updated_at = now() WHERE ink_id = v_ink.ink_id;

  IF p_new_return_qty IS NOT NULL THEN
    SELECT * INTO v_return FROM public.returned_inks
    WHERE tx_id = p_tx_id AND is_voided = false
    ORDER BY return_date DESC LIMIT 1 FOR UPDATE;
    IF v_return_qty > 0 THEN
      IF FOUND THEN
        UPDATE public.returned_inks SET qty = v_return_qty, original_qty = coalesce(original_qty, qty),
          correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username, corrected_at = now()
        WHERE return_id = v_return.return_id;
      ELSE
        INSERT INTO public.returned_inks
          (return_id, return_date, tx_id, ink_id, ink_name, qty, borrower_name, department, note, is_voided,
           correction_reason, corrected_by, corrected_at)
        VALUES ('RET-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(), p_tx_id,
          coalesce(v_tx.return_ink_id, v_tx.borrow_ink_id), coalesce(v_tx.return_ink_name, v_tx.borrow_ink_name),
          v_return_qty, v_tx.borrower_name, v_tx.department, v_tx.note, false,
          left(btrim(p_reason), 1000), p_username, now());
      END IF;
    ELSIF FOUND THEN
      UPDATE public.returned_inks SET original_qty = coalesce(original_qty, qty), is_voided = true,
        correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username, corrected_at = now()
      WHERE return_id = v_return.return_id;
    END IF;
  END IF;

  UPDATE public.transactions
  SET borrow_qty = p_new_borrow_qty, return_qty = v_return_qty, remain_after = v_new_stock,
      original_borrow_qty = coalesce(original_borrow_qty, borrow_qty),
      original_return_qty = CASE WHEN p_new_return_qty IS NULL THEN original_return_qty ELSE coalesce(original_return_qty, return_qty) END,
      correction_reason = left(btrim(p_reason), 1000), corrected_by = p_username, corrected_at = now()
  WHERE tx_id = p_tx_id;
  INSERT INTO public.audit_log (log_id, "timestamp", username, action, target, details)
  VALUES ('LOG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(),
    p_username, 'CORRECT_TRANSACTION', p_tx_id, left(btrim(p_reason), 1000));
  RETURN jsonb_build_object('ok', true, 'message', 'แก้ไขรายการสำเร็จ');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_inks_bulk(
  p_rows jsonb, p_username text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row jsonb;
  v_ink_id text;
  v_count integer := 0;
  v_updated integer;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'รายการหมึกสำหรับบันทึกไม่ถูกต้อง';
  END IF;
  IF jsonb_array_length(p_rows) < 1 OR jsonb_array_length(p_rows) > 500 THEN
    RAISE EXCEPTION 'รายการหมึกสำหรับบันทึกไม่ถูกต้อง';
  END IF;
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows)
  LOOP
    v_ink_id := btrim(coalesce(v_row->>'ink_id', ''));
    IF v_ink_id = '' OR coalesce(v_row->>'ink_name', '') = '' THEN
      RAISE EXCEPTION 'รหัสและชื่อหมึกต้องไม่เป็นค่าว่าง';
    END IF;
    IF coalesce(v_row->>'stock_qty', '') !~ '^[0-9]+$' OR coalesce(v_row->>'min_qty', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'จำนวนคงเหลือและจำนวนขั้นต่ำต้องเป็นจำนวนเต็มตั้งแต่ศูนย์';
    END IF;
    UPDATE public.inks SET
      ink_name = v_row->>'ink_name',
      stock_qty = (v_row->>'stock_qty')::integer,
      min_qty = (v_row->>'min_qty')::integer,
      is_active = coalesce((v_row->>'is_active')::boolean, is_active),
      category = coalesce(nullif(v_row->>'category', ''), category),
      color_code = nullif(v_row->>'color_code', ''),
      unit = coalesce(nullif(v_row->>'unit', ''), unit),
      ink_color = CASE WHEN v_row ? 'ink_color' THEN v_row->>'ink_color' ELSE ink_color END,
      printer_color = CASE WHEN v_row ? 'printer_color' THEN v_row->>'printer_color' ELSE printer_color END,
      image_url = CASE WHEN v_row ? 'image_url' THEN v_row->>'image_url' ELSE image_url END,
      image_file_name = CASE WHEN v_row ? 'image_file_name' THEN v_row->>'image_file_name' ELSE image_file_name END,
      description = CASE WHEN v_row ? 'description' THEN left(v_row->>'description', 240) ELSE description END,
      return_required = coalesce((v_row->>'return_required')::boolean, return_required),
      return_same_type = coalesce((v_row->>'return_same_type')::boolean, return_same_type),
      updated_at = now()
    WHERE ink_id = v_ink_id;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated <> 1 THEN RAISE EXCEPTION 'ไม่พบชนิดหมึก %', v_ink_id; END IF;
    v_count := v_count + 1;
  END LOOP;
  INSERT INTO public.audit_log (log_id, "timestamp", username, action, target, details)
  VALUES ('LOG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(),
    p_username, 'UPDATE_INKS_BULK', '', 'บันทึกหมึก ' || v_count || ' รายการ');
  RETURN jsonb_build_object('ok', true, 'message', 'บันทึกข้อมูลหมึกทั้งหมด ' || v_count || ' รายการสำเร็จ');
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_printer_transaction(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_legacy_transaction(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.correct_printer_transaction_item(text, integer, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.correct_legacy_transaction(text, integer, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_update_inks_bulk(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_printer_transaction(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_legacy_transaction(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.correct_printer_transaction_item(text, integer, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.correct_legacy_transaction(text, integer, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_inks_bulk(jsonb, text) TO service_role;
