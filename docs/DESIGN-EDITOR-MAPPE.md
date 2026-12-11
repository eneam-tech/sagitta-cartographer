# Il tavolo del cartografo
## Documento di design dell’editor di mappe fantasy

**Edizione 1.1 · 18 novembre 2026 · Riferimento UI del progetto**

Aprendo un progetto si vede un foglio di mare azzurro dentro un banco di lavoro color blu ardesia. Sulla sinistra si sceglie il pennello. A destra, un campione mostra il diametro del tratto. Al centro, la prima pennellata fa emergere un lembo di terra chiara. È qui che deve concentrarsi lo sguardo del master.

Questa guida governa l’aspetto e il comportamento visibile dell’editor. La [specifica tecnica](SPECIFICA-EDITOR-MAPPE.md) governa dati, strumenti disponibili, salvataggio ed export. Il nome «Il tavolo del cartografo» identifica la direzione artistica e può restare interno al progetto. Colori, caratteri e misure qui definiti costituiscono la prima baseline progettuale. Il tema della carta può evolvere indipendentemente dall’interfaccia.

### Direzione artistica

| Ispirazione richiesta | Qualità da portare nell’editor | Applicazione originale |
|---|---|---|
| Manuale di avventura di D&D | Gerarchia editoriale, piacere di consultare un luogo descritto e illustrato, alternanza fra titoli evocativi e istruzioni precise | Titoli con grazie, lessico operativo in italiano, nomi di luogo ben leggibili. Una città sul foglio si chiama «Porto delle Brume». Il comando che la inserisce si chiama «Insediamento». |
| Illustrazione fantasy di Magic: The Gathering | Una scena concentrata in una silhouette leggibile, luce direzionale e profondità atmosferica | Il campione di una montagna ha una cresta riconoscibile, un versante in ombra e un primo piano netto. La stessa silhouette deve reggere sia nella libreria sia sulla carta. |
| Cartografia da tavolo | Continuità tra il foglio di lavoro e quello consegnato ai giocatori | Un filetto color ottone e piccoli segni di registro agli angoli individuano la pagina sul banco. Tutte le indicazioni degli strumenti appartengono alla vista di lavoro. |

**Firma visiva.** Riservare il dettaglio illustrato alla carta e ai campioni della libreria. L’interfaccia usa superfici opache, testo nitido, una sola famiglia di icone e un solo accento ottone. Un pannello proprietà deve restare leggibile anche accanto a una costa molto frastagliata. Loghi, simboli di mana, cornici di carte, illustrazioni e caratteri proprietari dei giochi citati restano fuori dal vocabolario del prodotto. Ogni nuova risorsa segue le regole di provenienza della specifica tecnica.

### Colore e materiali

Usare i nomi semantici sotto come proprietà CSS condivise. Il renderer riceve gli equivalenti per cursori e maniglie. Un componente usa il token del proprio ruolo. Per una nuova esigenza cromatica verificare prima i ruoli esistenti.

| Token UI | Colore | Impiego |
|---|---|---|
| ui-bench | `#17232D` | Piano di lavoro esterno al foglio e testo sui pulsanti ottone |
| ui-panel | `#22323F` | Barre, pannelli, finestre |
| ui-raised | `#304554` | Campi, superfici in hover, riga attiva |
| ui-text | `#F3EEDF` | Testo principale e icone su superfici scure |
| ui-muted | `#C0C9C9` | Valori secondari, unità e scorciatoie |
| ui-line | `#81939A` | Contorno di input e controlli che richiedono un confine percepibile. Per divisori decorativi usare lo stesso colore al 30%. |
| ui-accent | `#E0BB79` | Fondo dell’azione primaria, tacca dello strumento attivo, segni di registro |
| ui-focus | `#9CDEEF` | Anello del focus da tastiera e bordo esterno delle maniglie |
| ui-error | `#FFB3A6` | Icona e titolo di errore su pannello, accompagnati da messaggio e azione |
| ui-success | `#A8D8BC` | Spunta che accompagna «Salvato» |

**Abbinamenti.** Testo normale in ui-text o ui-muted su bench, panel e raised. Sul pulsante ottone usare ui-bench. L’errore di salvataggio usa un’icona, la frase esplicita e il colore dedicato. Riservare eventuali texture alla terra e al mare della carta. Mantenere uniformi gli sfondi sotto input, tabelle, menu e messaggi.

### Tipografia, metrica e icone

