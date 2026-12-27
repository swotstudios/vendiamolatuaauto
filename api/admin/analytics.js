/**
 * /api/admin/analytics — l'area dati della dashboard.
 *
 *   GET ?view=overview   richieste giorno per giorno, funnel, CPL
 *   GET ?view=meta       campagne, creatività e cosa conviene cambiare
 *   GET ?view=form       dove le persone si fermano dentro il form
 *   POST {action:'sync'} forza il prelievo da Meta adesso
 *
 * Sull'aggiornamento: invece di un cron ogni quattro ore, che il piano
 * Vercel non concede, i dati si aggiornano quando la pagina viene aperta e
 * l'ultimo prelievo è più vecchio di quattro ore. Meta conserva lo storico e
 * lo restituisce a ritroso, quindi non si perde nulla: la differenza è solo
 * che il prelievo avviene quando serve guardarli.
 */

import { db, HttpError } from '../_lib/supabase.js';
import { requireAdmin } from '../_lib/auth.js';
import { sendJson, sendError, readJsonBody, requireMethod } from '../_lib/http.js';
import {
  metaConfigured, metaInfo, fetchInsights, fetchCreatives, fetchAccount,
  mappaAzioni, MetaError,
} from '../_lib/meta.js';

/** Ogni quante ore ha senso richiedere di nuovo i dati a Meta. */
const ORE_FRESCHEZZA = 4;
/** Quanti giorni di storico teniamo allineati a ogni prelievo. */
const GIORNI_SYNC = 45;

const CHIAVE_SYNC = 'meta_insights';

const giorniValidi = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 && n <= 180 ? Math.floor(n) : 30;
};

const rpc = (nome, args) =>
  db(`rpc/${nome}`, { method: 'POST', body: args });

/* ---------------------------------------------------------------- Meta --- */

async function statoSync() {
  const [riga] = await db(`sync_state?key=eq.${CHIAVE_SYNC}&select=*&limit=1`);
  return riga || null;
}

async function salvaStatoSync(patch) {
  const corpo = { key: CHIAVE_SYNC, updated_at: new Date().toISOString(), ...patch };
  await db('sync_state', {
    method: 'POST',
    body: corpo,
    prefer: 'return=minimal,resolution=merge-duplicates',
  });
}

function daInsight(level, riga) {
  const azioni = mappaAzioni(riga.actions);
  const idOggetto = level === 'ad' ? riga.ad_id
                  : level === 'adset' ? riga.adset_id
                  : level === 'campaign' ? riga.campaign_id
                  : 'account';
  return {
    provider: 'meta',
    level,
    object_id: String(idOggetto || 'account'),
    object_name: riga.ad_name || riga.adset_name || riga.campaign_name || null,
    campaign_id: riga.campaign_id || null,
    campaign_name: riga.campaign_name || null,
    adset_name: riga.adset_name || null,
    day: riga.date_start,
    spend: Number(riga.spend) || 0,
    impressions: Number(riga.impressions) || 0,
    clicks: Number(riga.clicks) || 0,
    reach: Number(riga.reach) || 0,
    frequency: riga.frequency ? Number(riga.frequency) : null,
    ctr: riga.ctr ? Number(riga.ctr) : null,
    cpc: riga.cpc ? Number(riga.cpc) : null,
    cpm: riga.cpm ? Number(riga.cpm) : null,
    actions: azioni,
    fetched_at: new Date().toISOString(),
  };
}

/** Preleva da Meta e riscrive le righe del periodo. */
async function sincronizza() {
  const until = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.now() - GIORNI_SYNC * 86400000).toISOString().slice(0, 10);

  await salvaStatoSync({ last_run_at: new Date().toISOString() });

  try {
    const [account, campagne, annunci] = await Promise.all([
      fetchInsights({ level: 'account', since, until }),
      fetchInsights({ level: 'campaign', since, until }),
      fetchInsights({ level: 'ad', since, until }),
    ]);

    const righe = [
      ...account.map((r) => daInsight('account', r)),
      ...campagne.map((r) => daInsight('campaign', r)),
      ...annunci.map((r) => daInsight('ad', r)),
    ];

    // Il vincolo unico su (provider, level, object_id, day) fa sì che un
    // secondo prelievo aggiorni le righe invece di duplicarle.
    for (let i = 0; i < righe.length; i += 200) {
      await db('ad_insights', {
        method: 'POST',
        body: righe.slice(i, i + 200),
        prefer: 'return=minimal,resolution=merge-duplicates',
      });
    }

    await salvaStatoSync({
      last_ok_at: new Date().toISOString(),
      last_error: null,
      payload: { righe: righe.length, since, until },
    });

    return { ok: true, righe: righe.length };
  } catch (error) {
    await salvaStatoSync({ last_error: error.message });
    throw error;
  }
}

