# Screensaver font

The screensaver font (embedded as a base64 `data:` URL in `apps/web/src/index.css`) is a subset of **Fraunces** by The Fraunces Project
Authors (<https://github.com/undercasetype/Fraunces>), licensed under the SIL
Open Font License 1.1 (see `OFL.txt`). Source:
`ofl/fraunces/Fraunces[SOFT,WONK,opsz,wght].ttf` from google/fonts.

Modifications: instanced with fontTools to `SOFT=100 WONK=0`, keeping the
`opsz` (9–144) and `wght` (300–600) axes; subset to Basic Latin + Latin-1 and
common punctuation (incl. U+202F, which `toLocaleTimeString` puts before
AM/PM); WOFF2 compressed.

```sh
fonttools varLib.instancer 'Fraunces[SOFT,WONK,opsz,wght].ttf' \
  SOFT=100 WONK=0 opsz=9:144 wght=300:600 -o inst.ttf
pyftsubset inst.ttf \
  --unicodes='U+0020-007E,U+00A0-00FF,U+2013-2014,U+2018-201D,U+2022,U+2026,U+2009,U+202F,U+2212' \
  --layout-features='kern,liga,calt,tnum,lnum,pnum' \
  --flavor=woff2 --output-file=fraunces-soft.woff2
```

Bundled by Vite from `src/index.css` with a relative URL (works under the
HA ingress prefix, no CDN, works offline).
