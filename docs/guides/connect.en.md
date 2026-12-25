# Connecting to your host: which way to use

- Updated: 2026-12-24 (choose another saved host right on the connect screens; saved hosts that can't be read right now); 2026-11-20 (needs pairing again: scan or paste a pairing link, as on first opening; "Add a device" in the host's ⋯); 2026-11-16 (first opening: one screen, one thing to do; Tailscale only said when nothing connects; other ways are one list); 2026-11-16 (when it can't connect: signing out, restarting, sleep, Tailscale not opened at login); 2026-11-16 (remote control: one switch on the host decides whether other devices may control it, off by default; it replaces "Who can connect" and "Let new devices sign in"); 2026-11-16 (words: pair, paired devices, remove, this computer); 2026-11-16 (the bundle carries the web; a source install adds `--with-web`; the host's "Who can connect": the tailnet can be turned off); 2026-11-15 (using Hestia in the host's own browser: `hestia web`)
- 中文: [connect.md](connect.md)

Hestia has several ways to "connect to a host". They look like a lot, but they only answer two questions: **which road your device takes to reach the host**, and **how the host knows it's you**. This guide starts from the basics and ends with the steps for each way. If you only want to know which one to use, go to "[Which one should I use](#which-one-should-i-use)".

To install Hestia on the host, see [Installing the Hestia backend](install.en.md).

## Three things to know first

### What a host is

A **host** is the copy of Hestia on the computer you installed it on (a Mac or a Linux machine). Your phone, the Mac app or a browser is only the remote control: your conversations and files stay on the host. One computer can run more than one copy (for example the release and the development version); each copy is a host of its own.

To keep it safe, Hestia on the host **only lets that computer itself connect**: nothing else on the network can reach it directly. So your other devices take one of the two roads below.

### Two roads: Tailscale or SSH

```mermaid
flowchart LR
  phone["Phone app"]
  mac["Mac app"]
  web["Browser"]
  ts["Tailscale address<br/>https://myhost.xxxx.ts.net"]
  ssh["SSH connection<br/>only the app opens one"]
  host["Hestia on the host"]
  phone --> ts
  mac --> ts
  web --> ts
  phone --> ssh
  ts --> host
  ssh --> host
```

- **Tailscale** (recommended): [Tailscale](https://tailscale.com/) puts your own devices on a private network. The host has an address on it, such as `https://myhost.xxxx.ts.net`; phones, Macs and browsers on the same network can all use it. The host and your devices need Tailscale installed and signed in to the same account.
  - **Remote control**: one switch on the host decides whether other devices may control it, in the host's "Settings › Remote control". A new install has it off, so only this computer can use it; the installer asks once at the end ("Control this computer from your phone?"), and `hestia connect` asks too. A host phones already used stays on after the upgrade. While it is on, "Where it works from" on the same page lists Tailscale first (at home and away, with a link to get it when it isn't installed), and the local network and the internet (over SSH) only while Tailscale doesn't work yet.
  - **When it can't connect**: remote control doesn't promise the host is always reachable. The host has to be on and (on macOS) someone signed in: signing out of macOS stops Hestia; after a restart someone has to sign in, at the computer itself on a Mac with FileVault on; it can't be reached while asleep; and if the Tailscale app isn't set to launch at login, it has to be opened after signing in. On Linux with linger, Hestia starts again by itself after signing out or a restart. The installer lists what applies to this host before asking "Control this computer from your phone?", and `hestia connect` before showing the QR code; while it is on, "When it can't connect" on the same page lists each one and what changes it.
  - Turned off, the paired devices are paused (kept, back when it is on again): they can't get in over Tailscale or SSH, and the host shows "Remote control off" on them. Turning it off from a paired phone asks first, because that phone disconnects right away too and it can only be turned on again on the host.
- **SSH**: if you can already sign in to that computer over SSH, the Hestia app can open an SSH connection of its own that leads only to Hestia, with no Tailscale address needed. Only the Hestia app on iPhone and Android connects this way (SSH in the Mac app is still being tested); a browser can't. The connection drops a while after the app goes to the background and comes back when you do.

### Two keys: the sign-in and the SSH key

```mermaid
flowchart LR
  key["SSH key<br/>(only over SSH)"] -- "opens the door" --> door["reaches the host"]
  door --> login["sign-in<br/>(every road needs it)"]
  login -- "lets you in" --> ok["ready to use"]
```

- **Pairing**: every device pairs with the host once, whichever way it takes. There are only two ways to pair: a **one-time QR code** (valid for 3 minutes, usable once), or, in a browser, the account and password you set when installing. The host's "Settings › Remote control › Paired devices" lists each one and who added it, and removes any of them one at a time.
- **SSH key** (only over SSH): a key the app makes on your device. The host has to know it before SSH lets it in. The host keeps it as one line in `~/.ssh/authorized_keys`, and that line only allows reaching Hestia: it can't open a shell or run commands.

Over SSH you need both: the key gets you to Hestia, and the sign-in makes Hestia know you.

## The first time you open the app

The first screen, "Pair with a computer", has one thing to do, depending on the device in your hand:

- **Hestia is installed on this computer** (Mac app): it connects by itself, nothing to press. If it doesn't, "Connect to Hestia on this computer" stays on screen to try again.
- **This computer doesn't have Hestia yet** (Mac app): tap "Copy the install command" and run it in a terminal on this computer. Once it's installed, the app connects by itself when you come back to it.
- **A phone**: tap "Scan QR code" and scan the QR code on the computer. Running `hestia connect` on the computer shows it (so does finishing the install).
- **A device without a camera** (a browser, another computer): tap "Paste a pairing link" and paste the link `hestia connect` prints.

The other ways are under "Other ways": paste a pairing link, in the computer's terminal, account and password (browser only), use a paired phone, set up SSH by hand, and send the install command (when the computer doesn't have Hestia yet).

