---
description: Control your smart home by voice through your own Home Assistant with a shortcut of its own, what it needs, how to set it up, what happens to a command and what is sent where.
---

# Smart home

<StatusTag status="building" />

This page explains how to control your smart home by voice through your own Home Assistant: what it needs, how to set it up, what happens to a command, and what is sent where. The feature is in development and is not in a released version yet.

Press the smart home shortcut, say a command such as “Turn on the living room light” or “What's the temperature in the living room?”, and press it again. Voltip recognises what you said and hands the text to your Home Assistant, which carries it out, and the overlay shows its answer. Nothing is typed into the app in front, and the command is not kept in the history.

## What it needs

- **Home Assistant** that this computer can reach, on your local network or at an `https://` address. Home Assistant's voice assistant (Assist) understands and carries out the command, with its built-in sentences or the conversation agent you set up in Home Assistant.
- **A long-lived access token.** Create one in Home Assistant under **Profile → Security → Long-lived access tokens**. A separate Home Assistant user for Voltip, without administrator rights, is best. When Voltip reaches Home Assistant on your local network, also turn on **Can only log in from the local network** for that user, under **Settings → People** in Home Assistant. Whoever has the token can control everything that user can.
- **A recognition service**: the one Voltip uses for dictation.
- **A computer** with Windows, macOS or Linux. The phone app has no smart home commands.

## Set it up

1. In Voltip, open **Settings → Connections → Smart home**.
2. Enter the **Address**, for example `http://192.168.1.20:8123`.
3. The **Voice assistant pipeline ID** is optional. Left empty, Home Assistant's preferred voice assistant handles the commands. Enter the pipeline's ID here, not the voice assistant's name.
4. Paste the **Long-lived access token**. It is stored only in the system keychain, and the page never shows a saved token; **Clear token** removes it.
5. Click **Save**, then **Test connection**. It shows Home Assistant's version and how long the answer took, or why it could not connect. It waits up to 20 seconds.
6. Set the shortcut under **Settings → Speaking → Keys → More shortcuts and timing**, in the **Smart home shortcut** row. There is none by default, and it must differ from every other shortcut in Voltip. **Settings → Connections → Smart home** shows it too and opens that row. On Linux with Wayland, bind a system shortcut to `voltip-desktop --home-toggle` instead.

### Which addresses work

