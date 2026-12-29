# Vendoring of the ffmpeg.wasm, pdf.js and pdf-lib engines: they are served
# from our own origin, never from a CDN, so that the page depends on no third
# party.
#
# Base images are pinned by digest: a floating tag would let a compromised
# registry substitute another image under the same name. To move them forward,
# `docker buildx imagetools inspect <image>:<tag>` yields the digest.
FROM oven/bun:1.1-alpine@sha256:ae1ee3f0e326ad8ae886bd500929e7f4fcb4986a1455d6d6ab2f3c2498036aad AS vendor
WORKDIR /build
# --ignore-scripts: a compromised package must not run install-time code inside
# the builder. Versions are exact, never ranges.
RUN bun add --ignore-scripts \
      @ffmpeg/ffmpeg@0.12.10 @ffmpeg/util@0.12.1 @ffmpeg/core@0.12.6 @ffmpeg/core-mt@0.12.6 \
      pdfjs-dist@6.3.289 pdf-lib@1.17.1

FROM nginx:1.30.9-alpine@sha256:e34b30a4e3653605a212b827a52133b54fb40b187547e5899ecd5f0cbe5f9e90

# --- The image runs unprivileged, and asks for no privilege ---
# The official nginx image starts its master as root so it can bind port 80,
# change user (SETUID/SETGID) and take ownership of its files (CHOWN,
# DAC_OVERRIDE). Here the port is 8080 and the process is already `nginx`: the
# deployment can therefore drop *every* capability instead of adding four back.
# See SECURITY.md for the contract on the orchestrator side.
RUN set -eux; \
    # Alpine fixes released since the pinned base image was published. First, so
    # that the setuid cleanup below also covers the upgraded files. Rebuild with
    # `--no-cache` to pick up newer fixes.
    apk upgrade --no-cache; \
    # `user` only makes sense with a root master; left in place it merely emits
    # a warning on every start. The pid file moves under /tmp, the only
    # writable location once the root filesystem is mounted read-only.
    sed -i -e '/^user  *nginx;/d' -e 's|^pid  *.*;|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf; \
    # Nothing of the sample configuration or landing page survives.
    rm -f /etc/nginx/conf.d/*.conf; \
    rm -rf /usr/share/nginx/html/*; \
    # The official entrypoint exists only for root's chores (templating, chown,
    # user switching). Without it, none of those chores ever happen.
    rm -rf /docker-entrypoint.d /docker-entrypoint.sh; \
    # No setuid/setgid binary left: nothing to subvert to climb back to root.
    find / -xdev -type f -perm /6000 -exec chmod a-s {} + 2>/dev/null || true

COPY nginx.conf /etc/nginx/conf.d/default.conf
# No --chown: the served files belong to root and stay read-only for the
# `nginx` user. A compromised worker does not rewrite the site it serves.
COPY public/ /usr/share/nginx/html/
COPY --from=vendor /build/node_modules/@ffmpeg/ffmpeg/dist/esm  /usr/share/nginx/html/vendor/ffmpeg
COPY --from=vendor /build/node_modules/@ffmpeg/util/dist/esm    /usr/share/nginx/html/vendor/util
COPY --from=vendor /build/node_modules/@ffmpeg/core/dist/esm    /usr/share/nginx/html/vendor/core
COPY --from=vendor /build/node_modules/@ffmpeg/core-mt/dist/esm /usr/share/nginx/html/vendor/core-mt

# pdf.js (rendu des pages) et pdf-lib (réécriture du document) pour les outils
# « Signer un PDF », « Découper un PDF », « Fusionner des PDF » et
# « Réorganiser un PDF ». Les modules sont déposés sous `.js` et non `.mjs` : nginx
# ne connaît pas cette extension, les servirait en `text/plain`, et `nosniff`
# ferait refuser le module par le navigateur. Le contenu, lui, est inchangé.
COPY --from=vendor /build/node_modules/pdfjs-dist/build/pdf.min.mjs        /usr/share/nginx/html/vendor/pdfjs/pdf.js
COPY --from=vendor /build/node_modules/pdfjs-dist/build/pdf.worker.min.mjs /usr/share/nginx/html/vendor/pdfjs/pdf.worker.js
# Les données que pdf.js va chercher à la demande, toutes sur notre origine :
# tables d'encodage CJK, polices standard non embarquées, décodeurs JPEG 2000
# et JBIG2 en WebAssembly, profil colorimétrique. Sans elles, un document qui
# en dépend s'afficherait de travers ou pas du tout.
COPY --from=vendor /build/node_modules/pdfjs-dist/cmaps          /usr/share/nginx/html/vendor/pdfjs/cmaps
COPY --from=vendor /build/node_modules/pdfjs-dist/standard_fonts /usr/share/nginx/html/vendor/pdfjs/standard_fonts
COPY --from=vendor /build/node_modules/pdfjs-dist/wasm           /usr/share/nginx/html/vendor/pdfjs/wasm
COPY --from=vendor /build/node_modules/pdfjs-dist/iccs           /usr/share/nginx/html/vendor/pdfjs/iccs
COPY --from=vendor /build/node_modules/pdf-lib/dist/pdf-lib.esm.min.js     /usr/share/nginx/html/vendor/pdf-lib/pdf-lib.js

USER nginx
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1

ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
