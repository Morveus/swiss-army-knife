/* Tables de numérotation embarquées.
 *
 * Ce module ne contient que des données — aucune logique, aucun DOM, aucun
 * accès réseau. Il est importé à la demande par `phone.js` : la page d'accueil
 * et les autres outils ne le voient jamais passer.
 *
 * Trois tables, et deux niveaux de certitude assumés :
 *
 *   CODES  la liste des indicatifs de pays de la recommandation E.164. Elle
 *          dit à quel(s) territoire(s) mène un indicatif, rien de plus. Un
 *          indicatif absent de cette table n'est attribué à personne.
 *
 *   PLANS  pour les plans nationaux dont les règles sont publiques et
 *          stables : longueur du numéro, préfixe interurbain, découpage
 *          d'affichage et préfixes de service. Chaque plan annonce sa propre
 *          fiabilité (`confidence`), parce qu'un plan national bouge et que
 *          l'outil n'a pas à faire croire l'inverse.
 *
 *   NANP_AREAS  dans la zone +1, l'indicatif de pays ne dit rien du
 *          territoire : c'est l'indicatif régional qui le porte.
 *
 * Un plan porte :
 *   trunk        préfixe interurbain à retirer en lecture nationale, ou null
 *                quand le plan n'en a pas (Italie, Espagne, Danemark…).
 *   idd          préfixe de sortie international, pour lire un « 00 33 … ».
 *   len          longueurs acceptées du numéro national significatif.
 *   masks        découpage d'affichage par longueur ; « # » = un chiffre.
 *   ndc          règles de découpe de l'indicatif régional, préfixe le plus
 *                long d'abord ; absentes quand il n'est pas identifiable.
 *   types        règles de type, données par préfixe (et parfois par
 *                longueur). Le préfixe le plus long l'emporte.
 *   confidence   'high' quand ces règles sont celles du régulateur et
 *                suffisent à trancher ; 'medium' quand elles couvrent le cas
 *                courant mais pas tous les blocs.
 *
 * Les types employés : fixed, mobile, fixedOrMobile (plans où rien dans le
 * numéro ne les sépare — Amérique du Nord, Danemark, Mexique), tollFree,
 * premium, shared, voip, pager, personal, satellite, machine.
 */

/** Indicatifs E.164. La recherche prend le préfixe le plus long : `212`
    (Maroc) est donc trouvé avant `21`, qui n'est attribué à personne. */
