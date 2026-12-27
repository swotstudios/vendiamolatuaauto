/**
 * POST /api/track — i passi di chi compila il form.
 *
 * Endpoint pubblico, quindi volutamente stupido: accetta solo passi previsti,
 * tronca ogni stringa, non si fida di nulla di ciò che riceve.
 *
 * Cosa NON finisce qui: nome, email, telefono, targa, indirizzo. Nessun dato
 * personale. La sessione è un numero casuale che vive in sessionStorage e
 * muore con la scheda; non identifica una persona e non la segue fra visite.
 *
 * Il vincolo unico su (sessione, passo) fa sì che un doppio invio non conti
 * due volte, e tiene il tetto di righe che una sessione può creare.
 */

import { db } from './_lib/supabase.js';
import { sendJson, sendError, readJsonBody, requireMethod } from './_lib/http.js';

/** I soli passi che accettiamo, nell'ordine in cui dovrebbero accadere. */
const PASSI = new Set([
  'landing',            // la pagina è stata aperta
  'form_start',         // ha scritto il primo dato dell'auto
  'auto_fatta',         // ha completato i dati dell'auto e aperto il questionario
  'questionario_fatto', // ha risposto alle domande ed è arrivato ai contatti
  'inviato',            // ha inviato la richiesta
]);

const tronca = (v, max) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

/** La sessione è generata dal client: accettiamo solo una forma innocua. */
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'POST')) return;

  try {
    const body = await readJsonBody(req);

    const sessionId = tronca(body.s, 64);
    const step = tronca(body.step, 32);

    // Un payload che non ci piace non è un errore da mostrare a nessuno:
    // rispondiamo ok e non scriviamo. Il visitatore non deve accorgersene.
    if (!sessionId || !SESSION_RE.test(sessionId) || !step || !PASSI.has(step)) {
      return sendJson(res, 204, {});
    }

    const utm = body.utm && typeof body.utm === 'object' ? body.utm : {};

    await db('funnel_events', {
      method: 'POST',
      body: {
        session_id: sessionId,
        step,
        detail: tronca(body.detail, 120),
        utm_source: tronca(utm.source, 80),
        utm_medium: tronca(utm.medium, 80),
        utm_campaign: tronca(utm.campaign, 120),
        utm_content: tronca(utm.content, 120),
        device: tronca(body.device, 20),
      },
      // Il passo già registrato resta com'è: il vincolo unico scarta il resto.
      prefer: 'return=minimal,resolution=ignore-duplicates',
    });

    return sendJson(res, 204, {});
  } catch (error) {
    // Un problema qui non deve mai disturbare chi sta compilando il form.
    console.error('[api/track]', error);
    return sendJson(res, 204, {});
  }
}
