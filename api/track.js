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

/**
 * Chi non è una persona non conta come visita.
 *
 * Il motivo è pratico: un controllo automatico che apre la pagina ogni sette
 * minuti e non compila mai nulla fa sembrare che il sito non converta. Con una
 * manciata di richieste al giorno il rumore è più alto del segnale, e si
 * finirebbe per cambiare la pagina inseguendo un dato falso.
 *
 * Il filtro guarda il nome che il programma dichiara. Chi vuole fingersi una
 * persona ci riesce, ma i crawler e i servizi di monitoraggio si dichiarano
 * onestamente, e sono esattamente quelli che sporcano il conteggio.
 */
const AUTOMI = new RegExp([
  // Motori di ricerca e crawler generici.
  'bot', 'crawler', 'spider', 'crawl', 'slurp', 'fetcher', 'scraper',
  // Strumenti da riga di comando e librerie.
  'curl', 'wget', 'python-requests', 'axios', 'okhttp', 'java/', 'go-http',
  // Browser pilotati da un programma.
  'headless', 'phantom', 'puppeteer', 'playwright', 'selenium',
  // Controlli automatici e misuratori di prestazioni.
  'monitor', 'uptime', 'pingdom', 'lighthouse', 'gtmetrix', 'preview',
  // Chi genera l'anteprima di un link condiviso. Ne vedremo parecchi: ogni
  // inserzione su Facebook e Instagram passa di qui prima delle persone.
  // Nota: il browser dentro l'app di Facebook si presenta come FBAN/FBIOS e
  // non contiene "externalhit", quindi continua a passare come persona.
  'externalhit', 'whatsapp', 'telegram', 'slackbot', 'discordbot',
  'twitterbot', 'linkedinbot', 'pinterest', 'redditbot', 'embedly',
  'skypeuripreview', 'vkshare', 'applebot', 'yandex', 'ahrefs', 'semrush',
].map((s) => s.replace(/[/]/g, '\\$&')).join('|'), 'i');

const sembraUnaPersona = (req) => {
  const ua = req.headers['user-agent'];
  // Un browser si presenta sempre. L'assenza è di per sé un indizio.
  if (!ua || ua.length < 20) return false;
  return !AUTOMI.test(ua);
};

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

    // Stessa risposta di sempre, così chi guarda da fuori non impara nulla
    // sul filtro e non ha modo di aggirarlo per tentativi.
    if (!sembraUnaPersona(req)) {
      return sendJson(res, 204, {});
    }

    const utm = body.utm && typeof body.utm === 'object' ? body.utm : {};

    // on_conflict dice a PostgREST su quale vincolo risolvere: senza, il
    // "ignore-duplicates" qui sotto non ha effetto e un passo già registrato
    // fa fallire l'inserimento. Succede di continuo, perché basta ricaricare
    // la pagina perché "landing" si ripeta.
    await db('funnel_events?on_conflict=session_id,step', {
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
