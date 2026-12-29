# 3D Viewer: stato del lavoro (20/12/2026)

PWA per iPhone e Android che apre file 3D in anteprima, li misura e li converte tra formati. Gira tutta sul telefono, senza server.
Non è un'app nativa perché si sviluppa da Windows, senza Mac: si installa da Safari con "Aggiungi a Home" o da Chrome con "Install the app".

**Online:** https://mattiafronteddu.github.io/3d-viewer/ — repository `mattiafronteddu/3d-viewer` (pubblico).
A ogni push su `main` il workflow `.github/workflows/pages.yml` fa build + `npm test` e pubblica `app/`; se un test fallisce resta online la versione precedente.

> **19/12/2026 – ricostruzione.** Il PC originale si è spento durante la copia: di questa cartella erano
> rimasti solo `package.json`, `app/sw.js`, `app/manifest.webmanifest` e questo file. Tutto il resto è stato
> **riscritto da zero** con gli stessi nomi e la stessa architettura. I file `genie_robot-devel/step_export`
> non sono accessibili.
>
> **Attenzione Dropbox:** il 19/12 Dropbox ha riportato alcuni file originali del vecchio PC sovrascrivendo
> quelli nuovi ("Copia in conflitto"). Sono stati eliminati. Se ricompaiono, **fa fede l'ultimo commit git**.
> Meglio ancora: spostare il progetto fuori da Dropbox (la cartella `.git` dentro Dropbox può corrompersi).
>
> **Attenzione PowerShell 5.1:** `Get-Content`/`Set-Content` senza `-Encoding UTF8` rovinano le lettere accentate
> (è successo a questo file il 20/12, corretto). Per i messaggi di commit con virgolette usare `git commit -F file`.

## Comandi
```
npm install        # three, occt-import-js, puppeteer-core (solo per i test)
npm run build      # copia le librerie in app/vendor e genera le icone in app/icons
npm test           # writer (STEP riletto con OpenCascade, GLB riletto con GLTFLoader, 3MF), lettore STEP tessellato
npm start          # server su http://localhost:8080, con l'indirizzo per aprirla dall'iPhone sulla stessa Wi-Fi
npm run e2e        # e2e.mjs + e2e-features.mjs in Chrome/Edge headless con viewport iPhone; screenshot in test-out/
node tools/e2e.mjs [file...]       # apertura + export STEP di file qualsiasi
node tools/test-tess.mjs [file...] # statistiche del lettore tessellato su file veri
```
`e2e-features.mjs` va lanciato dopo `npm test` (usa `test-out/test.glb` e `test.3mf`).

