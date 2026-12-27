/**
 * GET /api/admin/dealers — rivenditori attivi, per la tendina di assegnazione.
 */

import { db } from '../_lib/supabase.js';
import { requireAdmin } from '../_lib/auth.js';
import { sendJson, sendError, requireMethod } from '../_lib/http.js';

export default async function handler(req, res) {
  if (!requireMethod(req, res, 'GET')) return;

  try {
    await requireAdmin(req);

    const dealers = await db(
      'dealers?is_active=eq.true&select=id,name,contact_name,city,province,email' +
      '&order=name.asc',
    );

    return sendJson(res, 200, { dealers });
  } catch (error) {
    return sendError(res, error);
  }
}
