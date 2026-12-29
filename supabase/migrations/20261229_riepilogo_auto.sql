-- Un riepilogo dell'auto in una riga sola, da copiare e incollare in un
-- motore di ricerca o su un portale di annunci per vedere quanto vale.
--
-- È una colonna calcolata da Postgres, non un campo che l'applicazione
-- scrive: si aggiorna da sé a ogni modifica della richiesta, vale anche per
-- quelle già in archivio e nessuno può dimenticarsi di tenerla allineata.
--
-- L'ordine è quello con cui si cerca un'auto: marca, modello, versione,
-- anno, poi i dati tecnici, poi i chilometri. I pezzi che mancano non
-- lasciano spazi vuoti, e l'unità della potenza compare solo dove è stata
-- davvero scelta: le richieste vecchie hanno la potenza scritta a mano e
-- aggiungerci "CV" produrrebbe cose come "222 cv CV".
alter table leads drop column if exists vehicle_summary;

alter table leads add column vehicle_summary text
generated always as (
  nullif(btrim(regexp_replace(
    coalesce(vehicle_make, '') || ' ' ||
    coalesce(vehicle_model, '') || ' ' ||
    coalesce(vehicle_version, '') || ' ' ||
    coalesce(vehicle_year::text, '') || ' ' ||
    coalesce((form_answers->>'cilindrata') || ' cc', '') || ' ' ||
    coalesce((form_answers->>'potenza') ||
             coalesce(' ' || (form_answers->>'potenzaUnita'), ''), '') || ' ' ||
    coalesce(vehicle_fuel, '') || ' ' ||
    coalesce(vehicle_transmission, '') || ' ' ||
    coalesce(form_answers->>'carrozzeria', '') || ' ' ||
    coalesce(vehicle_km::text || ' km', ''),
  '\s+', ' ', 'g')), '')
) stored;

comment on column leads.vehicle_summary is
  'Riepilogo dell''auto in una riga, calcolato dal database: da copiare per cercarne il valore online.';