You don't need to set up Tailscale first. Only when pairing finds no way through, or the app can't connect once you're out, does it say "To connect from outside, sign in to Tailscale on both" with a button to install it.

## Which one should I use

| Your situation | Use this |
|---|---|
| The Mac app, with Hestia on this Mac | It connects when you open it ([way 3](#3-this-computer-mac-app)) |
| A phone, the first time | Run `hestia connect` on the computer and tap "Scan QR code" on the phone ([way 1](#1-run-hestia-connect-on-the-host-and-scan-the-qr-code)). If the address can't be reached it switches to SSH by itself; press `y` once on the computer |
| Another phone or a tablet | Tap "Add a device" on the computer (or on a paired phone) and scan it with the new one ([way 4](#4-add-a-device-from-a-paired-one)) |
| Another computer, with Hestia on a different one | "Other ways › Use a paired phone": a paired phone scans this one's QR code ([way 4](#4-add-a-device-from-a-paired-one)); or "Other ways › In the computer's terminal" and click the link `hestia connect` prints |
| In a browser | "Paste a pairing link"; or "Other ways › Account and password" ([way 2](#2-enter-the-address-account-and-password)) |
| SSH only, filled in yourself | "Other ways › Set up SSH by hand" ([way 5](#5-set-up-ssh-by-hand)) |
| Needs pairing again | The screen says "so-and-so needs pairing again": press "Add a device" in Hestia on the computer and scan again (no camera: paste the pairing link; a browser can also use the account and password); it doesn't add a second host. Your other saved hosts are listed below: tap one to go to it |
| Can't read your saved hosts right now | This can happen while the phone is locked or just after unlocking; no host was deleted. Unlock the phone and it opens by itself, or press "Try again". Only if it never can (say, a new phone restored from a backup) press "Clear and pair again"; every host then needs pairing again |

## Each way

### 1. Run `hestia connect` on the host and scan the QR code

The basic way, which works for everyone.

1. In a terminal on the host, run `hestia connect` (`hestia-dev connect` for the development version). It shows a QR code and counts down 3 minutes.
2. On the Hestia app's first screen, tap "Scan QR code" (when you already have a host, start from the sidebar's ⋯ or "Add host" in the host list). You can also scan it with the phone's camera, which hands it to the app.
3. The app shows "Connect to myhost (Tailscale)?" and the full address. Check it's your own host, then tap "Connect"; an address that isn't `ts.net` gets a warning line.
4. Usually that's it, and the terminal prints "✓ some device connected". If it wasn't you who scanned, press `r` as it says to remove that device.

When the app can't reach the address (for example the phone's Tailscale is off, or the host has no Tailscale address), it switches to SSH by itself: the app shows "Press y on your host" and this phone's name, and the host's terminal says "“name” wants to connect to Hestia on this host". Press `y` if it's the device you just scanned with. From then on the host knows this phone's key and the app is signed in too, with no SSH setup of your own.

Without a camera:

- **Mac**: in a terminal on the Mac (including one SSH'd into the host), click the link `hestia connect` prints; it opens the Hestia app at the same confirmation. You can also copy the link and paste it with "Paste a pairing link" on the first screen. The Mac app only takes the address half for now.
- **Browser**: run `hestia connect --link web` on the host and open the link it prints in the browser.

For 3 minutes the QR code and link work once for whoever has them: don't photograph them or send them to anyone.

### 2. Enter the address, account and password

In a browser's "Other ways › Account and password", fill in the host's address (`hestia connect` shows it, for example `myhost.xxxx.ts.net`; `https://` can be left out) and the account and password you set when installing. Needs Tailscale.

### 3. This computer (Mac app)

When Hestia is installed on the Mac you're using, the Mac app's first screen is just the one button "Connect to Hestia on this computer". One click connects, with no address, no password and no Tailscale. When Hestia isn't running, the first screen says so. A host added earlier by its Tailscale address works the same way: once the Mac app sees it is the Hestia on this Mac, it goes to it directly on the Mac, and keeps working with Tailscale off or no network at all.

In the host's own browser (Mac, Linux, or WSL on Windows): run `hestia web` in the host's terminal, and the browser opens `http://127.0.0.1:<port>/` already signed in, with no Tailscale and no account or password. It uses a one-time link (within 3 minutes, once) that only the user Hestia is installed as, on this host, can get. WSL opens the Windows browser. Over SSH the link is only printed, since it opens only on the host itself. This needs the host's Hestia to carry the web pages: the one-line install's bundle has them, and a source install needs `--with-web` (see [Installing](install.en.md)); when it doesn't, `hestia web` says so. By default only this host itself gets these pages; other devices connect in the ways above.

### 4. Add a device from a paired one

When one device is already paired with the host, it can add a new one without going back to the host's terminal. Remote control being on is all it takes, there is no other switch: on the paired device, go to "Settings › Remote control › Paired devices", or press the host's ⋯ › "Add a device" in the sidebar (only for the host in use); each QR code asks you to confirm it's you first (Face ID or passcode). Once added, the host is notified "so-and-so added a new device", and the list says "Added by so-and-so". On the host itself nothing is asked and the QR code shows at once; while remote control is still off, "Add a device" in the ⋯ takes you to "Settings › Remote control", and turning it on shows the QR code at once. There are two ways, depending only on **which device has a camera**:

```mermaid
flowchart TB
  subgraph a["The new device has a camera (a phone)"]
    a1["The paired device<br/>taps Show QR code"] -- "the new device scans" --> a2["The new device is paired"]
  end
  subgraph b["The new device has no camera (a Mac, a browser)"]
    b1["The new device<br/>Other ways › Use a paired phone shows a QR code"] -- "the paired phone<br/>taps Scan QR code" --> b2["The new device is paired"]
  end
```

- **The new device has a camera**: the paired device taps "Show QR code", and the new one taps "Scan QR code" on Hestia's first screen. The new device can also get the same link with "No camera: copy the link" and paste it with "Paste a pairing link" on its first screen.
- **The new device has no camera**: open "Other ways › Use a paired phone" on it; the screen shows one QR code. The paired phone taps "Scan QR code" and confirms (sending to a Mac asks for the 6 digits shown on the Mac).

**Without Tailscale, and with a host that takes no passwords**: the QR code from "Show QR code" also carries a one-time way in over SSH. When the new device can't reach the host's address, it comes in over SSH by itself: the host adds the new device's key to `~/.ssh/authorized_keys` (a line that can only reach Hestia), with no `y` to press on the host, since you already confirmed it's you on this device. When the paired device itself connects over SSH, the QR code also carries the address and port it uses (an outside port like 2222, say), so the new device fills in nothing. This needs Remote Login (SSH) on the host.

While the host's remote control is off, paired devices can't reach it, so they can't add one either: turn it on at the host first.

Either way:

- You confirm it's you with Face ID, Touch ID or the device passcode, so only the Hestia app on a phone or Mac can bring another device in, not a browser.
- "Paired devices" says "Brought in by <name>", and you can remove it. Removing the device that brought one in doesn't remove the one it brought in.
- The QR code works once, for 3 minutes. Only show or allow it with the new device right in front of you.

### 5. Set up SSH by hand

For people without Tailscale, or who want to manage SSH themselves. Only the Hestia app on iPhone and Android has it.

1. Make the host know the app's key. Easiest is way 1 (scan `hestia connect`, then press `y`; `hestia connect --no-url` for SSH only). Or generate a key in the app under "Settings › Security › SSH keys", tap "Copy the restricted version (recommended)" and add that line to the host's `~/.ssh/authorized_keys`; or run `hestia connect --public-key 'the public key from that line'` on the host.
2. In "Other ways › Set up SSH by hand", enter `me@myhost` (or the address, port and user in separate fields) and tap "Connect". The first time, it asks you to check the host's fingerprint.
3. The app lists the copies of Hestia on that computer (for example the release and the development version); pick one.
   When that computer has no Hestia yet (first turn on "Install Hestia on a host from the app" in "Settings › Experimental"), you can tap "Install Hestia on this host": the app first looks at the host and says which folders it installs into, that it starts a background service of this account's own, and about how much it downloads; it starts only when you tap "Install". Everything goes in this account's own folders, with no admin rights, and the downloaded installer's signature is checked before it runs. Once installed, the app signs in. This doesn't work when the key you sign in with is the restricted one that only reaches Hestia; sign in with this account's password instead. Later, "Settings › Host & automation › This host" shows what was installed and removes it in one tap (settings and data stay). When the host's Hestia is later older than the app, you're asked the first time whether to upgrade it; after that it upgrades by itself, only ever to newer, never back; you can turn that off in the same place.
4. Sign in: scan the QR code of `hestia connect` (the app only takes its one-time code), paste its link, or enter the account and password.

The computer's details (address, user, fingerprint) are saved once: to add another copy of Hestia on the same computer later, just pick it.

## Without Tailscale

Hestia still works, but only in the app, over SSH:

- iPhone, Android: yes, with way 1 (press `y`) or way 5.
- Mac: only its own Hestia (way 3).
- Browser: no.
- In way 4, only "Show QR code" works (over SSH); for a new device without a camera, use "copy the link".
- Notifications still arrive.
- The SSH connection belongs to the Hestia app only: other apps and browsers can't open things on the host; the connection drops a while after the app goes to the background (most noticeably on iPhone) and reconnects when you come back.

### At home, away

The host's QR code carries the addresses it can find: its address on your home network, and its Tailscale address (if it has one). The app tries them all at once and uses the one that answers; you don't choose.

- **At home** (on the same network as the host): scan and you're in.
- **Away**: the host can't know which address reaches it from outside, so tell it once, on the host:

  ```bash
  hestia connect --outside your-domain-or-IP          # port 22
  hestia connect --outside your-domain-or-IP:2222     # when the router forwards another port
  hestia connect --outside off                        # no longer needed
  ```

  Every QR code carries it from then on. You can also set it in the app: on the host, "Settings › Remote control › Where it works from › Internet › Set", or "Internet › Add" in "Already connected over Tailscale" below — both are the same address. Your router has to forward that port to the host's SSH; if your IP changes, use a domain (DDNS, say).
- The same host at home on the home address and away on the outside one: the app remembers each and switches by itself next time.

When it can't connect, the app says one line and the next step:

| The app says | Next step |
|---|---|
| Can't reach the host. If you're not on the same network… | Connect from home, set a way in from outside on the host, or use Tailscale |
| Can't get in from outside… | Press "Use Tailscale"; or "Change address or port" and try again |
| Can't find some address | Press "Change address or port" |
| The host key doesn't match the QR code | Nothing was sent; run `hestia connect` again on the right host |

If your network has no public IP of its own (many home and mobile networks share one), the router can't open a port, or the IP changes and there's no domain, you can't get in from outside: use Tailscale.

### One host, however it connects

The same host (the same release or development install) is one entry in the host list however it was added — by its Tailscale address or over SSH — and however many times. The app switches by itself: turn Tailscale off and it goes over SSH, turn it back on and it returns, without reloading the screen. The host's "⋯ › Details" lists under "Ways to connect" which ways it has (This device; its Tailscale address; SSH on the local network, over Tailscale, from outside) and which one is in use; "SSH settings" beside SSH changes its address and how it signs in. When none of them can connect, a line at the top says so, with "Retry".

A host added twice before this update becomes one by itself once the host is updated too.

### Already connected over Tailscale: add SSH

When the app already reaches the host over Tailscale, there's no QR code to scan, no `y` to press and no fingerprint to compare: in the host's "⋯ › Details › Ways to connect", the local network and internet ways it doesn't have yet have "Add" beside them.

- **Local network**: press "Add" and confirm once. At home it connects without Tailscale too.
- **Internet**: enter the internet address (a domain or IP, optionally with `:port`) and press "Add". The address is saved on the host, the same one as `hestia connect --outside`.
- Once added, the app still goes over Tailscale first and switches to SSH by itself only when Tailscale can't connect.
- The host's "Remote control" has to be on; only the iPhone, Android and Mac apps have it — a browser has no SSH.

Why there's nothing to compare: the app asks the host itself for its SSH keys over the connection it's already signed in on, encrypted — more reliable than reading the last 8 characters of a fingerprint. The line the host writes to `~/.ssh/authorized_keys` is the same as a QR code's: it only reaches Hestia.

To take it away, press "Remove" on the SSH row: the host takes this device's key line back first, then the app forgets the way ("Remove" is there only while the host has another way). Removing this device under "Paired devices", or signing out, takes it back on the host too.

When the host's SSH also accepts passwords, a line under "Ways to connect" says so, and "How" leads to [the section below](#ssh-password).

## Release and development versions

If you have both Hestia and Hestia Dev, they're separate hosts and separate apps: the development version's command is `hestia-dev`, and its links start with `hestia-dev://`. When you scan the other version's QR code, the confirmation reminds you which version's data you'll be using.

## Security notes

- QR codes and links last 3 minutes and work once, but within that time whoever has them can use them: don't photograph, screenshot or send them to anyone.
- The confirmation always shows the full address; if it isn't your host, tap "Cancel".
- Check "Paired devices" now and then, and remove any you don't recognize.
- Over SSH, the key's line on the host only allows reaching Hestia. If you lose a phone, remove it under "Paired devices": a line set up with "Add" is taken back with it. For one added by a QR code, delete its line from `~/.ssh/authorized_keys` on the host.

<a id="ssh-password"></a>

### Turn off SSH password sign-in

Hestia signs in with keys only. When the host's SSH also accepts passwords, anyone on the network can keep guessing them; turning that off is recommended:

- **macOS**: create `/etc/ssh/sshd_config.d/010-no-password.conf` with two lines, `PasswordAuthentication no` and `KbdInteractiveAuthentication no` (the name sorts first on purpose: SSH takes the first value it reads), then turn "Remote Login" off and on again in "System Settings › General › Sharing".
- **Linux**: the same file, the same two lines, then `sudo systemctl reload ssh` (`sshd` on some distributions).

Before turning it off, make sure you can still get into this host another way (sitting at it, or a key you've already signed in with), so you don't lock yourself out.
