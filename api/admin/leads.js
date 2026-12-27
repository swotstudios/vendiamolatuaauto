/**
 * /api/admin/leads — tutto ciò che la dashboard chiede sulle lead.
 *
 *   GET                 elenco per la tabella, con riepilogo email
 *   GET ?id=<uuid>      dettaglio, timeline e stato delle email
 *   GET ?trash=1        il cestino
 *   POST {action}       sposta nel cestino, ripristina, elimina per sempre
 *
 * Elenco e dettaglio stanno insieme perché il piano Vercel ammette dodici
 * funzioni per deployment, e il posto risparmiato serve all'area analytics.
 *
 * Il cestino è una colonna, non una tabella: `deleted_at` valorizzato
 * nasconde la lead da ogni elenco, e dopo trenta giorni la pulizia la
 * cancella davvero. Così un clic sbagliato su dati di clienti veri si
 * rimedia, e chi chiede la cancellazione dei propri dati la ottiene.
 */

import { db, count, sanitizeFilterValue, HttpError } from '../_lib/supabase.js';
import { requireAdmin } from '../_lib/auth.js';
import { sendJson, sendError, readJsonBody, requireMethod } from '../_lib/http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEAD_STATUSES = ['cold', 'warm', 'hot', 'assigned', 'purchased', 'lost'];

/** Giorni dopo i quali una lead nel cestino viene cancellata davvero. */
const GIORNI_CESTINO = 30;

const COLUMNS = [
  'id', 'first_name', 'last_name', 'email', 'phone',
  'vehicle_make', 'vehicle_model', 'vehicle_version', 'vehicle_year', 'vehicle_plate',
  'status', 'valuation_amount', 'created_at', 'last_activity_at',
  'assigned_dealer_id', 'assigned_at', 'dealer_outcome', 'deleted_at',
  // Il nome del rivenditore arriva dalla chiave esterna, in una sola query.
  'dealers(name)',
].join(',');

/**
 * Numeri di base per delivery, open e click rate. Il calcolo dei rate resta
 * alla vista: qui produciamo solo i conteggi grezzi.
 */
async function emailStats() {
  const [inviate, consegnate, aperte, cliccate, hot] = await Promise.all([
    count('messages?status=neq.failed'),
    count('messages?delivered_at=not.is.null'),
    count('messages?opened_at=not.is.null'),
    count('messages?clicked_at=not.is.null'),
    count('leads?hot_at=not.is.null&deleted_at=is.null'),
  ]);
  return { inviate, consegnate, aperte, cliccate, ctaAccettate: hot };
}

/** Appiattisce `dealers: { name }` in `dealer_name`, più comodo per la tabella. */
function conNomeRivenditore(lead) {
  const { dealers, ...resto } = lead;
  return { ...resto, dealer_name: dealers?.name ?? null };
}

/** GET senza id — la tabella, o il cestino. */
async function elenco(url, res) {
  const query = url.searchParams.get('q');
  const status = url.searchParams.get('status');
  const cestino = url.searchParams.get('trash') === '1';

  const params = [`select=${COLUMNS}`, 'limit=300'];
  params.push(cestino ? 'order=deleted_at.desc' : 'order=created_at.desc');
  params.push(cestino ? 'deleted_at=not.is.null' : 'deleted_at=is.null');

  if (status && LEAD_STATUSES.includes(status)) params.push(`status=eq.${status}`);

  const term = query ? sanitizeFilterValue(query) : '';
  if (term) {
    const pattern = `*${term}*`;
    const fields = [
      'first_name', 'last_name', 'email', 'phone',
      'vehicle_plate', 'vehicle_make', 'vehicle_model',
    ];
    params.push(`or=(${fields.map((f) => `${f}.ilike.${pattern}`).join(',')})`);
  }

  const [leads, stats, nelCestino] = await Promise.all([
    db(`leads?${params.join('&')}`),
    emailStats(),
    count('leads?deleted_at=not.is.null'),
  ]);

  return sendJson(res, 200, {
    leads: leads.map(conNomeRivenditore),
    stats,
    nelCestino,
  });
}

/** GET con id — il drawer. */
async function dettaglio(id, res) {
  if (!UUID_RE.test(id)) throw new HttpError(400, 'Identificativo lead non valido');

  const [lead] = await db(`leads?id=eq.${id}&select=*,dealers(name,email,contact_name)&limit=1`);
  if (!lead) throw new HttpError(404, 'Lead non trovata');

  const [events, messages] = await Promise.all([
    db(`lead_events?lead_id=eq.${id}&select=id,type,title,description,metadata,created_at&order=created_at.asc`),
    // Il corpo del messaggio non serve al drawer, quindi non lo trasportiamo.
    db(
      `messages?lead_id=eq.${id}` +
      `&select=id,channel,template_key,subject,status,provider_status,sent_at,delivered_at,` +
      `opened_at,last_opened_at,open_count,clicked_at,last_clicked_at,click_count,` +
      `bounced_at,complained_at,created_at` +
      `&order=created_at.desc`,
    ),
  ]);

  return sendJson(res, 200, { lead: conNomeRivenditore(lead), events, messages });
}

/** POST — cestino, ripristino, eliminazione definitiva. */
async function azione(req, res, admin) {
  const { action, ids } = await readJsonBody(req);

  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Nessuna richiesta selezionata');
  if (ids.length > 300) throw new HttpError(400, 'Troppe richieste in una volta sola');
  if (!ids.every((id) => typeof id === 'string' && UUID_RE.test(id))) {
    throw new HttpError(400, 'Selezione non valida');
  }

  const elenco = `(${ids.join(',')})`;
  const now = new Date().toISOString();

  if (action === 'trash') {
    const righe = await db(`leads?id=in.${elenco}&deleted_at=is.null`, {
      method: 'PATCH',
      body: { deleted_at: now, deleted_by: admin.email, updated_at: now },
      prefer: 'return=representation',
    });
    return sendJson(res, 200, { ok: true, quante: righe.length, azione: 'trash' });
  }

  if (action === 'restore') {
    const righe = await db(`leads?id=in.${elenco}&deleted_at=not.is.null`, {
      method: 'PATCH',
      body: { deleted_at: null, deleted_by: null, updated_at: now },
      prefer: 'return=representation',
    });
    return sendJson(res, 200, { ok: true, quante: righe.length, azione: 'restore' });
  }

  if (action === 'purge') {
    // Solo da dentro il cestino: una lead viva non si cancella per sbaglio.
    // Eventi e messaggi collegati se ne vanno con lei (ON DELETE CASCADE).
    const righe = await db(`leads?id=in.${elenco}&deleted_at=not.is.null`, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    return sendJson(res, 200, { ok: true, quante: righe.length, azione: 'purge' });
  }

  if (action === 'purge_expired') {
    const limite = new Date(Date.now() - GIORNI_CESTINO * 86400000).toISOString();
    const righe = await db(`leads?deleted_at=lt.${limite}`, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    return sendJson(res, 200, { ok: true, quante: righe.length, azione: 'purge_expired' });
  }

  throw new HttpError(400, 'Azione non riconosciuta');
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, ['GET', 'POST'])) return;

  try {
    const admin = await requireAdmin(req);

    if (req.method === 'POST') return await azione(req, res, admin);

    const url = new URL(req.url, `https://${req.headers.host}`);
    const id = url.searchParams.get('id');
    return id ? await dettaglio(id, res) : await elenco(url, res);
  } catch (error) {
    return sendError(res, error);
  }
}
