-- GAS-style public transaction flow.
-- The public page may submit without a printer. If printerId is supplied by
-- an older/future client, the existing printer and mapping checks remain active.
CREATE OR REPLACE FUNCTION public.submit_printer_transaction(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_printer public.printers%ROWTYPE;
  v_ink public.inks%ROWTYPE;
  v_return_ink public.inks%ROWTYPE;
  v_line jsonb;
  v_items jsonb;
  v_result_items jsonb := '[]'::jsonb;
  v_tx_id text := 'TX-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  v_total_borrow integer := 0;
  v_total_return integer := 0;
  v_item_count integer := 0;
  v_first_ink public.inks%ROWTYPE;
  v_first_return public.inks%ROWTYPE;
  v_borrow_qty integer;
  v_return_qty integer;
  v_remaining integer;
  v_item_id text;
  v_borrower text := btrim(coalesce(p_payload->>'borrowerName', ''));
  v_department text := btrim(coalesce(p_payload->>'department', ''));
  v_note text := left(btrim(coalesce(p_payload->>'note', '')), 2000);
  v_printer_id text := btrim(coalesce(p_payload->>'printerId', ''));
  v_return_ink_id text;
BEGIN
  IF v_borrower = '' OR v_department = '' THEN
    RAISE EXCEPTION 'กรุณากรอกชื่อผู้ทำรายการและหน่วยงาน';
  END IF;
  IF jsonb_typeof(p_payload->'items') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'เลือกหมึกตั้งแต่ 1 ถึง 20 ชนิด';
  END IF;
  IF jsonb_array_length(p_payload->'items') < 1
     OR jsonb_array_length(p_payload->'items') > 20 THEN
    RAISE EXCEPTION 'เลือกหมึกตั้งแต่ 1 ถึง 20 ชนิด';
  END IF;

  -- The GAS-style User form does not ask for a printer. Keep printer support
  -- optional so old/future printer-aware clients remain compatible.
  IF v_printer_id <> '' THEN
    SELECT * INTO v_printer
    FROM public.printers
    WHERE printer_id = v_printer_id AND is_active = true
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'เครื่องพิมพ์นี้ปิดใช้งานหรือไม่มีอยู่แล้ว'; END IF;
  END IF;

  v_items := p_payload->'items';
  IF (SELECT count(*) FROM jsonb_array_elements(v_items)) <>
     (SELECT count(DISTINCT value->>'inkId') FROM jsonb_array_elements(v_items)) THEN
    RAISE EXCEPTION 'ชนิดหมึกในรายการซ้ำกัน';
  END IF;

  INSERT INTO public.transactions (
    tx_id, tx_date, action, borrower_name, department, note, created_by,
    printer_id, printer_name, item_count, bundle_id
  ) VALUES (
    v_tx_id, now(), 'EXCHANGE', v_borrower, v_department, nullif(v_note, ''),
    'user', NULLIF(v_printer_id, ''), NULLIF(v_printer.printer_name, ''), 0, v_tx_id
  );

  PERFORM i.ink_id
  FROM public.inks i
  JOIN jsonb_array_elements(v_items) AS requested(value)
    ON i.ink_id = requested.value->>'inkId'
  ORDER BY i.ink_id
  FOR UPDATE OF i;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_return_ink := NULL;
    v_return_ink_id := btrim(coalesce(v_line->>'returnInkId', ''));
    IF coalesce(v_line->>'borrowQty', '') !~ '^[1-9][0-9]*$'
       OR coalesce(v_line->>'returnQty', '0') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'จำนวนหมึกไม่ถูกต้อง';
    END IF;
    v_borrow_qty := (v_line->>'borrowQty')::integer;
    v_return_qty := coalesce(nullif(v_line->>'returnQty', ''), '0')::integer;
    IF v_printer_id <> '' AND NOT EXISTS (
      SELECT 1 FROM public.printer_inks pi
      WHERE pi.printer_id = v_printer_id
        AND pi.ink_id = v_line->>'inkId'
        AND pi.is_active = true
    ) THEN RAISE EXCEPTION 'มีหมึกที่ไม่ได้จับคู่กับเครื่องพิมพ์ที่เลือก'; END IF;

    SELECT * INTO v_ink FROM public.inks
    WHERE ink_id = v_line->>'inkId' AND is_active = true
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'หมึกที่เลือกรับปิดใช้งานหรือไม่มีอยู่แล้ว'; END IF;
    IF v_borrow_qty > v_ink.stock_qty THEN
      RAISE EXCEPTION 'หมึก % คงเหลือ % แต่ต้องการ %', v_ink.ink_name, v_ink.stock_qty, v_borrow_qty;
    END IF;
    IF v_ink.return_required AND v_return_qty <> v_borrow_qty THEN
      RAISE EXCEPTION 'หมึก % ต้องคืนจำนวนเท่ากับจำนวนที่รับใหม่', v_ink.ink_name;
    END IF;
    IF v_return_qty > 0 THEN
      IF v_return_ink_id = '' THEN RAISE EXCEPTION 'กรุณาเลือกชนิดหมึกเก่าที่คืน'; END IF;
      SELECT * INTO v_return_ink FROM public.inks
      WHERE ink_id = v_return_ink_id AND is_active = true
      FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'ชนิดหมึกเก่าที่คืนปิดใช้งานหรือไม่มีอยู่แล้ว'; END IF;
      IF v_ink.return_same_type AND v_return_ink.ink_id <> v_ink.ink_id THEN
        RAISE EXCEPTION 'หมึก % ต้องคืนชนิดเดียวกับที่รับใหม่', v_ink.ink_name;
      END IF;
    END IF;

    v_remaining := v_ink.stock_qty - v_borrow_qty;
    UPDATE public.inks SET stock_qty = v_remaining, updated_at = now() WHERE ink_id = v_ink.ink_id;
    v_item_id := 'ITEM-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
    INSERT INTO public.transaction_items (
      item_id, tx_id, ink_id, ink_name, color_code, borrow_qty,
      return_ink_id, return_ink_name, return_qty, remain_after
    ) VALUES (
      v_item_id, v_tx_id, v_ink.ink_id, v_ink.ink_name, v_ink.color_code, v_borrow_qty,
      CASE WHEN v_return_qty > 0 THEN v_return_ink.ink_id ELSE NULL END,
      CASE WHEN v_return_qty > 0 THEN v_return_ink.ink_name ELSE NULL END,
      v_return_qty, v_remaining
    );
    v_result_items := v_result_items || jsonb_build_array(jsonb_build_object(
      'inkId', v_ink.ink_id,
      'inkName', v_ink.ink_name,
      'borrowQty', v_borrow_qty,
      'returnInkId', CASE WHEN v_return_qty > 0 THEN v_return_ink.ink_id ELSE NULL END,
      'returnInkName', CASE WHEN v_return_qty > 0 THEN v_return_ink.ink_name ELSE NULL END,
      'returnQty', v_return_qty,
      'remainAfter', v_remaining
    ));
    IF v_return_qty > 0 THEN
      INSERT INTO public.returned_inks (
        return_id, return_date, tx_id, ink_id, ink_name, qty,
        borrower_name, department, note, item_id, is_voided
      ) VALUES (
        'RET-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(),
        v_tx_id, v_return_ink.ink_id, v_return_ink.ink_name, v_return_qty,
        v_borrower, v_department, nullif(v_note, ''), v_item_id, false
      );
      v_total_return := v_total_return + v_return_qty;
      v_first_return := v_return_ink;
    END IF;
    v_total_borrow := v_total_borrow + v_borrow_qty;
    v_item_count := v_item_count + 1;
    IF v_item_count = 1 THEN v_first_ink := v_ink; END IF;
  END LOOP;

  UPDATE public.transactions
  SET borrow_ink_id = v_first_ink.ink_id,
      borrow_ink_name = v_first_ink.ink_name,
      borrow_qty = v_total_borrow,
      return_ink_id = CASE WHEN v_total_return > 0 THEN v_first_return.ink_id ELSE NULL END,
      return_ink_name = CASE WHEN v_total_return > 0 THEN v_first_return.ink_name ELSE NULL END,
      return_qty = v_total_return,
      remain_after = v_first_ink.stock_qty -
        (SELECT (value->>'borrowQty')::integer FROM jsonb_array_elements(v_items) WITH ORDINALITY q(value, ordinality) WHERE ordinality = 1),
      item_count = v_item_count
  WHERE tx_id = v_tx_id;

  INSERT INTO public.audit_log (log_id, "timestamp", username, action, target, details)
  VALUES (
    'LOG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), now(), 'user',
    'SUBMIT_PRINTER_TRANSACTION', v_tx_id,
    'เครื่อง ' || coalesce(nullif(v_printer.printer_name, ''), 'ไม่ระบุเครื่องพิมพ์') || '; ยืมรวม ' || v_total_borrow || ' ชิ้น'
  );
  RETURN jsonb_build_object(
    'ok', true, 'message', 'บันทึกรายการสำเร็จ', 'txId', v_tx_id,
    'printerName', coalesce(nullif(v_printer.printer_name, ''), ''), 'itemCount', v_item_count,
    'totalBorrowQty', v_total_borrow, 'totalReturnQty', v_total_return,
    'items', v_result_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_printer_transaction(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_printer_transaction(jsonb) TO service_role;
