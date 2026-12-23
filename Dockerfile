# Only the app files go into the image (no .git, .env, compose or README served).
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html util.js api.js core.js lines.js ride.js platforms.json stations.json views.js interact.js app.css sw.js manifest.webmanifest icon.svg icon-192.png icon-512.png /usr/share/nginx/html/
COPY vendor /usr/share/nginx/html/vendor
# Stamp a build version into the file links, so every deploy gets new URLs (beats Cloudflare and browser caches).
RUN V=$(date +%s) && sed -i "s/__V__/$V/g" /usr/share/nginx/html/index.html /usr/share/nginx/html/sw.js
