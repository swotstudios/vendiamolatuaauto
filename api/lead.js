/**
 * POST /api/lead — endpoint pubblico chiamato dal form della landing.
 *
 * Salva la lead in stato `cold` e registra l'evento `lead_created`.
 * È l'unica route raggiungibile senza autenticazione: non legge nulla dal
 * database e non restituisce dati, si limita a inserire.
 */

import { db, HttpError } from './_lib/supabase.js';
import { mapFormToLead, describeVehicle } from './_lib/leadMapper.js';
import { sendJson, sendError, readJsonBody, requireMethod } from './_lib/http.js';
import { sendEmail, isEmailConfigured } from './_lib/resend.js';
import { inviaConversione, capiConfigured } from './_lib/capi.js';

/** L'indirizzo di chi ha compilato, per quanto i proxy lo lascino vedere. */
function indirizzoClient(req) {
  const inoltrato = req.headers['x-forwarded-for'];
  if (typeof inoltrato === 'string' && inoltrato) return inoltrato.split(',')[0].trim();
  return req.headers['x-real-ip'] || req.socket?.remoteAddress || undefined;
}

/** Dove far arrivare l'avviso. Più indirizzi: separati da virgola. */
const DESTINATARI_AVVISO = (process.env.LEAD_NOTIFY_TO || '')
  .split(',').map((x) => x.trim()).filter(Boolean);

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Avvisa per email che è arrivata una richiesta.
 *
 * Contiene i dati che servono per richiamare subito la persona, perché
 * l'avviso ha senso solo se evita di dover aprire la dashboard per sapere
 * chi chiamare. Il link porta comunque al dettaglio completo.
 */
