/**
 * /api/partner — l'area riservata del rivenditore.
 *
 *   GET   le richieste a lui affidate
 *   POST  l'esito che registra su una di esse
 *
 * Le due operazioni stanno nella stessa funzione perché il piano Vercel
 * ammette dodici funzioni per deployment: separarle costava un posto senza
 * dare nulla in cambio, visto che condividono il controllo d'accesso.
 *
 * Quel controllo è il punto che conta: l'identificativo del rivenditore viene
 * **sempre** da requireDealer, cioè dal token, e non esiste nessun parametro
 * con cui il chiamante possa indicarne un altro. Il filtro compare anche
 * nell'UPDATE, così una lead altrui non viene né letta né modificata.
 */

import { db, HttpError } from '../_lib/supabase.js';
import { requireDealer } from '../_lib/auth.js';
import { sendJson, sendError, readJsonBody, requireMethod } from '../_lib/http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Colonne visibili al rivenditore: gli servono per chiamare il cliente e per
 * capire l'auto. Restano fuori, deliberatamente, le note interne del gestore,
 * i token di conferma e il margine stimato.
 */
/**
 * Cosa il rivenditore vede di una lead che gli è stata affidata.
 *
 * Il criterio è: tutto ciò che il cliente ha dichiarato sulla propria auto e
 * sulle proprie intenzioni. Chi deve fare una proposta ha bisogno del quadro
 * intero, e un dato raccolto che resta nel database non serve a nessuno.
 *
 * Restano fuori le nostre note interne (`internal_notes`, `valuation_note`),
 * che sono ragionamenti nostri e non riguardano la trattativa, e tutto ciò
 * che serve solo a noi: provenienza della campagna, token, stato del funnel.
 */
const COLONNE = [
  'id', 'first_name', 'last_name', 'phone', 'email',
  'city', 'province', 'postal_code',
  'vehicle_make', 'vehicle_model', 'vehicle_version', 'vehicle_year',
  'vehicle_km', 'vehicle_plate', 'vehicle_condition', 'vehicle_fuel',
  'vehicle_transmission', 'vehicle_notes', 'form_answers',
  // Riga unica calcolata dal database, da copiare per cercare quanto
  // vale l'auto su un portale di annunci.
  'vehicle_summary',
  // Quanto chiede e a quali condizioni: per chi deve trattare è
  // l'informazione più importante dopo l'auto stessa.
  'desired_price', 'minimum_price', 'sale_timing', 'willing_to_negotiate',
  'valuation_amount', 'assigned_at',
  // Quando è arrivata la richiesta e quando ha chiesto di essere contattato:
  // una richiesta di stamattina e una di tre settimane fa non si lavorano
  // allo stesso modo.
  'created_at', 'hot_at',
  'dealer_outcome', 'dealer_outcome_at', 'dealer_notes',
  'appointment_at', 'purchase_price',
].join(',');

/**
 * Ogni esito dice: come si chiama per chi legge la timeline, quale stato
 * assume la lead, e quale timestamp del percorso vendita valorizza.
 */
const ESITI = {
  da_contattare: { label: 'Da contattare', stato: 'assigned' },
  chiamata:      { label: 'Cliente chiamato', stato: 'assigned', quando: 'dealer_contacted_at' },
  appuntamento:  { label: 'Appuntamento fissato', stato: 'assigned', quando: 'appointment_at' },
  concluso:      { label: 'Affare concluso', stato: 'purchased', quando: 'purchased_at' },
  saltato:       { label: 'Affare saltato', stato: 'lost', quando: 'lost_at' },
  scartata:      { label: 'Richiesta scartata', stato: 'lost', quando: 'lost_at' },
};

/** Quale voce della timeline corrisponde a un esito. */
function tipoEvento(outcome) {
  if (outcome === 'concluso') return 'vehicle_purchased';
  if (outcome === 'saltato' || outcome === 'scartata') return 'lead_lost';
  if (outcome === 'appuntamento') return 'appointment_set';
  if (outcome === 'chiamata') return 'dealer_contacted';
  return 'note_added';
}

/** GET — le richieste affidate a chi sta chiamando, e nessun'altra. */
async function elenco(res, dealer) {
  const leads = await db(
    `leads?assigned_dealer_id=eq.${dealer.id}` +
    `&select=${COLONNE}&order=assigned_at.desc&limit=200`,
  );

  return sendJson(res, 200, {
    dealer: { name: dealer.name, contactName: dealer.contact_name },
    leads,
  });
}

/** POST — il rivenditore registra a che punto è, e nient'altro. */
async function registraEsito(req, res, dealer) {
  const { leadId, outcome, note, prezzo, motivo } = await readJsonBody(req);

  if (!leadId || !UUID_RE.test(leadId)) throw new HttpError(400, 'Richiesta non valida');

  const esito = ESITI[outcome];
  if (!esito) throw new HttpError(400, 'Esito non riconosciuto');

  const now = new Date().toISOString();
  const patch = {
    dealer_outcome: outcome,
    dealer_outcome_at: now,
    status: esito.stato,
    last_activity_at: now,
    updated_at: now,
  };

  if (esito.quando) patch[esito.quando] = now;
  if (note !== undefined) patch.dealer_notes = String(note).trim() || null;

  if (outcome === 'concluso') {
    const valore = Number(prezzo);
    if (Number.isFinite(valore) && valore > 0) patch.purchase_price = valore;
  }
  if (outcome === 'saltato' || outcome === 'scartata') {
    patch.lost_reason = (motivo ? String(motivo).trim() : '') || esito.label;
  }

  // Il filtro sul rivenditore è parte dell'aggiornamento: una lead di un
  // altro non viene trovata e quindi non viene modificata.
  const updated = await db(
    `leads?id=eq.${leadId}&assigned_dealer_id=eq.${dealer.id}`,
    { method: 'PATCH', body: patch, prefer: 'return=representation' },
  );

  const righe = Array.isArray(updated) ? updated : [updated].filter(Boolean);
  if (!righe.length) {
    throw new HttpError(404, 'Richiesta non trovata fra quelle a te assegnate');
  }

  // La timeline è un di più: se non si scrive, l'esito resta comunque salvato.
  try {
    await db('lead_events', {
      method: 'POST',
      body: {
        lead_id: leadId,
        type: tipoEvento(outcome),
        title: `${dealer.name}: ${esito.label.toLowerCase()}`,
        description: patch.dealer_notes || patch.lost_reason || null,
        metadata: { dealer_id: dealer.id, outcome },
      },
      prefer: 'return=minimal',
    });
  } catch (eventError) {
    console.error('[api/partner] evento non registrato', eventError);
  }

  return sendJson(res, 200, { ok: true, lead: righe[0] });
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, ['GET', 'POST'])) return;

  try {
    const { dealer } = await requireDealer(req);
    return req.method === 'GET'
      ? await elenco(res, dealer)
      : await registraEsito(req, res, dealer);
  } catch (error) {
    return sendError(res, error);
  }
}
