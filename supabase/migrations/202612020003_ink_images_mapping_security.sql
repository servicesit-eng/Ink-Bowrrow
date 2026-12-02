-- Project data/setup confirmed from the legacy Sheet and applied idempotently.
-- Only the printer and ink that are both present and clearly matched are linked.
BEGIN;

INSERT INTO public.printer_inks
  (printer_id, ink_id, sort_order, is_active, created_at, updated_at)
VALUES
  ('PRN-20261127160110-83B30526', 'INK-20260616153404-DCDB77A0', 1, true, now(), now())
ON CONFLICT (printer_id, ink_id)
DO UPDATE SET sort_order = EXCLUDED.sort_order, is_active = true, updated_at = now();

INSERT INTO storage.buckets (id, name, public)
VALUES ('ink-images', 'ink-images', true)
ON CONFLICT (id)
DO UPDATE SET public = true;

-- This legacy event-trigger helper must not be callable through the public Data API.
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

COMMIT;
