/**
 * GET /api/offer?token=… — dati dell'offerta per la pagina pubblica /offerta.
 *
 * Restituisce solo ciò che serve a comporre la pagina: niente email, niente
 * telefono, niente note interne. Il token è lo stesso della CTA di consenso,
 * quindi non c'è un secondo segreto da gestire.
 *
 * La richiesta non fa avanzare la lead: a hot ci arriva soltanto quando
 * l'utente preme il pulsante, che passa da POST /api/lead-confirm. Qui si
 * registra solo che la pagina è stata aperta, il che dice quante persone
 * l'email le porta davvero sulla landing.
 *
 * Perché è più affidabile del tracciamento aperture di Resend: questa route
 * la chiama il JavaScript della pagina, che i client email non eseguono
 * quando precaricano un link. Il pixel di un'email, invece, lo caricano loro
 * stessi o non lo caricano affatto. Resta il caso raro di uno scanner
 * aziendale che esegue script: può gonfiare il conteggio di qualche unità.
 */

import { db } from './_lib/supabase.js';
import { hashToken, looksLikeToken } from './_lib/tokens.js';
import { sendJson, sendError, requireMethod } from './_lib/http.js';

/** Risposte del questionario che hanno senso mostrare al cliente. */
const DETTAGLI_VEICOLO = {
  librettoManutenzione: { label: 'Libretto di manutenzione', positivo: 'Sì' },
  revisione: { label: 'Revisione', positivo: 'Sì' },
  incidenti: { label: 'Incidenti dichiarati', positivo: 'No' },
  problemiMeccanici: { label: 'Problemi meccanici segnalati', positivo: 'No' },
  guidabile: { label: 'Auto marciante', positivo: 'Sì' },
};

/**
 * Segna che la pagina è stata aperta. La prima volta lascia anche una voce
 * in timeline, così il gestore vede che il cliente ha ricevuto e guardato.
 */
async function registraVisita(lead) {
  const now = new Date().toISOString();
  const prima = !lead.offer_first_viewed_at;

  await db(`leads?id=eq.${lead.id}`, {
    method: 'PATCH',
    body: {
      offer_last_viewed_at: now,
      offer_view_count: (Number(lead.offer_view_count) || 0) + 1,
      ...(prima ? { offer_first_viewed_at: now, last_activity_at: now } : {}),
    },
    prefer: 'return=minimal',
  });

  if (!prima) return;

  await db('lead_events', {
    method: 'POST',
    body: {
      lead_id: lead.id,
      type: 'offer_viewed',
      title: 'Ha aperto la pagina offerta',
      description: null,
      metadata: {},
    },
    prefer: 'return=minimal',
  });
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'GET')) return;

  try {
    const url = new URL(req.url, `https://${req.headers.host}`);
    const token = url.searchParams.get('token');

    if (!looksLikeToken(token)) {
      return sendJson(res, 404, { stato: 'non_valido' });
    }

    const [lead] = await db(
      `leads?confirmation_token_hash=eq.${hashToken(token)}` +
      `&select=first_name,vehicle_make,vehicle_model,vehicle_version,vehicle_year,` +
      `vehicle_km,vehicle_plate,vehicle_condition,valuation_amount,valuation_sent_at,` +
      `desired_price,form_answers,status,hot_at,confirmation_token_expires_at,` +
      `id,offer_first_viewed_at,offer_view_count&limit=1`,
    );

    if (!lead) return sendJson(res, 404, { stato: 'non_valido' });

    const scadenza = lead.confirmation_token_expires_at;
    if (scadenza && new Date(scadenza).getTime() < Date.now()) {
      return sendJson(res, 410, { stato: 'scaduto' });
    }

    if (lead.valuation_amount === null) {
      // Il token esiste ma la stima non è stata salvata: non mostriamo una
      // pagina offerta vuota.
      return sendJson(res, 404, { stato: 'non_valido' });
    }

    // Elementi del questionario da mostrare, con l'indicazione se giocano
    // a favore del valore: servono a rendere la stima leggibile.
    const risposte = lead.form_answers || {};
    const dettagli = Object.entries(DETTAGLI_VEICOLO)
      .filter(([chiave]) => risposte[chiave])
      .map(([chiave, { label, positivo }]) => ({
        label,
        valore: risposte[chiave],
        favorevole: risposte[chiave] === positivo,
      }));

    // `hot` significa che il contatto è già stato richiesto: la pagina lo dice
    // invece di riproporre il pulsante.
    const giaAccettata = lead.status === 'hot' || Boolean(lead.hot_at);

    // La visita si registra senza far aspettare il visitatore, e un errore
    // qui non deve impedirgli di vedere l'offerta.
    registraVisita(lead).catch((error) => {
      console.error('[api/offer] visita non registrata', error);
    });

    return sendJson(res, 200, {
      stato: giaAccettata ? 'gia_accettata' : 'attiva',
      nome: lead.first_name,
      veicolo: {
        marca: lead.vehicle_make,
        modello: lead.vehicle_model,
        versione: lead.vehicle_version,
        anno: lead.vehicle_year,
        km: lead.vehicle_km,
        targa: lead.vehicle_plate,
        condizioni: lead.vehicle_condition,
      },
      offerta: {
        importo: lead.valuation_amount === null ? null : Number(lead.valuation_amount),
        inviataIl: lead.valuation_sent_at,
      },
      dettagli,
    });
  } catch (error) {
    return sendError(res, error);
  }
}
