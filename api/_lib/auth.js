/**
 * Protezione di /admin e di /partner.
 *
 * Il client fa login con Supabase Auth (email + password) usando la chiave
 * pubblica e ottiene un JWT. Ogni chiamata protetta porta quel token, che qui
 * viene verificato contro Supabase; solo dopo la verifica la route può usare
 * la service role key.
 *
 * Ci sono due livelli distinti:
 * - gestore: l'email deve essere in ADMIN_EMAILS, e vede tutto;
 * - rivenditore: l'account deve essere collegato a una riga di `dealers`,
 *   e vede soltanto le lead che gli sono state assegnate.
 *
 * Un rivenditore non diventa gestore e viceversa: sono due controlli separati.
 * Il database resta comunque chiuso — né anon né authenticated hanno privilegi
 * sulle tabelle — quindi un token di rivenditore non apre nulla da solo.
 */

import { db, SUPABASE_URL, ANON_KEY, HttpError } from './supabase.js';

function allowedEmails() {
  return (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** Quanto basta a riconoscere un indirizzo senza scriverlo per intero. */
function maschera(email) {
  const [nome, dominio] = String(email).split('@');
  if (!dominio) return '???';
  const inizio = nome.slice(0, 3);
  return `${inizio}${'*'.repeat(Math.max(nome.length - 3, 0))}@${dominio}`;
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Verifica il token della richiesta e restituisce l'utente autenticato,
 * senza decidere che cosa possa fare.
 */
async function requireUser(req) {
  if (!SUPABASE_URL || !ANON_KEY) {
    throw new HttpError(500, "Variabili d'ambiente mancanti: SUPABASE_URL / SUPABASE_ANON_KEY");
  }

  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'Autenticazione richiesta');

  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new HttpError(401, 'Sessione non valida o scaduta');

  const user = await res.json();
  return { id: user.id, email: user.email };
}

/**
 * Richiede un rivenditore: l'account deve essere collegato a una riga attiva
 * di `dealers`. Restituisce il rivenditore, che è l'unico ambito entro cui le
 * route /api/partner/* possono leggere o scrivere.
 *
 * Il filtro per `assigned_dealer_id` parte sempre da questo identificativo,
 * mai da un valore che arriva dalla richiesta: è ciò che impedisce a un
 * rivenditore di vedere le lead di un altro.
 */
export async function requireDealer(req) {
  const user = await requireUser(req);

  const [dealer] = await db(
    `dealers?user_id=eq.${user.id}&select=id,name,contact_name,email,city,province,is_active&limit=1`,
  );

  if (!dealer) {
    throw new HttpError(403, 'Questo account non è collegato a nessun rivenditore');
  }
  if (dealer.is_active === false) {
    throw new HttpError(403, 'Account rivenditore non attivo');
  }

  return { user, dealer };
}

/**
 * Verifica il token della richiesta e restituisce l'utente admin.
 * Solleva HttpError 401/403 se la richiesta non è autorizzata.
 */
export async function requireAdmin(req) {
  if (!SUPABASE_URL || !ANON_KEY) {
    throw new HttpError(500, "Variabili d'ambiente mancanti: SUPABASE_URL / SUPABASE_ANON_KEY");
  }

  const allowlist = allowedEmails();
  if (!allowlist.length) {
    throw new HttpError(500, 'ADMIN_EMAILS non configurata: accesso admin disabilitato');
  }

  const user = await requireUser(req);
  const email = (user.email || '').toLowerCase();
  if (!allowlist.includes(email)) {
    // Un accesso rifiutato va lasciato a registro: serve a capire se è un
    // tentativo altrui o un indirizzo nostro che manca dalla lista, che da
    // fuori sono indistinguibili. Gli indirizzi sono mascherati perché un
    // log non è il posto dove tenere dati di contatto in chiaro.
    console.warn(
      `[auth] accesso negato a ${maschera(email)}; ` +
      `in ADMIN_EMAILS ci sono ${allowlist.length} indirizzi: ` +
      `${allowlist.map(maschera).join(', ') || '(nessuno)'}`,
    );
    throw new HttpError(403, 'Questo account non è autorizzato ad accedere alla dashboard');
  }

  return user;
}
