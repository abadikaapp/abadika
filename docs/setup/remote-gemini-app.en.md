# Connect the Gemini app to Abadika

The Gemini app can read your Abadika **curated memory** (topics, notes, links and short quotes) through remote access, and it can search **all your chats except the ones you keep private**, including chats you save later. It can only read, only after you finish the sharing step for it, and only after you allow each sign-in. Private chats stay invisible to it. Writing and bulk tools stay with apps on your own computer. Chat reads are one message or a few around it at a time (at most 64 KiB), and obvious secrets and private links are masked before text leaves your computer, best-effort: keep private any chat that holds secrets you would not share with Google.

## Before you start

- Abadika is unlocked and **Sharing** is on.
- A way to connect, as described in [the Claude guide](remote-claude-custom-connector.en.md#before-you-start): **Built in** (nothing to install) or your **Tailscale app**. With Cloudflare WARP, use 1.1.1.1 (DNS only) or turn it off.
- Your Google account shows MCP connectors (Connected Apps). If it does not, Google has not enabled the feature for the account, and Abadika cannot change that.

## Steps

1. In Abadika, open **Connections > Advanced**, tick the consent box and press **Start remote access**. With **Built in**, follow the steps shown until the public address is checked.
2. Under **Add a web app**, give it a name, choose **Gemini** and press **Create sign-in**. Copy the **Server address**, **App ID** and **Secret**; the secret is shown only once.
3. Abadika opens **Choose chats to keep private**. Every chat starts switched on; switch off the ones Gemini must not read, press **Review**, then **Allow and continue**. The private list is shared by every web app you add this way. A ChatGPT connection is separate and stays chat by chat. AI apps on your own computer can still read private chats.
4. In the Gemini app, add an MCP connector, choose the **pre-registered client** option, and paste the server address, App ID (Client ID) and Secret (Client Secret). Connect.
5. **Be quick:** Gemini waits only a short time. Abadika shows a Windows notification "<name> is waiting for you to allow it" with **Allow** and **Deny**. Press **Allow** there, or in Connections.
6. Ask Gemini to use Abadika, for example "what topics are in my Abadika?".

The return address Gemini uses must look like `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-…`. Abadika refuses any other Google address.

## After Lock

Lock closes the public address at once. With an owner password, Gemini stays signed in: unlock, remote access starts again by itself, and carry on, until it has not been used for 7 days or 30 days have passed since you allowed it. If Gemini still asks to connect again, connect and allow the sign-in from the notification.

**Sign out all**, revoking the app, changing your password or restoring a backup ends the sign-in.
