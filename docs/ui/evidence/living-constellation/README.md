# Living Constellation: the visual reference

The owner approved this look on 2027-01-01 and asked for it to be kept here so that the real page does not end
up worse than the prototype. **It is the lower limit for WP43 to WP49, not an inspiration.**

- `index.html`: the prototype. Open it in Edge or Chrome. All data is invented.
- `look3d.html`: the example of a look with its own code, loaded by `index.html`. It needs the internet once,
  for Three.js.
- `shots/`: twelve pictures from fixed views. `capture.mjs` takes them again from the same views.

Nobody edits these files to make an implementation fit. A change needs the owner's word, and new pictures.

## What is binding

The look, the motion, the meaning of points and lines, and how it feels to drag. **Not** binding: the bottom button
row, the header text, the Indonesian-only copy and the fonts from the web. In the app those follow
`docs/ui/UI-PRINCIPLES.md`: app shell, tokens, i18n in English and Indonesian, keyboard and screen reader.

## The pictures

| Picture | What must be seen in the app too |
| --- | --- |
| `01-universe` | Every chat is a point; the newest is in the middle; topics are visible groups in their own colour |
| `02-topic-close` | Sun, live, half replaced and dead stars can be told apart; five kinds of line can be told apart |
| `03-card-live` | The card has what applies now, why, open questions, links, then **Show full chat** |
| `04-card-dead-star` | The old decision is struck through and names what replaced it |
| `05-line-meanings` | The legend, with shape as well as colour |
| `06-dragging` | A topic is pulled and its members follow, near ones more than far ones |
| `07-ai-activity` | The topic and the notes that were read light up |
| `08-light` | Same content, no glow and no motion |
| `09-paper-piles`, `10-paper-piles-close` | Loose papers in the middle, neat piles per topic, replaced papers in a second, darker pile |
| `11-own-code-3d` | The same data in a look that is not ours |
| `12-almost-all-curated` | 100 topics and about 8,000 curated chats at once |

## Exact values

Distances are map units; one unit is one pixel at zoom 1. `N` is the number of chats.

**Place**

| Thing | Value |
| --- | --- |
| Distance of an uncurated chat | `11.5 * sqrt(N) * u^0.68`, where `u` is the share of chats that are newer |
| Flattening | vertical positions times `0.74` |
| Size of a topic | radius `16 + 8.5 * sqrt(chats)`; at least 16 units between two topics |
| Chat in a topic | newest first, number `j` from 0: radius `15 + 8.5 * sqrt(j)` plus 0 to 3; angle `j * 2.39996` plus 0 to 0.4 |
| Place of a topic | at the distance of its newest chat, further out only when it would cover another topic |

**Motion**

| Thing | Value |
| --- | --- |
| All topics around the middle | `0.012` rad/s, about 8.7 minutes for one turn |
| Uncurated chat | `0.012 * (0.6 + 1.5 / (1 + distance / 160))` rad/s |
| Chat around its sun | `0.5 / sqrt(radius)` rad/s |
| Chats pulled into a new topic | 1.8 s, smoothstep, 30 ms after each other; lines fade in from 1 s to 2 s |
| Change of look | 1.3 s, smoothstep |
| Dragged point | spring 900, damping 50 |
| Others while dragging | spring 160, damping 11. Share of the movement: neighbours within 30 units up to 0.55, linked points 0.32, members of a dragged sun 0.92 to 0.57 |
| After letting go | spring 70, damping 5.2, so it swings past and settles; step 8 ms |
| Light from AI activity | sun first, notes after 0.35 s and 0.12 s apart; fades with `exp(-1.5 t)` |
| Nobody touches it for 4 s | about 30 frames per second. Window hidden: stopped |

**Colour (Universe)**

| Thing | Value |
| --- | --- |
| Ground, live, uncurated, dead | `#0c1026`, `#f4ead6`, `#8e9bd6`, `#8d6f73` |
| Replaced by, selection, AI activity | `#e8743b` |
| Eight topic colours | `#ffd9a0 #9fc3ff #ffb3a1 #b9e3c6 #d9c0ff #ffe58f #9fe3e6 #f6b6d2` |
| Paper ground, ink | `#e9dcc2`, `#1b2350` |

**Points.** Radius before zoom: uncurated 2.1 to 3.2, live 3.1 to 4.4, dead 2.5, sun 6.4. An uncurated point stays between
0.95 and 3.2 pixels and gets fainter with age. A half replaced chat is bright on one side of a diagonal. A dead star is a dark
ring with a faint core. Round is a chat, square is a file, diamond is a note without a chat.

**Lines.** Curved by 13% of their length. Related: thin, 15% opacity. Continues: blue `#8cb8ff` with a light moving along
it. Replaced by: broken and dark at the dead star, solid orange at the new decision. Supports: green dots. Conflicts: red zigzag.
On screen a line shorter than 22 pixels is not drawn, and it is fully visible from 75 pixels (piles: 60 and 130).

**Hands.** Zoom 0.03 to 12, always towards the pointer. A press that moves less than 6 pixels is a click. A point is hit within 9
pixels. Titles never overlap: a title that does not fit is left out.

## Where the app must be better

These are faults of the prototype. Copying them is a finding in review.

1. With 100 topics the titles crowd each other (`12`). Far away, show fewer titles or join small topics into larger areas.
2. Points and titles run underneath the header and the buttons (`02`, `09`).
3. The 3D look has no titles (`11`). In the app Abadika draws them on top.
4. There is no keyboard or screen reader access. The app keeps the list views and makes the selected point reachable.
5. Two topics can lie close enough to look like one (`01`, right of the middle).
6. Zooming in on one topic shows a large empty area. The card must not cover the topic that was clicked.

## How a pull request proves it

1. Load the shared test data (`test/fixtures/living-map.ts`, made in WP43 from the generator in `index.html`: same seed, same
   9,000 chats) in the app and take the same views at 1440 x 860.
2. Put each one next to the picture here, in the PR, with one line on what differs and why.
3. The reviewer opens both and moves, zooms and drags. Pictures do not show motion.
4. The owner looks at the running app before WP44 and before WP46 are merged. "It passes the tests" is not enough.
