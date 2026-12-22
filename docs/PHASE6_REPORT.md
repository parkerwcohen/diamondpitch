# Phase 6 report: watch parties, activity feeds, reactions, notifications, share cards

## What was built
- **Watch parties:** a room for one game. Start it from any upcoming or live game ("📺 Watch party"), then invite with an 8-character code, a share link, or straight to friends.
  - **Picks revealed at lock:** before the first pitch you see *who* has picked, never *what*. At the first pitch everyone's pick appears.
  - **"Last at-bat" card:** the result, with who called it marked ✓. This was added after testing showed the next at-bat opens about 2 seconds after a result, so nobody would otherwise see it.
  - **Party board:** points in this game from the ledger, with a 🔥 badge for 3+ in a row.
  - **Live chat** with reactions. Everything updates in real time through Supabase Realtime.
  - **Host controls:** mute (10 minutes), remove (can't rejoin), chat on/off, new code, end party.
  - **When the game ends:** the winner is announced in chat and the feed, and the room closes.
  - **Limits:** 50 fans per party, 5 open parties per host, 10 new parties a day.
- **Chat safety:**
  - Slurs and hate are refused, including look-alike spellings such as "f4ggot".
  - Swearing is masked (`****`) and links are refused.
  - Only whole words are matched, so names like Dickerson and Scunthorpe are fine.
  - Rate limit of 8 messages per 20 seconds; the same message twice in 30 seconds is blocked.
  - Delete your own messages; hosts can delete anyone's.
  - Report a message: it goes into the moderation queue with the message text. Blocked fans' messages are hidden for you.
  - Deleted messages can't be read even by querying the table directly, which is what Realtime does.
- **Activity feed:** home run calls and long shots (150+ points), streak milestones, party wins and league joins.
  - Friends see each other's activity on the Friends page; each league has its own Activity tab.
  - Private profiles and blocked fans are left out. Friends can react with 🔥 👏 😂 😮 ⚾ 😭.
- **Notifications:** a bell with a live unread count, a notification center, and per-type settings (in app / push).
  - **Types:** favorite team starting, game results, a friend passed you, friend requests and accepts, party invites, streak milestones, competition wins and scoring changes.
  - **Noise control:** "Friend passed you" is at most once a day per friend, and it and game results default to in-app only.
  - **Web push:** the worker sends it (`npm run worker -- push --watch`). Phones that uninstall are forgotten automatically, nothing is sent twice even with several workers, and nothing buzzes if you already read it in the app.
  - **On iPhone,** push works only after "Add to Home Screen" (iOS 16.4+); the settings page explains this.
- **Share cards:** "CALLED IT." for a correct pick, plus game result, streak and season rank. They're sized for Instagram Stories (1080×1920), X (1200×675) and square.
  - Sharing uses the phone's share sheet and sends the image where the phone allows; otherwise it copies a link.
  - The public link shows a preview image in iMessage, X and similar apps.
  - Each card is a frozen snapshot created by a checked function, so cards can't be forged and show nothing beyond what's on them.
  - No logos or photos: team abbreviations and player names as text only.

## Tested (results)
| Check | Result |
|---|---|
| Unit + database tests | **217 passed** (was 202) |
| Playwright, iPhone 14 + Pixel 7 sizes | **34 passed** (was 28) |
| Typecheck, production build | clean |

New tests include:
- **Preferences:** defaults, switches, dedupe, and deleted accounts getting nothing.
- **Push devices:** validation, the 10-device cap, and queuing only when push is on.
- **Push sender:** sent, device gone, retry then give up, and two workers in parallel sending each push once. Real Web Push encryption was checked by decrypting with a browser key pair.
- **Settlement events:** a home run call reaching friends but not strangers, private profiles or blocked fans; reactions; the streak milestone; "friend passed you"; a favorite team alert sent once.
- **Party rules:** join, full, removed, host-only actions, ended. All the chat rules above. Picks hidden before lock and revealed after. Party board and streak. Game end crowns the winner and sends results, with no repeats when the final event is replayed.
- **Feeds and cards:** league feed is members-only; share cards are your own wins only, viewable by anyone with the link and gone if the account is deleted.
- **Forbidden writes:** 11 kinds of direct write by a normal fan are all refused.
- **Browser, two phones at once:**
  - Start a party from a game and join by link. Chat both ways live, with masking, link blocking, reactions and a host mute.
  - Both pick, picks are revealed at lock, the "Last at-bat" card marks the winner, and the board updates.
  - The winner shares a card: a real PNG, and the public page shows the image with preview tags.
  - A friend request lights the other fan's bell live. The center lists it and links to Friends, and settings stay changed after a reload.

## Found and fixed during testing
- The host's member list didn't update when someone joined: it now refreshes on every party event.
- Nobody could see who got the last at-bat right (described above): added the "Last at-bat" card.
- On Stories-sized cards "CALLED IT." wrapped onto two lines and the footer overlapped the name: fixed the layout.

## Decisions
- A "big call" means a home run call or any correct pick worth 150+ points. Typical correct picks pay 17–110.
- Opening a public share link doesn't create a guest account.
- Email notifications are stored as a preference but not sent. Sending needs an email service account (a paid tier at volume), so I'll ask before setting one up.

## Not done (later phases)
- Achievements, daily challenges, friend challenges, game recaps, animations with an off switch: Phase 7.
- Admin review of reports: Phase 8.

## Accounts, costs and settings needed
- **Web push:** free, no account needed. Run `npm run worker -- vapid-keys` once.
  - The worker needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` contact).
  - The web app needs `NEXT_PUBLIC_VAPID_PUBLIC_KEY`.
  - Keep the private key secret and never commit it.
- **Optional:** `NEXT_PUBLIC_SITE_URL` for share previews. When deployed, `npm run worker -- push --watch` runs alongside the game worker.
- **New dependency:** `web-push` (MPL-2.0 license, fine to use unmodified).
