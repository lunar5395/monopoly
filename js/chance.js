// The 16 standard Chance cards (US deck, with the
// matching squares on the Swedish board). `does` tells the app which buttons
// to show; amounts are the classic ones, and
// games in millions divide them by 100.
export const CHANCE = {
  go: { title: 'Advance to GO', does: 'collectGo' },
  illinois: { title: 'Advance to Hamngatan', does: 'maybeGo' },
  stcharles: { title: 'Advance to S:t Eriksgatan', does: 'maybeGo' },
  reading: { title: 'Take a trip to Södra station', does: 'maybeGo' },
  boardwalk: { title: 'Advance to Norrmalmstorg' },
  railroad1: { title: 'Advance to the nearest railroad', text: 'If nobody owns it, you may buy it. If someone does, pay them twice the usual rent.' },
  railroad2: { title: 'Advance to the nearest railroad', text: 'If nobody owns it, you may buy it. If someone does, pay them twice the usual rent.' },
  utility: { title: 'Advance to the nearest utility', text: 'If nobody owns it, you may buy it. If someone does, roll the dice and pay them 10 times the roll.' },
  back: { title: 'Go back 3 spaces' },
  jail: { title: 'Go to Jail', text: 'Go directly to Jail. Don’t pass GO and don’t collect anything for it.' },
  jailfree: { title: 'Get Out of Jail Free', does: 'keep' },
  dividend: { title: 'The bank pays you a dividend', does: 'collect', amt: 50 },
  loan: { title: 'Your building loan matures', does: 'collect', amt: 150 },
  speeding: { title: 'Speeding fine', does: 'pay', amt: 15 },
  chairman: { title: 'You’re elected chairman of the board', does: 'payEach', amt: 50 },
  repairs: { title: 'Make repairs on all your property', does: 'repairs', house: 25, hotel: 100 },
};
export const CHANCE_IDS = Object.keys(CHANCE);

/**
 * Pick a card for a draw. The draw's random id decides, so if two phones
 * confirm the same draw at once they turn over the same card.
 */
export function pickCard(pile, drawId) {
  let h = 2166136261;
  for (let i = 0; i < drawId.length; i++) h = Math.imul(h ^ drawId.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return pile[((h ^ (h >>> 16)) >>> 0) % pile.length];
}
