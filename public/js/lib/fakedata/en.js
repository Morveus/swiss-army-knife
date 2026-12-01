/* English word set of the fake-data generator (United Kingdom shapes).
   Loaded on demand by `lib/fakedata.js`, exactly like the French one.

   Given names and surnames are common words of the language, drawn for their
   frequency: none of them designates anybody, and the draw recombines them.
   Towns and their postcode districts are public data; the street number and
   name are drawn, so no address exists. */

const givenNames = [
  'Abigail', 'Adam', 'Alan', 'Alice', 'Amelia', 'Andrew', 'Anna', 'Arthur',
  'Barbara', 'Beatrice', 'Benjamin', 'Bernard', 'Bethany', 'Brian', 'Callum',
  'Caroline', 'Catherine', 'Charles', 'Charlotte', 'Chloe', 'Christopher',
  'Claire', 'Colin', 'Daisy', 'Daniel', 'David', 'Deborah', 'Dennis', 'Diana',
  'Dorothy', 'Edward', 'Eleanor', 'Elizabeth', 'Ellie', 'Emily', 'Emma',
  'Eric', 'Ethan', 'Evelyn', 'Fiona', 'Florence', 'Francis', 'Freya', 'George',
  'Georgia', 'Gerald', 'Grace', 'Graham', 'Hannah', 'Harold', 'Harriet',
  'Harry', 'Heather', 'Helen', 'Henry', 'Hugh', 'Ian', 'Imogen', 'Isaac',
  'Isabella', 'Jack', 'James', 'Jane', 'Jasmine', 'Jeremy', 'Jessica', 'Joan',
  'John', 'Jonathan', 'Joseph', 'Josephine', 'Julia', 'Karen', 'Katherine',
  'Keith', 'Kevin', 'Laura', 'Lauren', 'Leonard', 'Lewis', 'Lily', 'Lucy',
  'Luke', 'Madeleine', 'Margaret', 'Marion', 'Mark', 'Martha', 'Martin',
  'Mary', 'Matthew', 'Megan', 'Michael', 'Molly', 'Nathan', 'Nicholas',
  'Nicola', 'Olivia', 'Oscar', 'Patricia', 'Paul', 'Peter', 'Philip', 'Phoebe',
  'Rachel', 'Rebecca', 'Richard', 'Robert', 'Rosemary', 'Ruth', 'Samuel',
  'Sarah', 'Sophie', 'Stephen', 'Stuart', 'Susan', 'Thomas', 'Timothy',
  'Victoria', 'Vincent', 'Walter', 'William', 'Zachary', 'Zoe',
];

const surnames = [
  'Abbott', 'Adams', 'Allen', 'Anderson', 'Armstrong', 'Ashton', 'Bailey',
  'Baker', 'Barnes', 'Bell', 'Bennett', 'Berry', 'Bishop', 'Blake', 'Booth',
  'Bradley', 'Brooks', 'Brown', 'Burton', 'Butler', 'Campbell', 'Carter',
  'Chapman', 'Clarke', 'Cole', 'Collins', 'Cooper', 'Cox', 'Craig', 'Crawford',
  'Cunningham', 'Davies', 'Dawson', 'Dixon', 'Doyle', 'Duncan', 'Edwards',
  'Elliott', 'Ellis', 'Evans', 'Ferguson', 'Fisher', 'Fletcher', 'Ford',
  'Foster', 'Fox', 'Fraser', 'Gibson', 'Gordon', 'Graham', 'Grant', 'Gray',
  'Green', 'Griffiths', 'Hall', 'Hamilton', 'Harris', 'Harvey', 'Hayes',
  'Henderson', 'Hill', 'Holmes', 'Hopkins', 'Howard', 'Hughes', 'Hunt',
  'Jackson', 'James', 'Jenkins', 'Johnson', 'Jones', 'Kelly', 'Kennedy',
  'Kerr', 'King', 'Knight', 'Lane', 'Lawson', 'Lewis', 'Lloyd', 'Lucas',
  'Marshall', 'Martin', 'Mason', 'Matthews', 'McDonald', 'Miller', 'Mills',
  'Mitchell', 'Moore', 'Morgan', 'Morris', 'Murphy', 'Murray', 'Nelson',
  'Newman', 'Nicholls', 'Owen', 'Palmer', 'Parker', 'Parry', 'Patterson',
  'Payne', 'Pearson', 'Phillips', 'Powell', 'Price', 'Reid', 'Reynolds',
  'Richards', 'Roberts', 'Robinson', 'Rogers', 'Ross', 'Russell', 'Scott',
  'Shaw', 'Simpson', 'Smith', 'Stevens', 'Stewart', 'Taylor', 'Thompson',
  'Turner', 'Walker', 'Ward', 'Watson', 'Webb', 'White', 'Wilson', 'Wright',
];

