/**
 * GET /api/partner/leads — le richieste affidate al rivenditore che chiama.
 *
 * Il filtro `assigned_dealer_id` è costruito **solo** dall'identificativo che
 * requireDealer ricava dal token: non esiste nessun parametro con cui il
 * chiamante possa indicare un altro rivenditore. È questo, insieme al fatto
 * che il database non concede privilegi al ruolo authenticated, a garantire
 * che un rivenditore non veda le lead di un altro.
 */

import { db } from '../_lib/supabase.js';
import { requireDealer } from '../_lib/auth.js';
import { sendJson, sendError, requireMethod } from '../_lib/http.js';

/** Colonne visibili al rivenditore: gli servono per chiamare e per capire l'auto. */
const COLONNE = [
  'id', 'first_name', 'last_name', 'phone', 'email',
  'city', 'province', 'postal_code',
  'vehicle_make', 'vehicle_model', 'vehicle_version', 'vehicle_year',
  'vehicle_km', 'vehicle_plate', 'vehicle_condition', 'vehicle_fuel',
  'vehicle_transmission', 'form_answers',
  'valuation_amount', 'assigned_at',
  'dealer_outcome', 'dealer_outcome_at', 'dealer_notes',
  'appointment_at', 'purchase_price',
].join(',');

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'GET')) return;

  try {
    const { dealer } = await requireDealer(req);

    const leads = await db(
      `leads?assigned_dealer_id=eq.${dealer.id}` +
      `&select=${COLONNE}&order=assigned_at.desc&limit=200`,
    );

    return sendJson(res, 200, {
      dealer: { name: dealer.name, contactName: dealer.contact_name },
      leads,
    });
  } catch (error) {
    return sendError(res, error);
  }
}
