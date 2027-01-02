# MP-ADR-020: what an AI may write, local and web

**Status: DRAFT for independent review.** Written by the planner (Claude Opus 5.6) on 2027-01-02. The owner accepted the rules in
section 2 on that day. It binds after an independent review (locks `mcp-write-authority`, `mcp-write-cloud`) and merge. No code changes
here. Work packages: WP21 (this record), WP48 (local), WP22 and WP23 (web).

## 1. The owner's probe, 2027-01-02

Invented data, the throwaway server in `scripts/write-probe/`, `cloudflared`, WARP off.

| App | Saves that passed the schema | Quotes copied exactly | Largest save |
| --- | --- | --- | --- |
| Claude (owner reports Sonnet 5.6 and Haiku 5.5) | 5 of 5 | 5 of 5 | 0.8 KiB |
| Gemini | 5 of 5 | 5 of 5 | 0.7 KiB |

**The gate for WP22 is passed.** What this does not show:

- The owner ran the Claude test in claude.ai. Its saves arrived from a client that calls itself `claude-code`, next to one named
  `Anthropic/ClaudeAI` that saved nothing. So a client's name does not tell web from local: the engine decides by the connection and the
  credential, never by that name. WP23 repeats the test on the real gateway.
- Claude did not ask before saving, because the owner had set it so. A vendor's question is never our authorization.
- The prompt asked for the save. Saving without being asked, large saves, long waits, tools that appear later, and WARP on were not tested.

## 2. Rules

1. **New, move and delete run at once; everything can be put back.** None of them asks the owner first. A deleted note goes to a bin, and an AI
   can never remove anything for good. A note that replaces another still waits for the owner's click while both stay visible (section 8).
2. **The web has the same rule.** Each web app has a switch: **Live at once** or **Wait for me**.
3. **A note may come before its chat.** It carries its own quotes and always says that the chat is not linked yet.
4. **Claude and Gemini first.** ChatGPT hosted write stays `DEFERRED` until the owner decides. That is a state in the settings, not a
   difference in the code: opening it needs no new engine work.
5. **Abadika is not the limit.** What a connected app may do on this computer, it may also do from the web: bulk curation, proposing topics,
   changing, moving and deleting notes. If an app cannot do it yet, that limit is the app's. The owner's words: "our system must
   not restrict this".

## 3. How rule 5 and rule 1 fit together

| Action | Local app | Web app with write permission |
| --- | --- | --- |
| Save new notes, one or many | live at once | live at once, or waits, by the switch |
| Bulk curation of a topic (`curation_plan`, `curation_submit`) | yes | yes, over the chats that app may read |
| Propose a topic (`topic_propose`) | yes | yes |
| Change or replace a live note (`node_patch`) | waits for the owner's click | the same |
| **Move** a note to another topic | live at once, undo in one click | live at once, or waits, by the switch; undo in one click |
| **Delete** a note | at once, into the bin; restore in one click | at once, or waits, by the switch; restore in one click |
| Empty the bin, delete a saved chat, change permissions, unlock, export keys, backup, restore, read a private chat | never | never |

**Moving and deleting run without a click** (owner, 2027-01-02, local and web) **on the condition that they can always be put back**:

- A move changes the topic only. Text, quotes, links, history and writer stay the same, and the old topic shows where the note went.
- A deleted note leaves search, the map and every AI's answers, but stays whole in the bin: text, quotes, links, history, topic, and which app
  deleted it and when. Nothing leaves the bin by itself; only the owner empties it. Forgetting a chat still removes its text from the bin too.
- Undo works for one note, one run, or everything one app did in one day. It has no time limit.
- The owner is told afterwards, in Home and Memory: "Claude deleted 12 notes", with **Undo**. This is a notice, not a question.
- An app can move or delete only in topics it may read and write, and never out of or into a private one.

**Large runs are not refused.**

- Up to 60 new notes, moves and deletions an hour per app follow the switch. More are accepted too, up to 3,600 an hour; those wait together as one batch that the owner
  accepts or drops with one click. This replaces the refusal above 60 notes, and the limit of 20 for one chat, in the WP48 brief.
- At a technical limit the answer says when to go on. Nothing that was accepted is lost, and the same `operation_id` never writes twice.
- Request size starts at 32 KiB and a run may use as many requests as it needs. WP22 measures whether a larger size is safe.

## 4. What must be true in the engine

1. Rule 1 is enforced in the engine, not in a tool text. A test tries every route by which an AI could remove a note for good, empty the bin, or
   replace or rewrite a note without the owner.
2. Read and write permission are separate. A read token never becomes a write token; writing needs its own consent and ends after 30 days.
3. After an update every web write is off. One switch stops all web writing. Lock and revoke also stop a run in the middle.
4. Permission, unlock state and the private list are checked again in the same transaction that writes.
5. A web app can neither use, count nor learn of a private or forgotten chat, also not through a bulk plan, an error or a delete request.
6. Every note shows who wrote it: app, and local or web. Undo works for one note, one run, and one app for one day.
7. No branch on a provider's name. One conformance suite runs with a Claude and a Gemini profile, and with a ChatGPT profile that must be refused only by its state.
8. Move and delete cannot ship before their undo. A test moves 500 notes and deletes 500 in one run, changes some of the moved ones afterwards, undoes
   the run, and finds every note in its old topic with its links, quotes and history, and with the later changes kept; the same after a restart and after
   backup and restore.
9. Secrets are masked in what web apps read. A quote that contains a mask is not accepted as evidence.

## 5. What this changes

| Text | Change |
| --- | --- |
| MP-ADR-018 D5 and its amendments ("the cloud tier never writes") | Replaced by sections 2 to 4, when WP22 ships. Until then the web stays read only |
| MP-7MCP-01 section 2.2 (every cloud write waits in quarantine) | Only with **Wait for me**, above 60 notes an hour, and for replace |
| MP-7MCP-01 section 2.1 (Gemini hosted write `DEFERRED`) | Gemini may be opened after WP22. ChatGPT stays `DEFERRED` |
| Remote write spec of PR 270, tools `curate_topic` and `curate_active_chat` | Not built. WP48's tool and the existing curation tools are used |
| `AGENTS.md` ("the cloud tier never writes") | Updated in the WP22 pull request, not earlier |

WP22 becomes two parts: **22a** saving notes, **22b** bulk curation, topics, changes, and moves and deletions with bin and undo.
22a may ship alone. The curated store keeps note revisions today, but no move and no undo
command was found in it, and its `retire` operation has no matching restore: bin, move and undo are new work. WP48 needs the same for local apps.

## 6. Risk the owner accepts

A web page or a chat can try to talk an AI into writing false notes, and a new note is live at once. It can also make an
AI move or delete notes, and the owner learns of it only afterwards. The damage is limited because all of it can be undone, nothing is removed for good,
every note names its writer, and all notes of one app can be undone together. It is not zero: until the owner
notices, another AI may read a false note. Such a note is marked as new to every AI that reads it.

## 7. Rejected

- **Everything waits for the owner:** the owner does not want to approve each note.
- **Bulk work only on the computer:** rejected by the owner in rule 5.
- **A click for every deletion:** the owner chose speed, on the condition that undo is certain.
- **A click for every move:** the owner chose speed, because a move is easy to undo.

## 8. Open question for the owner

Replacing a note still waits for a click, as accepted on 2027-01-01. Since deleting now runs at once, an AI can reach the same result by deleting
a note and saving a new one. The planner proposes that replacing also runs at once, with the old text kept and undo in one click.
