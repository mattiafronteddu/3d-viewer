# 3D Viewer

Web app (PWA) per iPhone che apre file 3D in anteprima e li converte tra formati.
Gira tutta nel browser del telefono, senza server: si installa da Safari con "Aggiungi a Home".

- **Apre:** STEP (B-rep e tessellato AP242), IGES, BREP, STL, OBJ, PLY
- **Esporta:** STEP AP214 (da mesh, con colori), STL binario/ASCII, OBJ, PLY; con riduzione opzionale dei triangoli

## Sviluppo

```
npm install
npm run build      # copia three.js e OpenCascade in app/vendor, genera le icone
npm test           # test dei writer, del lettore STEP tessellato e della semplificazione
npm start          # http://localhost:8080 (+ indirizzo per l'iPhone sulla stessa Wi-Fi)
npm run e2e        # test in Chrome/Edge headless con viewport iPhone, screenshot in test-out/
```

## Pubblicazione

A ogni push su `main` il workflow `.github/workflows/pages.yml` esegue build e test e pubblica `app/`
su GitHub Pages. Da impostare una volta: *Settings → Pages → Source: GitHub Actions*.

Lo stato del lavoro e le decisioni di progetto sono in [HANDOFF.md](HANDOFF.md).

## Librerie

[three.js](https://threejs.org) (MIT) e [occt-import-js](https://github.com/kovacsv/occt-import-js) (LGPL-2.1, basato su OpenCascade).