/** Sincronizza solo se i dati sono vecchi. Non blocca mai la risposta. */
async function sincronizzaSeVecchi() {
  if (!metaConfigured()) return { saltato: 'non_configurato' };

  const stato = await statoSync();
  const ultimo = stato?.last_ok_at ? new Date(stato.last_ok_at).getTime() : 0;
  const vecchio = Date.now() - ultimo > ORE_FRESCHEZZA * 3600000;

  if (!vecchio) return { saltato: 'recente', ultimo: stato.last_ok_at };

  try {
    const esito = await sincronizza();
    return { aggiornato: true, ...esito };
  } catch (error) {
    // I dati già salvati restano consultabili: l'errore viene mostrato
    // accanto, non al posto della pagina.
    return { errore: error.message };
  }
}

/**
 * Le osservazioni che un occhio esperto farebbe guardando la tabella.
 * Sono regole dichiarate, non un modello: ognuna dice perché compare.
 */
function suggerimenti(campagne, creativita) {
  const note = [];
  const conSpesa = campagne.filter((c) => Number(c.spesa) > 0);
  if (!conSpesa.length) return note;

  const spesaTotale = conSpesa.reduce((s, c) => s + Number(c.spesa), 0);
  const richiesteTotali = conSpesa.reduce((s, c) => s + Number(c.richieste), 0);
  const cplMedio = richiesteTotali > 0 ? spesaTotale / richiesteTotali : null;

  for (const c of conSpesa) {
    const spesa = Number(c.spesa);
    const richieste = Number(c.richieste);

    if (richieste === 0 && spesa >= 20) {
      note.push({
        gravita: 'alta',
        titolo: `"${c.campagna}" non ha portato richieste`,
        testo: `Ha speso ${spesa.toFixed(2)} € senza nessuna richiesta nel periodo. `
             + 'Controlla che la utm_campaign dell\'annuncio riporti esattamente '
             + 'questo nome: se non combacia, le richieste esistono ma non vengono collegate.',
      });
      continue;
    }
    if (cplMedio && richieste > 0) {
      const cpl = spesa / richieste;
      if (cpl > cplMedio * 1.5 && spesa >= 20) {
        note.push({
          gravita: 'media',
          titolo: `"${c.campagna}" costa più della media`,
          testo: `${cpl.toFixed(2)} € per richiesta contro una media di ${cplMedio.toFixed(2)} €. `
               + 'Vale la pena confrontarne creatività e pubblico con quelle che rendono di più.',
        });
      }
      if (cpl < cplMedio * 0.7 && richieste >= 3) {
        note.push({
          gravita: 'buona',
          titolo: `"${c.campagna}" è la più efficiente`,
          testo: `${cpl.toFixed(2)} € per richiesta contro una media di ${cplMedio.toFixed(2)} €. `
               + 'È la candidata naturale se vuoi alzare il budget.',
        });
      }
    }
  }

  for (const a of creativita) {
    if (Number(a.frequency) >= 3 && Number(a.spend) >= 20) {
      note.push({
        gravita: 'media',
        titolo: `"${a.name || a.object_id}" è stata vista troppe volte`,
        testo: `Frequenza ${Number(a.frequency).toFixed(1)}: le stesse persone la rivedono. `
             + 'Di solito è il momento di cambiare creatività o allargare il pubblico.',
      });
    }
  }

  const ordine = { alta: 0, media: 1, buona: 2 };
  return note.sort((x, y) => ordine[x.gravita] - ordine[y.gravita]).slice(0, 8);
}