| Ruolo | Famiglia e fallback | Dimensione / interlinea · peso |
|---|---|---|
| Titolo progetto, titolo finestra | Spectral, Georgia, serif | 22/28 px · 600 |
| Titolo di pannello | Spectral, Georgia, serif | 18/24 px · 600 |
| Comando, scheda, titolo di campo | Source Sans 3, system-ui, sans-serif | 15/20 px · 600 |
| Testo operativo e input | Source Sans 3, system-ui, sans-serif | 15/22 px · 400 |
| Stato, unità, scorciatoia | Source Sans 3, system-ui, sans-serif | 13/18 px · 400 |

Usare maiuscole da frase e cifre tabulari nei campi che cambiano durante il trascinamento. Allineare a sinistra i nomi, a destra i valori numerici associati. Prevedere fallback con accenti italiani. Distribuire localmente le famiglie selezionate insieme ai relativi avvisi quando si prepara la build.

**Misure UI.** Griglia di spaziatura di 4 px. Usare 8 px tra icona e testo, 12 px tra campi correlati, 16 px di margine nei pannelli e 24 px tra gruppi. Raggio di 4 px sui controlli e 8 px sui dialoghi. Contorno da 1 px. Pulsanti e input alti almeno 36 px, strumenti principali 44 × 44 px. Allargare l’area cliccabile delle icone senza ingrandire il disegno.

**Iconografia.** Griglia 24 × 24, tratto da 1,75 px con estremità arrotondate. Il pennello Terra mostra un pennello con un piccolo lembo pieno, Acqua un’onda con un’incisione. Disegnare le due silhouette in modo che si distinguano anche in monocromia. Ogni comando a sola icona ha nome accessibile e suggerimento visibile sia al passaggio del puntatore sia al focus.

### Anatomia dell’editor

Schema di riferimento desktop. Le diciture nella tela e nelle parentesi descrivono le zone del disegno.

```text
┌─────────────────────────────────────────────────────────────────────┐
│ Progetto ▾   Arcipelago delle Brume    Annulla  Ripristina  Esporta PDF │
├────────┬──────────────────────────────────────────┬─────────────────┤
│ Mano   │                                          │ Proprietà       │
│ Selez. │        ┌───────────────────────┐         │                 │
│ Terra  │        │                       │         │ Pennello terra  │
│ Acqua  │        │   [foglio di mare]    │         │ Diametro   80 u │
│ Rilievo│        │                       │         │ ─────●──────    │
│ Copert.│        └───────────────────────┘         │ [campione]      │
│ POI    │                                          │                 │
│ Testo  │                                          │                 │
├────────┴──────────────────────────────────────────┴─────────────────┤
│ ✓ Salvato                                     −   100%   +   Adatta │
└─────────────────────────────────────────────────────────────────────┘
```

- **Barra superiore.** Altezza di riferimento 56 px. «Progetto» raggruppa creazione, apertura, importazione e download del progetto modificabile. Titolo editabile, annulla e ripristina rimangono raggiungibili. «Esporta PDF» è il pulsante primario.
- **Strumenti a sinistra.** Colonna da 64 px. Una tacca verticale ottone, la superficie raised e lo stato accessibile premuto identificano lo strumento corrente. La posizione dei comandi rimane stabile cambiando selezione.
- **Centro.** Il foglio mantiene il rapporto della pagina. All’apertura è interamente visibile con aria sui quattro lati. La tela iniziale è mare uniforme. Un breve aiuto «Disegna la prima costa con Terra» può apparire sul banco fino al primo tratto.
- **Pannello destro.** Larghezza di riferimento 280 px. Con Terra o Acqua mostra diametro, valore numerico e campione. Con Elevazione presenta Alza e Abbassa. Con Copertura presenta i materiali. Con POI presenta la libreria di sticker. Con un oggetto selezionato presenta proprietà e ordine. L’elenco «Oggetti» consente di raggiungere elementi coperti. Scorre internamente.
- **Barra inferiore.** Altezza di riferimento 36 px. Stato di salvataggio a sinistra, controlli della camera a destra. Mantenere fermi i controlli quando cambia la lunghezza del messaggio.
- **Spazio ridotto.** Sotto 1100 px il pannello destro si richiude con «Proprietà» e si riapre come pannello sovrapposto. Sotto 760 px gli strumenti diventano una fila orizzontale scorrevole e le proprietà un cassetto richiudibile. Mantenere accessibili zoom, chiusura del cassetto ed export. Il primo dispositivo di riferimento resta il desktop.

