# 3D Viewer

A web app (PWA) for iPhone and Android to preview, measure and convert 3D files.
Everything runs in the phone's browser, with no server: install it from Safari with "Add to Home Screen" (iPhone)
or with the "Install the app" button (Android, Chrome).

**App:** https://mattiafronteddu.github.io/3d-viewer/

- **Opens:** STEP (B-rep and AP242 tessellated), IGES, BREP, STL, OBJ, PLY, glTF/GLB, 3MF
- **Exports:** STEP AP214 (from meshes, with colours), binary/ASCII STL, OBJ, PLY, GLB, 3MF, USDZ, with an adjustable mesh quality (linear and angular deviation) for exact-geometry files
- **Tools:** assembly tree, selection and isolation, exploded view, section plane, measurements (distance, angle, hole diameter and axis, distance between axes), AR (iPhone and Android), recent files, links to a view

## Development

```
npm install
npm run build        # copies three.js and OpenCascade to app/vendor, generates the icons
npm test             # tests of the writers and of the tessellated STEP reader
npm start            # http://localhost:8080 (+ the address to open it from a phone on the same Wi-Fi)
npm run e2e          # browser tests in headless Chrome/Edge with an iPhone viewport, screenshots in test-out/
npm run e2e:android  # the same tests as a Pixel 7 (Android)
```

## Deployment

Every push to `main` runs the `.github/workflows/pages.yml` workflow: build, tests, then `app/` is published
to GitHub Pages. The version is the commit id, so installed apps update by themselves.
One-time setup: *Settings → Pages → Source: GitHub Actions*.

Work status and design decisions are in [HANDOFF.md](HANDOFF.md) (in Italian).

## Libraries

[three.js](https://threejs.org) (MIT) and [occt-import-js](https://github.com/kovacsv/occt-import-js) (LGPL-2.1, based on OpenCascade).
