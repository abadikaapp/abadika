# Living Constellation: design

Status: **adopted by the owner on 2027-01-01.** This file keeps the reasons. The order of work is in
[2026-12-31-work-packages-wp11-wp35.md](2026-12-31-work-packages-wp11-wp35.md), the binding scope and checks are in
[the briefs](2027-01-01-briefs-living-constellation.md), and the binding look is in
[the visual reference](../ui/evidence/living-constellation/README.md). Where this file differs, those win.

Planner: Claude Opus 5.6. Code facts were read on `dev` at `e7a66002`.

## 1. What the owner asked for

1. The map shows **every imported chat** at once. The newest chat is in the middle, the oldest at the edge.
2. Everything turns slowly around the middle. A point can be dragged; it wobbles and returns to its place.
3. When an AI agent curates chats, they form a group with **its own gravity**.
4. A chat whose decision was replaced stays on the map as a **dead star**. The live decision is a live star.
5. **Lines have a meaning**, such as related, or continuing from a dead star.
6. Clicking a point opens a card with the curated content, and **Show full chat** at the bottom.
7. Curated data must be cheaper and easier for an AI to read than searching raw chats.
8. The look can be changed completely, by asking an AI agent. Example: loose papers that become neat piles.
9. Optional live activity: points light up when an AI reads them.
10. A light version for people who only want the function.
11. Web access without installing Tailscale, and working with Cloudflare WARP (already WP39 and WP40).

## 2. What already exists

| Need | Today |
| --- | --- |
| Curated data | Notes with title, summary, status and exact quotes from chats. Each note cites the chats it came from |
| Replaced decisions | Notes can be `superseded`, and the store keeps which note replaced which |
| Line kinds | Nine relations are stored. The map does not give each its own look |
| Map | Shows **notes**, not chats. Canvas 2D, up to 5,000 notes and 10,000 links, and it stands still |
| Chat dates | `conversation_date` with its source, when known; otherwise only the date it was saved |

So the owner's existing curated data can fill the new map **without curating again**: a chat's card is
the set of notes that cite that chat. What changes is the point of view, from notes to chats.

One gap explains the token cost. Web apps are told to read curated notes first. The local tools do not
say this, and `memory_search` returns only raw chats. A local agent therefore starts with raw search.

## 3. Rules of the map

- **Distance is age.** Points are placed by date order, not by exact days, so quiet months leave no hole.
  A chat with an unknown date uses its saved date and says so in the card.
- **A topic has a sun.** Its chats turn around the sun, newest closest. The sun itself sits at the
  distance of the topic's newest chat. A topic in use moves inward; a quiet one drifts outward.
  In a crowded map a sun may sit further out than its date, so that topics do not cover each other.
- **All suns turn at the same speed.** Different speeds would tear the lines and make topics impossible to
  find again. Only chats that are not curated turn at different speeds.
- **One home per chat.** A chat used by several topics lives in the one with most of its notes, and has
  lines to the others.
- **Life of a chat** comes from its notes, not from an opinion about the whole chat: all notes active is
  a live star; some replaced is half dimmed; all replaced is a dead star. A dead star never disappears.

### Lines

More than about five kinds cannot be told apart. The stored relations map to these:

| Line | Look | Stored relation |
| --- | --- | --- |
| Related | thin and faint | `related_to`, `mentions`, `about` |
| Continues | with a light moving along it | `continues` (**new**) |
| Replaced by | broken at the dead star, solid orange at the new decision | `supersedes` |
| Supports | dotted | `supports`, `depends_on`, `decided_in` |
| Conflicts | zigzag, red | `contradicts` |

`part_of` needs no line: gravity shows it. Shape carries the meaning as well as colour. From far away
only lines between topics are drawn; lines inside a topic appear when zooming in.

## 4. Reading for an AI

Layers, from cheap to expensive: topic overview, then notes, then quotes, then the full chat.

- **One question, one call.** A new read tool takes a question and a token budget. It returns matching notes
  that still apply, in a compact form, with what they replaced and where they come from. Raw chat hits are
  added only when the notes do not answer, and are marked as such.
- The local tool texts say "curated first", as the web texts already do.
- Curation adds a short digest per chat: decisions, facts, open questions, tasks. It uses the existing record
  format and evidence check. It is structure, not a longer summary.
- The answer says how much of the topic is curated, so an AI does not take silence as "nothing there".

**Measure before building.** Use 40 questions (EN and ID) on synthetic chats. Compare raw search with the new
call on tokens, number of calls and correct answers. Proposed gate: at least 70% fewer tokens, and no fewer
correct answers. These numbers are targets, not results.

## 5. Looks made by an agent

Two levels:

1. **Recipe.** A small validated file: shape of the layout, marks, colours, textures, motion, lines. Universe
   and Paper piles are both recipes on the same engine. An agent proposes one over MCP; the owner sees a
   preview and applies it. A recipe cannot run code, read chats or use the network.
2. **Own code (later).** For looks a recipe cannot express. It runs in a sealed frame without network and
   receives only positions, dates and states. Titles are drawn by Abadika and never reach the code.

