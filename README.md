# Left Unsaid

[简体中文](README.zh.md)

Click **Rewind** beside **Copy** on an ordinary user message to return to the start of that turn.
The text and attachments become an editable draft in a new conversation.
You decide when to send it. The original is archived after the switch.
Click **Unarchive original** to return to it.

If ACP manages the conversation or the new blank conversation may use ACP, a dialog explains where your message will go.
For the first turn, check the selected agent before sending.
Selecting ACP starts a separate remote session. DSH handles later branches.
The original ACP session stays with the original conversation.
The same dialog lists any subagents, background jobs or scheduled reminders that archiving will stop.
See the [product design](DESIGN.md) for expected behavior and edge cases.

To install from source, run `pnpm install` in the checkout, then select the checkout in **Plugins** > **Add plugin**.

## Screenshots and entry

Use **Rewind** next to **Copy**.
After rewinding, the message text returns to the composer and the notice offers to unarchive the original conversation.
The screenshots show the Chinese interface.

**After rewind**

<picture> <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/main-dark.png">
<img width="800" alt="Rewound conversation with restored draft in the composer and unarchive notice"
src="docs/assets/screenshots/main-light.png"> </picture>

**Message action**

<picture> <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/entry-dark.png">
<img width="614" alt="Rewind beside Copy under a user message" src="docs/assets/screenshots/entry-light.png"> </picture>

[Project documentation](docs/README.md)
