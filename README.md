# Formichina

Web app (PWA) per sapere ogni giorno **quanto puoi spendere**, senza collegare banca o carte.
I dati restano nel browser del telefono. Nessun account, nessun server obbligatorio.

## Cosa fa

- **Budget di oggi**: entrate del ciclo − spese fisse − accantonamenti − risparmio − spese già fatte, diviso i giorni che mancano allo stipendio. Se oggi spendi meno, domani hai di più; se sfori, la differenza si spalma sui giorni seguenti.
- **Ciclo dello stipendio** (es. dal 27 al 26), non il mese solare.
- **Spese ed entrate fisse** che si registrano da sole (mensili, bimestrali, trimestrali, semestrali, annuali). Il giorno dello stipendio l'app chiede quanto è arrivato davvero (si può rimandare: lo richiede i giorni dopo finché non lo inserisci).
- **Buste**: limite per categoria con indicatore di dove dovresti essere oggi.
- **Accantonamenti** per le spese annuali (assicurazione, bollo, regali): la quota per ciclo è calcolata in automatico e le spese pagate da lì non toccano il budget giornaliero.
- **Obiettivi di risparmio** con quota fissa e suggerimento per arrivare in tempo.
- **Statistiche**: giorno per giorno, categorie, ultimi 6 cicli, giorno della settimana, chi ha speso.
- **Import dell'estratto conto** dall'home banking in CSV, Excel (.xlsx, .xls) o PDF, letto solo sul telefono: tutti i movimenti in un colpo, con regole di categorizzazione, senza doppioni se reimporti e con avviso per le spese già inserite a mano.
- **Coppia**: più persone, e sincronizzazione facoltativa **cifrata sul telefono** tramite Firebase.
- Backup JSON, export CSV per Excel, blocco con PIN, tema chiaro/scuro, funziona offline, promemoria serale nel calendario.

## Pubblicare su GitHub Pages (come il ricettario)

1. Su GitHub crea un nuovo repository, ad esempio `Formichina` (pubblico).
2. **Add file → Upload files**: seleziona *tutti i file* di questa cartella (sono tutti sullo stesso livello, senza sottocartelle) e trascinali. Poi **Commit changes**.
3. **Settings → Pages → Branch: `main` / root → Save**.
4. Dopo un minuto l'app è su `https://<tuo-utente>.github.io/Formichina/`.

Il repository contiene solo il codice: i tuoi dati non finiscono mai su GitHub.

### Installarla sul telefono
- **iPhone**: apri il link in Safari → Condividi → *Aggiungi alla schermata Home*.
- **Android**: apri in Chrome → menu ⋮ → *Installa app*.

Installarla è importante: su iPhone, Safari può cancellare i dati dei siti non aperti per settimane, ma non quelli delle app aggiunte alla Home. In *Altro → Dati* tocca anche "Proteggi i dati dalla pulizia del browser".

### Aggiornare l'app
Carica i file modificati e aumenta il numero in `sw.js` (es. da `formichina-v1.0.1` a `formichina-v1.0.2`). Al riavvio successivo l'app si aggiorna.

## Account e sincronizzazione (facoltativi)

Il modo semplice: *Altro → Account e sincronizzazione → Accedi* con la stessa email e password del Ricettario (stesso progetto Firebase), più una frase segreta della famiglia, uguale su tutti i telefoni. Su un telefono nuovo si può entrare subito dalla prima schermata con **Ho già un account: accedi**. La cifratura è la stessa descritta sotto.

### Configurazione avanzata (progetto Firebase tuo)

1. Su [console.firebase.google.com](https://console.firebase.google.com) usa il progetto del ricettario o creane uno nuovo.
2. **Authentication → Metodo di accesso → Anonimo → Attiva**.
3. **Firestore Database → Regole**: aggiungi il blocco `match /budgets/{docId}` del file `firestore.rules` (senza cancellare le regole del ricettario) e pubblica.
4. **Impostazioni progetto → Le tue app → Web**: copia l'oggetto `firebaseConfig`.
5. Nell'app: *Altro → Sincronizzazione di coppia → Configura*, incolla la configurazione e scegli una frase segreta (almeno 12 caratteri). Ripeti sull'altro telefono con **la stessa frase**.

Come funziona: la frase genera sul telefono una chiave AES-256 (PBKDF2, 310.000 iterazioni) e il nome del documento. I dati vengono compressi e cifrati prima dell'invio; Firebase conserva solo un blocco illeggibile. Se perdete la frase, i dati sul cloud non si recuperano (restano quelli sui telefoni). Le modifiche si uniscono voce per voce: vince quella più recente.

## Scorciatoie
Aprire `.../Formichina/?action=add&amount=4,50&cat=Bar e ristoranti&note=Caffè` apre il modulo già compilato: utile con Comandi Rapidi di iPhone o un widget Android.

## Struttura
| File | Contenuto |
| --- | --- |
| `calc.js` | ciclo, voci fisse, quote di accantonamento, budget giornaliero, statistiche |
| `store.js` | dati, salvataggio in IndexedDB, unione per la sync, dati di esempio |
| `app.js` | interfaccia |
| `csv.js` | lettura estratti conto CSV |
| `xls.js` | lettura estratti conto Excel (.xlsx, .xls), senza librerie esterne |
| `pdfread.js` | lettura estratti conto PDF (usa PDF.js di Mozilla: `pdf.min.mjs` e `pdf.worker.min.mjs`, licenza Apache 2.0, caricati solo quando scegli un PDF) |
| `sync.js` | cifratura e Firebase |
| `charts.js` | grafici SVG |

Importi salvati in centesimi interi; nessuna libreria esterna (Firebase si carica solo se attivi la sync).
