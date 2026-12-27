/**
 * Banner dei cookie, Microsoft Clarity e pixel di Meta.
 *
 * Entrambi gli strumenti depositano cookie propri e seguono la navigazione:
 * per legge non possono partire prima che la persona dica di sì. Questo file
 * mostra la richiesta, ricorda la risposta e li carica solo dopo un consenso
 * esplicito.
 *
 * Il consenso vale anche per l'invio dell'evento dal nostro server a Meta
 * (la Conversions API): è lo stesso tracciamento, solo per un'altra strada,
 * e il fatto che passi dal server non lo rende esente. Chi compila il modulo
 * manda al server la scelta fatta qui, e il server si regola di conseguenza.
 *
 * Le due scelte hanno lo stesso peso visivo: un "rifiuta" nascosto o grigio
 * renderebbe il consenso non valido, oltre che scorretto verso chi legge.
 *
 * Fuori da questo meccanismo resta la misurazione del percorso nel modulo
 * (/api/track): non usa cookie, non raccoglie dati personali e produce solo
 * conteggi, perciò non richiede consenso preventivo.
 */
(function () {
  'use strict';

  var PROGETTO_CLARITY = 'zzsspsqsdw';
  var PIXEL_META = '1051367040393441';
  var CHIAVE = 'vlta_consenso_cookie';

  function leggiScelta() {
    try { return localStorage.getItem(CHIAVE); } catch (e) { return null; }
  }

  function salvaScelta(valore) {
    try { localStorage.setItem(CHIAVE, valore); } catch (e) { /* pazienza */ }
  }

  function avviaClarity() {
    if (window.clarity) return;
    (function (c, l, a, r, i, t, y) {
      c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
      t = l.createElement(r); t.async = 1; t.src = 'https://www.clarity.ms/tag/' + i;
      y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y);
    })(window, document, 'clarity', 'script', PROGETTO_CLARITY);
  }

  function avviaPixelMeta() {
    if (window.fbq) return;
    /* eslint-disable */
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v;
      s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
    /* eslint-enable */
    window.fbq('init', PIXEL_META);
    window.fbq('track', 'PageView');
  }

  function avviaTutto() {
    avviaClarity();
    avviaPixelMeta();
  }

  /**
   * Dice al resto della pagina se può tracciare a fini pubblicitari.
   * La usa il modulo per decidere se mandare l'evento a Meta.
   */
  window.vltaConsensoMarketing = function () {
    return leggiScelta() === 'si';
  };

  function stile() {
    if (document.getElementById('consensoStile')) return;
    var s = document.createElement('style');
    s.id = 'consensoStile';
    s.textContent = [
      '.consenso{position:fixed;left:16px;right:16px;bottom:16px;z-index:9999;',
      'background:#fff;border:1px solid #DCE2EA;border-radius:14px;',
      'box-shadow:0 10px 30px rgba(15,45,82,.16);padding:18px 20px;',
      'font-family:inherit;color:#1C2733;max-width:760px;margin:0 auto;',
      'display:flex;flex-wrap:wrap;gap:14px;align-items:center;',
      'animation:consensoSu .28s ease-out}',
      '@keyframes consensoSu{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}',
      '.consenso p{margin:0;flex:1 1 320px;font-size:14.5px;line-height:1.55}',
      '.consenso a{color:#0F2D52;text-decoration:underline}',
      '.consenso .azioni{display:flex;gap:10px;flex:0 0 auto}',
      '.consenso button{font:inherit;font-size:14.5px;font-weight:600;cursor:pointer;',
      'padding:10px 20px;border-radius:9px;border:1px solid #0F2D52;white-space:nowrap}',
      '.consenso .si{background:#0F2D52;color:#fff}',
      '.consenso .no{background:#fff;color:#0F2D52}',
      '.consenso button:hover{opacity:.88}',
      '@media (max-width:560px){.consenso{padding:16px}',
      '.consenso .azioni{width:100%}.consenso button{flex:1}}',
      '@media (prefers-reduced-motion:reduce){.consenso{animation:none}}',
    ].join('');
    document.head.appendChild(s);
  }

  function mostraBanner() {
    stile();

    var box = document.createElement('div');
    box.className = 'consenso';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Richiesta di consenso per i cookie di analisi');

    var testo = document.createElement('p');
    testo.appendChild(document.createTextNode(
      'Con il tuo consenso usiamo strumenti di Microsoft e Meta per capire '
      + 'come viene usato il sito e per misurare i risultati delle nostre '
      + 'inserzioni. Puoi rifiutare senza perdere nulla: il sito funziona '
      + 'esattamente allo stesso modo. '));
    var link = document.createElement('a');
    link.href = '/cookie.html';
    link.textContent = 'Leggi la cookie policy';
    testo.appendChild(link);
    testo.appendChild(document.createTextNode('.'));

    var azioni = document.createElement('div');
    azioni.className = 'azioni';

    var no = document.createElement('button');
    no.type = 'button';
    no.className = 'no';
    no.textContent = 'Rifiuta';

    var si = document.createElement('button');
    si.type = 'button';
    si.className = 'si';
    si.textContent = 'Accetta';

    function chiudi() {
      box.remove();
    }

    no.addEventListener('click', function () { salvaScelta('no'); chiudi(); });
    si.addEventListener('click', function () {
      salvaScelta('si');
      chiudi();
      avviaTutto();
    });

    azioni.append(no, si);
    box.append(testo, azioni);
    document.body.appendChild(box);
  }

  function avvia() {
    var scelta = leggiScelta();
    if (scelta === 'si') return avviaTutto();
    if (scelta === 'no') return;          // la scelta si rispetta, non si richiede
    mostraBanner();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', avvia);
  } else {
    avvia();
  }
})();