Level 1 ships first. Level 2 needs its own ADR, because the app's content policy allows only its own scripts.

A person who wants only the function picks **Light**: no motion, no glow, drawn only when something changes.
Reduced motion in Windows selects it automatically.

## 6. Live activity

The gateway already knows which notes and chats it returned. It sends their ids to the window, and the map
lights them. Off by default. Nothing is stored, and no question text is kept. It works only while unlocked.
A forgotten or private chat never lights up for an app that may not read it.

## 7. Speed: measured on a prototype

Prototype: `outputs/constellation-living/index.html`, synthetic data only. The GPU works out every position
from the time, so motion costs almost no processor work. Edge, 1440 x 860, on the owner's laptop (144 Hz, so
6.9 ms is the best possible frame).

| 9,000 chats | RTX 4060, frame p95 | Intel UHD, frame p95 |
| --- | --- | --- |
| Universe, 845 curated, 1,060 lines | 7.1 ms | 7.1 ms |
| Universe, 8,065 curated, 10,088 lines | 7.1 ms | 20.9 ms |
| Paper piles, 845 curated | 7.1 ms | 20.8 ms |
| Paper piles, 8,065 curated | 7.1 ms | 20.5 ms |

- An earlier build held 7.2 ms (RTX) and 14 ms (Intel) with 100,000 chats and about 270 lines in Universe.
- **Without a GPU it is not usable:** 200 ms per frame. Such a computer must start in Light on Canvas 2D.
- Paper piles are the heavy case because papers overlap. They stand still, so they only need drawing on change.
- After these runs, short lines were hidden when zoomed out; the speed was not measured again.
- **Memory:** the page adds about 150 to 190 MB over an empty Edge page at 9,000 chats, and about 200 MB at
  100,000. Most of it is in the GPU process. This is the map alone, not Abadika with an open archive.
- **3D look, 9,000 chats:** 7.1 ms (p95) on the RTX 4060. Not measured on the Intel GPU.
- Not measured: battery use, total memory of the packaged app, loading 9,000 chats from the encrypted archive, the packaged app.

Two risks remain. A map that always moves uses power, so it slows down when nobody touches it and stops when
the window is hidden. And 100 topics at once are crowded; far away, small topics should merge into larger areas.

## 8. Web access

- Built-in Tailscale (`tsnet`) runs inside the program and does not touch the network settings of Windows. That
  avoids the address clash that Tailscale documents with other VPNs. It does **not** prove that it can reach
  Tailscale through WARP; WP39 must test that.
