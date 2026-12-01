/* The melody library shipped with the RTTTL tool. Embedded in the module:
   nothing is fetched, here as everywhere else in this application.

   ## What is in it, and why nothing else is

   A ringtone library is a copyright trap. The famous RTTTL collections that
   circulate online are, for the most part, arrangements of tunes still under
   copyright — a film theme or a video-game jingle does not become free
   because someone retyped it as thirty commas.

   So the rule here, decided when the tool was written rather than at review
   time, is narrow and mechanical:

   - **Public-domain compositions** — the composer died more than seventy
     years ago. Beethoven, Mozart, Rossini, Offenbach, Wagner, Grieg,
     Pachelbel, Joplin, Tárrega.
   - **Traditional and folk tunes**, with no identified author: nursery
     rhymes, carols, `Korobeïniki`.
   - **Test melodies** written for this tool: scales, durations, octaves,
     rests. They are the ones that actually matter for debugging a parser or a
     buzzer.

   And what is *deliberately absent*, however much it belongs to the format's
   folklore: the Imperial March, Axel F, the Mission Impossible theme, the
   Pac-Man jingle. All four are protected works.

   `Gran Vals` deserves its own line. The phrase everybody knows as the "Nokia
   Tune" is thirteen notes of Francisco Tárrega's *Gran Vals* (1902) — the
   composition is public domain, and it is under that name that it is listed.
   The Nokia arrangement, itself a registered trademark, is not what is
   shipped here.

   Every entry is written in the canonical form the tool itself produces, and
   a test replays each one through the parser: an entry that no longer reads
   cleanly fails the suite. */

/**
 * @typedef {object} Melody
 * @property {string}  id      stable identifier, used by the picker
 * @property {string=} name    proper noun, identical in every language
 * @property {string=} nameKey i18n key, for the entries whose name translates
 * @property {'test'|'classical'|'folk'} group
 * @property {string}  rtttl
 */

