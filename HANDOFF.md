# 3D Viewer: stato del lavoro (19/12/2026)

PWA per iPhone che apre file 3D in anteprima e li converte tra formati. Gira tutta sul telefono, senza server.
Non Ã¨ un'app nativa perchÃ© si sviluppa da Windows, senza Mac: si installa da Safari con "Aggiungi a Home".

> **19/12/2026 â€“ ricostruzione.** Il PC originale si Ã¨ spento durante la copia: di questa cartella erano
> rimasti solo `package.json`, `app/sw.js`, `app/manifest.webmanifest` e questo file. Tutto il resto
> (`app/index.html`, `style.css`, `app/js/*`, `tools/*`) Ã¨ stato **riscritto da zero** seguendo questa
> descrizione, con gli stessi nomi e la stessa architettura. Validato su file sintetici, su 17 STEP pubblici NIST
> e su un export NX reale; i file `genie_robot-devel/step_export` non sono accessibili.
>
> **Attenzione Dropbox:** alle 23:30 circa Dropbox ha riportato alcuni file **originali del vecchio PC**
> (`step-worker.js`, `occt-worker.js`, due icone), sovrascrivendo quelli nuovi e creando "copie in conflitto".
> Gli originali hanno API diverse e non funzionano con il codice ricostruito: sono stati eliminati e i file
> nuovi ripristinati. Se compaiono altre "Copia in conflitto", **non usare i file con data precedente alle
> 22:40 del 19/12**: sono del vecchio PC. Ora il codice Ã¨ in git: in caso di dubbio fa fede l'ultimo commit.

## Ripartire su un altro PC
Copia la cartella **senza** `node_modules/` e `test-out/`, poi:
```
npm install        # three, occt-import-js, puppeteer-core (solo per i test)
npm run build      # copia le librerie in app/vendor e genera le icone in app/icons
npm test           # test dei writer (riletti con OpenCascade) + test del lettore STEP tessellato
npm start          # server su http://localhost:8080, con l'indirizzo per aprirla dall'iPhone sulla stessa Wi-Fi
node tools/e2e.mjs [file...]       # Chrome/Edge headless con viewport iPhone; screenshot in test-out/
node tools/test-tess.mjs [file...] # statistiche del lettore tessellato su file veri
```
Senza argomenti `e2e.mjs` genera da sÃ© i file di prova (STL, OBJ, PLY, STEP B-rep, STEP tessellato) e per ognuno prova anche l'export STEP dall'interfaccia.

## Formati
| Formato | Lettura | Scrittura |
|---|---|---|
| STEP B-rep (AP203/214/242) | OpenCascade WASM (`occt-import-js`) | â€“ |
| STEP tessellato AP242 (NX, OCC) | lettore JS scritto da noi (`step-tess.js`) | â€“ |
| STEP da mesh | â€“ | `writers.js` â†’ AP214, ADVANCED_FACE/PLANE per triangolo; mesh chiusa = solido, aperta = superficie; colori |
| IGES, BREP | OpenCascade WASM | â€“ |
| STL, OBJ, PLY | loader di three.js | STL bin/ASCII, OBJ, PLY bin (con colori) |

## File
- `app/index.html`, `app/style.css`: interfaccia mobile **in inglese** (in alto a destra il pulsante di condivisione apre "Save / Share": prima opzione il file originale, condiviso subito; poi i formati di conversione. Barra in basso Info / Display / Fit con pannelli a scorrimento; sopra, sempre visibile, la barra delle viste Iso / Front / Back / Left / Right / Top / Bottom, con la vista attiva evidenziata finchÃ© non si ruota a mano). Importmap per `three` e `three/addons/`
- `app/js/main.js`: logica UI. Il salvataggio passa da un secondo tasto "Salva / Condividi", perchÃ© iOS vuole un tap fresco per `navigator.share`. `body[data-state]` (empty/loading/loaded) e `window.__app` servono a `e2e.mjs`
- `app/js/viewer.js`: three.js (orbit/pinch, viste standard, bordi, wireframe, asse Z/Y, screenshot PNG; niente griglia). Il fit usa un campione dei vertici reali (non gli spigoli del box)
- `app/js/readers.js`: sceglie il lettore. Per gli STEP, `step-worker.js` controlla prima se il file Ã¨ tessellato (lo legge in JS) o B-rep (rimanda il buffer, che va a `occt-worker.js`)
- `app/js/step-tess.js`: parser STEP per TRIANGULATED_FACE / COMPLEX_TRIANGULATED_FACE / *_SURFACE_SET, con colori, nomi prodotto, trasformazioni d'assieme (NAUO + ITEM_DEFINED_TRANSFORMATION) e MAPPED_ITEM. Indicizza il file una volta sola (offset per id) e analizza le entitÃ  solo quando servono
- `app/js/writers.js`: writer puri, senza three.js; usati in Node per i test e nell'app dentro `export-worker.js`
- **Assiemi misti**: `step-tess.js` segna i prodotti con B-rep (MANIFOLD_SOLID_BREP ecc.). Se alcuni prodotti sono solo B-rep, `info.mixed = true`: il JS tiene solo i prodotti senza B-rep, `readers.js` passa il file anche a OpenCascade e unisce le parti (occt-import-js non legge la tessellazione, quindi niente doppioni). Se OpenCascade fallisce, restano le parti tessellate con un avviso
- `app/sw.js`: cache offline. **Incrementa VERSION a ogni rilascio** (ora `v1.4.1`); se aggiungi file, aggiungili alla lista FILES. Il SW si registra solo in HTTPS (non su localhost nÃ© in HTTP sulla LAN)
- `tools/`: vendor, icons, serve, fixtures (modelli sintetici), test-writers, test-tess, e2e