### Componenti e stati

| Componente | Anatomia e comportamento |
|---|---|
| Pulsante primario | Fondo ottone, testo scuro, verbo e oggetto. In un dialogo di export l’azione è «Esporta PDF». Durante l’elaborazione mostra «Esportazione…» e impedisce invii duplicati. |
| Pulsante secondario | Superficie panel, testo chiaro, contorno quando serve a identificarne i limiti. Hover su raised. Pressione con contorno interno. Disabilitato con stato semantico e aspetto attenuato. |
| Controllo diametro | Etichetta, slider e input numerico sincronizzati. «u» indica le unità mappa. Il puntatore circolare mantiene lo stesso diametro geografico cambiando zoom. |
| Libreria POI | Griglia di campioni su fondo uniforme, con nome leggibile sotto ogni figura. Il campione attivo ha bordo ottone e spunta. Clic sul campione prepara il simbolo, clic sul foglio lo colloca. |
| Selezione sulla carta | Riquadro e maniglie a due toni, contorno scuro e interno chiaro, visibili su mare e terra. Ingrandire l’area di presa. Il pannello riporta nome, dimensioni e rotazione. |
| Elenco oggetti | Riga con anteprima, nome e stato selezionato. La prima riga rappresenta l’oggetto in primo piano. «Porta avanti» e «Porta indietro» aggiornano lista e tela insieme. |
| Finestra Esporta PDF | Miniatura della pagina completa, formato fisico, orientamento del progetto e azioni «Annulla» ed «Esporta PDF». L’anteprima esclude maniglie e segni di registro. |
| Messaggio persistente | Frase breve, icona e rimedio concreto. Per quota esaurita usare «Spazio locale esaurito. Scarica una copia del progetto.» con azione «Scarica progetto». |
| Dialoghi e pannelli | Focus iniziale sul primo controllo utile, Esc per chiudere e ritorno al comando d’origine. I dialoghi modali trattengono il focus finché restano aperti. |

**Stati da disegnare.** Per ogni controllo interattivo coprire riposo, hover, pressione, focus da tastiera, stato attivo e indisponibilità quando applicabili. Il focus usa un anello di 2 px con distacco di 2 px. Lo strumento attivo e il comando con focus possono essere diversi. Nelle superfici illustrate usare un doppio contorno per mantenere visibile il focus.

### Dipingere il paesaggio e collocare un luogo

**Elevazione.** Usare l’icona di tre curve di livello. Il pannello mostra Alza e Abbassa, diametro, intensità e un campione delle quattro fasce. Nel campione il tratto passa dalla sabbia chiara alla pianura aperta, alle curve morbide delle colline e infine alle creste illuminate. La sagoma del pennello resta visibile sopra tutti i materiali. La risposta della terra si vede già durante il gesto. Sulla riva bassa compare sabbia, mentre alla stessa quota nell’entroterra compare pianura.

**Copertura.** Presentare Foresta, Campi e Naturale con nome e campione di superficie. Ogni campione mostra una piccola porzione di paesaggio. Le chiome lasciano intravedere il versante, i solchi seguono la collina e la battigia resta leggibile. Con Naturale riaffiora il rilievo sottostante. Al passaggio su acqua mostrare l’indicazione contestuale «Dipingi sulla terra» quando il pennello ricade interamente sul mare.

**Punti di interesse (POI).** La libreria presenta sticker isolati su fondo uniforme. Una torre, un porto e una rovina devono essere riconoscibili dalla silhouette. Mostrare l’anteprima singola ancorata al cursore e applicarla con un clic. In selezione compaiono maniglie e proprietà dell’oggetto. Anche dopo una pennellata di foresta lo sticker resta leggibile sopra il paesaggio. Le posizioni dei singoli alberi e dei solchi dipinti appartengono alla resa del materiale.

**Scena di revisione.** Usare un promontorio con spiaggia, dorsale montuosa e torre sul crinale. Attraversare con Foresta piano e pendio, ripassare una zona con Campi e abbassare parte della dorsale. Confrontare tela, riapertura e PDF per continuità della costa, visibilità delle creste, posizione dei dettagli e leggibilità del POI.

### Il primo tema della carta

Questa è una **proposta artistica per la carta campione**. I token map appartengono al tema versionato del progetto. Modificare i colori dell’interfaccia deve preservare integralmente i PDF delle carte esistenti.

