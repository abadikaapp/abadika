# Connect Claude (claude.ai, desktop, mobile) to Abadika

Claude on the web can read your Abadika **curated memory** (topics, notes, links and short quotes) through remote access, and it can search **all your chats except the ones you keep private**, including chats you save later. Claude can only read, only after you finish the sharing step for it, and only after you allow each sign-in. Private chats stay invisible to it. Writing and bulk tools are not available to Claude on the web. Those stay with apps on your own computer.

## Before you start

- Abadika is unlocked and **Sharing** is on (Connections).
- A Tailscale account (free is enough). You do not have to install Tailscale: choose **Built in** in Connections > Advanced, and Abadika downloads a small helper once (about 23 MB, from this project's GitHub releases) and checks it before running it. An owner password is needed, because the connection's keys are only stored encrypted.
- If you already use the Tailscale app, you can keep it (**Tailscale app**): connected, signed in, with MagicDNS, HTTPS certificates and Funnel allowed, and **Ready** after **Check again**. The two ways have different web addresses, so after switching add the new address in each web app again.
- If you use Cloudflare WARP, set it to **1.1.1.1 (DNS only)** or turn it off. With WARP carrying your traffic, web apps may not reach your computer; Abadika warns you.
- Your Claude plan can add custom connectors.

## Steps

1. In Abadika, open **Connections > Advanced: let Claude and Gemini reach your memory**.
2. Tick the consent box and press **Start remote access**. With **Built in**, follow the steps on the page: **Sign in with Tailscale** in your browser, turn on HTTPS certificates and Funnel if Tailscale asks, and wait while the public address is checked (the first time can take a few minutes).
3. Under **Add a web app**, give it a name you will recognise (this name is the only thing shown when it asks to sign in), choose **Claude** and press **Create sign-in**. Leave **Sign in without a secret** off unless Claude refuses the secret.
4. Copy the **Server address**, **App ID** and **Secret**. The secret is shown only once.
5. Abadika opens **Choose chats to keep private**. Every chat starts switched on; switch off the ones this app must not read, press **Review**, then **Allow and continue**. Nothing is readable until you do. If you closed the screen, press **Finish setup** next to the app under **Web apps with access**.
6. In Claude, open **Settings > Connectors > Add custom connector**. Paste the server address. Under advanced settings, paste the App ID as **Client ID** and the secret as **Client Secret**. Save, then press **Connect**.
7. Abadika shows "<name> is waiting for you to allow it", in the app and as a Windows notification. Press **Allow**. Before you allow, check the name is the app you just connected.
8. In a Claude chat, ask it to use Abadika, for example "list my Abadika topics".

## What Claude can do

- `curated_topics`: list topics with accepted notes it may read.
- `topic_index`: the notes in one topic.
- `curated_node`: one note with its links and short quotes.
- `curated_edges`: the links between notes in one topic.
- `memory_search`: search your chats, with a short snippet per hit. Nothing is found in a private chat.
- `memory_fetch`: open one message, or a few around it, from a chat that is not private. A whole conversation cannot be read in one go, and each read returns at most 64 KiB of text.

Claude is told to use the notes first for what is true now, and the chats for details the notes do not hold.

Obvious secrets in returned text (API keys, tokens, passwords, private keys, links to your own network) are replaced with "[masked …]" before they leave your computer, including in search snippets. This is best-effort: keep private any chat that holds secrets you would not share with Anthropic.

Remote access that you left on starts again after each unlock, until you press **Stop remote access** or turn Sharing off.

## Private chats

One private list covers every web app you add this way, including ones you add later. A ChatGPT connection is separate and stays chat by chat. Change it with **Change private chats** next to an app, or with the switch **Don't share with AI apps on the web** in a chat's Info panel in Archive. A change takes effect on the next read. A note that quotes a private chat is hidden from web apps too. AI apps on your own computer can still read private chats.

A web app you added before this setting keeps the chats you allowed one by one until you finish the sharing step for it.

## Stopping and locking

Stop remote access, turn off Sharing or lock Abadika, and the public address closes at once and nothing is served.

With an owner password, you stay signed in: after you unlock, remote access starts again by itself and Claude carries on without a new sign-in, until it has not been used for 7 days or 30 days have passed since you allowed it. Without a password, every app has to sign in again.

To end sign-ins now, press **Sign out all** (every web app, and the built-in Tailscale connection), or revoke one app under **Web apps with access**. Changing your password or restoring a backup also signs everyone out.
