--liquibase formatted sql

--changeset mis-gastos:008-recurring
-- Los movimientos recurrentes se generan como filas normales de transactions;
-- recurring_id agrupa las de una misma serie (NULL = movimiento puntual).
ALTER TABLE public.transactions ADD COLUMN recurring_id uuid;
CREATE INDEX idx_tx_recurring ON public.transactions (recurring_id) WHERE recurring_id IS NOT NULL;
--rollback DROP INDEX idx_tx_recurring; ALTER TABLE public.transactions DROP COLUMN recurring_id;
