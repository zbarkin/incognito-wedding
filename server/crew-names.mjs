// Prom crew names: a generator with thousands of combinations, and a filter for custom names.
//
// Generated names are "Crew <adjective> <noun>" from the lists below (52 × 52 = 2,704 names, and
// a Roman numeral after that, e.g. "Crew Neon Panthers II"), skipping names already taken at the
// same prom. They're always fine. A custom name must pass checkName() and then waits for staff.
//
// The word filter catches explicit, hateful and drug words, including spellings that dodge a
// plain match (f.u.c.k, sh1t, a$$). No list is complete, which is why custom names also go to a
// person before they show anywhere public. Add words to BLOCK_PARTS / BLOCK_WORDS as they come up.

export const ADJECTIVES = [
  'Neon', 'Velvet', 'Midnight', 'Golden', 'Electric', 'Pastel', 'Sunset', 'Silver', 'Ocean', 'Tropic', 'Chrome', 'Diamond',
  'Crimson', 'Cobalt', 'Coral', 'Lunar', 'Solar', 'Starlight', 'Turbo', 'Royal', 'Wild', 'Lucky', 'Cosmic', 'Magic',
  'Rapid', 'Supreme', 'Classic', 'Blazing', 'Crystal', 'Sapphire', 'Emerald', 'Platinum', 'Retro', 'Atomic', 'Rocket', 'Thunder',
  'Shadow', 'Breezy', 'Palm', 'Island', 'Harbor', 'Boulevard', 'Summit', 'Polar', 'Jade', 'Scarlet', 'Ivory', 'Aqua',
  'Bronze', 'Velocity', 'Sterling', 'Vivid'
];
export const NOUNS = [
  'Flamingos', 'Palms', 'Panthers', 'Dolphins', 'Sharks', 'Gators', 'Hawks', 'Falcons', 'Cobras', 'Jaguars', 'Tigers', 'Wolves',
  'Foxes', 'Herons', 'Pelicans', 'Mustangs', 'Stallions', 'Comets', 'Rockets', 'Waves', 'Tides', 'Breakers', 'Lagoons', 'Cruisers',
  'Racers', 'Riders', 'Kings', 'Legends', 'Mavericks', 'Aces', 'Stars', 'Knights', 'Pilots', 'Captains', 'Navigators', 'Voyagers',
  'Sunsets', 'Skylines', 'Thunderbirds', 'Cyclones', 'Hurricanes', 'Monarchs', 'Phoenixes', 'Orcas', 'Mantas', 'Marlins', 'Eagles', 'Lions',
  'Ravens', 'Jets', 'Coasters', 'Royals'
];
const ROMAN = ['', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII', ' IX', ' X'];

// Names already in use (lower case) -> a fresh generated name, random but never one of them.
export function generateName(taken = [], rand = Math.random) {
  const used = new Set(taken.map((n) => String(n).toLowerCase()));
  for (const suffix of ROMAN) {
    for (let tries = 0; tries < 400; tries++) {
      const name = 'Crew ' + ADJECTIVES[Math.floor(rand() * ADJECTIVES.length)] + ' ' + NOUNS[Math.floor(rand() * NOUNS.length)] + suffix;
      if (!used.has(name.toLowerCase())) return name;
    }
  }
  return 'Crew ' + Math.floor(rand() * 9000 + 1000);
}

// Several different suggestions at once.
export function suggestNames(taken = [], n = 5, rand = Math.random) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(generateName(taken.concat(out), rand));
  return out;
}

const ADJ = new Set(ADJECTIVES.map((w) => w.toLowerCase()));
const NOUN = new Set(NOUNS.map((w) => w.toLowerCase()));
// True when a name is exactly one of ours (so it needs no review).
export function isGenerated(name) {
  const m = /^Crew (\w+) (\w+)(?: (II|III|IV|V|VI|VII|VIII|IX|X))?$/.exec(String(name || '').trim());
  return !!m && ADJ.has(m[1].toLowerCase()) && NOUN.has(m[2].toLowerCase());
}

// Parts that are never fine anywhere in a name, even inside another word.
const BLOCK_PARTS = [
  'fuck', 'fuk', 'fck', 'shit', 'cunt', 'bitch', 'biatch', 'nigg', 'nigga', 'fagg', 'faggot', 'whore', 'slut', 'porn', 'rapist',
  'dildo', 'pussy', 'penis', 'vagina', 'boner', 'blowjob', 'handjob', 'jizz', 'wank', 'twat', 'retard', 'nazi', 'hitler', 'kkk',
  'cocaine', 'xanax', 'ecstasy', 'percocet', 'fentanyl', 'stoner', 'blunt', 'bong', 'kush',
  'asshole', 'dumbass', 'jackass', 'badass', 'motherf', 'bastard', 'skank', 'tranny', 'chink', 'kike', 'wetback', 'beaner',
  'hooker', 'stripper', 'horny', 'orgy', 'semen', 'boobs', 'nude', 'naked', 'sexy', 'milf',
  'drunk', 'hammered'
];
// Whole words that are fine inside other words ("Peacocks", "Classic", "Scunthorpe") but not on their own.
const BLOCK_WORDS = ['ass', 'cock', 'dick', 'cum', 'sex', 'hoe', 'hoes', 'tit', 'weed', 'coke', 'lean', 'dope', 'high', 'stoned',
  'crack', 'pot', 'acid', 'shrooms', 'gay', 'homo', 'damn', 'hell', 'piss', 'crap', 'butt', 'balls', 'nut', 'nuts', 'booty', 'thot',
  'pimp', 'pimps', 'gang', 'meth', 'heroin', 'molly', 'anal', 'cocks', 'dicks', 'tits', 'spic', 'wasted', 'shots', 'thug', 'thugs', 'kill', 'killer', 'killers', 'gun', 'guns', 'bullet', 'bullets', 'die', 'dead', '420', '69'];

const LEET = { '0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '+': 't', '8': 'b', '9': 'g' };
function squash(s) {
  return String(s).toLowerCase().replace(/[0-9!|@$+]/g, (c) => LEET[c] || c).replace(/[^a-z]/g, '');
}

// { ok: true, name } or { ok: false, reason } for a name someone typed.
export function checkName(input) {
  let name = String(input || '').replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, reason: 'Give your crew a name.' };
  if (!/^crew\b/i.test(name)) name = 'Crew ' + name;
  name = name.replace(/^crew\b/i, 'Crew');
  if (name.length > 32) return { ok: false, reason: 'Keep it to 32 characters or fewer.' };
  if (!/^[A-Za-z0-9 '&.-]+$/.test(name)) return { ok: false, reason: 'Letters, numbers, spaces and simple punctuation only.' };
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const raw = words.slice(1);                                   // without "Crew"
  if (!raw.length) return { ok: false, reason: 'Give your crew a name after “Crew”.' };
  const all = squash(name);
  // The words as typed, the words with look-alike letters fixed, and everything run together.
  const fixed = raw.map(squash);
  if (raw.some((w) => BLOCK_WORDS.includes(w)) || fixed.some((w) => BLOCK_WORDS.includes(w)) || BLOCK_PARTS.some((p) => all.includes(p))) {
    return { ok: false, reason: 'That name isn’t allowed. Keep it clean: this goes on the shop’s prom board.' };
  }
  if (/(.)\1{3,}/.test(all)) return { ok: false, reason: 'That name isn’t allowed.' };
  return { ok: true, name };
}