/* --------------------------------------------------------------- Viste --- */

async function overview(giorni, res) {
  const [giornaliero, funnel] = await Promise.all([
    rpc('report_giornaliero', { giorni }),
    rpc('report_funnel', { giorni }),
  ]);

  return sendJson(res, 200, {
    giorni,
    giornaliero,
    funnel: Array.isArray(funnel) ? funnel[0] : funnel,
  });
}

async function vistaMeta(giorni, res) {
  const sync = await sincronizzaSeVecchi();

  const campagne = await rpc('report_campagne', { giorni });

  // Le creatività aggregate sul periodo, per capire quale annuncio rende.
  const dal = new Date(Date.now() - (giorni - 1) * 86400000).toISOString().slice(0, 10);
  const righeAnnunci = await db(
    `ad_insights?level=eq.ad&day=gte.${dal}` +
    '&select=object_id,object_name,campaign_name,spend,impressions,clicks,ctr,cpc,frequency',
  );

  const perAnnuncio = new Map();
  for (const r of righeAnnunci) {
    const k = r.object_id;
    const acc = perAnnuncio.get(k) || {
      object_id: k, name: r.object_name, campagna: r.campaign_name,
      spend: 0, impressions: 0, clicks: 0, frequency: 0, giorni: 0,
    };
    acc.spend += Number(r.spend) || 0;
    acc.impressions += Number(r.impressions) || 0;
    acc.clicks += Number(r.clicks) || 0;
    acc.frequency = Math.max(acc.frequency, Number(r.frequency) || 0);
    acc.giorni += 1;
    perAnnuncio.set(k, acc);
  }

  const creativita = [...perAnnuncio.values()]
    .map((a) => ({
      ...a,
      ctr: a.impressions > 0 ? (a.clicks * 100) / a.impressions : null,
      cpc: a.clicks > 0 ? a.spend / a.clicks : null,
    }))
    .sort((x, y) => y.spend - x.spend)
    .slice(0, 25);

  // Le anteprime sono un di più: se Meta non risponde, la pagina resta utile.
  let anteprime = {};
  let account = null;
  if (metaConfigured()) {
    try { [anteprime, account] = await Promise.all([fetchCreatives(), fetchAccount()]); }
    catch { /* la tabella si vede lo stesso */ }
  }
  for (const a of creativita) {
    a.thumb = anteprime[a.object_id]?.thumb || null;
    a.stato = anteprime[a.object_id]?.status || null;
  }

  return sendJson(res, 200, {
    giorni,
    collegato: metaConfigured(),
    account: account ? { nome: account.name, valuta: account.currency } : null,
    apiVersion: metaInfo.apiVersion,
    sync,
    campagne,
    creativita,
    suggerimenti: suggerimenti(campagne, creativita),
  });
}

async function vistaForm(giorni, res) {
  const passi = await rpc('report_form', { giorni });
  return sendJson(res, 200, { giorni, passi });
}

/* -------------------------------------------------------------- Router --- */

export default async function handler(req, res) {
  if (!requireMethod(req, res, ['GET', 'POST'])) return;

  try {
    await requireAdmin(req);

    if (req.method === 'POST') {
      const { action } = await readJsonBody(req);
      if (action !== 'sync') throw new HttpError(400, 'Azione non riconosciuta');
      if (!metaConfigured()) {
        throw new HttpError(400, 'Meta Ads non è ancora collegato: mancano token o id account.');
      }
      try {
        const esito = await sincronizza();
        return sendJson(res, 200, { ok: true, ...esito });
      } catch (error) {
        if (error instanceof MetaError) throw new HttpError(502, error.message);
        throw error;
      }
    }

    const url = new URL(req.url, `https://${req.headers.host}`);
    const giorni = giorniValidi(url.searchParams.get('giorni'));
    const view = url.searchParams.get('view') || 'overview';

    if (view === 'meta') return await vistaMeta(giorni, res);
    if (view === 'form') return await vistaForm(giorni, res);
    return await overview(giorni, res);
  } catch (error) {
    return sendError(res, error);
  }
}