export const CODES = [
  ['1', ['US', 'CA']],

  ['20', ['EG']], ['211', ['SS']], ['212', ['MA', 'EH']], ['213', ['DZ']],
  ['216', ['TN']], ['218', ['LY']], ['220', ['GM']], ['221', ['SN']],
  ['222', ['MR']], ['223', ['ML']], ['224', ['GN']], ['225', ['CI']],
  ['226', ['BF']], ['227', ['NE']], ['228', ['TG']], ['229', ['BJ']],
  ['230', ['MU']], ['231', ['LR']], ['232', ['SL']], ['233', ['GH']],
  ['234', ['NG']], ['235', ['TD']], ['236', ['CF']], ['237', ['CM']],
  ['238', ['CV']], ['239', ['ST']], ['240', ['GQ']], ['241', ['GA']],
  ['242', ['CG']], ['243', ['CD']], ['244', ['AO']], ['245', ['GW']],
  ['246', ['IO']], ['247', ['AC']], ['248', ['SC']], ['249', ['SD']],
  ['250', ['RW']], ['251', ['ET']], ['252', ['SO']], ['253', ['DJ']],
  ['254', ['KE']], ['255', ['TZ']], ['256', ['UG']], ['257', ['BI']],
  ['258', ['MZ']], ['260', ['ZM']], ['261', ['MG']], ['262', ['RE', 'YT']],
  ['263', ['ZW']], ['264', ['NA']], ['265', ['MW']], ['266', ['LS']],
  ['267', ['BW']], ['268', ['SZ']], ['269', ['KM']], ['27', ['ZA']],
  ['290', ['SH']], ['291', ['ER']], ['297', ['AW']], ['298', ['FO']],
  ['299', ['GL']],

  ['30', ['GR']], ['31', ['NL']], ['32', ['BE']], ['33', ['FR']],
  ['34', ['ES']], ['350', ['GI']], ['351', ['PT']], ['352', ['LU']],
  ['353', ['IE']], ['354', ['IS']], ['355', ['AL']], ['356', ['MT']],
  ['357', ['CY']], ['358', ['FI']], ['359', ['BG']], ['36', ['HU']],
  ['370', ['LT']], ['371', ['LV']], ['372', ['EE']], ['373', ['MD']],
  ['374', ['AM']], ['375', ['BY']], ['376', ['AD']], ['377', ['MC']],
  ['378', ['SM']], ['379', ['VA']], ['380', ['UA']], ['381', ['RS']],
  ['382', ['ME']], ['383', ['XK']], ['385', ['HR']], ['386', ['SI']],
  ['387', ['BA']], ['389', ['MK']], ['39', ['IT', 'VA']], ['40', ['RO']],
  ['41', ['CH']], ['420', ['CZ']], ['421', ['SK']], ['423', ['LI']],
  ['43', ['AT']], ['44', ['GB', 'GG', 'IM', 'JE']], ['45', ['DK']],
  ['46', ['SE']], ['47', ['NO', 'SJ']], ['48', ['PL']], ['49', ['DE']],

  ['500', ['FK']], ['501', ['BZ']], ['502', ['GT']], ['503', ['SV']],
  ['504', ['HN']], ['505', ['NI']], ['506', ['CR']], ['507', ['PA']],
  ['508', ['PM']], ['509', ['HT']], ['51', ['PE']], ['52', ['MX']],
  ['53', ['CU']], ['54', ['AR']], ['55', ['BR']], ['56', ['CL']],
  ['57', ['CO']], ['58', ['VE']], ['590', ['GP', 'BL', 'MF']],
  ['591', ['BO']], ['592', ['GY']], ['593', ['EC']], ['594', ['GF']],
  ['595', ['PY']], ['596', ['MQ']], ['597', ['SR']], ['598', ['UY']],
  ['599', ['CW', 'BQ']],

  ['60', ['MY']], ['61', ['AU', 'CC', 'CX']], ['62', ['ID']], ['63', ['PH']],
  ['64', ['NZ']], ['65', ['SG']], ['66', ['TH']], ['670', ['TL']],
  ['672', ['NF']], ['673', ['BN']], ['674', ['NR']], ['675', ['PG']],
  ['676', ['TO']], ['677', ['SB']], ['678', ['VU']], ['679', ['FJ']],
  ['680', ['PW']], ['681', ['WF']], ['682', ['CK']], ['683', ['NU']],
  ['685', ['WS']], ['686', ['KI']], ['687', ['NC']], ['688', ['TV']],
  ['689', ['PF']], ['690', ['TK']], ['691', ['FM']], ['692', ['MH']],

  ['7', ['RU', 'KZ']],

  ['800', []], ['808', []], ['81', ['JP']], ['82', ['KR']], ['84', ['VN']],
  ['850', ['KP']], ['852', ['HK']], ['853', ['MO']], ['855', ['KH']],
  ['856', ['LA']], ['86', ['CN']], ['870', []], ['878', []], ['880', ['BD']],
  ['881', []], ['882', []], ['883', []], ['886', ['TW']], ['888', []],

  ['90', ['TR']], ['91', ['IN']], ['92', ['PK']], ['93', ['AF']],
  ['94', ['LK']], ['95', ['MM']], ['960', ['MV']], ['961', ['LB']],
  ['962', ['JO']], ['963', ['SY']], ['964', ['IQ']], ['965', ['KW']],
  ['966', ['SA']], ['967', ['YE']], ['968', ['OM']], ['970', ['PS']],
  ['971', ['AE']], ['972', ['IL']], ['973', ['BH']], ['974', ['QA']],
  ['975', ['BT']], ['976', ['MN']], ['977', ['NP']], ['979', []],
  ['98', ['IR']], ['991', []], ['992', ['TJ']], ['993', ['TM']],
  ['994', ['AZ']], ['995', ['GE']], ['996', ['KG']], ['998', ['UZ']],
];

/** Zone 1 : l'indicatif de pays est `1` pour tout le monde, et c'est
    l'indicatif régional qui dit le territoire. Les régions listées ici sont
    celles qui ne sont ni les États-Unis ni le Canada — ces deux-là partagent
    des centaines d'indicatifs régionaux qu'aucune table courte ne résume. */