function avvisoNuovaLead(lead) {
  const auto = describeVehicle(lead) || 'Auto non specificata';
  const nome = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Senza nome';
  // Il prefisso è già unito al numero quando la lead viene composta.
  const telefono = lead.phone || '';
  const provenienza = lead.utm_campaign
    ? `Campagna: ${lead.utm_campaign}`
    : 'Arrivata senza campagna';

  const righe = [
    ['Nome', nome],
    ['Telefono', telefono || '—'],
    ['Email', lead.email || '—'],
    ['Auto', auto],
    // Alimentazione e cambio cambiano il valore dell'auto più di quasi ogni
    // altro dato: stanno accanto al modello, non in fondo.
    ['Alimentazione', lead.vehicle_fuel || '—'],
    ['Cambio', lead.vehicle_transmission || '—'],
    ['Targa', lead.vehicle_plate || '—'],
    ['CAP', lead.postal_code || '—'],
    ['Prezzo desiderato', lead.desired_price ? `${lead.desired_price} €` : '—'],
  ];

  const html = `<!doctype html><html lang="it"><body style="margin:0;padding:24px;
    background:#f4f6f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c2733">
    <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;
      border:1px solid #dce2ea;overflow:hidden">
      <div style="background:#0f2d52;color:#fff;padding:18px 22px">
        <div style="font-size:17px;font-weight:600">Nuova richiesta di valutazione</div>
        <div style="font-size:13px;opacity:.8;margin-top:2px">${esc(provenienza)}</div>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:14.5px">
        ${righe.map(([k, v]) => `<tr>
          <td style="padding:11px 22px;color:#6b7280;width:40%;border-top:1px solid #f0f3f7">${esc(k)}</td>
          <td style="padding:11px 22px;font-weight:600;border-top:1px solid #f0f3f7">${esc(v)}</td>
        </tr>`).join('')}
      </table>
      <div style="padding:20px 22px;border-top:1px solid #f0f3f7">
        <a href="https://www.vendiamolatuaauto.com/admin/"
           style="display:inline-block;background:#0f2d52;color:#fff;text-decoration:none;
           padding:11px 22px;border-radius:8px;font-weight:600;font-size:14.5px">Apri la dashboard</a>
      </div>
    </div></body></html>`;

  const text = [
    'Nuova richiesta di valutazione',
    provenienza,
    '',
    ...righe.map(([k, v]) => `${k}: ${v}`),
    '',
    'Dashboard: https://www.vendiamolatuaauto.com/admin/',
  ].join('\n');

  return {
    subject: `Nuova lead: ${nome} — ${auto}`,
    html,
    text,
    // Rispondendo all'avviso si scrive direttamente alla persona.
    replyTo: lead.email || undefined,
  };
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'POST')) return;

  try {
    const payload = await readJsonBody(req);

    // Honeypot: campo invisibile agli utenti reali. Se è compilato la richiesta
    // arriva da un bot; rispondiamo come se fosse andata a buon fine per non
    // dargli un segnale su cosa è stato bloccato.
    if (payload.website) {
      return sendJson(res, 200, { ok: true });
    }

    const lead = mapFormToLead(payload);

    const inserted = await db('leads', {
      method: 'POST',
      body: lead,
      prefer: 'return=representation',
    });

    const row = Array.isArray(inserted) ? inserted[0] : inserted;
    if (!row?.id) throw new HttpError(502, 'Lead non salvata correttamente');

    // Lo storico è secondario rispetto alla lead: se fallisce, la lead resta
    // salvata e l'utente vede comunque la conferma.
    try {
      await db('lead_events', {
        method: 'POST',
        body: {
          lead_id: row.id,
          type: 'lead_created',
          title: 'Lead ricevuta',
          description: `Richiesta di valutazione dal form: ${describeVehicle(row)}`,
          metadata: { source: row.source },
        },
        prefer: 'return=minimal',
      });
    } catch (eventError) {
      console.error('[api/lead] evento lead_created non registrato', eventError);
    }

    // La conversione va a Meta solo se chi ha compilato ha acconsentito nel
    // banner. Senza quel sì non parte nulla: il fatto che l'invio avvenga dal
    // server non lo rende esente dal consenso.
    const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {};

    // Conversione a Meta e avviso per noi: due cose che non riguardano chi ha
    // compilato, ma che vanno PORTATE A TERMINE prima di rispondere.
    //
    // Il motivo è come funzionano le funzioni serverless: appena mandano la
    // risposta vengono congelate, e qualunque richiesta ancora in volo muore
    // lì, a metà. Lanciarle e proseguire sembra efficiente e invece le perde,
    // senza nemmeno lasciare un errore, perché il codice che avrebbe dovuto
    // leggerne l'esito non viene più eseguito.
    //
    // Si aspettano quindi davvero, ma con un tetto di tempo: se Meta o Resend
    // sono lenti, chi ha compilato non deve restare a guardare la rotella. La
    // richiesta è già salvata nel database: a quel punto la conferma gliela
    // possiamo dare comunque.
    const TETTO_MS = 3500;
    const lavori = [];

    if (meta.consenso === true) {
      if (!capiConfigured()) {
        // Chi ha acconsentito e non viene inviato è una conversione persa:
        // Meta non la vedrà mai e nessuno se ne accorgerebbe.
        console.error('[api/lead] consenso dato ma la Conversions API non è'
          + ' configurata: manca META_CAPI_TOKEN. Conversione non inviata.');
      } else {
        lavori.push(
          inviaConversione({
            lead: row,
            meta,
            ip: indirizzoClient(req),
            userAgent: req.headers['user-agent'],
          })
            .then((esito) => {
              if (!esito.inviato) {
                console.error('[api/lead] conversione non inviata:', esito.motivo);
              }
            })
            .catch((e) => console.error('[api/lead] conversione non inviata', e)),
        );
      }
    }

    if (DESTINATARI_AVVISO.length && isEmailConfigured()) {
      const messaggio = avvisoNuovaLead(row);
      lavori.push(
        Promise.all(DESTINATARI_AVVISO.map((to) => sendEmail({ to, ...messaggio })))
          .catch((e) => console.error('[api/lead] avviso non inviato', e)),
      );
    }

    if (lavori.length) {
      let scadenza;
      const tempoScaduto = new Promise((risolvi) => {
        scadenza = setTimeout(() => {
          console.error('[api/lead] invii secondari oltre i', TETTO_MS, 'ms:'
            + ' rispondo lo stesso, la richiesta è salva');
          risolvi();
        }, TETTO_MS);
      });
      await Promise.race([Promise.allSettled(lavori), tempoScaduto]);
      clearTimeout(scadenza);
    }

    return sendJson(res, 201, { ok: true, id: row.id });
  } catch (error) {
    return sendError(res, error);
  }
}
