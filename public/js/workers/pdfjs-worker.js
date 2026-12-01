/* Relais vers le worker de pdf.js.

   Deux raisons d'exister, et aucune n'est cosmétique :

   - La CSP porte `require-trusted-types-for 'script'` : `new Worker(url)` veut
     un `TrustedScriptURL`. La politique `sak-scripts` (js/trusted.js) n'accepte
     que les points d'entrée du dépôt, pas un chemin de `/vendor/`. Ce fichier
     est donc le point d'entrée, et le moteur vendorisé est *importé*, pas
     construit : un import statique n'est pas un puits d'URL de script.

   - L'import est statique, et il doit le rester. Le worker de pdf.js installe
     son `onmessage` dans un bloc statique, à l'évaluation du module. Un
     `await import(…)` rendrait la main à la boucle d'événements avant cette
     installation, et le premier message posté par le fil principal
     (« configure ») serait perdu : le document resterait en chargement pour
     toujours. C'est le piège que le relais de ffmpeg.wasm contourne avec une
     file d'attente ; ici, l'import statique le ferme d'entrée. */

import '/vendor/pdfjs/pdf.worker.js';
