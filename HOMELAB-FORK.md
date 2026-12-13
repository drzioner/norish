# Fork de uso en el homelab

Base: `v0.28.0-beta` (`218b597c0`), la misma versión que la imagen oficial fijada en
`~/homelab/norish/compose.yaml`.

## Cambios sobre upstream

| Commit | Qué | Origen |
|---|---|---|
| `65701d9a0` | Etiquetas en español: «Almuerzo» y «Merienda» | PR propia upstream [#817](https://github.com/norish-recipes/norish/pull/817) |
| `67f78acca` | Lee páginas que escriben la receta en elementos personalizados | PR upstream #803 |
| `6a4e36320` | La IA no inventa una receta cuando la página no tiene texto | PR upstream #803 |
| `b7054c436` | Vídeo sin voz: se extrae de la descripción | PR upstream #795 |
| `a08a06586` | Formato del test de #795 | PR upstream #795 |
| `eb2945c6e` | Lectura visual de fotogramas: ingredientes y pasos que se ven en pantalla, que el audio no dice | Propia; resuelve el problema de upstream #790 |
| `48b2512c2` | Etiquetas del prompt de lectura visual en el admin (los 19 idiomas) | Propia |
| `fbccf71cd` | El prompt visual incluye grasas como la mantequilla aunque aparezcan pequeñas (el prompt por defecto; el admin ya tiene el mismo texto) | Propia |

Se retira cada commit cuando upstream lo fusione en una versión nueva.

## Lectura visual de vídeos (propia)

Activar con `VIDEO_VISUAL_INTERVAL_SECONDS` (en `.env` o en el compose del homelab). `0` o sin valor la apaga.
Recomendado: `7`. Con 7 segundos un vídeo de 4 min 34 s se lee en 4 collages (40 fotogramas, unos 62 s de
modelo, sin ingredientes inventados en la prueba). A 5 segundos hay más detalle pero una invención (huevo),
y tarda más. A 10 segundos es más barato pero pierde ingredientes como la mantequilla.
Si el vídeo es muy largo, el intervalo sube para no pasar de 48 fotogramas.

Qué hace: extrae los fotogramas con `ffmpeg`, los une en collages de 12, los manda al modelo de visión con el
prompt `video-visual-reading` (editable en el admin) y añade lo que ve a la extracción como sección «VISUAL CONTENT».
Si la lectura falla, la importación sigue con la transcripción y la descripción, y el fallo queda en el log.

## Comprobaciones (Node 26.13.1, `fnm`)

- `pnpm --filter @norish/api exec vitest run __tests__/server/parser __tests__/server/video`: 769 pruebas pasan.
- `pnpm --filter @norish/i18n test`: 126 pruebas pasan.
- `pnpm typecheck`: sin errores.
- `pnpm lint`: sin errores.

## Construir la imagen (en dr-server, una sola vez y de noche)

```bash
cd ~/projects/norish
docker build -f docker/Dockerfile -t norish-homelab:0.28.0-beta-es .
```

Calienta la máquina: ejecutar una compilación cada vez, con la política térmica de `~/.agents/rules`.

Para usarla, en `~/homelab/norish/.env`: `NORISH_IMAGE=norish-homelab:0.28.0-beta-es`, y después
`docker compose up -d app`.

## Revertir

Quitar `NORISH_IMAGE` de `.env` (vuelve la imagen oficial con digest) y `docker compose up -d app`.
