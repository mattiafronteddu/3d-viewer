# 3D Viewer

A web app (PWA) for iPhone and Android to preview, measure and convert 3D files.
Everything runs in the phone's browser, with no server: install it from Safari with "Add to Home Screen" (iPhone)
or with the "Install the app" button (Android, Chrome).

**App:** https://mattiafronteddu.github.io/3d-viewer/

- **Opens:** STEP (B-rep and AP242 tessellated), IGES, BREP, STL, OBJ, PLY, glTF/GLB, 3MF
- **Exports:** STEP AP214 (from meshes, with colours), binary/ASCII STL, OBJ, PLY, GLB, 3MF, USDZ, with an adjustable mesh quality (linear and angular deviation) for exact-geometry files
- **Tools:** assembly tree, selection and isolation, exploded view, section plane (X / Y / Z or aligned with a hole axis), measurements (distance, angle, hole diameter and axis, distance between axes), notes pinned to the model, screenshots with the labels, AR (iPhone and Android), recent files, links to a view
- **Split view:** two files side by side, each with its own tools (button at the top right, or pick / drop two files together; windows at least 700 px wide)
- **Analysis:** mass properties with a choice of material (mass, volume, surface, centre of mass), mesh check and repair (holes, flipped or duplicate triangles, inside-out parts)
- **Display:** perspective or orthographic camera, X-ray, one colour per part, fast picking on big models (BVH)

## Development

```
npm install
npm run build        # copies three.js and OpenCascade to app/vendor, generates the icons
npm test             # tests of the writers, of the tessellated STEP reader and of the mesh repair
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

[three.js](https://threejs.org) (MIT), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (MIT) and [occt-import-js](https://github.com/kovacsv/occt-import-js) (LGPL-2.1, based on OpenCascade).
