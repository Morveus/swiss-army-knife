/* ffmpeg.wasm's worker, wrapped so that it has a Trusted Types policy.

   Trusted Types policies belong to a realm, not to a page: the `default`
   policy installed by the document does not exist inside a worker. The
   multi-threaded core spawns its own pthread workers from in there, and under
   `require-trusted-types-for 'script'` every one of those `new Worker()`
   calls is blocked — the video splitter fails while the rest of the
   application works.

   So we hand ffmpeg this module as its `classWorkerURL` instead of its own
   worker. Importing `trusted.js` installs the policies in this realm; only
   then do we load the real worker. That import must stay dynamic: a static
   one would be hoisted above the policy, which is precisely the bug.

   Being dynamic, it yields to the event loop. `FFmpeg.load()` posts its LOAD
   message as soon as it has constructed the worker, that is before ffmpeg's
   own `self.onmessage` exists — the message would be delivered to nobody and
   the load would hang for ever. Hence the queue below, replayed once ffmpeg
   is listening. */

import '../trusted.js';

const queued = [];
const hold = (e) => queued.push(e);
self.addEventListener('message', hold);

await import('/vendor/ffmpeg/worker.js');

self.removeEventListener('message', hold);
for (const e of queued) {
  self.dispatchEvent(new MessageEvent('message', { data: e.data, ports: e.ports }));
}
