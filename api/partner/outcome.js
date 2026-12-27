/**
 * POST /api/partner/outcome — il rivenditore registra l'esito di una richiesta.
 *
 * Può cambiare soltanto l'esito e le proprie note. L'aggiornamento filtra
 * anche su `assigned_dealer_id`: se la lead non è sua, nessuna riga viene
 * toccata, indipendentemente da cosa manda nel corpo della richiesta.
 *
 * I timestamp corrispondenti già a schema (dealer_contacted_at,
 * appointment_at, purchased_at, lost_at) vengono valorizzati qui, così le
 * statistiche future leggono gli stessi campi che usa il resto del sistema.
 */

import { db, HttpError } from '../_lib/supabase.js';
import { requireDealer } from '../_lib/auth.js';
import { sendJson, sendError, readJsonBody, requireMethod } from '../_lib/http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'POST')) return;

  try {
    const { dealer } = await requireDealer(req);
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

    try {
      await db('lead_events', {
        method: 'POST',
        body: {
          lead_id: leadId,
          type: outcome === 'concluso' ? 'vehicle_purchased'
              : (outcome === 'saltato' || outcome === 'scartata') ? 'lead_lost'
              : outcome === 'appuntamento' ? 'appointment_set'
              : outcome === 'chiamata' ? 'dealer_contacted'
              : 'note_added',
          title: `${dealer.name}: ${esito.label.toLowerCase()}`,
          description: patch.dealer_notes || patch.lost_reason || null,
          metadata: { dealer_id: dealer.id, outcome },
        },
        prefer: 'return=minimal',
      });
    } catch (eventError) {
      console.error('[api/partner/outcome] evento non registrato', eventError);
    }

    return sendJson(res, 200, { ok: true, lead: righe[0] });
  } catch (error) {
    return sendError(res, error);
  }
}
