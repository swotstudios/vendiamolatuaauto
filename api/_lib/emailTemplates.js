/**
 * Template delle email inviate ai clienti.
 *
 * Le email vanno scritte con stili inline e struttura a tabella: i client di
 * posta ignorano larga parte del CSS moderno. La palette segue quella della
 * landing (navy #0F2D52, oro #C9A227).
 *
 * L'email di valutazione **non contiene la cifra**: è una notifica che porta
 * alla pagina /offerta, dove il valore arriva insieme alla spiegazione di come
 * è stato calcolato e al pulsante di consenso. Un numero letto da solo, senza
 * contesto, chiude la conversazione prima che cominci.
 *
 * Per non somigliare a un'esca, il messaggio resta comunque riconoscibile:
 * nome della persona, la sua auto e quando ha fatto la richiesta.
 */

const NAVY = '#0F2D52';
const GOLD = '#C9A227';
const TEXT = '#1C2733';
const MUTED = '#5B6875';
const BORDER = '#DCE2EA';
const CARD_BG = '#F4F6F9';

const dataLunga = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric', month: 'long', year: 'numeric',
});

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function vehicleLabel(lead) {
  return [lead.vehicle_make, lead.vehicle_model, lead.vehicle_year]
    .filter(Boolean).join(' ') || 'la tua auto';
}

/** "3 dicembre 2026", se la data di arrivo della richiesta è nota. */
function quandoRichiesta(lead) {
  const quando = lead.created_at;
  if (!quando) return null;
  const d = new Date(quando);
  return Number.isNaN(d.getTime()) ? null : dataLunga.format(d);
}

/**
 * Email che annuncia la valutazione pronta e porta alla pagina dell'offerta.
 *
 * @param {object} lead     riga di `leads`
 * @param {string} offerUrl indirizzo assoluto della pagina /offerta col token
 */
export function valuationEmail(lead, offerUrl) {
  const firstName = lead.first_name ? escapeHtml(lead.first_name) : 'Ciao';
  const vehicle = vehicleLabel(lead);
  const vehicleSafe = escapeHtml(vehicle);
  const richiestaIl = quandoRichiesta(lead);

  const subject = `${vehicle}: la tua valutazione è pronta`;

  const riga = (label, value) => `
              <tr>
                <td style="padding:4px 0;color:${MUTED};font-size:14px;">${escapeHtml(label)}</td>
                <td style="padding:4px 0;color:${TEXT};font-size:14px;text-align:right;">${escapeHtml(value)}</td>
              </tr>`;

  const dettagli = [
    ['Veicolo', vehicle],
    ['Chilometraggio', lead.vehicle_km === null || lead.vehicle_km === undefined
      ? null
      : `${new Intl.NumberFormat('it-IT').format(lead.vehicle_km)} km`],
    ['Targa', lead.vehicle_plate],
    ['Richiesta del', richiestaIl],
  ].filter(([, value]) => value);

  const html = `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#EEF1F6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF1F6;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:12px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">

          <tr>
            <td style="background:${NAVY};padding:22px 28px;">
              <span style="color:#FFFFFF;font-size:17px;font-weight:600;letter-spacing:-0.01em;">
                vendiamolatua<span style="color:${GOLD};">auto</span>.com
              </span>
            </td>
          </tr>

          <tr>
            <td style="padding:28px 28px 0;">
              <p style="margin:0 0 14px;color:${TEXT};font-size:16px;">${firstName},</p>
              <p style="margin:0 0 20px;color:${TEXT};font-size:15px;line-height:1.6;">
                abbiamo finito di analizzare i dati di <strong>${vehicleSafe}</strong>
                e la valutazione è pronta.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding:0 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                     style="background:${CARD_BG};border:1px solid ${BORDER};border-radius:10px;">
                <tr>
                  <td style="padding:16px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                      ${dettagli.map(([label, value]) => riga(label, value)).join('')}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td align="center" style="padding:24px 28px 8px;">
              <a href="${escapeHtml(offerUrl)}"
                 style="display:inline-block;background:${GOLD};color:${NAVY};
                        text-decoration:none;font-size:16px;font-weight:600;
                        padding:15px 34px;border-radius:50px;">
                Vedi la tua valutazione
              </a>
            </td>
          </tr>

          <tr>
            <td style="padding:8px 28px 0;">
              <p style="margin:0 0 14px;color:${MUTED};font-size:14px;line-height:1.6;text-align:center;">
                Nella pagina trovi la cifra, come ci siamo arrivati e cosa succede
                se decidi di procedere.
              </p>
              <p style="margin:0 0 14px;color:${TEXT};font-size:15px;line-height:1.6;">
                Non sei vincolato a nulla: sei tu a scegliere se andare avanti,
                dopo aver visto la valutazione.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding:14px 28px 28px;">
              <p style="margin:0;color:${MUTED};font-size:14px;line-height:1.6;">
                A presto,<br>Il team di Vendiamolatuaauto.com
              </p>
            </td>
          </tr>

          <tr>
            <td style="background:${CARD_BG};padding:16px 28px;border-top:1px solid ${BORDER};">
              <p style="margin:0 0 6px;color:${MUTED};font-size:12px;line-height:1.5;">
                Ricevi questa email perché hai richiesto una valutazione su
                vendiamolatuaauto.com${richiestaIl ? ` il ${escapeHtml(richiestaIl)}` : ''}.
                Se non sei stato tu, ignora questo messaggio.
              </p>
              <p style="margin:0;color:${MUTED};font-size:12px;line-height:1.5;">
                Se il pulsante non funziona, copia questo indirizzo nel browser:<br>
                <span style="color:${NAVY};word-break:break-all;">${escapeHtml(offerUrl)}</span>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `${lead.first_name || 'Ciao'},`,
    '',
    `abbiamo finito di analizzare i dati di ${vehicle} e la valutazione è pronta.`,
    '',
    ...dettagli.map(([label, value]) => `${label}: ${value}`),
    '',
    'Vedi la tua valutazione:',
    `  ${offerUrl}`,
    '',
    'Nella pagina trovi la cifra, come ci siamo arrivati e cosa succede se',
    'decidi di procedere. Non sei vincolato a nulla: sei tu a scegliere se',
    'andare avanti, dopo aver visto la valutazione.',
    '',
    'A presto,',
    'Il team di Vendiamolatuaauto.com',
    '',
    '—',
    `Ricevi questa email perché hai richiesto una valutazione su vendiamolatuaauto.com${richiestaIl ? ` il ${richiestaIl}` : ''}.`,
  ].join('\n');

  return { subject, html, text };
}