| Ruolo | Base | Resa |
|---|---|---|
| map-sea | `#A8C8C6` | Mare verdeazzurro, fondo disteso. Eventuali linee batimetriche seguono localmente la costa. |
| map-land | `#E8D8AF` | Terra color carta di stracci. Grana fine e a bassa intensità. |
| map-ink | `#263C40` | Contorni di costa, nomi e dettagli più profondi. |
| map-forest | `#486953` | Chiome raccolte in masse leggibili, con aperture tra i gruppi. |
| map-stone | `#7B7880` | Versanti in ombra, luce convenzionale da nord-ovest. |
| map-settlement | `#8B493D` | Accento caldo riservato a tetti e insediamenti. |

**Modello per gli illustratori.** Montagna di tre quarti con una cresta dominante, abete con due masse di rami, porto con una torre e un molo. Base visiva allineata al terreno, margine trasparente uniforme e silhouette riconoscibile a 24 px. Rivedere insieme i tre simboli per coerenza di luce, tratto e prospettiva. Conservare la stessa ancora durante la sostituzione delle illustrazioni.

**Etichette nella carta campione.** Usare Spectral per i nomi. Sul foglio A4 provare 16 pt per «Arcipelago delle Brume», 11 pt per «Porto delle Brume» e 10 pt corsivo per «Mare di Vetro». Sono valori fisici del tema, da convertire in unità documento secondo la scala della pagina. Un alone sottile color terra può proteggere una scritta posta su un’illustrazione. Verificare il risultato sulla stampa al 100%. Le scelte dell’autore della carta rimangono modificabili.

### Voce, movimento e accessibilità

**Lingua.** Italiano, verbi diretti e termini coerenti. «Scarica progetto» conserva il lavoro modificabile. «Esporta PDF» produce la pagina da stampare. Usare «Salvataggio…» durante la scrittura e «Salvato» dopo la conferma. Un conflitto offre «Salva come copia». In un pannello vuoto usare un invito specifico, per esempio «Scegli un simbolo e fai clic sulla mappa».

**Movimento.** Hover e apertura pannello possono usare 120–160 ms. Il pennello, le maniglie e il pan seguono il gesto immediatamente. Con movimento ridotto attivo eliminare transizioni di posizione e zoom animato. Un’operazione lunga mantiene un’indicazione testuale di avanzamento.

**Lettura e controllo.** Obiettivi di progetto: contrasto minimo 4,5:1 per testo normale, 3:1 per componenti visivi essenziali sullo sfondo adiacente. Affiancare sempre colore e forma o testo allo stato. Mantenere navigabili da tastiera strumenti, elenco oggetti e proprietà. Verificare a zoom browser 200%, con titoli lunghi e con accenti. Annunciare errori e completamento di operazioni importanti senza annunciare ogni movimento del pennello.

### Come applicare la guida a ogni intervento UI

1. **Prima della modifica**, identificare il compito del master, la sezione pertinente di questa guida e il componente esistente da riusare. Consultare la specifica tecnica per distinguere funzionalità disponibili e incrementi futuri.
2. **Durante l’implementazione**, usare token semantici e componenti condivisi. Per un nuovo pattern documentare qui nome, scopo, anatomia, stati, comportamento da tastiera e adattamento a spazio ridotto. Una variazione artistica della carta va nel suo tema versionato.
3. **Prima della consegna**, provare il percorso modificato con mouse e tastiera. Confrontare a 1440 × 900 e 1024 × 768. Se la modifica riguarda layout compatto, provarla anche a 390 px di larghezza. Registrare le dimensioni effettivamente verificate.
4. **Nella consegna**, citare la sezione applicata, riportare gli stati controllati e allegare le viste interessate quando è disponibile un’app eseguibile. Una modifica intenzionale a palette, tipografia o anatomia condivisa comprende l’aggiornamento di questa guida e del suo registro.

| Scena di riferimento | Cosa deve restare riconoscibile in revisione |
|---|---|
| Primo avvio | Foglio vuoto ben delimitato, Terra attivo, nome dello strumento e diametro leggibili. |
| Modifica di «Porto delle Brume» | Stessa selezione in tela, elenco e proprietà. Focus e testo visibili anche con pannello stretto. |
| Errore di salvataggio | La carta resta visibile. Il messaggio spiega come conservare una copia. |
| Anteprima e PDF | Inquadratura della pagina intera, identità cartografica preservata, assenza di elementi di interazione nel file. |
| Nuovo tema cartografico | Colori e simboli possono cambiare. Posizione dei comandi e significato degli stati UI rimangono coerenti. |

