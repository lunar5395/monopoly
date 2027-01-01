# Table Bank

Board game money on everyone's phone. Made for Monopoly nights: pay each other,
collect from the bank, and see who's winning. It's a static site, so it runs on
GitHub Pages with no server, accounts or build step.

## Put it on GitHub Pages

1. Create a new public repository on GitHub, for example `table-bank`.
2. From this folder:

   ```sh
   git init -b main
   git add .
   git commit -m "Table Bank"
   git remote add origin https://github.com/YOUR-NAME/table-bank.git
   git push -u origin main
   ```

3. On GitHub, open **Settings > Pages**, choose **Deploy from a branch**, then
   `main` and `/ (root)`, and save.

After a minute or so it's live at `https://YOUR-NAME.github.io/table-bank/`.

## Play

One person starts a game and shows the QR code. Everyone else scans it or types
the 6-character code. Tap a player, the bank or "Everyone" to pay or ask for money.

- Money from the bank, including for passing GO, needs another player to confirm
  it. If one person runs the bank, they confirm, and someone else confirms theirs.
- Tap the bank and **Buy a place** to pay the standard US price for any property,
  railroad or utility. You can change the amount first, for example after an auction.
- Tap **Chance** to take a card from the standard 16-card US deck. Another player
  confirms, then the card is turned over and its money is one tap away. Cards don't
  repeat until the deck runs out.
- Every payment can be undone, from the message that pops up or from the history.
- If a phone dies, open the game on another one and pick yourself from the list.
- If you lose signal, keep playing. Payments send when you're back online.

## Try it on your computer

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. To be two players on one computer, use a second
browser or a private window. Run the bookkeeping tests with `node --test`.

## How it works

Each phone keeps a list of the payments it made and shares it, encrypted, through
two free public MQTT relays (HiveMQ and EMQX). Every phone merges all the lists
and works out the same balances, so no phone has to stay awake as the host.

Worth knowing:

- **Play money only.** Anyone with the game code can join and move money. The app
  trusts your table the way a box of paper notes does.
- The relays are free services with no guarantees. The app uses both and needs
  only one. You can change them in `js/config.js`.
- HiveMQ keeps a game for 7 days after its last update. After that it lives on in
  the phones that played, and comes back when one of them opens it.
- Some office and school networks block the relays' ports. Mobile data works.

Not affiliated with Hasbro. Monopoly is their trademark.