export const NANP_AREAS = [
  ['242', 'BS'], ['246', 'BB'], ['264', 'AI'], ['268', 'AG'], ['284', 'VG'],
  ['340', 'VI'], ['345', 'KY'], ['441', 'BM'], ['473', 'GD'], ['649', 'TC'],
  ['658', 'JM'], ['664', 'MS'], ['670', 'MP'], ['671', 'GU'], ['684', 'AS'],
  ['721', 'SX'], ['758', 'LC'], ['767', 'DM'], ['784', 'VC'], ['787', 'PR'],
  ['809', 'DO'], ['829', 'DO'], ['849', 'DO'], ['868', 'TT'], ['869', 'KN'],
  ['876', 'JM'], ['939', 'PR'],
];

/** Indicatifs sans territoire : leur nature *est* le service rendu. */
export const GLOBAL_SERVICES = [
  ['800', 'tollFree'],   // numéro vert universel (UIFN)
  ['808', 'shared'],     // service à coûts partagés
  ['870', 'satellite'],  // Inmarsat
  ['878', 'personal'],   // numérotation personnelle universelle
  ['881', 'satellite'],  // systèmes mobiles par satellite
  ['882', 'machine'],    // réseaux internationaux
  ['883', 'machine'],    // réseaux internationaux
  ['888', 'shared'],     // secours en cas de catastrophe
  ['979', 'premium'],    // international à revenus partagés
  ['991', 'machine'],    // essais d'un service public international
];

/** Plans nationaux, donnés en paires `[indicatif, plan]`. Une liste, et non
    un objet littéral : rien de ce qui vient d'ici ne devient une clé d'objet
    par accident, et l'ordre d'écriture reste lisible. */