**Registro delle decisioni.** Edizione 1.0, 18 novembre 2026. Introdotti banco blu ardesia, accento ottone, coppia Spectral e Source Sans 3, anatomia desktop e primo tema cartografico. La prima implementazione dovrà validare densità dei pannelli, controllo del pennello e leggibilità del foglio stampato.

**Edizione 1.1, 18 novembre 2026.** Aggiunti Elevazione, Copertura e sticker POI alla prima versione mondo. La scena del promontorio verifica insieme la resa reattiva e l’indipendenza degli oggetti.

**Edizione 2.0, 21 novembre 2026 (Incremento 2).** Estesa la barra strumenti con `Fiumi e Strade (R)`, i 4 strumenti di `Rilievo` (*Alza*, *Abbassa*, *Appiattisci*, *Ammorbidisci*) con preset d’intensità (`20%`, `45%`, `80%`), i 10 campioni illustrati di `Superfici e materiali`, la barra superiore con **`Tela…` (`ResizeCanvasDialog`)**, selettore dei **4 temi cartografici** e guida scorciatoie (`?`), il pannello destro a **3 schede (`Strumento | Livelli | Oggetti`)**, la libreria a 31 POI con ricerca, filtri e pennello scatter, la pila di **Livelli** con opacità, blocco e visibilità, preservando token `--ui-*`, gerarchia Spectral / Source Sans 3 (`13/15/18/22 px`), anello focus `2 px + 2 px` e layout compatto privo di overflow a `1440×900`, `1024×768` e `390×844`.

## Edizione 3.0 — Atlante Regni del Nord, Pennelli Intelligenti e Generatore Procedurale

