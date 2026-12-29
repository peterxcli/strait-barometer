// Which Polymarket markets the barometer picks up on its own. Edit the word lists to taste.
//
// A market is added when its title (market question plus event title) contains
//   - one word from EVERY group in `mustInclude`, and
//   - at least one word from `scoreWords` or `watchWords`.
//
//   scoreWords -> listed and counted in the index (outright conflict outcomes)
//   watchWords -> listed only. Drills, sanctions and the like happen often, so a high price
//                 on one of those says little about war risk and would distort the index.
//
// Matching ignores case and starts at the beginning of a word, so "invade" also matches
// "invades" and "invaded". Words shorter than five letters must match as a whole word
// ("war" does not match "warning").
export default {
  // Search terms sent to Polymarket; results are merged. Only open events are requested.
  searches: ['taiwan', 'china taiwan'],

  mustInclude: [
    ['taiwan'],
    ['china', 'chinese', 'prc', 'pla', 'beijing'],
  ],

  scoreWords: ['invade', 'invasion', 'blockade', 'quarantine', 'military clash', 'war', 'attack', 'strike', 'seize', 'seizure', 'annex', 'occupy', 'occupation'],

  watchWords: ['military', 'drill', 'exercise', 'missile', 'warship', 'carrier', 'airspace', 'median line', 'incursion', 'conflict', 'troops', 'sanction', 'embargo', 'reunif', 'unification', 'independence'],

  // At most this many markets are shown, scored ones first, then by volume.
  maxListed: 12,
};
