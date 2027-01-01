import { withTransaction } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { toCents, fromCents, resolveSplit, equalSplit } from './money.js';
import { currentPeriod, periodOf, addMonths, periodsBetween, occurrenceDate } from './recurrence.js';

const RULE_COLS = `id, owner_id, group_id, paid_by, type, category, amount, concept, tag_id, split, generated_through,
                   to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date`;

async function memberIds(c, groupId) {
  const { rows } = await c.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
  return rows.map((r) => r.user_id);
}

/** Reparto de una regla de grupo; si alguien salió del grupo desde entonces, se reparte entre los miembros actuales. */
function sharesFor(rule, members) {
  const cents = toCents(rule.amount);
  try {
    return resolveSplit(rule.split, cents, members);
  } catch {
    return equalSplit(cents, members);
  }
}

async function writeSplits(c, txId, shares) {
  await c.query('DELETE FROM transaction_splits WHERE transaction_id = $1', [txId]);
  for (const s of shares) {
    await c.query('INSERT INTO transaction_splits (transaction_id, user_id, amount) VALUES ($1,$2,$3)', [txId, s.userId, fromCents(s.cents)]);
  }
}

/** Crea los movimientos que falten de una regla hasta el mes actual (o el de su fecha fin). */
export async function generateRule(c, rule, now = currentPeriod()) {
  const last = [now, periodOf(rule.end_date)].sort()[0];
  const from = rule.generated_through ? addMonths(rule.generated_through, 1) : periodOf(rule.start_date);
  const members = rule.group_id ? await memberIds(c, rule.group_id) : null;

  for (const period of periodsBetween(from, last)) {
    const date = occurrenceDate(rule.start_date, period);
    if (date < rule.start_date || date > rule.end_date) continue;
    const { rows } = await c.query(
      `INSERT INTO transactions (paid_by, group_id, type, category, amount, concept, date, tag_id, recurring_id, recurring_period)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (recurring_id, recurring_period) WHERE recurring_id IS NOT NULL DO NOTHING RETURNING id`,
      [rule.paid_by, rule.group_id, rule.type, rule.category, rule.amount, rule.concept, date, rule.tag_id, rule.id, period],
    );
    if (rows.length && rule.group_id) await writeSplits(c, rows[0].id, sharesFor(rule, members));
  }
  if (from <= last) await c.query('UPDATE recurring_rules SET generated_through = $2 WHERE id = $1', [rule.id, last]);
}

/** Alta de una regla (y generación inmediata de lo que ya toque). Devuelve su id. */
export async function createRule(c, d) {
  const { rows } = await c.query(
    `INSERT INTO recurring_rules (owner_id, group_id, paid_by, type, category, amount, concept, tag_id, start_date, end_date, split)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${RULE_COLS}`,
    [d.ownerId, d.groupId ?? null, d.paidBy, d.type, d.category, d.amount, d.concept, d.tagId, d.date, d.endDate, d.split ?? null],
  );
  await generateRule(c, rows[0]);
  return rows[0].id;
}

/**
 * Genera los movimientos recurrentes pendientes del ámbito (personal o grupo):
 * los de cada mes aparecen cuando ese mes empieza. Es idempotente y seguro con peticiones simultáneas.
 */
export async function generateDue({ userId, groupId }) {
  const now = currentPeriod();
  const where = groupId ? 'group_id = $1' : 'owner_id = $1 AND group_id IS NULL';
  await withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT ${RULE_COLS} FROM recurring_rules
        WHERE ${where} AND to_char(start_date, 'YYYY-MM') <= $2
          AND (generated_through IS NULL OR generated_through < LEAST($2, to_char(end_date, 'YYYY-MM')))
        FOR UPDATE`,
      [groupId ?? userId, now],
    );
    for (const rule of rows) await generateRule(c, rule, now);
  });
}

/** Express: genera lo pendiente antes de leer movimientos, resúmenes o saldos. */
export const ensureGenerated = (scopeOf) => async (req, _res, next) => {
  try {
    await generateDue(scopeOf(req));
    next();
  } catch (e) {
    next(e);
  }
};

/**
 * Cambia la fecha fin y/o el importe de una serie. El importe solo afecta a los meses
 * que aún no han llegado (movimientos con fecha posterior a hoy y los que se generen después).
 */
export async function updateRule({ userId, groupId }, id, { endDate, amount, split }) {
  return withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT ${RULE_COLS} FROM recurring_rules WHERE id = $1 AND ${groupId ? 'group_id = $2' : 'owner_id = $2 AND group_id IS NULL'} FOR UPDATE`,
      [id, groupId ?? userId],
    );
    const rule = rows[0];
    if (!rule) throw notFound('Serie recurrente no encontrada');

    if (endDate && endDate !== rule.end_date) {
      if (endDate < rule.start_date) throw badRequest('La fecha de fin no puede ser anterior a la de inicio');
      // Si se alarga, se vuelve a evaluar desde el último mes de la fecha fin anterior
      if (endDate > rule.end_date) {
        const reset = addMonths(periodOf(rule.end_date), -1);
        if (rule.generated_through && rule.generated_through > reset) rule.generated_through = reset;
      } else {
        await c.query('DELETE FROM transactions WHERE recurring_id = $1 AND date > $2 AND date > current_date', [id, endDate]);
      }
      rule.end_date = endDate;
      await c.query('UPDATE recurring_rules SET end_date = $2, generated_through = $3 WHERE id = $1', [id, endDate, rule.generated_through]);
    }

    if (amount !== undefined && amount !== rule.amount) {
      if (groupId) {
        const newSplit = split ?? rule.split;
        if (!split && newSplit?.mode === 'custom') throw badRequest('Indica el nuevo reparto');
        resolveSplit(newSplit, toCents(amount), await memberIds(c, groupId)); // valida
        rule.split = newSplit;
        await c.query('UPDATE recurring_rules SET split = $2 WHERE id = $1', [id, newSplit]);
      }
      rule.amount = amount;
      await c.query('UPDATE recurring_rules SET amount = $2 WHERE id = $1', [id, amount]);
      const { rows: future } = await c.query('UPDATE transactions SET amount = $2 WHERE recurring_id = $1 AND date > current_date RETURNING id', [id, amount]);
      if (groupId && future.length) {
        const members = await memberIds(c, groupId);
        for (const t of future) await writeSplits(c, t.id, sharesFor(rule, members));
      }
    }

    // Si se alargó la fecha fin, genera ya lo que corresponda hasta el mes actual
    await generateRule(c, rule);
    return { id, endDate: rule.end_date, amount: rule.amount };
  });
}