/** @type {ReadonlyArray<Melody>} */
export const MELODIES = Object.freeze([
  /* ------------------------------- Test tunes ------------------------------ */
  { id: 'scale', nameKey: 'rtttl.mel.scale', group: 'test', rtttl: 'Gamme:d=8,o=5,b=120:c,d,e,f,g,a,b,c6' },
  { id: 'chromatic', nameKey: 'rtttl.mel.chromatic', group: 'test', rtttl: 'Chroma:d=16,o=5,b=120:c,c#,d,d#,e,f,f#,g,g#,a,a#,b,c6' },
  { id: 'arpeggio', nameKey: 'rtttl.mel.arpeggio', group: 'test', rtttl: 'Arpege:d=8,o=5,b=140:c,e,g,c6,g,e,c' },
  { id: 'durations', nameKey: 'rtttl.mel.durations', group: 'test', rtttl: 'Durees:d=4,o=5,b=100:1c,2c,c,8c,16c,32c,c.,8c.' },
  { id: 'octaves', nameKey: 'rtttl.mel.octaves', group: 'test', rtttl: 'Octaves:d=8,o=4,b=140:c,c5,c6,c7,c6,c5,c' },
  { id: 'rests', nameKey: 'rtttl.mel.rests', group: 'test', rtttl: 'Silences:d=4,o=5,b=120:c,p,c,p,8c,8p,8c,8p,2c' },
  { id: 'beeps', nameKey: 'rtttl.mel.beeps', group: 'test', rtttl: 'Bips:d=16,o=6,b=120:c,p,c,p,4p,c,p,c' },
  { id: 'siren', nameKey: 'rtttl.mel.siren', group: 'test', rtttl: 'Sirene:d=16,o=5,b=180:c,e,g,c6,g,e,c,e,g,c6,g,e,c' },

  /* ----------------------------- Public domain ---------------------------- */
  { id: 'gran-vals', name: 'Gran Vals (Tárrega, 1902)', group: 'classical', rtttl: 'GranVals:d=4,o=5,b=125:8e6,8d6,f#,g#,8c#6,8b,d,e,8b,8a,c#,e,2a' },
  { id: 'ode-to-joy', name: 'Ode to Joy (Beethoven)', group: 'classical', rtttl: 'OdeJoy:d=4,o=5,b=100:e,e,f,g,g,f,e,d,c,c,d,e,e.,8d,2d,e,e,f,g,g,f,e,d,c,c,d,e,d.,8c,2c' },
  { id: 'fur-elise', name: 'Für Elise (Beethoven)', group: 'classical', rtttl: 'FurElise:d=8,o=5,b=125:e6,d#6,e6,d#6,e6,b,d6,c6,4a,p,c,e,a,4b,p,e,g#,b,4c6,p,e,e6,d#6,e6,d#6,e6,b,d6,c6,4a,p,c,e,a,4b,p,e,c6,b,2a' },
  { id: 'turkish-march', name: 'Rondo alla Turca (Mozart)', group: 'classical', rtttl: 'Turca:d=8,o=5,b=140:b,a,g#,a,4c6,p,d6,c6,b,c6,4e6,p,f6,e6,d#6,e6,b6,a6,g#6,a6,b6,a6,g#6,a6,2c7' },
  { id: 'kleine-nachtmusik', name: 'Eine kleine Nachtmusik (Mozart)', group: 'classical', rtttl: 'KleineN:d=4,o=5,b=140:g,d,g,d,8g,8d,8g,8b,2d6,c6,a,c6,a,8c6,8a,8f#,8a,2d' },
  { id: 'william-tell', name: 'William Tell Overture (Rossini)', group: 'classical', rtttl: 'WillTell:d=8,o=5,b=180:16c,16c,c,16c,16c,c,16c,16c,c,e,g,16c,16c,c,16c,16c,c,16c,16c,c,e,g,16e,16e,e,16e,16e,e,16e,16e,e,g,2c6' },
  { id: 'can-can', name: 'Galop infernal (Offenbach)', group: 'classical', rtttl: 'CanCan:d=8,o=5,b=180:c6,g,4g,g#,a,a#,c6,a#,c6,4a,4f6,c6,4c6,c#6,d6,d#6,f6,d#6,f6,2d6' },
  { id: 'valkyries', name: 'Ride of the Valkyries (Wagner)', group: 'classical', rtttl: 'Walkyrie:d=8,o=5,b=120:16d,4g,16d,4a#,16d,4g,16d,4a#,16d,4d6,16d,4a#,2g,16d,4g,16d,4a#,16d,2g' },
  { id: 'mountain-king', name: 'In the Hall of the Mountain King (Grieg)', group: 'classical', rtttl: 'RoiMont:d=8,o=5,b=140:c,d,e,f,g,e,4g,g#,f,g#,4e,g#,4e,c,d,e,f,g,e,4g,d6,4b,g,4b,2g' },
  { id: 'pachelbel', name: 'Canon in D (Pachelbel)', group: 'classical', rtttl: 'Canon:d=4,o=5,b=100:f#6,e6,d6,c#6,b,a,b,c#6,d6,c#6,b,a,g,f#,g,e,2d' },
  { id: 'entertainer', name: 'The Entertainer (Joplin)', group: 'classical', rtttl: 'Enterta:d=4,o=5,b=140:8d,8d#,8e,c6,8e,c6,8e,2c6.,8c6,8d6,8d#6,8e6,8c6,8d6,e6,8b,d6,2c6' },
  { id: 'marseillaise', name: 'La Marseillaise (Rouget de Lisle)', group: 'classical', rtttl: 'Marseil:d=8,o=5,b=120:d,d,d,4g,4g,4a,4a,d6,d6,d6,4b,g,p,g,b,g,e,c6,4a,f#,p,d,4g,4g,4g,4a,4b' },

  /* -------------------------- Traditional and folk ------------------------ */
  { id: 'frere-jacques', name: 'Frère Jacques', group: 'folk', rtttl: 'FrereJ:d=4,o=5,b=120:c,d,e,c,c,d,e,c,e,f,2g,e,f,2g,8g,8a,8g,8f,e,c,8g,8a,8g,8f,e,c,c,g4,2c,c,g4,2c' },
  { id: 'au-clair-de-la-lune', name: 'Au clair de la lune', group: 'folk', rtttl: 'ClairLun:d=4,o=5,b=110:c,c,c,d,2e,2d,c,e,d,d,2c,c,c,c,d,2e,2d,c,e,d,d,2c' },
  { id: 'twinkle', name: 'Ah ! vous dirai-je, maman', group: 'folk', rtttl: 'Maman:d=4,o=5,b=110:c,c,g,g,a,a,2g,f,f,e,e,d,d,2c,g,g,f,f,e,e,2d,g,g,f,f,e,e,2d,c,c,g,g,a,a,2g,f,f,e,e,d,d,2c' },
  { id: 'jingle-bells', name: 'Jingle Bells', group: 'folk', rtttl: 'JingleB:d=8,o=5,b=140:e,e,4e,e,e,4e,e,g,c,d,2e,f,f,f,f,f,e,e,e,e,d,d,e,4d,4g' },
  { id: 'silent-night', name: 'Silent Night', group: 'folk', rtttl: 'DouceNui:d=4,o=5,b=100:8g.,16a,g,2e,8g.,16a,g,2e,2d6,d6,2b,2c6,c6,2g,2a,a,8c6.,16b,a,g.,8a,g,2e' },
  { id: 'auld-lang-syne', name: 'Auld Lang Syne', group: 'folk', rtttl: 'AuldLang:d=4,o=5,b=100:8c,f,8f.,16f,a,8g.,16f,g,8a.,16g,f,f,a,8c6.,16c6,d6,8c6.,16a,a,f,8g.,16f,g,8a.,16g,f,8d.,16d,c,f,2f' },
  { id: 'amazing-grace', name: 'Amazing Grace', group: 'folk', rtttl: 'AmazingG:d=4,o=5,b=90:8g,2c6,8e6,c6,2e6,2d6,2g,8g,2c6,8e6,c6,2e6,2d6,2c6' },
  { id: 'korobeiniki', name: 'Korobeïniki (Russian traditional)', group: 'folk', rtttl: 'Korobein:d=4,o=5,b=160:e6,8b,8c6,d6,8c6,8b,a,8a,8c6,e6,8d6,8c6,b,8b,8c6,d6,e6,c6,a,2a,8p,8d6,8f6,a6,8g6,8f6,e6,8e6,8c6,e6,8d6,8c6,b,8b,8c6,d6,e6,c6,a,2a' },
  { id: 'greensleeves', name: 'Greensleeves', group: 'folk', rtttl: 'GreenSlv:d=4,o=5,b=140:8g,2a#,c6,8d6.,16d#6,d6,8c6.,16a,f.,8g,a#,8c6.,16d6,c6,8a#.,16a,2g' },
  { id: 'london-bridge', name: 'London Bridge', group: 'folk', rtttl: 'LondonBr:d=4,o=5,b=130:8g,8a,g,f,8e,8f,g,8d,8e,f,8e,8f,2g' },
  { id: 'yankee-doodle', name: 'Yankee Doodle', group: 'folk', rtttl: 'YankeeD:d=8,o=5,b=140:c,c,d,e,c,e,d,4g4,c,c,d,e,4c,4b4,c,c,d,e,f,e,d,c,b4,g4,a4,b4,4c,4c' },
  { id: 'sur-le-pont', name: 'Sur le pont d’Avignon', group: 'folk', rtttl: 'PontAvig:d=8,o=5,b=130:c,c,c,c,4c,4d,4e,4c,4e,4d,4c,2p,c,c,c,c,4c,4d,4e,4d,2c' },
  { id: 'happy-birthday-fr', name: 'Joyeux anniversaire (traditional)', group: 'folk', rtttl: 'JoyeuxAn:d=4,o=5,b=125:8c.,16c,d,c,f,2e,8c.,16c,d,c,g,2f,8c.,16c,c6,a,f,e,d,8a#.,16a#,a,f,g,2f' },
]);

/** One melody by id, or `null`. Never used as an object key: no prototype trap. */
export function melodyById(id) {
  return MELODIES.find((m) => m.id === String(id)) || null;
}

/** The groups, in the order the picker shows them. */
export const GROUPS = Object.freeze(['test', 'classical', 'folk']);
