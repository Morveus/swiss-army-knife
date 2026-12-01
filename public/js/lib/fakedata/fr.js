/* Jeu de mots français du générateur de données factices.
   Chargé à la demande par `lib/fakedata.js` : ouvrir l'outil ne télécharge
   aucun jeu, en changer en télécharge exactement un — la même mécanique que
   les dictionnaires BIP-0039.

   Les prénoms et les noms sont des mots courants de la langue, pris pour leur
   fréquence : aucun ne désigne quelqu'un en particulier, et le tirage les
   recombine. Les communes et leurs codes postaux sont des données publiques
   (aucune adresse n'existe pour autant : le numéro et la voie sont tirés). */

const givenNames = [
  'Adèle', 'Adrien', 'Agathe', 'Alain', 'Alice', 'Amandine', 'Amélie', 'Anaïs',
  'André', 'Anne', 'Antoine', 'Arnaud', 'Aurélie', 'Axel', 'Baptiste', 'Benoît',
  'Bernard', 'Blandine', 'Brigitte', 'Bruno', 'Camille', 'Capucine', 'Cédric',
  'Céline', 'Charles', 'Chloé', 'Christelle', 'Christophe', 'Claire', 'Claude',
  'Clément', 'Colette', 'Corentin', 'Damien', 'Daniel', 'Delphine', 'Denis',
  'Didier', 'Dominique', 'Édouard', 'Élise', 'Élodie', 'Emma', 'Emmanuel',
  'Éric', 'Estelle', 'Étienne', 'Fabien', 'Fanny', 'Florence', 'Florian',
  'Franck', 'François', 'Gabriel', 'Gaëlle', 'Geneviève', 'Georges', 'Gérard',
  'Guillaume', 'Gwenaëlle', 'Hélène', 'Henri', 'Hugo', 'Inès', 'Isabelle',
  'Jacques', 'Jean', 'Jeanne', 'Jérôme', 'Joséphine', 'Julie', 'Julien',
  'Justine', 'Karine', 'Laetitia', 'Laurent', 'Léa', 'Léon', 'Lise', 'Louis',
  'Louise', 'Lucas', 'Lucie', 'Madeleine', 'Manon', 'Marc', 'Margaux', 'Marie',
  'Martin', 'Mathieu', 'Mathilde', 'Maxime', 'Michel', 'Morgane', 'Nathalie',
  'Nicolas', 'Noémie', 'Olivier', 'Pascal', 'Patrick', 'Paul', 'Pauline',
  'Philippe', 'Pierre', 'Quentin', 'Raphaël', 'Rémi', 'Renée', 'Robert',
  'Romain', 'Sandrine', 'Sébastien', 'Ségolène', 'Séverine', 'Simon', 'Sophie',
  'Stéphane', 'Sylvie', 'Thibault', 'Thierry', 'Thomas', 'Valentin', 'Valérie',
  'Vincent', 'Virginie', 'Xavier', 'Yann', 'Yves', 'Zoé',
];

const surnames = [
  'Alric', 'Aubert', 'Barbier', 'Baron', 'Baudry', 'Bernard', 'Berthier',
  'Bertrand', 'Blanchard', 'Boivin', 'Bonnet', 'Bourgeois', 'Boutin', 'Brun',
  'Cardin', 'Caron', 'Chartier', 'Chevalier', 'Clément', 'Colin', 'Collet',
  'Cordier', 'Coste', 'Dagorne', 'Dalmasso', 'Da Silva', 'Delaunay', 'Delorme',
  'Denis', 'Deschamps', 'Dubois', 'Duchêne', 'Dufour', 'Dumas', 'Dupont',
  'Durand', 'Duval', 'Fabre', 'Faure', 'Fernandez', 'Ferreira', 'Fontaine',
  'Fournier', 'Gaillard', 'Garcia', 'Garnier', 'Gauthier', 'Gerbaud', 'Girard',
  'Giraud', 'Gonzalez', 'Guérin', 'Guillot', 'Henry', 'Hubert', 'Humbert',
  'Jacquet', 'Jourdan', 'Klein', 'Lacroix', 'Lambert', 'Langlois', 'Laurent',
  'Lebrun', 'Leclerc', 'Lefebvre', 'Legrand', 'Lemaire', 'Lemoine', 'Leroy',
  'Lévêque', 'Louvet', 'Maillard', 'Marchand', 'Marchetti', 'Martin', 'Masson',
  'Mathieu', 'Ménard', 'Mercier', 'Meunier', 'Meyer', 'Michel', 'Millet',
  'Moreau', 'Morel', 'Morin', 'Muller', 'Nguyen', 'Noël', 'Olivier', 'Ollivier',
  'Perez', 'Perrin', 'Petit', 'Philippe', 'Picard', 'Pichon', 'Poirier',
  'Pons', 'Prévost', 'Renard', 'Renaud', 'Rey', 'Reynaud', 'Richard', 'Rivière',
  'Robert', 'Robin', 'Roche', 'Rodriguez', 'Rolland', 'Rousseau', 'Roussel',
  'Roux', 'Royer', 'Sanchez', 'Schmitt', 'Simon', 'Tessier', 'Thomas',
  'Vasseur', 'Vidal', 'Vincent', 'Weber',
];

