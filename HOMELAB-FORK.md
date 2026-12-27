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
| `802f1144d` | Biblioteca con 2, 3 o 4 columnas según el ancho (móvil, tableta, escritorio), con test de límites | Propia |
| `a760334c7` | Textos de 10 u 11 px pasan a 12 px | Propia |
| `c3f2d1d01` | Controles táctiles de 44 px solo en pantallas táctiles (`pointer-coarse:`) | Propia |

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

## Imagen sin shell ni gestor de paquetes (en `main`; antes en `homelab/distroless-runtime`, luego `build/homelab-fork`)

Regla `IMG-01` de `~/.agents/standards/code/container-images.md`. La etapa final es `FROM scratch`:

- Una etapa `rootfs` instala con `apk --root` solo las bibliotecas que hacen falta (ffmpeg y compañía) en
  un directorio vacío. `fontconfig` arrastra busybox por su script de instalación: se borra después, con sus
  enlaces y sus registros. La base de datos de `apk` se queda para que `trivy` siga viendo los paquetes.
  La construcción falla si queda `sh`, `ash`, `bash`, `busybox`, `apk` o `su-exec`, o si `node`,
  `ffmpeg` o `ffprobe` no arrancan.
- Sin `apk`, `su-exec` ni `docker/entrypoint.sh` (borrado). El contenedor arranca directamente como
  `1000:1000` (`USER`).
- `HEALTHCHECK` en forma de lista.
- `getFfmpegPath()` recorre `PATH` en vez de ejecutar `which`, que necesitaba `/bin/sh`: sin este cambio,
  la importación de vídeo dejaba de encontrar ffmpeg.
- Imágenes base (`node`, `alpine`, `uv`, sintaxis de BuildKit) fijadas por digest. Ya no hay
  `apk upgrade` en el runtime: las bibliotecas se instalan nuevas en cada construcción. Al actualizar,
  cambiar etiqueta y digest a la vez.

Consecuencias:

- **El healthcheck del compose** no puede ser `CMD-SHELL`: tiene que ser `CMD` con `node` (esa forma sirve
  también para la imagen anterior y la oficial).
- **Subidas:** nada corrige ya la propiedad de `/app/uploads` al arrancar. El volumen `norish_uploads` existente
  ya es de `1000` (lo dejaba así el entrypoint); el script de despliegue lo comprueba y corrige una vez. Un
  volumen nuevo hereda el dueño de la imagen. Un montaje de carpeta del host o una restauración como `root`
  necesitan `chown -R 1000:1000` a mano.
- **Diagnóstico:** `docker compose exec app sh` ya no funciona. Usar `docker compose exec app node -e ...`,
  `docker compose logs app` o `docker debug`.
- `tooling/demo/reset.sh` (instancia de demostración de upstream) usa `--entrypoint sh` y no sirve con esta
  imagen; en el homelab no se usa.

Construir, probar aislada y desplegar (propietario): `~/scratch/owner/norish.sh`.

**Revertir:** en `~/homelab/norish/.env`, volver a poner en `NORISH_IMAGE=` el ID anterior (la imagen de
`main` antes de la fusión, `build/homelab-fork` y `homelab/optimized-0.28.0` en la historia) y `docker compose up -d --no-deps app`. La imagen anterior arranca como `root`
con su entrypoint y usa los `cap_add` que siguen en el compose: no quitarlos mientras sea la vuelta atrás.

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
