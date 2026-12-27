/**
 * /api/admin/dealers — i rivenditori, per il gestore.
 *
 *   GET   l'elenco di quelli attivi, per la tendina di assegnazione
 *   POST  affida una lead a uno di loro e glielo comunica via email
 *
 * Le due stanno nella stessa funzione perché il piano Vercel ammette dodici
 * funzioni per deployment.
 *
 * Sull'ordine delle operazioni del POST: prima la lead viene assegnata, poi
 * si tenta l'invio. L'email non è una condizione dell'assegnazione: se non
 * parte, il rivenditore vede comunque la richiesta nella sua area riservata,
 * e il gestore sa dall'errore che deve avvisarlo in altro modo.
 */

import { db, HttpError } from '../_lib/supabase.js';
import { requireAdmin } from '../_lib/auth.js';
import { sendEmail, isEmailConfigured } from '../_lib/resend.js';
import { dealerAssignmentEmail } from '../_lib/emailTemplates.js';
import { sendJson, sendError, readJsonBody, requireMethod } from '../_lib/http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Registra il messaggio inviato al rivenditore, o il tentativo fallito. */
async function logMessage(leadId, { subject, body, providerId, status, sentAt }) {
  try {
    await db('messages', {
      method: 'POST',
      body: {
        lead_id: leadId,
        channel: 'email',
        template_key: 'dealer_assignment',
        subject,
        body,
        provider_message_id: providerId ?? null,
        status,
        sent_at: sentAt ?? null,
      },
      prefer: 'return=minimal',
    });
  } catch (error) {
    console.error('[api/admin/dealers] messaggio non registrato', error);
  }
}

/** GET — i rivenditori attivi, in ordine alfabetico. */
async function elenco(res) {
  const dealers = await db(
    'dealers?is_active=eq.true&select=id,name,contact_name,city,province,email' +
    '&order=name.asc',
  );
  return sendJson(res, 200, { dealers });
}

/** POST — affida la lead e avvisa il rivenditore. */
async function assegna(req, res, admin) {
  const { leadId, dealerId } = await readJsonBody(req);

  if (!leadId || !UUID_RE.test(leadId)) throw new HttpError(400, 'Identificativo lead non valido');
  if (!dealerId || !UUID_RE.test(dealerId)) throw new HttpError(400, 'Scegli un rivenditore');

  const [lead] = await db(`leads?id=eq.${leadId}&select=*&limit=1`);
  if (!lead) throw new HttpError(404, 'Lead non trovata');

  const [dealer] = await db(
    `dealers?id=eq.${dealerId}&is_active=eq.true&select=id,name,contact_name,email&limit=1`,
  );
  if (!dealer) throw new HttpError(404, 'Rivenditore non trovato o non attivo');

  const now = new Date().toISOString();
  const riassegnata = lead.assigned_dealer_id && lead.assigned_dealer_id !== dealerId;

  // Lo stato `assigned` arriva dopo `hot`: assegnare una lead che non ha
  // ancora dato il consenso non avrebbe senso, ma non blocchiamo il gestore
  // se ha ragioni sue. Gli stati conclusi invece non si toccano.
  if (lead.status === 'purchased' || lead.status === 'lost') {
    throw new HttpError(409, 'Questa lead è già chiusa e non può essere riassegnata');
  }

  const updated = await db(`leads?id=eq.${leadId}`, {
    method: 'PATCH',
    body: {
      assigned_dealer_id: dealerId,
      assigned_at: now,
      status: 'assigned',
      dealer_outcome: 'da_contattare',
      dealer_outcome_at: now,
      last_activity_at: now,
      updated_at: now,
    },
    prefer: 'return=representation',
  });

  try {
    await db('lead_events', {
      method: 'POST',
      body: {
        lead_id: leadId,
        type: 'dealer_assigned',
        title: `Lead affidata a ${dealer.name}`,
        description: riassegnata ? 'Riassegnata da un altro rivenditore' : null,
        metadata: { dealer_id: dealerId, by: admin.email },
      },
      prefer: 'return=minimal',
    });
  } catch (eventError) {
    console.error('[api/admin/dealers] evento non registrato', eventError);
  }

  // Avviso al rivenditore. Un problema qui non annulla l'assegnazione.
  let emailInviata = false;
  let erroreEmail = null;

  if (!dealer.email) {
    erroreEmail = 'Il rivenditore non ha un indirizzo email: avvisalo tu.';
  } else if (!isEmailConfigured()) {
    erroreEmail = 'Invio email non configurato.';
  } else {
    const message = dealerAssignmentEmail(lead, dealer);
    try {
      const sent = await sendEmail({
        to: dealer.email,
        subject: message.subject,
        html: message.html,
        text: message.text,
      });
      emailInviata = true;
      await logMessage(leadId, {
        subject: message.subject, body: message.text,
        providerId: sent.id, status: 'sent', sentAt: new Date().toISOString(),
      });
    } catch (sendError_) {
      erroreEmail = sendError_.message;
      await logMessage(leadId, {
        subject: message.subject, body: message.text,
        providerId: null, status: 'failed', sentAt: null,
      });
    }
  }

  const timeline = await db(
    `lead_events?lead_id=eq.${leadId}&select=id,type,title,description,metadata,created_at&order=created_at.asc`,
  );

  return sendJson(res, 200, {
    ok: true,
    lead: Array.isArray(updated) ? updated[0] : updated,
    events: timeline,
    dealerName: dealer.name,
    emailInviata,
    erroreEmail,
  });
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, ['GET', 'POST'])) return;

  try {
    const admin = await requireAdmin(req);
    return req.method === 'GET' ? await elenco(res) : await assegna(req, res, admin);
  } catch (error) {
    return sendError(res, error);
  }
}