## Convenzioni
- "parte" = `{ name, positions: Float32Array, indices: Uint32Array|null, color: [r,g,b] sRGB|null, vertexColors: Float32Array sRGB|null }`
- I colori nelle parti sono sempre **sRGB**. COLOUR_RGB STEP Ã¨ sRGB; OpenCascade restituisce lineare (convertito in `occt-worker.js`); i loader three.js convertono in lineare (riconvertito in `readers.js`); il viewer riconverte in lineare per three.js
- UnitÃ : tutto in mm (lo STEP tessellato legge l'unitÃ  di lunghezza del file e scala)

## Risultati dei test
Sul vecchio PC (file in genie_robot-devel/step_export, da riverificare con il codice ricostruito):
- `G2_omnihand_dual_NX.step` (82 MB, AP242 tessellato): si apriva in 2,5 s, 884k triangoli, 344 parti con colori. Con OpenCascade WASM dava 0 triangoli dopo 175 s, per questo esiste `step-tess.js`.
- `G2_omnihand_dual_AP242_tessellated.step`: 67 parti, 930k triangoli, stesso ingombro del file NX (c'era un bug di istanze duplicate: nel codice nuovo le rappresentazioni dei figli NAUO vengono saltate quando sono raggiunte anche via MAPPED_ITEM/SRR)
- STL 930k triangoli â†’ STEP = 737 MB: troppo per un iPhone. Misura: circa 820 byte per triangolo.

Sul PC nuovo (codice ricostruito):
- `npm test`: tutti ok (STEP riletto da OpenCascade con stessi triangoli, ingombro, colori, 3 solidi + 1 superficie; assieme tessellato sintetico con 2 istanze ruotate, strip/fan, MAPPED_ITEM, colori per faccia)
- STEP tessellato sintetico da 25 MB / 921k triangoli / 45 parti: 0,8 s in Node, 3,8 s nell'app in Chrome headless (software rendering); export STEP = 760 MB con conferma
- `e2e.mjs`: STL, OBJ, PLY, STEP B-rep (OpenCascade), STEP tessellato si aprono ed esportano
- File reale `AUTOMAT-M-018.6- Screwdriver fixing plate_v4.stp` (NX2506, AP214 B-rep, assieme con 3 parti): si apre in ~4,5 s, 4332 triangoli, nomi parti e colore 'medium steel' corretti, export STEP 3,1 MB ok
- I `.prt` di NX (`SPLMSSTR`) non sono leggibili: l'app ora mostra un messaggio che chiede di esportarli in STEP
- **File pubblici NIST** (https://www.nist.gov/document/nist-pmi-step-files, zip da 14 MB, uso libero): 17 STEP AP242 reali.
  - `nist_ftc_08_asme1_ap242-e1-tg.stp` Ã¨ **tessellato reale** (273 COMPLEX_TRIANGULATED_FACE, colori per faccia): `step-tess.js` lo legge in 83 ms, 3368 triangoli, colore giusto, stesso ingombro (311,6 Ã— 222,6 Ã— 48,3) della versione B-rep `-e2.stp` letta da OpenCascade. OpenCascade WASM sul file tessellato dÃ  0 triangoli.
  - Bug trovato e corretto: i file B-rep con **PMI tessellate** (testi e simboli delle quote: TESSELLATED_ANNOTATION_OCCURRENCE / DRAUGHTING_MODEL) venivano presi per tessellati e si vedevano solo le annotazioni. Ora i triangoli delle annotazioni sono esclusi e, se non resta geometria tessellata, il file va a OpenCascade. Coperto da `test-tess.mjs`.
  - Gli altri 16 vanno a OpenCascade e si aprono/esportano; `nist_stc_07_asme1_ap242-e3.stp` fa andare in errore OpenCascade WASM con qualsiasi parametro (limite della libreria): l'app ora mostra un messaggio chiaro invece di `[object WebAssembly.Exception]`.
- Assieme misto sintetico (3 componenti tessellati + 1 solo B-rep a x=200): JS 35 triangoli + OpenCascade 12 triangoli nella posizione giusta, senza doppioni; anche in `e2e.mjs`

## Da fare
1. Pubblicazione in HTTPS su GitHub Pages, necessaria per offline e installazione completa su iPhone. Il repository git Ã¨ pronto (branch `main`, `.gitignore`, workflow `.github/workflows/pages.yml` che fa build + test e pubblica `app/`). Manca: creare il repository su GitHub con l'account dell'utente, `git remote add origin â€¦`, `git push -u origin main`, poi Settings â†’ Pages â†’ Source: GitHub Actions.
2. Test su un iPhone vero: memoria con file grandi, file picker (l'input non ha `accept`, perchÃ© iOS altrimenti disattiva .step), share sheet.
3. Validare su un **assieme** tessellato reale (NAUO + trasformazioni), idealmente un export AP242 tessellato da NX: finora assiemi provati solo su file sintetici.

Fatti il 19/12: `confirm()` sopra i 300 MB stimati nell'export STEP (con `fmtBytes`); fit piÃ¹ stretto in verticale; esclusione PMI tessellate; assiemi misti tessellato + B-rep.

Decisioni dell'utente il 20/12: **niente griglia**; viste scelte direttamente da una barra sempre visibile (non piÃ¹ dentro il pannello Vista, ora "Display"); **niente riduzione dei triangoli** (implementata e poi rimossa: non la vuole); **app tutta in inglese** (HANDOFF, test e commenti degli strumenti restano in italiano).