export const PLANS = [
  /* Amérique du Nord (NANP). Rien dans le numéro ne sépare un fixe d'un
     mobile : le dire serait inventer. */
  ['1', {
    /* Le « 1 » se compose, mais ne s'écrit pas dans la forme nationale
       usuelle : (212) 555-0199, pas 1 (212) 555-0199. */
    trunk: '1', trunkInNational: false, idd: '011', len: [10],
    masks: { 10: '(###) ###-####' },
    ndc: [{ prefix: '', len: 3 }],
    types: [
      { type: 'tollFree', prefixes: ['800', '833', '844', '855', '866', '877', '888'] },
      { type: 'premium', prefixes: ['900', '976'] },
      { type: 'fixedOrMobile', prefixes: [''] },
    ],
    confidence: 'high',
  }],

  ['20', { // Égypte
    trunk: '0', idd: '00', len: [8, 9, 10],
    types: [
      { type: 'mobile', prefixes: ['10', '11', '12', '15'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['27', { // Afrique du Sud
    trunk: '0', idd: '00', len: [9], masks: { 9: '## ### ####' },
    ndc: [{ prefix: '', len: 2 }],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'shared', prefixes: ['86', '87'] },
      { type: 'mobile', prefixes: ['6', '7', '8'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4', '5'] },
    ],
    confidence: 'high',
  }],

  ['30', { // Grèce
    trunk: null, idd: '00', len: [10], masks: { 10: '### ### ####' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'mobile', prefixes: ['68', '69'] },
      { type: 'fixed', prefixes: ['2'] },
    ],
    confidence: 'high',
  }],

  ['31', { // Pays-Bas
    trunk: '0', idd: '00', len: [9],
    ndc: [
      { prefix: '10', len: 2 }, { prefix: '13', len: 2 }, { prefix: '15', len: 2 },
      { prefix: '20', len: 2 }, { prefix: '23', len: 2 }, { prefix: '24', len: 2 },
      { prefix: '26', len: 2 }, { prefix: '30', len: 2 }, { prefix: '33', len: 2 },
      { prefix: '35', len: 2 }, { prefix: '36', len: 2 }, { prefix: '38', len: 2 },
      { prefix: '40', len: 2 }, { prefix: '43', len: 2 }, { prefix: '45', len: 2 },
      { prefix: '46', len: 2 }, { prefix: '50', len: 2 }, { prefix: '53', len: 2 },
      { prefix: '55', len: 2 }, { prefix: '58', len: 2 }, { prefix: '70', len: 2 },
      { prefix: '71', len: 2 }, { prefix: '72', len: 2 }, { prefix: '73', len: 2 },
      { prefix: '74', len: 2 }, { prefix: '75', len: 2 }, { prefix: '76', len: 2 },
      { prefix: '77', len: 2 }, { prefix: '78', len: 2 }, { prefix: '79', len: 2 },
      { prefix: '', len: 3 },
    ],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['90', '906', '909'] },
      { type: 'mobile', prefixes: ['6'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4', '5', '7'] },
    ],
    confidence: 'high',
  }],

  ['32', { // Belgique
    trunk: '0', idd: '00', len: [8, 9],
    /* Les zones à un chiffre sont Bruxelles (2), Anvers (3), Liège (4) et
       Gand (9) ; le mobile est un 4 suivi de 6 à 9, et son indicatif tient
       sur trois chiffres. Le mobile passe donc avant Liège. */
    ndc: [
      { prefix: '46', len: 3 }, { prefix: '47', len: 3 },
      { prefix: '48', len: 3 }, { prefix: '49', len: 3 },
      { prefix: '2', len: 1 }, { prefix: '3', len: 1 },
      { prefix: '4', len: 1 }, { prefix: '9', len: 1 },
      { prefix: '', len: 2 },
    ],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['70', '90'] },
      { type: 'mobile', prefixes: ['46', '47', '48', '49'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] },
    ],
    confidence: 'high',
  }],

  ['33', { // France
    trunk: '0', idd: '00', len: [9], masks: { 9: '# ## ## ## ##' },
    ndc: [{ prefix: '', len: 1 }],
    types: [
      { type: 'tollFree', prefixes: ['800', '801', '802', '803', '804', '805', '809'] },
      { type: 'shared', prefixes: ['806', '807', '808'] },
      { type: 'premium', prefixes: ['81', '82', '89'] },
      { type: 'mobile', prefixes: ['6', '7'] },
      { type: 'voip', prefixes: ['9'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4', '5'] },
    ],
    confidence: 'high',
  }],

  ['34', { // Espagne
    trunk: null, idd: '00', len: [9], masks: { 9: '### ## ## ##' },
    types: [
      { type: 'tollFree', prefixes: ['900'] },
      { type: 'shared', prefixes: ['901', '902', '905'] },
      { type: 'premium', prefixes: ['803', '806', '807', '907'] },
      { type: 'mobile', prefixes: ['6', '7'] },
      { type: 'fixed', prefixes: ['8', '9'] },
    ],
    confidence: 'high',
  }],

  ['36', { // Hongrie
    trunk: '06', idd: '00', len: [8, 9],
    types: [
      { type: 'tollFree', prefixes: ['80'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'mobile', prefixes: ['20', '30', '31', '50', '70'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['39', { // Italie : le zéro initial fait partie du numéro, il ne se retire pas.
    trunk: null, idd: '00', len: [6, 7, 8, 9, 10, 11],
    types: [
      { type: 'tollFree', prefixes: ['80'] },
      { type: 'premium', prefixes: ['89', '899', '144', '166'] },
      { type: 'mobile', prefixes: ['3'] },
      { type: 'fixed', prefixes: ['0'] },
    ],
    confidence: 'high',
  }],

  ['40', { // Roumanie
    trunk: '0', idd: '00', len: [9], masks: { 9: '### ### ###' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'mobile', prefixes: ['7'] },
      { type: 'fixed', prefixes: ['2', '3'] },
    ],
    confidence: 'high',
  }],

  ['41', { // Suisse
    trunk: '0', idd: '00', len: [9], masks: { 9: '## ### ## ##' },
    ndc: [{ prefix: '', len: 2 }],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'shared', prefixes: ['84'] },
      { type: 'premium', prefixes: ['900', '901', '906'] },
      { type: 'mobile', prefixes: ['74', '75', '76', '77', '78', '79'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5', '6', '7', '8', '9'] },
    ],
    confidence: 'high',
  }],

  ['43', { // Autriche
    trunk: '0', idd: '00', len: [7, 8, 9, 10, 11, 12, 13],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['900', '930', '939'] },
      { type: 'mobile', prefixes: ['65', '66', '67', '68', '69'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['44', { // Royaume-Uni
    trunk: '0', idd: '00', len: [9, 10],
    ndc: [
      { prefix: '20', len: 2 }, { prefix: '23', len: 2 }, { prefix: '24', len: 2 },
      { prefix: '28', len: 2 }, { prefix: '29', len: 2 },
      { prefix: '113', len: 3 }, { prefix: '114', len: 3 }, { prefix: '115', len: 3 },
      { prefix: '116', len: 3 }, { prefix: '117', len: 3 }, { prefix: '118', len: 3 },
      { prefix: '121', len: 3 }, { prefix: '131', len: 3 }, { prefix: '141', len: 3 },
      { prefix: '151', len: 3 }, { prefix: '161', len: 3 }, { prefix: '191', len: 3 },
      { prefix: '7', len: 4 }, { prefix: '', len: 4 },
    ],
    types: [
      { type: 'tollFree', prefixes: ['80'] },
      { type: 'shared', prefixes: ['84', '87'] },
      { type: 'premium', prefixes: ['9'] },
      { type: 'personal', prefixes: ['70'] },
      { type: 'pager', prefixes: ['76'] },
      { type: 'voip', prefixes: ['56'] },
      { type: 'mobile', prefixes: ['71', '72', '73', '74', '75', '77', '78', '79'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '5'] },
    ],
    confidence: 'high',
  }],

  ['45', { // Danemark : huit chiffres, aucun découpage fixe/mobile lisible.
    trunk: null, idd: '00', len: [8], masks: { 8: '## ## ## ##' },
    types: [
      { type: 'tollFree', prefixes: ['80'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'fixedOrMobile', prefixes: [''] },
    ],
    confidence: 'high',
  }],

  ['46', { // Suède
    trunk: '0', idd: '00', len: [7, 8, 9],
    types: [
      { type: 'tollFree', prefixes: ['20'] },
      { type: 'premium', prefixes: ['9'] },
      { type: 'mobile', prefixes: ['70', '72', '73', '76', '79'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['47', { // Norvège
    trunk: null, idd: '00', len: [8], masks: { 8: '## ## ## ##' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['82', '829'] },
      { type: 'mobile', prefixes: ['4', '9'] },
      { type: 'fixed', prefixes: ['2', '3', '5', '6', '7'] },
    ],
    confidence: 'high',
  }],

  ['48', { // Pologne
    trunk: null, idd: '00', len: [9], masks: { 9: '### ### ###' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['70'] },
      {
        type: 'mobile',
        prefixes: ['45', '50', '51', '53', '57', '60', '66', '69', '72', '73', '78', '79', '88'],
      },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['49', { // Allemagne : longueurs très variables, indicatif régional de 2 à 5.
    trunk: '0', idd: '00', len: [6, 7, 8, 9, 10, 11, 12, 13],
    ndc: [
      { prefix: '30', len: 2 }, { prefix: '40', len: 2 }, { prefix: '69', len: 2 },
      { prefix: '89', len: 2 },
      { prefix: '15', len: 4 }, { prefix: '16', len: 4 }, { prefix: '17', len: 4 },
      { prefix: '', len: 4 },
    ],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'shared', prefixes: ['180'] },
      { type: 'premium', prefixes: ['900'] },
      { type: 'mobile', prefixes: ['15', '16', '17'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5', '6', '7', '8', '9'] },
    ],
    confidence: 'medium',
  }],

  ['51', { // Pérou
    trunk: '0', idd: '00', len: [8, 9],
    types: [
      { type: 'mobile', prefixes: ['9'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['52', { // Mexique : plus de préfixe mobile depuis 2019.
    trunk: null, idd: '00', len: [10], masks: { 10: '## #### ####' },
    ndc: [
      { prefix: '55', len: 2 }, { prefix: '33', len: 2 }, { prefix: '81', len: 2 },
      { prefix: '', len: 3 },
    ],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['900'] },
      { type: 'fixedOrMobile', prefixes: [''] },
    ],
    confidence: 'high',
  }],

  ['54', { // Argentine
    trunk: '0', idd: '00', len: [10, 11],
    types: [
      { type: 'mobile', prefixes: ['9'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['55', { // Brésil : le neuvième chiffre distingue le mobile du fixe.
    trunk: '0', trunkInNational: false, idd: '00', len: [10, 11],
    masks: { 10: '(##) ####-####', 11: '(##) #####-####' },
    ndc: [{ prefix: '', len: 2 }],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'mobile', prefixes: [''], len: [11] },
      { type: 'fixed', prefixes: [''], len: [10] },
    ],
    confidence: 'high',
  }],

  ['56', { // Chili
    trunk: null, idd: '00', len: [9],
    types: [
      { type: 'mobile', prefixes: ['9'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5', '6', '7'] },
    ],
    confidence: 'medium',
  }],

  ['57', { // Colombie
    trunk: null, idd: '00', len: [8, 10],
    types: [
      { type: 'mobile', prefixes: ['3'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['61', { // Australie
    trunk: '0', idd: '0011', len: [9], masks: { 9: '# #### ####' },
    ndc: [{ prefix: '', len: 1 }],
    types: [
      { type: 'tollFree', prefixes: ['1800'] },
      { type: 'premium', prefixes: ['190'] },
      { type: 'mobile', prefixes: ['4'] },
      { type: 'fixed', prefixes: ['2', '3', '7', '8'] },
    ],
    confidence: 'high',
  }],

  ['64', { // Nouvelle-Zélande
    trunk: '0', idd: '00', len: [8, 9, 10],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['900'] },
      { type: 'mobile', prefixes: ['2'] },
      { type: 'fixed', prefixes: ['3', '4', '6', '7', '9'] },
    ],
    confidence: 'medium',
  }],

  ['65', { // Singapour
    trunk: null, idd: '000', len: [8], masks: { 8: '#### ####' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'mobile', prefixes: ['8', '9'] },
      { type: 'fixed', prefixes: ['3', '6'] },
    ],
    confidence: 'high',
  }],

  ['7', { // Russie et Kazakhstan
    trunk: '8', idd: '810', len: [10], masks: { 10: '### ###-##-##' },
    ndc: [{ prefix: '', len: 3 }],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['809'] },
      { type: 'mobile', prefixes: ['9'] },
      { type: 'fixed', prefixes: ['3', '4', '8'] },
    ],
    confidence: 'medium',
  }],

  ['81', { // Japon
    trunk: '0', idd: '010', len: [9, 10],
    types: [
      { type: 'tollFree', prefixes: ['120', '800'] },
      { type: 'premium', prefixes: ['990'] },
      { type: 'mobile', prefixes: ['70', '80', '90'] },
      { type: 'voip', prefixes: ['50'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] },
    ],
    confidence: 'medium',
  }],

  ['82', { // Corée du Sud
    trunk: '0', idd: '00', len: [8, 9, 10],
    types: [
      { type: 'tollFree', prefixes: ['80'] },
      { type: 'mobile', prefixes: ['1'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5', '6'] },
    ],
    confidence: 'medium',
  }],

  ['86', { // Chine
    trunk: '0', idd: '00', len: [10, 11, 12],
    types: [
      { type: 'tollFree', prefixes: ['800', '400'] },
      { type: 'mobile', prefixes: ['1'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5', '6', '7', '8', '9'] },
    ],
    confidence: 'medium',
  }],

  ['90', { // Turquie
    trunk: '0', idd: '00', len: [10], masks: { 10: '### ### ## ##' },
    ndc: [{ prefix: '', len: 3 }],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['900'] },
      { type: 'mobile', prefixes: ['5'] },
      { type: 'fixed', prefixes: ['2', '3', '4'] },
    ],
    confidence: 'high',
  }],

  ['91', { // Inde
    trunk: '0', idd: '00', len: [10], masks: { 10: '##### #####' },
    types: [
      { type: 'tollFree', prefixes: ['1800'] },
      { type: 'mobile', prefixes: ['6', '7', '8', '9'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4', '5'] },
    ],
    confidence: 'high',
  }],

  ['212', { // Maroc
    trunk: '0', idd: '00', len: [9], masks: { 9: '### ## ## ##' },
    types: [
      { type: 'tollFree', prefixes: ['80'] },
      { type: 'premium', prefixes: ['89'] },
      { type: 'mobile', prefixes: ['6', '7'] },
      { type: 'fixed', prefixes: ['5'] },
    ],
    confidence: 'high',
  }],

  ['213', { // Algérie
    trunk: '0', idd: '00', len: [8, 9],
    types: [
      { type: 'mobile', prefixes: ['5', '6', '7'] },
      { type: 'fixed', prefixes: ['1', '2', '3', '4'] },
    ],
    confidence: 'medium',
  }],

  ['216', { // Tunisie
    trunk: null, idd: '00', len: [8], masks: { 8: '## ### ###' },
    types: [
      { type: 'premium', prefixes: ['88'] },
      { type: 'mobile', prefixes: ['2', '4', '5', '9'] },
      { type: 'fixed', prefixes: ['3', '7', '8'] },
    ],
    confidence: 'medium',
  }],

  ['221', { // Sénégal
    trunk: null, idd: '00', len: [9], masks: { 9: '## ### ## ##' },
    types: [
      { type: 'mobile', prefixes: ['7'] },
      { type: 'fixed', prefixes: ['3'] },
    ],
    confidence: 'medium',
  }],

  ['225', { // Côte d'Ivoire
    trunk: null, idd: '00', len: [10],
    types: [
      { type: 'mobile', prefixes: ['0', '4', '5', '7'] },
      { type: 'fixed', prefixes: ['2', '3'] },
    ],
    confidence: 'medium',
  }],

  ['237', { // Cameroun
    trunk: null, idd: '00', len: [9],
    types: [
      { type: 'mobile', prefixes: ['6'] },
      { type: 'fixed', prefixes: ['2'] },
    ],
    confidence: 'medium',
  }],

  ['262', { // La Réunion, Mayotte
    trunk: '0', idd: '00', len: [9], masks: { 9: '### ## ## ##' },
    types: [
      { type: 'mobile', prefixes: ['69'] },
      { type: 'fixed', prefixes: ['26', '63'] },
    ],
    confidence: 'medium',
  }],

  ['351', { // Portugal
    trunk: null, idd: '00', len: [9], masks: { 9: '### ### ###' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'shared', prefixes: ['808', '809'] },
      { type: 'premium', prefixes: ['760', '761', '762', '880', '884', '885'] },
      { type: 'mobile', prefixes: ['91', '92', '93', '96'] },
      { type: 'fixed', prefixes: ['2'] },
    ],
    confidence: 'high',
  }],

  ['352', { // Luxembourg : longueur très variable, pas de préfixe interurbain.
    trunk: null, idd: '00', len: [4, 5, 6, 7, 8, 9, 10, 11],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'mobile', prefixes: ['62', '65', '66', '68', '69'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['353', { // Irlande
    trunk: '0', idd: '00', len: [7, 8, 9],
    types: [
      { type: 'tollFree', prefixes: ['1800'] },
      { type: 'premium', prefixes: ['15'] },
      { type: 'mobile', prefixes: ['82', '83', '85', '86', '87', '88', '89'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['358', { // Finlande
    trunk: '0', idd: '00', len: [5, 6, 7, 8, 9, 10, 11, 12],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['600', '700'] },
      { type: 'mobile', prefixes: ['4', '50'] },
      { type: 'fixed', prefixes: [''] },
    ],
    confidence: 'medium',
  }],

  ['377', { // Monaco
    trunk: null, idd: '00', len: [8], masks: { 8: '## ## ## ##' },
    types: [
      { type: 'mobile', prefixes: ['4', '6'] },
      { type: 'fixed', prefixes: ['9'] },
    ],
    confidence: 'medium',
  }],

  ['420', { // Tchéquie
    trunk: null, idd: '00', len: [9], masks: { 9: '### ### ###' },
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'mobile', prefixes: ['60', '70', '72', '73', '77', '79'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5'] },
    ],
    confidence: 'high',
  }],

  ['421', { // Slovaquie
    trunk: '0', idd: '00', len: [9],
    types: [
      { type: 'tollFree', prefixes: ['800'] },
      { type: 'premium', prefixes: ['90'] },
      { type: 'mobile', prefixes: ['9'] },
      { type: 'fixed', prefixes: ['2', '3', '4', '5'] },
    ],
    confidence: 'medium',
  }],
];