**Edizione 3.0, 23 novembre 2026 (Incremento 3).** Introdotto il 5° tema cartografico **`Regni del Nord` (`WITCHER_THEME`)** (mare verde-ottanio ad acquerello, terra ambrata antica, ombreggiatura montana a creste, cornici doppie e bordatura d’atlante) accompagnato da etichette avorio `#F5EAD0` su alone seppia scuro (`getDefaultLabelColor`), fiumi con riva ad inchiostro e strade chiare bordate. Il gruppo `Rilievo (E)` distingue ora **Alza picchi** (`raise`, catene frastagliate multi-cresta prive di appiattimento a plateau) e il nuovo strumento dedicato **Altopiano** (`plateau`, quota configurabile 60–245 con scarpate nette e preset *Collina*, *Altopiano*, *Tavolato*). I pennelli **Terra/Acqua** e **Superfici e materiali** adottano la modalità **Intelligente** (`brushMode: 'smart'`, con slider `Frastagliatura costa` / `Organicità bordo` `0–100%`, suggerimenti contestuali dedicati per ciascuno dei 10 materiali, parcelle agricole per *Campi*, isolati ortogonali per *Mattoni*, spiagge/dune per *Sabbia*, boschi/radure per *Foresta* e raffreddamento costiero per *Lava*), lasciando opzionale la modalità *Geometrico*/*Uniforme*. La pipeline interattiva separa la cornice statica (`frameLayer`), accorpa i ridisegni su `requestAnimationFrame` con *dirty rect* per canale e mantiene la telemetria O(1) nella `StatusBar`. La barra superiore e il menu `Progetto` espongono **`Genera…` (`GenerateWorldDialog`)** con 4 modelli continentali deterministici (*Regni del Nord*, *Arcipelago di Skellige*, *Valle Continentale*, *Costa e Isole Frastagliate*), annullabili in un solo passaggio. La libreria sale a **38 simboli POI** (+7 simboli d’atlante `CC0-1.0`) e integra la posa con **`Etichetta alla posa`** e il pulsante rapido **`Aggiungi etichetta`** nell’ispettore.

## Edizione 3.1 — iPad, Apple Pencil e Multi-Touch

**Edizione 3.1, 23 novembre 2026.** Adattata l’interfaccia cartografica ai tablet iPadOS e all’uso con Apple Pencil mantenendo invariata l’ergonomia desktop:
- **Viewport sicuro e adattamento tattile**: `.editor-shell` usa `100dvh`, `env(safe-area-inset-*)`, `overscroll-behavior: none` e `-webkit-touch-callout: none`; su puntatori touch (`pointer: coarse` da `560 px` in su) i controlli principali garantiscono target minimi da `44 px` e maniglie `Transformer` ingrandite a `20 px`; i tooltip CSS al passaggio restano confinati a `@media (hover: hover) and (pointer: fine)`.
- **Controllo `Solo penna` (`Solo Apple Pencil`)**: introdotto toggle `aria-pressed` dedicato nella barra superiore (solo icona tra `560–1099 px`, nascosto sotto `560 px`), voce `menuitemcheckbox` nel menu `Progetto` e sezione `Apple Pencil e tocco` (`15 px`) in `PropertiesPanel` insieme alla preferenza per la sensibilità alla pressione.
- **Gestione multi-touch ed editor testo con tastiera virtuale**: gestiti rifiuto del palmo (`activePenPointerIdRef`), pan a 1 dito in `Solo penna`, pizzico simultaneo pan+zoom a 2 dita con annullamento di eventuali tocchi brevi iniziali, tocco rapido a 2/3 dita per Annulla/Ripristina, campionamento coalescente ad alta frequenza (`getCoalescedEvents`) e riposizionamento dinamico di `InlineLabelEditor` tramite `window.visualViewport` (`>= 16 px` su touch).
- **Documentazione gesti e avvio Wi-Fi**: aggiunta la sezione `Gesti iPad e Apple Pencil` in `ShortcutsDialog` (`?`), manifesto web standalone (`public/manifest.webmanifest`) e pubblicazione automatica su LAN nello script macOS `Avvia-Il-Tavolo-del-Cartografo.command`.

## Edizione 3.2 — Sagitta - Cartografo: PWA offline, Autosalvataggio rapido e Trasferimento P2P

**Edizione 3.2, 24 novembre 2026.** L’applicazione adotta l’identità **Sagitta - Cartografo**, funziona interamente offline su HTTPS tramite Service Worker (`sw.js`), ottimizza la persistenza iPad e introduce lo scambio esplicito tra dispositivi:
- **Autosalvataggio veloce su iPad**: [src/persistence/indexedDb.ts](src/persistence/indexedDb.ts) memorizza `maskU8` grezza senza ricodifica PNG ad ogni tratto (lasciando la codifica PNG ai soli archivi `.zip` esportati e mantenendo retrocompatibilità in lettura per `maskPng`), mentre [src/persistence/autosave.ts](src/persistence/autosave.ts) differenzia il debounce (`400 ms` per oggetti/etichette, `2500 ms` per pennellate di terreno) con `flushPending()` su `visibilitychange`/`pagehide` e richiesta `navigator.storage.persist()`.
- **PWA offline completa e sicura**: icone PNG dedicate (`public/icons/icon-180.png`, `192`, `512`, `maskable-512`), banner non intrusivo per aggiornamenti (`Nuova versione di Sagitta - Cartografo pronta`) e intestazioni di sicurezza CSP, `X-Frame-Options: DENY`, `Referrer-Policy` e decoy honeypot sintetici (`X-API-KEY.json`, `password.txt`, `secrets-config.json`, `worker/honeypot.ts`).
- **Trasferimento P2P al clic (`Invia a <dispositivo>`)**: modale `Collega dispositivo (P2P Wi-Fi)` con nome dispositivo personalizzabile, codice temporaneo a 6 caratteri + QR scansionabile dall’interno dell’app (`uqr`/`jsqr`), canale diretto cifrato `RTCDataChannel` con verifica SHA-256 (handshake tramite Cloudflare Durable Object in `worker/index.ts`) e conferma esplicita lato destinatario prima di aprire o archiviare la mappa ricevuta.


## Edizione 4.0 — Modalità Città e Cartografia Urbana

**Edizione 4.0, 24 novembre 2026.** Estesa l’architettura dell’editor con l’ambiente dedicato **Città** (`kind: 'city'`) accanto a **Continente** (`kind: 'world'`), mantenendo invariati token `--ui-*`, scala tipografica (`13 / 15 / 18 / 22 / 28 px`), icone `24×24` (`strokeWidth: 1.75`) e lessico italiano:
- **Selezione ambiente alla creazione**: l’ambiente (`Continente` predefinito o `Città`) si sceglie esclusivamente nella modale **`Nuova carta`** e resta fisso per documento (nessun selettore di ambiente in `TopBar`); **`Apri locale…`** identifica ogni mappa con un badge compatto (`Continente` / `Città`).
- **Barra strumenti urbana dedicata**: sostituisce gli strumenti continentali quando il documento è `Città`, offrendo **`Quartiere intelligente (Q)`**, **`Edificio (U)`**, **`Strade (R)`**, **`Griglia stradale (G)`**, **`Piazza (K)`** e **`Mura cittadine (M)`**, insieme ad **`Acqua e Suolo (W)`**, **`Superfici (C)`**, **`POI (P)`** e **`Testo (T)`**.
- **Doppia resa architettonica e 4 stili urbani**: supporto simultaneo per tetti cartografici **2.5D** (`roof-25d`, luce globale NO e ombre portate SE coerenti su Konva e PDF 300 PPI) e **planimetria incisa a inchiostro** (`ink-plan`, campitura netta con tratteggio diagonale) selezionabili per carta tramite i 4 temi urbani (*Borgo medievale organico*, *Città imperiale*, *Città portuale e canali*, *Planimetria a inchiostro antico*) e sovrascrivibili per singolo edificio nell’ispettore.
- **Pennelli intelligenti urbani e Generatore città**: il pennello quartiere allinea le facciate alle vie esistenti evitando collisioni SAT ed acqua (con modalità *Cancella edifici*), la posa di strade/mura aggancia gli incroci, le mura generano automaticamente torrioni e porte gemelle agli incroci stradali, le piazze possono sgomberare gli edifici sottostanti e **`Genera…` (`Genera città`)** produce intere piante urbane in un singolo passaggio annullabile (`Ctrl/Cmd+Z`).

## Edizione 4.1 — Mura Architettoniche, 3 Modalità di Tracciamento e Porte Reali

**Edizione 4.1, 24 novembre 2026.** Riprogettato lo strumento **`Mura cittadine (M)`** per superare le linee curve generiche a favore di fortificazioni architettoniche verosimili su canvas, anteprima e PDF (`300 PPI`):
- **3 modalità di tracciamento**: **`Cortine`** (predefinita: posa poligonale clic-clic a tratti dritti con vincolo opzionale a `15°` tramite `Shift`, chiusura ad anello sul nodo iniziale, completamento con `Invio` o doppio clic, annullamento ultimo vertice con `Backspace`, oltre a trascinamento rapido per singola cortina), **`Arco`** (arco circolare a 3 punti `A → B → C` continuo oppure sfaccettato in cortine rettilinee uniformi tramite `Arco sfaccettato a cortine`) e **`Mano libera`** (rettificazione automatica di curve e angoli retti tramite `rectifyFreehandWallPolyline`).
- **4 stili di fortificazione (`WallStyle`)** coerenti sia in **`Tetti 2.5D`** (`roof-25d`) sia in **`Planimetria`** (`ink-plan`): **`Pietra`** (giunti a `miter` rigidi, spalto esterno con ombreggiatura SE, cammino di ronda incassato con giunti di conci e merlatura orientata verso l’esterno), **`Palizzata`** (tronchi circolari ravvicinati su passerella lignea interna e torri quadrate predefinite), **`Bastioni`** (cortina ampia con spalti stellari angolari a punta e tratteggio glacis) e **`Muretto`** (cinta bassa in pietra a secco priva di torri e porte automatiche).
- **Torrioni angolari, suddivisione simmetrica e varchi reali (`wallGates`)**: i torrioni (tondi o quadrati) vengono ancorati ai vertici angolari prima della suddivisione uniforme delle cortine rettilinee; gli incroci con strade, viali o vicoli incidono reali varchi aperti nella cortina con stipiti di pietra e soglia stradale lasciando visibile il selciato sotto le torri gemelle, con orientamento esterno automatico (shoelace/baricentro) e inversione manuale (`Inverti lato esterno`) sia nel pannello strumento sia in `ObjectInspector`.


## Edizione 4.2 — Foreste a Soli Alberi, Campi Voronoi, Sfumatura Acquerello e Rilievo Montano Organico

**Edizione 4.2, 4 dicembre 2026.** Migliorata la resa cartografica del terreno e la scultura dei rilievi per eliminare confini netti, motivi ripetitivi e griglie artificiali:
- **Foreste a soli alberi senza sottobosco verde**: rimossa la tintura verde sul suolo sotto `COVER_FOREST`; gli alberi (latifoglie multilobate in pianura/collina con tronco e ombra portata SE sul terreno naturale, conifere coniche in montagna/alta collina) poggiano direttamente sulla pergamena naturale e sporgono oltre il bordo del tratto senza tagli netti.
- **Campi agricoli Voronoi e sfumatura organica delle superfici**: sostituito il reticolo ortogonale dei campi con appezzamenti poligonali irregolari Worley/Voronoi, solchi fini interrotti prima dei bordi, siepi discontinue e bordi sfumati multi-campionamento per tutte le coperture naturali (inclusa prateria traslucida ad acquerello con fiori di campo).
- **Scultura montana organica (`Alza picchi`) e rilievo inciso**: eliminati i pattern a griglia tramite rotazione per ottava in `fbm2D`/`ridgedFbm2D`; `raise` genera vette principali centrate sul pennello con speroni radiali, catene collegate durante il trascinamento e massicci multi-picco con pennello ampio, valorizzati in `renderer.ts` da luci di cresta, ombreggiature di sella e tratteggio inciso sui versanti ripidi.

## Edizione 4.3 — Fiumi-Laghi, Campi su Pianure Lisce, Ottimizzazione Picchi e Cartografia Urbana Organica

**Edizione 4.3, 7 dicembre 2026.** Consolidati realismo cartografico e reattività interattiva tra mondo e città:
- **Unione fiumi e canali con specchi d’acqua**: `riverRenderer.ts` partiziona i fiumi in tratti continui di terraferma (`landReaches`), sfumando le rive a inchiostro sulla battigia e fondendo l’acqua del fiume (e dei canali in `cityRenderer.ts`) nei laghi o bacini scavati senza tubi galleggianti.
- **Pianure prive di banding e campi coltivati leggibili**: attenuata la quantizzazione Sobel sulle pianure dolci (`quantFade`), migliorato il contrasto dei solchi Voronoi e preservata l’identità degli appezzamenti sulle colline; `Alza picchi` ottimizzato con LUT di potenza, rumore `crag` per pixel, limite a 8 picchi attivi e step adattivo.
- **Città organiche, grandi edifici e acqua urbana**: collisione esatta OBB-strada (`doesOrientedBoxTouchPath`), generazione a due passate con edifici principali/ancora e tessuto residenziale, reti stradali organiche con isolati più ampi e cucitura automatica tra reti adiacenti, banchine in pietra e increspature incise per l’acqua urbana, e generatore procedurale `cityGenerator.ts` con geometrie naturali, ponti e validazione terra-acqua.

## Edizione 4.4 — Isolati e Lotti Adattivi stile Manor Lords / Parigi, Ricchezza I–IV, Strade Aderenti e Ponti Automatici

**Edizione 4.4, 11 dicembre 2026.** Introdotto il flusso costruttivo organico e adattivo per la cartografia urbana:
- **Lotti e isolati poligonali a perimetro adattivo (`Quartiere e Lotti · Q`)**: posando i vertici del confine, il poligono si adatta automaticamente a strade, edifici vicini e corsi/specchi d’acqua (`adaptPlotPolygonToSurroundings`), generando **Case a lotti Manor Lords** (con corti e orti recintati), **Isolati parigini Haussmann** (blocco perimetrale continuo con corte interna ombreggiata, falde 2.5D e muri divisori), **Cortine a schiera**, **Campi coltivati** con solchi e staccionata, **Segheria**, **Fabbrica / Forgia**, **Banca / Palazzo** e **Piazza su misura**.
- **4 livelli di ricchezza e varianti di materiale**: residenze e isolati selezionabili dal livello **I · Umile** (catapecchie rustiche) al **IV · Nobiliare** (palazzi e dimore con cornici in pietra e cortili curati), ed edifici speciali/monumenti (Chiesa, Torre, Mercato, Banca, Segheria, Opificio) in **Legno**, **Pietra** o **Marmo**, modificabili anche in `ObjectInspector`.
- **Strade intelligenti stile Manor Lords e ponti automatici (`Strade e Acque · R`)**: tracciamento a punti con anteprima live (`routeManorLordsRoad`) in cui viali, strade e vicoli aderiscono ai bordi di edifici, lotti e rive aggirando gli ostacoli; integrazione di **Fiume** e **Canale** con banchine aperte allo sbocco e **ponti cartografici in pietra automatici** sugli attraversamenti d’acqua.
