/**
 * Cliente minimo per la Marketing API di Meta.
 *
 * Niente SDK: una fetch verso graph.facebook.com, come per Supabase e Resend.
 *
 * Sulla versione dell'API: Meta la cambia ogni pochi mesi e ritira le vecchie
 * con circa novanta giorni di preavviso. È quindi in una variabile d'ambiente,
 * così si aggiorna senza toccare il codice né rifare un deploy del codice.
 */

const API_VERSION = process.env.META_API_VERSION || 'v26.0';
const BASE = `https://graph.facebook.com/${API_VERSION}`;

const TOKEN = process.env.META_ACCESS_TOKEN;
const ACCOUNT = process.env.META_AD_ACCOUNT_ID;

export class MetaError extends Error {
  constructor(message, { status, code, type, subcode } = {}) {
    super(message);
    this.name = 'MetaError';
    this.status = status;
    this.code = code;
    this.type = type;
    this.subcode = subcode;
  }
}

export function metaConfigured() {
  return Boolean(TOKEN && ACCOUNT);
}

/** L'id dell'account come lo vuole l'API, con il prefisso act_. */
function actId() {
  const raw = String(ACCOUNT || '').trim();
  return raw.startsWith('act_') ? raw : `act_${raw}`;
}

/**
 * Una chiamata all'API. Il token viaggia in un header, non nella query
 * string: così non finisce nei log del proxy né nei referrer.
 */
async function call(path, params = {}) {
  if (!metaConfigured()) {
    throw new MetaError('Meta Ads non è collegato: mancano token o id account.');
  }

  const url = new URL(`${BASE}/${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  }

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok || data.error) {
    const e = data.error || {};
    // Il messaggio di Meta è già in italiano o inglese comprensibile; i casi
    // che il gestore incontrerà davvero li traduciamo noi.
    let messaggio = e.message || `Errore ${res.status} da Meta`;
    if (e.code === 190) messaggio = 'Il token di Meta non è più valido: va rigenerato.';
    if (e.code === 100 && e.error_subcode === 33) {
      messaggio = "L'account pubblicitario non è raggiungibile con questo token.";
    }
    if (e.code === 4 || e.code === 17 || e.code === 613) {
      messaggio = 'Meta ha temporaneamente limitato le richieste: riprova fra qualche minuto.';
    }
    throw new MetaError(messaggio, {
      status: res.status, code: e.code, type: e.type, subcode: e.error_subcode,
    });
  }

  return data;
}

/** Segue la paginazione finché ci sono pagine, con un tetto di sicurezza. */
async function callAll(path, params, maxPagine = 10) {
  const out = [];
  let data = await call(path, params);
  out.push(...(data.data || []));

  let pagine = 1;
  while (data.paging?.next && pagine < maxPagine) {
    const res = await fetch(data.paging.next, { headers: { Authorization: `Bearer ${TOKEN}` } });
    data = await res.json().catch(() => ({}));
    if (data.error) break;
    out.push(...(data.data || []));
    pagine += 1;
  }
  return out;
}

/** I campi che chiediamo per ogni riga di insight. */
const FIELDS = [
  'date_start', 'date_stop',
  'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
  'spend', 'impressions', 'clicks', 'reach', 'frequency', 'ctr', 'cpc', 'cpm',
  'actions', 'cost_per_action_type',
].join(',');

/**
 * Insight giorno per giorno. `level` decide la granularità: 'account' per il
 * totale speso, 'campaign' per le campagne, 'ad' per le singole creatività.
 */
export async function fetchInsights({ level = 'campaign', since, until } = {}) {
  return callAll(`${actId()}/insights`, {
    level,
    fields: FIELDS,
    time_increment: 1,
    time_range: { since, until },
    limit: 500,
  });
}

/** Anteprime delle creatività, per riconoscere a colpo d'occhio quale annuncio è. */
export async function fetchCreatives() {
  const ads = await callAll(`${actId()}/ads`, {
    fields: 'id,name,status,creative{thumbnail_url,object_story_spec}',
    limit: 200,
  });
  const mappa = {};
  for (const ad of ads) {
    mappa[ad.id] = {
      name: ad.name,
      status: ad.status,
      thumb: ad.creative?.thumbnail_url || null,
    };
  }
  return mappa;
}

/** Dati anagrafici dell'account: nome, valuta, stato. */
export async function fetchAccount() {
  return call(actId(), {
    fields: 'name,currency,account_status,amount_spent,balance,timezone_name',
  });
}

/**
 * Le conversioni dichiarate da Meta arrivano come lista di coppie: le
 * trasformiamo in oggetto, tenendo solo le azioni che ci interessano.
 */
export function mappaAzioni(actions) {
  const out = {};
  for (const a of actions || []) {
    if (a?.action_type) out[a.action_type] = Number(a.value) || 0;
  }
  return out;
}

export const metaInfo = { apiVersion: API_VERSION, accountId: ACCOUNT || null };