- The official C library reportedly does not build on Windows, so this needs a small Go helper program.
- **New option for WP39:** [Portal](https://github.com/gosuda/portal-tunnel) (MIT). Its own page says: no account,
  Windows supported, stable name, and TLS ends on the user's computer. Points to test: it is young (397 stars),
  public relays are run by strangers, and its page says a relay's certificate keys are still part of what must be
  trusted. Running our own relay needs a server and someone to handle abuse.

## 9. Packages

WP43 to WP49; see the briefs and section 3 of the plan. Three things changed when the design was adopted:

- **WP42 keeps the app palettes.** The draft moved them to WP46. The app and the map have different needs: the app must stay
  calm and readable, and the map may look like anything.
- **WP22 stays a package of its own,** built on WP48, because opening writing to the internet needs its own review. WP23 no longer waits for WP40.
- **WP19 became wider:** automatic and live, for Claude Code, Codex and Antigravity.

**Rules that must change first**

- `UI-PRINCIPLES.md` says the Constellation is "curated memory only" and motion is "minimal". Both change.
- `continues`, standalone notes and file sources extend the note format. Old notes and backups stay readable.
- Notes that go live without a review change the rule "only the owner publishes" (section 13).
- Recipes sent by an agent are a new kind of write, under the lock `mcp-write-authority`.
- Own code in the map needs an exception to the content policy, for one sealed frame only.

**Done for the release** when, with 9,000 synthetic chats in an encrypted archive in the packaged app, the first
full map shows within 1 second, motion stays at or below 16.7 ms (p95) on an integrated GPU, a computer without
a GPU gets a usable Light map, and the measurements in sections 4 and 12 pass. The first number is a proposal.

## 10. Owner decisions

1. ~~Accept these packages and this order.~~ **Accepted 2027-01-01**, with the changes in section 9.
2. ~~How much an AI may write without asking.~~ **Decided 2027-01-01:** the rule in section 13.

## 11. One system in layers

Archive, Memory and Constellation stop being three places for three kinds of data. They are layers of one map:

1. **Sources:** chats, files, and what was said to an AI.
2. **Notes** made from them: decisions, facts, open questions.
3. **Topics** that hold notes together.

Constellation shows all layers. Archive and Memory stay as **list views** of the same points, because a list is
still better for sorting, bulk work, keyboards and screen readers. No data is moved or copied.

## 12. Context the way ChatGPT does it

Sources: [OpenAI's help page](https://help.openai.com/en/articles/8590148-memory-faq) and one
[outside analysis](https://llmrefs.com/blog/reverse-engineering-chatgpt-memory) from December 2025. The outside
analysis is not confirmed by OpenAI.

- OpenAI says a broader summary is updated continually, and past chats are looked up when that is likely to help.
- The analysis says each chat starts with saved facts and a short list of about 15 recent chats: date, title and
  a few points, made from the user's own words. The model has this **before** the first question.

So the feeling that it "just knows" probably comes mostly from the start of a chat, not from better search.
That also covers the owner's example, going on with something from yesterday that nobody curated.

**Abadika's starting context**, at most about 1,500 tokens:

- what still applies: preferences and rules the owner stated;
- active topics, one line each;
- the last 15 to 20 chats across all apps: date, app, title, and the owner's own last messages, shortened.

The recent list is built by plain code when a chat is saved. It needs no AI and no curation. Then the AI goes
deeper with the one-call read when it needs to.

**The limit to be honest about:** Abadika cannot put text into Claude or Gemini by itself. The app must ask for
it. Locally this can be made reliable: the one-click connect (WP37) also installs the instruction, and Claude
Code can run it at each start through a hook. On the web it depends on the server instructions and one line in
the user's custom instructions. WP45 must measure how often each app really asks. ChatGPT has an advantage here
that Abadika can approach but not remove.

**Test:** 30 made-up follow-ups such as "go on with what we discussed yesterday", half of them never curated. Record
whether the right chat is found, how many tokens it took and whether the app asked without being told.

## 13. Curation while talking

Large curation runs stay possible, but are no longer the normal way. The AI in the chat writes a small note when
something is decided or an opinion becomes clear.

**The timing problem.** Auto-save waits until the page is quiet for 1.2 seconds, at most 5 seconds. A note
can therefore arrive before the chat. A phone app or a browser without the extension may never save it.

**Answer: a note may stand alone.** It carries the exact words it rests on.

1. The note is stored at once as **standalone**.
2. When a saved chat contains those words, code links them and the note becomes backed by a chat.
3. If the chat never comes, the note stays standalone, visibly so. It is not an error.

Today every note must cite a stored source, so this extends the format. It also needs a retry list in capture, so
that a failed save is tried again and shown, not lost.

**How much without asking (owner decision, 2027-01-01).** Text in a web page or an old chat can trick an AI into
writing something false. So:

| What the AI writes | What happens |
| --- | --- |
| A new note | Live at once, marked new; undo in one click |
| A note that replaces a decision | Both stay visible, "maybe replaced"; the owner confirms with one click |
| Removing or rewriting a note | Never without the owner |

This decision sets the direction. The rule "only the owner publishes" stays in force in the code until the ADR for
WP48 is accepted.

The rest of this section is the planner's proposal. An AI that reads a new or unconfirmed note is told so. Each app can be switched off, and all notes written by one
app on one day can be undone together. Forgotten chats stay forgotten: a standalone note that matches one is
removed with it.

## 14. Files

Files are points too, with another shape. They differ from chats: a file has versions instead of messages, no
speaker, and changes in place. A note from a file cites the file version and the passage. When the file changes, the
note is marked "check again". Reading always goes through the approved folder rules. Most files should appear as
one point per folder until opened; otherwise one repository would outnumber all chats.

## 15. Looks: tested in the prototype

- **Recipe:** colours, speed, glow, layout and the shape of ordinary points can be edited as text and applied.
- **Own code:** the 3D look is a separate Three.js page in a sealed frame. It gets only numbers: age, state,
  topic, size and links. It has no access to the app or to storage, and it can only send back the number of a clicked point.
  Abadika then opens the card. Checked in Edge: origin `null`, parent page and storage blocked, click opens the card.
- Still to prove in the packaged app: no network from the frame, a frozen look can be closed, and a look that is too
  slow falls back to Light.

## 16. Workstation becomes part of Abadika

Owner decision, 2027-01-01. Abadika is the product, and Workstation is an optional addition inside it: board, agents,
sessions. It cannot run without Abadika, because it depends on what Abadika learned from past decisions.

- It is switched on from an **Add-ons** page. Nobody has to have it.
- When on, **Workstation** appears in Abadika's sidebar and opens a nested list from the owner's old mockup
  (`docs/ui/workstation-mockup/` in the Workstation repository): Home, Projects, Agent sessions, Needs you, Skills,
  Ledger, Settings.
- Abadika draws that list. Workstation only supplies the items and the page. The current screens put these items in
  tabs, as decided on 2026-12-02 (MPW-WP21); that changes, but the pages themselves can stay.
- The agent runner stays a separate process, so agents keep working when the window closes and Abadika still runs no
  models itself.
- To change: ADR-001 and MPW-WP21 in the Workstation repository, and the fixed list of destinations in
  `UI-PRINCIPLES.md`. Work on standalone storage and a standalone window stops; what exists is kept for tests.
- MPW-WP25 and MPW-WP26 are in progress there. They are not stopped; the sidebar change comes after them.
