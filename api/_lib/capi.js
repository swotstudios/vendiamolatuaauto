/**
 * Conversions API di Meta: la conversione mandata dal nostro server.
 *
 * Perché esiste, visto che c'è già il pixel: il pixel vive nel browser, dove
 * i blocchi pubblicitari, le impostazioni di Safari e le estensioni ne
 * fermano una parte consistente. L'evento che parte da qui arriva comunque.
 * I due portano lo stesso event_id, così Meta capisce che sono la stessa
 * richiesta e non la conta due volte.
 *
 * Sui dati personali: Meta non li riceve in chiaro. Email, telefono, nome e
 * CAP vengono normalizzati e poi ridotti a un'impronta SHA-256, che è a senso
 * unico. Serve a riconoscere una persona che ha già un account, non a
 * consegnare la sua rubrica.
 *
 * Questo modulo non decide se inviare: lo decide chi lo chiama, e solo con
 * il consenso di chi ha compilato.
 */

import { createHash } from 'node:crypto';

const PIXEL_ID = process.env.META_PIXEL_ID || '1051367040393441';
const CAPI_TOKEN = process.env.META_CAPI_TOKEN;
const API_VERSION = process.env.META_API_VERSION || 'v26.0';

/** Codice di prova per vedere gli eventi arrivare in tempo reale su Meta. */
const TEST_CODE = process.env.META_TEST_EVENT_CODE || null;

const TIMEOUT_MS = 6000;

export function capiConfigured() {
  return Boolean(CAPI_TOKEN && PIXEL_ID);
}

/** Impronta a senso unico, nella forma che Meta si aspetta. */
const impronta = (v) => (v
  ? createHash('sha256').update(String(v)).digest('hex')
  : undefined);

/** Meta pretende minuscolo e senza spazi, altrimenti l'impronta non combacia. */
const testo = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return s || null;
};

/**
 * Il telefono va in cifre, prefisso internazionale compreso e senza segni.
 * Un numero italiano scritto senza prefisso non si abbinerebbe a nessuno:
 * glielo mettiamo noi.
 */
function normalizzaTelefono(valore) {
  let cifre = String(valore ?? '').replace(/\D/g, '');
  if (!cifre) return null;
  if (cifre.startsWith('00')) cifre = cifre.slice(2);
  if (!cifre.startsWith('39') && cifre.length === 10) cifre = '39' + cifre;
  return cifre;
}

/** Il nome arriva come "Mario Rossi": a Meta servono separati. */
function separaNome(lead) {
  if (lead.first_name || lead.last_name) {
    return { nome: testo(lead.first_name), cognome: testo(lead.last_name) };
  }
  return { nome: null, cognome: null };
}

/**
 * Invia l'evento. Non solleva: un problema qui non deve toccare la lead,
 * che è già salvata. Restituisce l'esito per i log.
 */
export async function inviaConversione({ lead, meta = {}, ip, userAgent }) {
  if (!capiConfigured()) return { inviato: false, motivo: 'non configurata' };

  const { nome, cognome } = separaNome(lead);

  const user_data = {
    em: impronta(testo(lead.email)),
    ph: impronta(normalizzaTelefono(lead.phone)),
    fn: impronta(nome),
    ln: impronta(cognome),
    zp: impronta(testo(lead.postal_code)),
    country: impronta('it'),
    // Questi due non si cifrano: sono identificativi del browser, non persone.
    fbp: meta.fbp || undefined,
    fbc: meta.fbc || undefined,
    client_ip_address: ip || undefined,
    client_user_agent: userAgent || undefined,
  };

  // Un campo vuoto peggiora il punteggio di abbinamento invece di aiutarlo.
  for (const chiave of Object.keys(user_data)) {
    if (!user_data[chiave]) delete user_data[chiave];
  }

  const corpo = {
    data: [{
      event_name: 'Lead',
      event_time: Math.floor(Date.now() / 1000),
      event_id: meta.eventId || undefined,
      event_source_url: meta.sourceUrl || undefined,
      action_source: 'website',
      user_data,
      custom_data: {
        content_name: 'Richiesta valutazione',
        currency: 'EUR',
        // Il valore dichiarato dalla persona, dove c'è: aiuta Meta a
        // distinguere una richiesta su un'utilitaria da una su un'ammiraglia.
        value: Number(lead.desired_price) > 0 ? Number(lead.desired_price) : undefined,
      },
    }],
    ...(TEST_CODE ? { test_event_code: TEST_CODE } : {}),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(
      `https://graph.facebook.com/${API_VERSION}/${PIXEL_ID}/events`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${CAPI_TOKEN}`,
        },
        body: JSON.stringify(corpo),
        signal: controller.signal,
      },
    );

    const risposta = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        inviato: false,
        motivo: risposta?.error?.message || `Meta ha risposto ${res.status}`,
      };
    }
    return { inviato: true, ricevuti: risposta.events_received ?? null };
  } catch (error) {
    return {
      inviato: false,
      motivo: error.name === 'AbortError' ? 'tempo scaduto' : error.message,
    };
  } finally {
    clearTimeout(timer);
  }
}