## iPhone e Android
L'app è web, quindi gira su entrambi (Safari su iOS, Chrome su Android). Differenze gestite:
- **Installazione:** Android/desktop Chrome → pulsante "Install the app" (evento `beforeinstallprompt`); iPhone Safari → suggerimento "Share → Add to Home Screen" (non c'è un evento).
- **Aprire file da altre app:** Android → l'app installata compare nel menu **Condividi** di sistema (`share_target` nel manifest: il service worker riceve il POST su `./share-target`, parcheggia il file nella cache `3dviewer-inbox` e riapre l'app con `?shared=1`). Desktop → "Apri con" (`file_handlers`). iOS → nessuno dei due esiste: solo Open e recenti.
- **Tasto Indietro** (Android e browser): chiude popup, pannello o strumento aperto invece di uscire (un passo nella cronologia rappresenta "qualcosa è aperto").
- **AR:** iPhone/iPad → AR Quick Look (USDZ); Android → **WebXR** `immersive-ar` (Chrome + ARCore): mirino sul pavimento, tocco per appoggiare il pezzo in scala reale (`viewer.startWebXR`). Il pulsante compare solo se il dispositivo lo supporta. **L'AR Android non è provata su un telefono vero.**
- **Condivisione:** Chrome su Android accetta in `navigator.share` solo alcuni tipi di file (immagini, PDF…): per STEP/STL ecc. l'app ripiega sul download (cartella Download).
- **App installata su iPhone spostata in alto** (segnalato il 20/12 con screenshot): con la barra di stato trasparente alcune versioni di iOS danno alla pagina l'altezza dello schermo meno la barra di stato (852 → 793) ma la disegnano dall'alto, quindi tutto ciò che è ancorato in basso finiva ~59 pt troppo in alto con un vuoto sotto. Due correzioni: meta `apple-mobile-web-app-status-bar-style` = `black` (vale per le nuove installazioni: iOS la legge quando l'app viene aggiunta alla Home) e `fixIOSViewport()` in `main.js`, che misura lo scarto reale (schermo − `innerHeight`, solo se uguale alla safe area superiore) e sposta in giù gli elementi ancorati in basso con la variabile CSS `--ios-shift`. Simulato in Chrome da `tools/e2e-ios-viewport.mjs`; **da confermare su iPhone vero**. La versione dell'app è scritta in fondo alla schermata iniziale.
- Test: `npm run e2e` (iPhone, compresa la simulazione del difetto di viewport) e `npm run e2e:android` (Pixel 7) passano entrambi.

## Funzioni
- **Apertura:** pulsante Open (se ci sono file recenti apre la lista, altrimenti il selettore), drag & drop su desktop, "Apri con" per l'app installata da Chrome/Edge su desktop (`file_handlers` + `launchQueue`; **su iOS non esiste**). I `.prt` e gli altri formati CAD nativi danno un messaggio che chiede di esportare in STEP.
- **Due file affiancati** (richiesta dell'utente del 30/12): pulsante in alto a destra, oppure due file scelti o trascinati insieme. Il secondo riquadro è un **iframe della stessa app** (`?pane=2`), quindi ha modello, strumenti e pannelli propri; la pagina principale si restringe a metà (`html.split body`, con `transform` che confina gli elementi `position: fixed`). La cronologia del tasto Indietro è gestita solo dalla pagina principale (`window.__split`, `HOST` in `main.js`). Il pulsante compare da 700 px di larghezza; se la finestra diventa più stretta i riquadri si mettono uno sopra l'altro. Le viste non sono sincronizzate. Test: `tools/e2e-split.mjs`.
- **File recenti** (`recent.js`): IndexedDB, max 10 file / 300 MB, solo file ≤ 150 MB; restano sul dispositivo.
- **Barra delle viste** sempre visibile (Iso / Front / Back / Left / Right / Top / Bottom). Le viste standard inquadrano il modello nello spazio libero tra le schede in alto e la barra in basso (`viewer.setInsets`).
- **Parts:** albero dell'assieme dai percorsi delle parti (occhio = mostra/nascondi il ramo, tocco sul nome = seleziona), cursore **Explode**, dettagli del file.
- **Selezione:** tocco sul modello → chip in alto con nome, **Isolate** / Show all.
- **Display:** aspetto CAD / Metal / Plastic (riflessi da RoomEnvironment, tone mapping Neutral), ombra morbida, bordi, wireframe, asse verticale Z/Y, screenshot PNG. Lo **screenshot si salva subito, senza popup** (richiesta dell'utente): Android/computer → download con avviso; iPhone → menu di condivisione di iOS con "Salva immagine" (un'app web non può scrivere nelle Foto da sola). Il PNG è creato in modo sincrono (`viewer.screenshotNow`, `toDataURL`) perché iOS accetta `navigator.share` solo dentro il tocco. Nome: `<file>_<data>_<ora>.png`.
- **Measure:** quattro modalità.
  - *Distance*: due punti, con ΔX ΔY ΔZ nelle coordinate del file. *Angle*: tra due facce (tra le normali).
  - *Hole*: un tocco sulla parete di un foro (o di un perno) → Ø, centro e asse, disegnati. Se il tocco non è su un cilindro, si possono toccare 3 punti sul bordo.
  - *Axes*: due fori → interasse (distanza tra gli assi, con ΔX ΔY ΔZ e i due Ø); se gli assi non sono paralleli, distanza minima e angolo.
  - Riconoscimento cilindri (`viewer.cylinderAt`): crescita della regione liscia dal triangolo toccato (si ferma agli spigoli > 25°, triangoli collegati per posizione, quindi funziona anche sugli STL), asse = autovettore minimo di Σ n nᵀ, poi solo le facce parallele all'asse (scarta raccordi e smussi), cerchio ai minimi quadrati (Kåsa); rifiuta se non è un cilindro (autovalori) o non è tondo (scarto > 3% del raggio).
  - Aggancio al vertice entro 16 px; se il tocco sfiora il bordo del modello cerca la superficie in un anello di 4–9 px.
  - Sul pezzo NX reale (Screwdriver fixing plate) trova Ø 8,5 / 4,5 / 4,2 / 3,3 / 5,5 / 40 con gli assi giusti, anche inclinati; < 1 ms per tocco.
- **Section:** piano X/Y/Z con cursore e Flip; il taglio è "tappato" (facce interne disegnate piatte con il colore della parte scurito).
  - **Hole** (richiesta dell'utente del 20/12): tocco sulla parete di un foro (stesso `cylinderAt` delle misure) → piano allineato all'asse. *Through axis*: il piano contiene l'asse ed è girato verso chi guarda (direzione di vista proiettata perpendicolare all'asse); *Across axis*: perpendicolare all'asse, a metà foro. Il cursore poi lo sposta parallelo a se stesso; un altro tocco su un foro lo cambia. Nel viewer è `section.axis = 'custom'` con `section.normal` (coordinate del modello) e `setSectionPlane(normal, point)`.
- **Notes** (pulsante in basso): tocco sul modello → campo di testo → spillo numerato attaccato alla parte (coordinate del modello + `group`, quindi segue l'esplosione). Salvate sul dispositivo per file (`localStorage` `3dv-notes:<nome>:<dimensione>`), elenco con cancellazione singola e Delete all.
- **Screenshot con le etichette:** `screenshotNow` ridisegna su un canvas 2D quote, note e baricentro come appaiono sullo schermo.
- **Mass properties** (Parts): materiale (acciaio, inox, alluminio, ottone, rame, titanio, PLA, ABS, PETG, PA12 o densità a mano, ricordato in `3dv-material`) → massa, volume, superficie, baricentro (teorema della divergenza, per istanza), totale e selezione; "Show centre of mass" mette un segno sul modello. Le parti aperte sono escluse con un avviso. Calcolo in `mesh-worker.js` alla prima apertura del pannello.
- **Mesh check & repair** (Parts, `repair.js` + `mesh-worker.js`): saldatura dei vertici, triangoli degeneri e doppi, orientamento coerente (BFS) e verso l'esterno (volume con segno), buchi chiusi (ear clipping se il contorno è piano, ventaglio se piccolo; i buchi grandi e curvi restano aperti e segnalati: non si inventa geometria), frammenti minuscoli (≤ 2% dell'ingombro) opzionali. Bordi aperti evidenziati in rosso spesso (`LineSegments2`). Dopo la riparazione l'export usa la mesh riparata (niente ritriangolazione del B-rep). Il controllo lavora per istanza: un pezzo diviso per colore conta come un solido.
- **Display:** anche **Perspective / Orthographic**, **X-ray** (trasparenza 0,22; la selezione resta piena) e **colori per parte** (tonalità a angolo aureo).
- **Modelli grandi:** `three-mesh-bvh` (MIT, in `vendor/`) per i raycast: indice costruito in background dopo l'apertura; un tocco su 400k triangoli ≈ 0,1 ms (prima era lineare sui triangoli).
- **AR** (solo dove `rel="ar"` è supportato, cioè Safari iOS/iPadOS): pulsante in alto, genera un USDZ (metri, Y su, appoggiato al pavimento) e apre AR Quick Look. **Non provato su un iPhone vero.**
- **Save / Share** (pulsante in alto a destra): **popup centrato** (non più pannello dal basso, su richiesta dell'utente) con il file originale in evidenza (condiviso subito) e i formati di conversione in una griglia: STEP, STL bin/ASCII, OBJ, PLY, **GLB**, **3MF**, **USDZ**. Il pulsante d'azione è sempre visibile in fondo; dopo la conversione al suo posto compare il file pronto con "Save / Share". Le parti nascoste sono escluse. **Campo "File name"** in cima: precompilato con il nome del file aperto (riparte da lì a ogni nuovo file), estensione mostrata a fianco e aggiornata col formato, vale anche per file originale, PNG e USDZ; rinominando dopo una conversione il file pronto prende il nuovo nome senza riconvertire; caratteri `\ / : * ? " < > |` → `-`; un'estensione scritta a mano uguale a quella del formato non viene raddoppiata. "Share a link to this view": link con nome del file + camera (il file non viene caricato da nessuna parte); chi lo apre vede la vista se ha lo stesso file tra i recenti, altrimenti un messaggio.

## Qualità della mesh per l'export
- Solo file a geometria esatta (STEP B-rep, IGES, BREP; negli assiemi misti solo le parti B-rep): nel popup Save / Share compaiono **Max deviation (mm)** e **Max angle (°)**, default scelti dall'utente **0,025 mm e 1°**, salvati sul dispositivo (`localStorage` `3dv-quality`). Accettano virgola o punto; limiti 0,001–10 mm e 0,1–45°.
- La vista resta sulla triangolazione leggera (0,1% dell'ingombro / 0,5 rad); per l'export il file viene ritriangolato da OpenCascade con `linearDeflectionType: 'absolute_value'` (`readers.remesh`). Il risultato è memorizzato per file + tolleranze: più formati di fila non rifanno il calcolo. Le parti nascoste restano escluse (abbinate per `group`).
- Durante la triangolazione la schermata di attesa mostra **Cancel** (termina il worker). La schermata di attesa sta sopra il popup (z-index 38 > 35).
- Misure sul pezzo NX reale (nel browser, PC): vista 4.332 triangoli; 0,025 mm / 5° → 30.340 triangoli, STL 1,45 MB, ~4 s; **0,025 mm / 1° → 547.962 triangoli, STL 26 MB, 236 s** (l'angolo di 1° dà ~360 lati a ogni foro). Sul telefono i tempi saranno più lunghi.

## Formati
| Formato | Lettura | Scrittura |
|---|---|---|
| STEP B-rep (AP203/214/242) | OpenCascade WASM (`occt-import-js`) | – |
| STEP tessellato AP242 (NX, OCC) | lettore JS (`step-tess.js`) | – |
| STEP da mesh | – | `writers.js` → AP214, ADVANCED_FACE/PLANE per triangolo; mesh chiusa = solido, aperta = superficie; colori |
| IGES, BREP | OpenCascade WASM | – |
| STL, OBJ, PLY | loader di three.js | STL bin/ASCII, OBJ, PLY bin (con colori) |
| glTF / GLB | GLTFLoader (solo .glb o .gltf con dati incorporati) | `writeGLB`: metri, Y su, nomi e colori |
| 3MF | 3MFLoader | `write3MF`: zip (deflate con CompressionStream), mm, vertici saldati, colori |
| USDZ | – | USDZExporter di three.js (per AR Quick Look) |

## File
- `app/index.html`, `app/style.css`: interfaccia mobile **in inglese**. In alto Open / nome file / AR / Share; in basso Parts / Display / Measure / Section / Notes / Fit; schede flottanti per misure, sezione e selezione.
- `app/js/main.js`: logica UI. Dopo una conversione il salvataggio richiede un secondo tocco su "Save / Share", perché iOS vuole un tap fresco per `navigator.share`. `body[data-state]` e `window.__app` servono ai test.
- `app/js/viewer.js`: three.js: viste, fit, aspetto, ombra, selezione (Set di gruppi), esplosione, sezione, misure, `getViewState`/`setViewState`, `exportUSDZ`.
- `app/js/readers.js`: sceglie il lettore e assegna a ogni parte `path` e `group`. Per gli STEP, `step-worker.js` decide tra lettore JS e `occt-worker.js` (assiemi misti: entrambi).
- `app/js/step-tess.js`: parser STEP tessellato con colori, nomi, trasformazioni d'assieme (NAUO + ITEM_DEFINED_TRANSFORMATION), MAPPED_ITEM, esclusione delle PMI tessellate, rilevamento degli assiemi misti.
- `app/js/writers.js`: writer puri senza three.js (anche GLB, 3MF e un mini writer ZIP); usati in Node nei test e nell'app dentro `export-worker.js`.
- `app/js/recent.js`: file recenti in IndexedDB.
- `app/sw.js`: cache offline. **VERSION non si tocca a mano**: il workflow la sostituisce con il commit (anche il `<meta name="app-version">` di `index.html`, mostrato in Parts > File details), quindi ogni pubblicazione è un aggiornamento. L'installazione scarica i file con `cache: 'reload'` (GitHub Pages dà `max-age=600`: senza, una nuova versione poteva installarsi con file vecchi — è il motivo per cui il 20/12 l'utente vedeva ancora la versione precedente). L'app controlla gli aggiornamenti all'apertura e quando torna in primo piano; al cambio di versione si ricarica da sola se non c'è un file aperto, altrimenti mostra un avviso da toccare. Se aggiungi file (anche librerie in `vendor/`), aggiungili a FILES. Il SW si registra solo in HTTPS.
- `app/js/repair.js`: modulo puro (senza three.js) per controllo, riparazione e proprietà di massa; `app/js/mesh-worker.js` lo esegue fuori dal thread principale.
- `tools/`: vendor, icons, serve, fixtures (modelli sintetici: box, superficie, cilindro, assieme tessellato, assieme misto), test-writers, test-tess, test-repair, e2e, e2e-features, e2e-analysis, e2e-ios-viewport.

## Convenzioni
- "parte" = `{ name, positions: Float32Array, indices: Uint32Array|null, color: [r,g,b] sRGB|null, vertexColors: Float32Array sRGB|null, path: string[], group: number }`. `path` = nomi dall'assieme radice alla parte (albero); `group` = istanza (le parti con più colori della stessa istanza si selezionano ed esplodono insieme).
- I colori nelle parti sono sempre **sRGB**. COLOUR_RGB STEP è sRGB; OpenCascade restituisce lineare (convertito in `occt-worker.js`); i loader three.js convertono in lineare (riconvertito in `readers.js`); il viewer riconverte in lineare.
- Unità: tutto in mm, Z verso l'alto (il viewer ruota la vista se l'asse scelto è Z). glTF/USDZ in metri con Y su: conversione in lettura e scrittura.

## Risultati dei test
- `npm test`: STEP riletto da OpenCascade (triangoli, ingombro, colori, 3 solidi + 1 superficie); GLB riletto con GLTFLoader (mesh, nomi, metri/Y su, colore lineare); 3MF (pacchetto, oggetti, triangoli, vertici saldati, colore, compressione); lettore tessellato (assieme con istanze ruotate, strip/fan, MAPPED_ITEM, colori per faccia, PMI ignorate, assieme misto).
- `e2e.mjs`: STL, OBJ, PLY, STEP B-rep, STEP tessellato, assieme misto si aprono, si condividono come originale e si esportano in STEP; barra delle viste; i tre pannelli hanno contenuto visibile.
- `e2e-features.mjs`: albero (ASSY ×3, BLOCK ×2, STRIP), selezione da albero e da tocco, occhio, Isolate/Show all, esplosione (le parti di un'istanza si muovono insieme), **misure con tocchi veri sullo schermo** (diagonale 22,36 mm con ΔX/ΔY/ΔZ, angolo 90,0°, foro Ø 13,20 dalla parete con centro e asse, lo stesso da 3 punti sul bordo, interasse 56,57 mm tra due tubi, faccia piana rifiutata), popup Save / Share con pulsante visibile, sezione con tappo, aspetto Metal, ombra, import GLB e 3MF (ingombro esatto), export GLB/3MF riaperti nell'app, USDZ, recenti dopo un ricaricamento, link alla vista (camera ripristinata).
- `test-repair.mjs`: difetti noti (faccia mancante, triangolo girato/doppio/degenere, solido rivoltato, pezzo diviso per colore, tubo + frammento, buchi piani grandi chiusi, buco curvo lasciato aperto), volumi esatti.
- `e2e-analysis.mjs`: ortogonale (Fit compreso), X-ray, colori per parte, massa del cubo 10×20×30 (6 cm³, 47,1 g in acciaio, baricentro 5·10·15), densità a mano con virgola, controllo e riparazione di un STL rovinato (dopo: chiuso, 6 cm³), note (salvate, ritrovate dopo il ricaricamento, cancellate), screenshot con note e quote nei pixel, sezione sul foro (piano per l'asse con scarto 0, trasversale a z = 5), BVH su 400k triangoli.
- File reale `AUTOMAT-M-018.6- Screwdriver fixing plate_v4.stp` (NX2506, AP214 B-rep, 3 parti): ~4,5 s, 4332 triangoli, colore 'medium steel' corretto.
- **File pubblici NIST** (https://www.nist.gov/document/nist-pmi-step-files, 17 STEP AP242): `nist_ftc_08_asme1_ap242-e1-tg.stp` è tessellato reale e `step-tess.js` lo legge in 83 ms con lo stesso ingombro della versione B-rep; gli altri 16 vanno a OpenCascade; `nist_stc_07` manda in errore OpenCascade WASM (limite della libreria, messaggio chiaro).
- Vecchio PC (da riverificare): `G2_omnihand_dual_NX.step` 82 MB tessellato in 2,5 s, 884k triangoli, 344 parti. STL 930k triangoli → STEP ≈ 737 MB (~820 byte/triangolo): l'app chiede conferma sopra 300 MB.

## Da fare
1. **Prova su un iPhone vero:** AR Quick Look (non verificabile in headless), memoria con file grandi, selettore file, menu di condivisione, tastiera delle note, prestazioni di repair/massa su modelli da ~1M triangoli (in Node 2–4 s).
2. Provare massa e repair su file NX reali (le mesh OpenCascade sono per faccia: la saldatura dei vertici dovrebbe chiuderle, da verificare).
3. Validare su un **assieme** tessellato reale (idealmente un export AP242 tessellato da NX).
4. Possibili migliorie: tappo della sezione con colore unico/tratteggio; misura punto–faccia; vista esplosa per livelli d'assieme.

Decisioni dell'utente: **niente griglia**; viste sempre visibili in una barra; **niente riduzione dei triangoli** (implementata e poi rimossa il 20/12: non la vuole); **app tutta in inglese** (HANDOFF, test e commenti degli strumenti restano in italiano); pulsante di condivisione in alto a destra con il file originale come prima scelta.