const streetTypes = [
  'Street', 'Road', 'Lane', 'Avenue', 'Close', 'Drive', 'Gardens', 'Grove',
  'Way', 'Crescent', 'Court', 'Place', 'Terrace', 'Rise',
];

const streetNames = [
  'Ash', 'Beech', 'Birch', 'Bramble', 'Bridge', 'Brook', 'Cedar', 'Chapel',
  'Cherry', 'Church', 'Clover', 'Cornfield', 'Dovecote', 'Elm', 'Fern',
  'Foxglove', 'Garden', 'Hawthorn', 'Hazel', 'Heather', 'High', 'Holly',
  'Ivy', 'Juniper', 'Kingfisher', 'Laurel', 'Lavender', 'Maple', 'Meadow',
  'Mill', 'Oak', 'Orchard', 'Poplar', 'Primrose', 'Rowan', 'Silverbirch',
  'Spring', 'Station', 'Sycamore', 'Willow', 'Windmill', 'Yew',
];

/* Real towns and a matching postcode district: public data, and what makes
   the address formally well-formed. The street itself is fictional. */
const places = [
  { city: 'London', postalCode: 'EC1A 1BB' },
  { city: 'London', postalCode: 'SE1 7PB' },
  { city: 'Manchester', postalCode: 'M1 4BT' },
  { city: 'Birmingham', postalCode: 'B1 1HQ' },
  { city: 'Leeds', postalCode: 'LS1 4AP' },
  { city: 'Liverpool', postalCode: 'L1 8JQ' },
  { city: 'Sheffield', postalCode: 'S1 2HH' },
  { city: 'Bristol', postalCode: 'BS1 5TR' },
  { city: 'Newcastle upon Tyne', postalCode: 'NE1 7RU' },
  { city: 'Nottingham', postalCode: 'NG1 5FS' },
  { city: 'Leicester', postalCode: 'LE1 6RH' },
  { city: 'Coventry', postalCode: 'CV1 5RW' },
  { city: 'Brighton', postalCode: 'BN1 1AL' },
  { city: 'Southampton', postalCode: 'SO14 2AQ' },
  { city: 'Portsmouth', postalCode: 'PO1 2EG' },
  { city: 'Oxford', postalCode: 'OX1 1BP' },
  { city: 'Cambridge', postalCode: 'CB2 1TN' },
  { city: 'York', postalCode: 'YO1 7HH' },
  { city: 'Norwich', postalCode: 'NR2 1TF' },
  { city: 'Exeter', postalCode: 'EX1 1GE' },
  { city: 'Plymouth', postalCode: 'PL1 2AA' },
  { city: 'Bath', postalCode: 'BA1 1LZ' },
  { city: 'Reading', postalCode: 'RG1 2LU' },
  { city: 'Milton Keynes', postalCode: 'MK9 3EA' },
  { city: 'Derby', postalCode: 'DE1 2AF' },
  { city: 'Hull', postalCode: 'HU1 3DP' },
  { city: 'Cardiff', postalCode: 'CF10 1EP' },
  { city: 'Swansea', postalCode: 'SA1 3SN' },
  { city: 'Edinburgh', postalCode: 'EH1 1BB' },
  { city: 'Glasgow', postalCode: 'G1 1XW' },
  { city: 'Aberdeen', postalCode: 'AB10 1AB' },
  { city: 'Dundee', postalCode: 'DD1 4HN' },
  { city: 'Inverness', postalCode: 'IV1 1JQ' },
  { city: 'Belfast', postalCode: 'BT1 5GS' },
  { city: 'Durham', postalCode: 'DH1 3LE' },
  { city: 'Canterbury', postalCode: 'CT1 2EH' },
];

export default {
  id: 'en',
  country: 'United Kingdom',
  streetOrder: 'suffix',        // 12 Ash Lane
  givenNames,
  surnames,
  streetTypes,
  streetNames,
  places,
};
