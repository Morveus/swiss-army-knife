/* Origine et version des données de numérotation. Ce fichier tient en
   quelques lignes et arrive avec l'outil : d'où viennent les tables, de
   quand elles datent et jusqu'où elles engagent, tout cela s'affiche sans
   avoir à charger la table elle-même (`phone-data.js`, importée au premier
   besoin réel).

   Ce qui est embarqué, et rien d'autre : la liste des indicatifs de pays de
   la recommandation E.164, et pour une quarantaine de plans nationaux les
   longueurs, le préfixe interurbain et les préfixes de service. L'attribution
   fine d'un bloc à un opérateur, elle, n'est dans aucun fichier d'ici : elle
   changerait toutes les semaines et demanderait le réseau. */

export const PLAN_META = {
  /* Les indicatifs viennent du bulletin d'exploitation de l'UIT (liste des
     indicatifs de pays attribués, recommandation E.164) ; les règles
     nationales, des plans publiés par les régulateurs (ARCEP, IBPT, OFCOM,
     BNetzA, Ofcom, NANPA, ACMA…). */
  source: 'ITU-T E.164 assigned country codes + published national numbering plans',
  license: 'Factual assignment records, freely redistributable',
  version: '2026-08-31',
};

export default PLAN_META;