const streetTypes = [
  'rue', 'avenue', 'boulevard', 'impasse', 'allée', 'chemin', 'place',
  'quai', 'square', 'sentier', 'passage', 'cours',
];

const streetNames = [
  'des Lilas', 'des Acacias', 'du Moulin', 'de la Gare', 'des Peupliers',
  'du Vieux-Puits', 'de la Fontaine', 'des Écoles', 'du Château', 'de la Poste',
  'des Tilleuls', 'du Pont-Neuf', 'de la Liberté', 'des Vignes', 'du Marché',
  'des Ormes', 'de la Chapelle', 'des Cerisiers', 'du Lavoir', 'de la Forge',
  'des Glycines', 'du Clos-Fleuri', 'de la Prairie', 'des Mimosas',
  'du Petit-Bois', 'de la Colline', 'des Rosiers', 'du Verger', 'de la Halle',
  'des Charmilles', 'du Belvédère', 'de la Roseraie', 'des Genêts',
  'du Grand-Pré', 'de la Traverse', 'des Alouettes',
];

/* Communes réelles et code postal correspondant : donnée publique, et c'est
   ce qui rend l'adresse formellement valide. La voie, elle, est fictive. */
const places = [
  { city: 'Paris', postalCode: '75011' },
  { city: 'Marseille', postalCode: '13006' },
  { city: 'Lyon', postalCode: '69003' },
  { city: 'Toulouse', postalCode: '31000' },
  { city: 'Nice', postalCode: '06000' },
  { city: 'Nantes', postalCode: '44000' },
  { city: 'Montpellier', postalCode: '34000' },
  { city: 'Strasbourg', postalCode: '67000' },
  { city: 'Bordeaux', postalCode: '33000' },
  { city: 'Lille', postalCode: '59000' },
  { city: 'Rennes', postalCode: '35000' },
  { city: 'Reims', postalCode: '51100' },
  { city: 'Saint-Étienne', postalCode: '42000' },
  { city: 'Le Havre', postalCode: '76600' },
  { city: 'Toulon', postalCode: '83000' },
  { city: 'Grenoble', postalCode: '38000' },
  { city: 'Dijon', postalCode: '21000' },
  { city: 'Angers', postalCode: '49000' },
  { city: 'Nîmes', postalCode: '30000' },
  { city: 'Clermont-Ferrand', postalCode: '63000' },
  { city: 'Tours', postalCode: '37000' },
  { city: 'Limoges', postalCode: '87000' },
  { city: 'Amiens', postalCode: '80000' },
  { city: 'Metz', postalCode: '57000' },
  { city: 'Besançon', postalCode: '25000' },
  { city: 'Caen', postalCode: '14000' },
  { city: 'Orléans', postalCode: '45000' },
  { city: 'Rouen', postalCode: '76000' },
  { city: 'Mulhouse', postalCode: '68100' },
  { city: 'Perpignan', postalCode: '66000' },
  { city: 'Nancy', postalCode: '54000' },
  { city: 'Poitiers', postalCode: '86000' },
  { city: 'La Rochelle', postalCode: '17000' },
  { city: 'Pau', postalCode: '64000' },
  { city: 'Annecy', postalCode: '74000' },
  { city: 'Quimper', postalCode: '29000' },
];

export default {
  id: 'fr',
  country: 'France',
  streetOrder: 'prefix',        // 12 rue des Lilas
  givenNames,
  surnames,
  streetTypes,
  streetNames,
  places,
};