- `http://` works only with an IP address of your local network (such as `192.168.x.x`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x`, and IPv6 addresses that start with `fd` or `fe80`) or with `localhost`. The token and your commands then cross your local network unencrypted.
- Every other address needs `https://`, names such as `homeassistant.local` included, since a name can lead to any address: enter the IP address instead, or use `https://`. Addresses in the range 100.64.0.0/10, which Tailscale uses, need `https://` as well.
- With `https://`, Home Assistant's certificate must come from a public certificate authority, such as Let's Encrypt. A self-signed certificate, or one from your own certificate authority, fails with **The TLS connection failed**; on your local network, use the IP address with `http://` instead.
- The address cannot contain a user name, a password, a `?` query or a `#` part.
- An address on your local network is always reached directly, never through the proxy under **Settings → Connections → Network proxy**. Any other address follows that setting.

## Give a command

Press the smart home shortcut, say the command and press it again; with **Hold to talk**, hold it while you speak and then release (see [Recording modes](/dictation/shortcuts#recording-modes)). While you speak, the overlay shows **Home**; while Home Assistant handles the command, it shows **Sending to Home Assistant…**.

The answer appears on the overlay, together with the outcome, such as **Done**, **Partly done** or **Not done**:

- The first line is the command as Voltip sent it, after your dictionary's corrections.
- The second line is Home Assistant's answer, followed by **Done:** and the devices or areas it acted on. **Not done:** and those it could not act on are on a line of their own. Each lists up to three names, with “and N more” beyond that. When Home Assistant gives no answer of its own, the line says **Completed**, **Home Assistant gave no answer** or **Home Assistant did not handle this**.

<ScreenFigure src="/screens/overlay-answer-en-light.webp" dark="/screens/overlay-answer-en-dark.webp" width="1376" height="426" alt="The overlay's answer card: Home, the command Turn on the living room light on the first line, and Turned on the living room light · Done: Living room, Ceiling light, Light strip on the second; the capsule below says Done, with Close on the right" />

Hold the pointer over the card to see all of it, every name included. The answer shows in the error style when Home Assistant did not handle the command or none of its targets were done. A command Home Assistant did not handle, for example because it found no such device, keeps its card on screen until you close it or start the next recording, like the other [result cards](/dictation/output#result-cards); the other answers disappear after 6 seconds. With **Position** set to **Off** under **Settings → General and appearance → Overlay**, the answer shows only in the status line on the home page.

When Home Assistant asks something back, for example which temperature to set, the card tells you to press the smart home shortcut again to answer. Press it within 5 minutes and say your answer, and Home Assistant continues the same conversation. The microphone never opens by itself.

Press <kbd>Esc</kbd> to cancel while you speak, while your words are being recognised, or while Voltip connects and signs in to Home Assistant (the overlay already shows **Sending to Home Assistant…** then); the command is not sent to Home Assistant (if Voltip had already signed in, Home Assistant still records that sign-in). Once the command has gone to Home Assistant, it can no longer be cancelled, since a device may already be acting on it, and the answer shows as usual.

## What happens to a command

- The recognition service in use recognises your words, with the names from Home Assistant (below) and your dictionary as its glossary. The dictionary's corrections and the Chinese script setting apply as for a dictation.
- There is no AI polish, no replacement rule and no scene. Nothing is typed or copied. The command and the answer are not added to the history or its statistics, the recording is not kept, and **Copy last result** does not copy answers.
- A command can be up to 2 minutes long.
- With the built-in service, the recording counts toward its daily use, as a dictation does.
- Voltip waits up to 5 seconds each to connect and to sign in, then up to 30 seconds for Home Assistant's answer. Past that, it reports **Home Assistant did not answer in time**.

## Names from Home Assistant

So that the names in your home are recognised the way you wrote them, Voltip reads the names and aliases of your areas, devices and entities from Home Assistant: after you save the settings, every time Voltip starts, and when you click **Sync now** under **Settings → Connections → Smart home**, which shows how many names it has and when they were read. It takes the aliases first, then the names of areas, the names you gave devices and entities, the names of devices, and the names of the visible entities you control by voice, such as lights, switches, covers, climate devices and scripts, other than those for diagnostics or configuration. Apart from aliases, disabled devices and entities are left out. Up to 200 names, 1,000 characters in all, are used; in a home with more, the later ones are left out. When a sync fails, the names of the last sync that worked stay in use.

The names are used for smart home commands only, and they reach recognition as the dictionary's glossary does: only the recognition services that take a glossary receive them, as listed under [Dictionary](/recognition/dictionary#dictionary). Local models take no glossary, so the names do not help them; your dictionary's corrections still apply.

## When something goes wrong

The overlay and **Test connection** say why a command or a test failed, followed by a short technical detail. When the request to Home Assistant fails, the reason stays on the overlay like a result card.

| Message | What to check |
| --- | --- |
| **Home Assistant is not set up: enter its address and token under Smart home in Settings** | The address or the token is missing. The microphone does not open. |
| **Could not reach Home Assistant** | The address and the port, and that Home Assistant is running and this computer can reach it. |
| **Home Assistant did not answer in time** | Home Assistant or the network is slow, or the voice assistant took longer than 30 seconds. |
| **The TLS connection failed: the certificate is not trusted or not for this address** | The certificate of an `https://` address; see [Which addresses work](#which-addresses-work). |
| **This address is not Home Assistant** | The address and the port lead to Home Assistant itself, not to another page or service. |
| **Home Assistant refused the token** | The token was deleted or pasted incompletely, or the user may not do this; create a new token. Voltip signs in once per connection and does not retry right away, but until you replace or clear the refused token, every later smart home command, **Test connection** with the saved token, name sync and start of Voltip signs in with it again. With IP banning turned on in Home Assistant, repeated failed sign-ins can get this computer's address banned. |
| **Home Assistant has no voice assistant pipeline with this ID** | The pipeline ID, or leave it empty. |
| **Home Assistant's answer could not be read** | Home Assistant's version; the detail names what was unexpected. |

## Privacy

- The recording goes to the recognition service in use, as for a dictation. The recognised text of the command goes only to your Home Assistant.
- The token is stored only in the system keychain: not in the settings file, the logs or backups, and it is not synced to your phone. To revoke it, delete it in Home Assistant under **Profile → Security**; **Clear token** removes only the copy on this computer, and the token stays valid in Home Assistant.
- The names read from Home Assistant stay in memory on this computer and are read again at every start. They are used only for recognition, as described above.
- Voltip only shows Home Assistant's answers and does nothing else with them.
- The log records the steps, how they ended and how long they took, never the command, the answer, the token, the address or the names.

See also [Privacy](/privacy#smart-home).
