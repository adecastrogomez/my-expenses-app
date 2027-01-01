--liquibase formatted sql

--changeset mis-gastos:009-recurring-rules
-- Una regla por serie recurrente. Los movimientos de cada mes se generan al empezar ese mes
-- (generated_through = último mes ya procesado) y llevan recurring_id + recurring_period.
CREATE TABLE public.recurring_rules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  group_id          uuid REFERENCES public.groups(id) ON DELETE CASCADE,
  paid_by           uuid NOT NULL REFERENCES public.profiles(id),
  type              text NOT NULL CHECK (type IN ('income', 'expense')),
  category          text NOT NULL CHECK (category IN ('income', 'fixed', 'variable', 'discretionary')),
  amount            numeric(12,2) NOT NULL CHECK (amount > 0),
  concept           text NOT NULL,
  tag_id            uuid REFERENCES public.tags(id) ON DELETE SET NULL,
  start_date        date NOT NULL,
  end_date          date NOT NULL,
  split             jsonb,          -- solo grupos: cuerpo "split" original (NULL = a partes iguales entre todos)
  generated_through text,           -- 'YYYY-MM'
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CHECK ((type = 'income') = (category = 'income'))
);
CREATE INDEX idx_rules_owner ON public.recurring_rules (owner_id) WHERE group_id IS NULL;
CREATE INDEX idx_rules_group ON public.recurring_rules (group_id) WHERE group_id IS NOT NULL;
ALTER TABLE public.recurring_rules ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS recurring_id uuid;
ALTER TABLE public.transactions ADD COLUMN recurring_period text;

-- Series creadas con la versión anterior (ya generadas por completo): se convierten en reglas.
WITH agg AS (
  SELECT recurring_id, min(date) AS s, max(date) AS e FROM public.transactions WHERE recurring_id IS NOT NULL GROUP BY recurring_id
), head AS (
  SELECT DISTINCT ON (recurring_id) * FROM public.transactions WHERE recurring_id IS NOT NULL ORDER BY recurring_id, date
)
INSERT INTO public.recurring_rules (id, owner_id, group_id, paid_by, type, category, amount, concept, tag_id, start_date, end_date, split, generated_through)
SELECT h.recurring_id, h.paid_by, h.group_id, h.paid_by, h.type, h.category, h.amount, h.concept, h.tag_id, a.s, a.e,
       CASE WHEN h.group_id IS NULL THEN NULL ELSE
         (SELECT jsonb_build_object('mode', 'custom', 'shares', jsonb_agg(jsonb_build_object('userId', s.user_id, 'amount', s.amount)))
            FROM public.transaction_splits s WHERE s.transaction_id = h.id) END,
       to_char(a.e, 'YYYY-MM')
  FROM head h JOIN agg a USING (recurring_id);

UPDATE public.transactions SET recurring_period = to_char(date, 'YYYY-MM') WHERE recurring_id IS NOT NULL;

ALTER TABLE public.transactions
  ADD CONSTRAINT fk_tx_recurring FOREIGN KEY (recurring_id) REFERENCES public.recurring_rules(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX uq_tx_recurring_period ON public.transactions (recurring_id, recurring_period) WHERE recurring_id IS NOT NULL;
--rollback DROP INDEX uq_tx_recurring_period; ALTER TABLE public.transactions DROP CONSTRAINT fk_tx_recurring; ALTER TABLE public.transactions DROP COLUMN recurring_period; DROP TABLE public.recurring_rules;
