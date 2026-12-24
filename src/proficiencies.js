// Proficiencies a mentor can approve with /mentor, grouped by type.
// Use straight apostrophes: these exact names go into the Avrae commands players run (see mentor.js).
export const PROFICIENCIES = {
  skill: ['Persuasion', 'Arcana', 'History', 'Investigation', 'Nature', 'Athletics', 'Acrobatics', 'Animal Handling', 'Perception', 'Survival',
    'Intimidation', 'Religion', 'Medicine', 'Insight', 'Performance', 'Deception', 'Sleight of Hand', 'Stealth'],
  tool: ["Carpenter's Tools", "Mason's Tools", "Smith's Tools", "Cobbler's Tools", "Leatherworker's Tools", "Tinker's Tools", "Weaver's Tools",
    "Woodcarver's Tools", "Brewer's Supplies", "Glassblower's Tools", "Jeweler's Tools", "Potter's Tools", "Cook's Utensils", "Painter's Supplies",
    "Calligrapher's Supplies", "Alchemist's Supplies", "Cartographer's Tools", "Navigator's Tools", 'Herbalism Kit', 'Disguise Kit', 'Forgery Kit',
    "Thieves' Tools", "Poisoner's Kit"],
  language: ['Common', 'Common Sign Language', 'Draconic', 'Dwarvish', 'Elvish', 'Giant', 'Gnomish', 'Goblin', 'Halfling', 'Orc', 'Abyssal',
    'Celestial', 'Deep Speech', 'Infernal', 'Primordial', 'Sylvan', 'Undercommon'],
  weapon: ['Club', 'Dagger', 'Greatclub', 'Handaxe', 'Javelin', 'Light Hammer', 'Mace', 'Quarterstaff', 'Sickle', 'Spear', 'Dart', 'Light Crossbow',
    'Shortbow', 'Sling', 'Battleaxe', 'Flail', 'Glaive', 'Greataxe', 'Greatsword', 'Halberd', 'Lance', 'Longsword', 'Maul', 'Morningstar', 'Pike',
    'Rapier', 'Scimitar', 'Shortsword', 'Trident', 'War Pick', 'Warhammer', 'Whip', 'Blowgun', 'Hand Crossbow', 'Heavy Crossbow', 'Longbow'],
  instrument: ['Bagpipes', 'Drum', 'Dulcimer', 'Flute', 'Horn', 'Lute', 'Lyre', 'Pan Flute', 'Shawm', 'Viol'],
  gaming: ['Dice Set', 'Dragonchess Set', 'Playing Cards', 'Three-Dragon Ante Set']
};

// Phones type curly apostrophes; treat them, extra spaces and capitals as the same name.
const fold = t => String(t ?? '').replace(/[\u2018\u2019]/g, "'").trim().replace(/\s+/g, ' ').toLowerCase();
const all = Object.entries(PROFICIENCIES).flatMap(([type, names]) => names.map(name => ({ name, type, key: fold(name) })));

export const findProficiency = typed => all.find(p => p.key === fold(typed)) ?? null;
// Names containing what's typed, those starting with it first.
export function matchProficiencies(typed) {
  const t = fold(typed), hits = all.filter(p => p.key.includes(t));
  return [...hits.filter(p => p.key.startsWith(t)), ...hits.filter(p => !p.key.startsWith(t))].map(p => p.name);
}
