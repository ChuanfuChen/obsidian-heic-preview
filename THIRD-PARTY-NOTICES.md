# Third-Party Notices

The bundled `main.js` contains third-party software. The notices below are
required when redistributing this plugin.

## libheif-js / libheif — LGPL-3.0

`main.js` bundles **libheif-js**
(<https://github.com/catdad-experiments/libheif-js>), a WebAssembly build of
**libheif** (<https://github.com/strukturag/libheif>). libheif in turn contains
the libde265 HEVC decoder.

Both libheif and libheif-js are licensed under the **GNU Lesser General Public
License, version 3.0** (<https://www.gnu.org/licenses/lgpl-3.0.html>).

Version bundled: libheif-js 1.23.5.

If you redistribute this plugin, LGPL-3.0 requires that you:

- keep this notice and the license text available to recipients;
- state which version of the library is used (above);
- provide a way to obtain the corresponding source of the library — the
  upstream repositories linked above are the canonical source, and the exact
  npm tarball used to build `main.js` is recorded in `package.json`
  (`libheif-js` dependency) and `package-lock.json`.

Because the library is embedded as WebAssembly inside `main.js`, relinking a
modified version requires rebuilding the plugin from this repository — the
build steps are documented in `README.md` under *Development*.
