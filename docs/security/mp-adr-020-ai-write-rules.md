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

1. **One behaviour for every change.** New, change, replace, move and delete all run at once, one or many, local and web. Nothing asks the owner
   first, and everything can be put back. An AI can never remove anything for good.
2. **The web has the same rule.** Each web app starts at **Live at once** when the owner gives it write permission. The owner may set an app to
   **Wait for me**; then all its changes wait, whatever their kind or number.
3. **A note may come before its chat.** It carries its own quotes and always says that the chat is not linked yet.
4. **Claude and Gemini first.** ChatGPT hosted write stays `DEFERRED` until the owner decides. That is a state in the settings, not a
   difference in the code: opening it needs no new engine work.
5. **Abadika is not the limit.** What a connected app may do on this computer, it may also do from the web: bulk curation, proposing topics,
   changing, moving and deleting notes. If an app cannot do it yet, that limit is the app's. The owner's words: "our system must
   not restrict this".

## 3. How rule 5 and rule 1 fit together

| Action | Local app | Web app with write permission |
| --- | --- | --- |
| Save, change, replace, move or delete notes, one or many | at once, undo in one click | the same |
| Bulk curation of a topic (`curation_plan`, `curation_submit`) | at once, undo for the whole run | the same, over the chats that app may read |
| Propose a topic (`topic_propose`) | yes | yes |
| Empty the bin, delete a saved chat, change permissions, unlock, export keys, backup, restore, read a private chat | never | never |

**Everything runs without a click** (owner, 2027-01-02) **on the condition that it can always be put back**:

- A changed or replaced note keeps every older version, whole and readable, with who changed it and when. AIs read the newest one.
- A move changes the topic only. Text, quotes, links, history and writer stay the same, and the old topic shows where the note went.
- A deleted note leaves search, the map and every AI's answers, but stays whole in the bin: text, quotes, links, history, topic, and which app
  deleted it and when. Nothing leaves the bin by itself; only the owner empties it. Forgetting a chat still removes its text from the bin too.
- Undo works for one note, one run, or everything one app did in one day. It has no time limit.
- The owner is told afterwards, in Home and Memory: "Claude deleted 12 notes", with **Undo**. This is a notice, not a question.
- An app can change, move or delete only in topics it may read and write, and never out of or into a private one.

**Large runs are not refused.**

- The number of changes makes no difference: the 61st or the 5,000th is treated like the first. This removes the limits of 60 notes an hour and 20 for
  one chat from the WP48 brief.
- Only a technical pace limit stays, 3,600 changes an hour per app, so that the app stays usable. It never asks the owner.
- At a technical limit the answer says when to go on. Nothing that was accepted is lost, and the same `operation_id` never writes twice.
- Request size starts at 32 KiB and a run may use as many requests as it needs. WP22 measures whether a larger size is safe.

## 4. What must be true in the engine

1. Rule 1 is enforced in the engine, not in a tool text. A test tries every route by which an AI could remove a note or an older version for good, or
   empty the bin.
2. Read and write permission are separate. A read token never becomes a write token; writing needs its own consent and ends after 30 days.
3. After an update every web write is off. One switch stops all web writing. Lock and revoke also stop a run in the middle.
4. Permission, unlock state and the private list are checked again in the same transaction that writes.
5. A web app can neither use, count nor learn of a private or forgotten chat, also not through a bulk plan, an error or a delete request.
6. Every note shows who wrote it: app, and local or web. Undo works for one note, one run, and one app for one day.
7. No branch on a provider's name. One conformance suite runs with a Claude and a Gemini profile, and with a ChatGPT profile that must be refused only by its state.
8. Change, replace, move and delete cannot ship before their undo. A test changes 500 notes, moves 500 and deletes 500 in one run, edits some of them
   afterwards, undoes the run, and finds every note with its old text in its old topic, with its links, quotes and history, and no later edit lost: where a later edit and the undo meet, both versions are kept and the owner is shown them; the same after a restart and after
   backup and restore.
9. Secrets are masked in what web apps read. A quote that contains a mask is not accepted as evidence.

## 5. What this changes

| Text | Change |
| --- | --- |
| MP-ADR-018 D5 and its amendments ("the cloud tier never writes") | Replaced by sections 2 to 4, when WP22 ships. Until then the web stays read only |
| MP-7MCP-01 section 2.2 (every cloud write waits in quarantine) | Only with **Wait for me** |
| MP-7MCP-01 section 2.1 (Gemini hosted write `DEFERRED`) | Gemini may be opened after WP22. ChatGPT stays `DEFERRED` |
| Remote write spec of PR 270, tools `curate_topic` and `curate_active_chat` | Not built. WP48's tool and the existing curation tools are used |
| Owner rule of 2027-01-01 (a replacement waits for a click, an AI never deletes), and the briefs of WP21, WP48 and WP22 that repeat it | Replaced by rule 1. Where a brief differs, this record wins |
| MP-7MCP-01 sections 3, 4 and 6 (approval for overwrite and delete, review by exception) | For curated notes: replaced by rule 1. Unchanged for everything else |
| `AGENTS.md` ("the cloud tier never writes") | Updated in the WP22 pull request, not earlier |

WP22 becomes two parts: **22a** saving notes, **22b** bulk curation, topics, changes, and moves and deletions with bin and undo.
22a may ship alone. The curated store keeps note revisions today, but no move and no undo
command was found in it, and its `retire` operation has no matching restore: bin, move and undo are new work. WP48 needs the same for local apps.

## 6. Risk the owner accepts

A web page or a chat can try to talk an AI into writing false notes, and a new note is live at once. It can also make an
AI change, move or delete many notes, and the owner learns of it only afterwards. The damage is limited because all of it can be undone, nothing is removed for good,
every note names its writer, and all notes of one app can be undone together. It is not zero: until the owner
notices, another AI may read a false note or miss a deleted one. A new or changed note is marked as such to every AI that reads it.

## 7. Rejected

- **Everything waits for the owner:** the owner does not want to approve each note.
- **Bulk work only on the computer:** rejected by the owner in rule 5.
- **A click for replacing, moving or deleting, or above 60 changes an hour:** the owner chose one behaviour for all, on the condition that undo is
  certain.
